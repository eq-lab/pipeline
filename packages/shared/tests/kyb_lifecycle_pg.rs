// spec: docs/RELIABILITY.md § DB-backed integration tests (TD-98)

use shared::chains::ChainKind;
use shared::kyb_document_repo::{DocumentStatus, KybDocumentRepo};
use shared::lp_repo::{KybStatus, LinkOutcome, LpRepo, SettlementLink, SettlementLinkStore};
use sqlx::PgPool;
use uuid::Uuid;

async fn pool() -> Option<PgPool> {
    let url = std::env::var("PIPELINE_PG_TEST_URL").ok()?;
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    Some(pool)
}

async fn seed_lp(pool: &PgPool, status: KybStatus, doc: Option<DocumentStatus>) -> (i64, Uuid) {
    let account = Uuid::new_v4();
    sqlx::query("INSERT INTO accounts (id) VALUES ($1)")
        .bind(account)
        .execute(pool)
        .await
        .unwrap();
    let lp: i64 = sqlx::query_scalar(
        "INSERT INTO lps (legal_name, contact_email, owner_account_id, kyb_status) \
         VALUES ('Acme', 'a@example.com', $1, $2) RETURNING id",
    )
    .bind(account)
    .bind(status.as_str())
    .fetch_one(pool)
    .await
    .unwrap();
    if let Some(doc) = doc {
        seed_doc(pool, lp, doc).await;
    }
    (lp, account)
}

async fn seed_doc(pool: &PgPool, lp: i64, status: DocumentStatus) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO kyb_documents (lp_id, file_ref, original_filename, size_bytes, content_type, status) \
         VALUES ($1, 'k', 'f.pdf', 1, 'application/pdf', $2) RETURNING id",
    )
    .bind(lp)
    .bind(status.as_str())
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn lp_status(pool: &PgPool, lp: i64) -> String {
    sqlx::query_scalar("SELECT kyb_status FROM lps WHERE id = $1")
        .bind(lp)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn account_status(pool: &PgPool, account: Uuid) -> String {
    sqlx::query_scalar("SELECT status FROM accounts WHERE id = $1")
        .bind(account)
        .fetch_one(pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn every_transition_pair_matches_may_transition_to() {
    let Some(pool) = pool().await else { return };
    let repo = LpRepo::new(pool.clone());
    for from in KybStatus::ALL {
        for to in KybStatus::ALL {
            let (lp, account) = seed_lp(&pool, from, Some(DocumentStatus::Verified)).await;
            let applied = match to {
                KybStatus::UnderReview => repo.submit_for_review(lp).await.unwrap(),
                KybStatus::Passed | KybStatus::ChangesRequested | KybStatus::Failed => {
                    repo.decide_kyb(lp, to, Some("r"), "t").await.unwrap()
                }
                KybStatus::NotStarted | KybStatus::InProgress => {
                    assert!(!from.may_transition_to(to));
                    continue;
                }
            };
            assert_eq!(applied, from.may_transition_to(to), "{from} -> {to}");
            let expect = if applied { to } else { from };
            assert_eq!(
                lp_status(&pool, lp).await,
                expect.as_str(),
                "{from} -> {to}"
            );
            let suspended = applied && to == KybStatus::Failed;
            assert_eq!(
                account_status(&pool, account).await,
                if suspended { "Suspended" } else { "Active" },
                "{from} -> {to}"
            );
        }
    }
}

#[tokio::test]
async fn submit_and_pass_need_the_right_documents() {
    let Some(pool) = pool().await else { return };
    let repo = LpRepo::new(pool.clone());

    let (none, _) = seed_lp(&pool, KybStatus::NotStarted, None).await;
    assert!(!repo.submit_for_review(none).await.unwrap());

    let (rejected, _) = seed_lp(&pool, KybStatus::NotStarted, Some(DocumentStatus::Rejected)).await;
    assert!(!repo.submit_for_review(rejected).await.unwrap());

    let (pending, _) = seed_lp(
        &pool,
        KybStatus::UnderReview,
        Some(DocumentStatus::Provided),
    )
    .await;
    assert!(!repo
        .decide_kyb(pending, KybStatus::Passed, None, "t")
        .await
        .unwrap());
    assert_eq!(lp_status(&pool, pending).await, "UnderReview");
}

#[tokio::test]
async fn document_review_requires_lp_under_review() {
    let Some(pool) = pool().await else { return };
    let docs = KybDocumentRepo::new(pool.clone());
    for lp_status in KybStatus::ALL {
        let (lp, _) = seed_lp(&pool, lp_status, None).await;
        let doc = seed_doc(&pool, lp, DocumentStatus::Provided).await;
        let reviewed = docs
            .review(doc, DocumentStatus::Verified, None, "t")
            .await
            .unwrap();
        assert_eq!(reviewed, lp_status.allows_document_review(), "{lp_status}");
        let stored = docs.find(doc).await.unwrap().unwrap().status;
        assert_eq!(stored == "Verified", reviewed, "{lp_status}");
        if reviewed {
            let again = docs
                .review(doc, DocumentStatus::Rejected, Some("x"), "t")
                .await;
            assert!(!again.unwrap(), "a reviewed document is terminal");
        }
    }
}

#[tokio::test]
async fn link_address_refused_only_for_failed() {
    let Some(pool) = pool().await else { return };
    let repo = LpRepo::new(pool.clone());
    for status in KybStatus::ALL {
        for kind in [ChainKind::Stellar, ChainKind::Evm] {
            let (lp, account) = seed_lp(&pool, status, None).await;
            let id = Uuid::new_v4();
            let address = match kind {
                ChainKind::Evm => format!("0x{}00000000", id.simple()),
                ChainKind::Stellar => {
                    let tail: String = id
                        .as_bytes()
                        .iter()
                        .map(|b| (b'A' + b % 26) as char)
                        .collect();
                    format!("G{tail:A<55}")
                }
            };
            let outcome = repo
                .link_settlement_address(&SettlementLink {
                    lp_id: lp,
                    kind,
                    chain_id: 1,
                    address: address.clone(),
                    signer_address: address,
                    linked_by_account_id: account,
                })
                .await
                .unwrap();
            let expect = if status.allows_address_write() {
                LinkOutcome::Linked
            } else {
                LinkOutcome::Ineligible
            };
            assert_eq!(outcome, expect, "{status}");
        }
    }
}

#[tokio::test]
async fn owner_upsert_refused_when_frozen_unless_unchanged() {
    let Some(pool) = pool().await else { return };
    let repo = LpRepo::new(pool.clone());
    for status in KybStatus::ALL {
        let (lp, account) = seed_lp(&pool, status, None).await;
        let upsert = |name: &'static str| {
            repo.upsert_by_owner_account_id(
                name,
                None,
                "a@example.com",
                account,
                None,
                None,
                None,
                None,
            )
        };
        let changed = upsert("Renamed").await.unwrap();
        assert_eq!(changed.is_some(), status.allows_owner_writes(), "{status}");
        let expect = if changed.is_some() { "Renamed" } else { "Acme" };
        let name: String = sqlx::query_scalar("SELECT legal_name FROM lps WHERE id = $1")
            .bind(lp)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(name, expect, "{status}");
        // An idempotent retry of the stored values is never refused.
        assert!(upsert(expect).await.unwrap().is_some(), "{status}");
    }
}

#[tokio::test]
async fn owner_document_insert_and_delete_refused_when_frozen() {
    let Some(pool) = pool().await else { return };
    let docs = KybDocumentRepo::new(pool.clone());
    for status in KybStatus::ALL {
        let (lp, _) = seed_lp(&pool, status, None).await;
        let mut conn = pool.acquire().await.unwrap();
        let inserted = KybDocumentRepo::insert(&mut conn, lp, "k", "f.pdf", 1, "application/pdf")
            .await
            .unwrap();
        assert_eq!(inserted.is_some(), status.allows_owner_writes(), "{status}");
        let doc = seed_doc(&pool, lp, DocumentStatus::Provided).await;
        let deleted = docs.delete(doc).await.unwrap();
        assert_eq!(deleted, status.allows_owner_writes(), "{status}");
    }
}
