// spec: GitHub issue #2843; docs/RELIABILITY.md § DB-backed integration tests
use serde_json::json;
use shared::trustee_tx_repo::{find, insert_or_get, list, set_signed_hash_mismatch, NewTrusteeTx};
use sqlx::PgPool;

#[tokio::test]
async fn recording_twice_keeps_one_row_and_hash_filter_finds_it() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let chain_id = 7_000_000_000 + i64::from(rand_u16());
    let hash = format!("{chain_id:064x}");
    let tx = NewTrusteeTx {
        chain_id,
        hash: hash.clone(),
        unsigned_xdr: "AAAA".into(),
        contract_address: "C".into(),
        function: "cure".into(),
        args: json!({"loan_id": 1}),
        target_address: None,
        target_function: None,
        target_args: None,
        description: "first".into(),
        known: true,
        initiator_email: Some("t@example.com".into()),
        initiator_role: "trustee".into(),
        valid_until: None,
    };
    let first = insert_or_get(&pool, &tx).await.unwrap();
    let again = insert_or_get(
        &pool,
        &NewTrusteeTx {
            description: "second".into(),
            ..tx
        },
    )
    .await
    .unwrap();
    assert_eq!(first.id, again.id);
    assert_eq!(again.description, "first");
    assert_eq!(again.status, "not_on_chain");

    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM trustee_transactions WHERE chain_id = $1")
            .bind(chain_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(count, 1);

    let by_hash = list(&pool, Some("not_on_chain"), Some(&hash), 50, 0)
        .await
        .unwrap();
    assert_eq!(by_hash.len(), 1);
    assert!(list(&pool, Some("executed"), Some(&hash), 50, 0)
        .await
        .unwrap()
        .is_empty());

    let signed = "f".repeat(64);
    let marked = set_signed_hash_mismatch(&pool, chain_id, &hash, &signed)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        marked.signed_hash_mismatch.as_deref(),
        Some(signed.as_str())
    );
    assert!(find(&pool, chain_id, &"0".repeat(64))
        .await
        .unwrap()
        .is_none());
}

fn rand_u16() -> u16 {
    (std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .subsec_nanos()
        % 65_536) as u16
}
