// spec: docs/RELIABILITY.md § DB-backed integration tests (TD-98)

use serde_json::json;
use shared::submitted_loan_repo::{SubmissionStatus, SubmittedLoanRepo};
use sqlx::PgPool;
use uuid::Uuid;

async fn pool() -> Option<PgPool> {
    let url = std::env::var("PIPELINE_PG_TEST_URL").ok()?;
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    Some(pool)
}

async fn account(pool: &PgPool) -> Uuid {
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO accounts (id) VALUES ($1)")
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    id
}

fn payload() -> serde_json::Value {
    json!({ "metadata_uri": format!("ipfs://{}", Uuid::new_v4()) })
}

async fn changes_requested(pool: &PgPool, id: i64) {
    let repo = SubmittedLoanRepo::new(pool.clone());
    assert!(repo
        .review(id, SubmissionStatus::ChangesRequested, Some("fix"))
        .await
        .unwrap());
}

async fn submit(pool: &PgPool, address: Option<&str>, owner: Uuid) -> i64 {
    let mut conn = pool.acquire().await.unwrap();
    let id = SubmittedLoanRepo::insert(&mut conn, &payload(), address, owner, 7)
        .await
        .unwrap();
    changes_requested(pool, id).await;
    id
}

async fn legacy(pool: &PgPool, address: &str) -> i64 {
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO submitted_loans (loan_data, originator, target_chain_id) \
         VALUES ($1, $2, 7) RETURNING id",
    )
    .bind(payload())
    .bind(address)
    .fetch_one(pool)
    .await
    .unwrap();
    changes_requested(pool, id).await;
    id
}

async fn resubmit_matches_check(pool: &PgPool, id: i64, account_id: Uuid, sub: &str) -> bool {
    let repo = SubmittedLoanRepo::new(pool.clone());
    let owned = repo
        .find(id)
        .await
        .unwrap()
        .unwrap()
        .is_owned_by(account_id, sub);
    let mut tx = pool.begin().await.unwrap();
    let reopened = SubmittedLoanRepo::resubmit(&mut tx, id, &payload(), account_id, sub)
        .await
        .unwrap();
    tx.rollback().await.unwrap();
    assert_eq!(owned, reopened, "row {id}, account {account_id}, sub {sub}");
    reopened
}

#[tokio::test]
async fn resubmit_sql_and_is_owned_by_agree_on_the_owner() {
    let Some(pool) = pool().await else { return };
    let me = account(&pool).await;
    let other = account(&pool).await;
    let my_wallet = format!("G{}", Uuid::new_v4().simple());
    let other_wallet = format!("G{}", Uuid::new_v4().simple());

    let email = submit(&pool, None, me).await;
    let stored = SubmittedLoanRepo::new(pool.clone())
        .find(email)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(stored.originator, None);
    assert_eq!(stored.originator_account_id, Some(me));

    assert!(resubmit_matches_check(&pool, email, me, &me.to_string()).await);
    assert!(resubmit_matches_check(&pool, email, me, &my_wallet).await);
    assert!(!resubmit_matches_check(&pool, email, other, &other.to_string()).await);
    assert!(!resubmit_matches_check(&pool, email, other, &me.to_string()).await);

    let wallet = submit(&pool, Some(&my_wallet), me).await;
    assert!(resubmit_matches_check(&pool, wallet, me, &me.to_string()).await);
    assert!(!resubmit_matches_check(&pool, wallet, other, &my_wallet).await);

    let old = legacy(&pool, &my_wallet).await;
    assert!(resubmit_matches_check(&pool, old, me, &my_wallet).await);
    assert!(resubmit_matches_check(&pool, old, other, &my_wallet).await);
    assert!(!resubmit_matches_check(&pool, old, me, &me.to_string()).await);
    assert!(!resubmit_matches_check(&pool, old, me, &other_wallet).await);
}
