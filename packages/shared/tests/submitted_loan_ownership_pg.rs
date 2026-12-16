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

async fn submit(pool: &PgPool, owner: Uuid) -> i64 {
    let mut conn = pool.acquire().await.unwrap();
    let id = SubmittedLoanRepo::insert(&mut conn, &payload(), owner, 7)
        .await
        .unwrap();
    let repo = SubmittedLoanRepo::new(pool.clone());
    assert!(repo
        .review(id, SubmissionStatus::ChangesRequested, Some("fix"))
        .await
        .unwrap());
    id
}

async fn resubmit_matches_check(pool: &PgPool, id: i64, account_id: Uuid) -> bool {
    let repo = SubmittedLoanRepo::new(pool.clone());
    let owned = repo
        .find(id)
        .await
        .unwrap()
        .unwrap()
        .is_owned_by(account_id);
    let mut tx = pool.begin().await.unwrap();
    let reopened = SubmittedLoanRepo::resubmit(&mut tx, id, &payload(), account_id)
        .await
        .unwrap();
    tx.rollback().await.unwrap();
    assert_eq!(owned, reopened, "row {id}, account {account_id}");
    reopened
}

#[tokio::test]
async fn resubmit_sql_and_is_owned_by_agree_on_the_owner() {
    let Some(pool) = pool().await else { return };
    let me = account(&pool).await;
    let other = account(&pool).await;

    let id = submit(&pool, me).await;
    assert!(resubmit_matches_check(&pool, id, me).await);
    assert!(!resubmit_matches_check(&pool, id, other).await);
}
