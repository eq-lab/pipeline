// spec: GitHub issue #2913; docs/RELIABILITY.md § DB-backed integration tests
use serde_json::json;
use shared::trustee_evm_tx_repo::{
    abandon, find_by_hash, list, record_or_get_pending, set_reported_hash, NewTrusteeEvmTx,
};
use sqlx::PgPool;

fn new_tx(chain_id: i64) -> NewTrusteeEvmTx {
    NewTrusteeEvmTx {
        chain_id,
        vault_address: "0x1111111111111111111111111111111111111111".into(),
        contract_address: "0x2222222222222222222222222222222222222222".into(),
        calldata: "0xdeadbeef".into(),
        value: "0".into(),
        function: "cure".into(),
        args: json!({"loanId": "1"}),
        target_address: None,
        target_function: None,
        target_args: None,
        description: "Cure".into(),
        known: true,
        initiator_email: Some("t@example.com".into()),
        initiator_role: "trustee".into(),
    }
}

#[tokio::test]
async fn pending_lock_reported_hash_and_abandon() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let chain_id = 8_000_000_000
        + i64::from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos(),
        );

    let (first, pending) = record_or_get_pending(&pool, &new_tx(chain_id))
        .await
        .unwrap();
    assert!(!pending);
    assert_eq!(first.status, "not_on_chain");
    assert!(first.reported_hash.is_none());

    let (same, pending) = record_or_get_pending(&pool, &new_tx(chain_id))
        .await
        .unwrap();
    assert!(pending);
    assert_eq!(same.record_id, first.record_id);
    let other_value = NewTrusteeEvmTx {
        value: "1".into(),
        ..new_tx(chain_id)
    };
    let (second, pending) = record_or_get_pending(&pool, &other_value).await.unwrap();
    assert!(!pending);
    assert_ne!(second.record_id, first.record_id);

    let hash = format!("{chain_id:064x}");
    let attached = set_reported_hash(&pool, first.record_id, &hash)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(attached.reported_hash.as_deref(), Some(hash.as_str()));
    assert_eq!(
        find_by_hash(&pool, chain_id, &hash)
            .await
            .unwrap()
            .unwrap()
            .record_id,
        first.record_id
    );
    assert_eq!(
        list(&pool, Some(chain_id), None, Some(&hash), 10)
            .await
            .unwrap()
            .len(),
        1
    );
    let taken = set_reported_hash(&pool, second.record_id, &hash).await;
    assert!(matches!(taken, Err(sqlx::Error::Database(e)) if e.is_unique_violation()));
    assert!(set_reported_hash(&pool, first.record_id, &"a".repeat(64))
        .await
        .unwrap()
        .is_none());

    let gone = abandon(&pool, first.record_id, "t@example.com")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(gone.status, "abandoned");
    assert_eq!(gone.abandoned_by.as_deref(), Some("t@example.com"));
    assert!(gone.abandoned_at.is_some());
    assert!(abandon(&pool, first.record_id, "t@example.com")
        .await
        .unwrap()
        .is_none());

    let (again, pending) = record_or_get_pending(&pool, &new_tx(chain_id))
        .await
        .unwrap();
    assert!(!pending);
    assert_ne!(again.record_id, first.record_id);
}

#[tokio::test]
async fn concurrent_identical_requests_record_one_and_lock_the_rest() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let chain_id = 9_000_000_000
        + i64::from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos(),
        );

    let tasks: Vec<_> = (0..8)
        .map(|_| {
            let pool = pool.clone();
            tokio::spawn(async move { record_or_get_pending(&pool, &new_tx(chain_id)).await })
        })
        .collect();
    let mut results = Vec::new();
    for t in tasks {
        results.push(t.await.unwrap().unwrap());
    }

    assert_eq!(results.iter().filter(|(_, pending)| !pending).count(), 1);
    let id = results[0].0.record_id;
    assert!(results.iter().all(|(row, _)| row.record_id == id));
    let (count,): (i64,) =
        sqlx::query_as("SELECT count(*) FROM trustee_evm_transactions WHERE chain_id = $1")
            .bind(chain_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(count, 1);
}
