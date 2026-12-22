// spec: GitHub issue #2843; docs/RELIABILITY.md § DB-backed integration tests
use serde_json::json;
use shared::trustee_tx_repo::{
    abandon, find, insert_or_get, list, set_landed, set_signed_hash_mismatch, taken_hashes,
    NewTrusteeTx,
};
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

    let by_hash = list(&pool, None, Some("not_on_chain"), Some(&hash), 50, 0)
        .await
        .unwrap();
    assert_eq!(by_hash.len(), 1);
    assert!(list(&pool, None, Some("executed"), Some(&hash), 50, 0)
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

    let gone = abandon(&pool, chain_id, &hash, "t@example.com")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(gone.status, "abandoned");
    assert_eq!(gone.abandoned_by.as_deref(), Some("t@example.com"));
    assert!(gone.abandoned_at.is_some());
    assert!(abandon(&pool, chain_id, &hash, "t@example.com")
        .await
        .unwrap()
        .is_none());
    assert!(
        list(&pool, Some(chain_id), Some("not_on_chain"), None, 50, 0)
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn a_resequenced_record_keeps_its_hash_and_one_landed_hash_links_one_record() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let chain_id = 7_100_000_000 + i64::from(rand_u16());
    let record = |n: u8| NewTrusteeTx {
        chain_id,
        hash: format!("{n:02x}").repeat(32),
        unsigned_xdr: "AAAA".into(),
        contract_address: "C".into(),
        function: "schedule".into(),
        args: json!({}),
        target_address: None,
        target_function: None,
        target_args: None,
        description: "draw".into(),
        known: true,
        initiator_email: None,
        initiator_role: "risk_council".into(),
        valid_until: None,
    };
    let a = insert_or_get(&pool, &record(0xa1)).await.unwrap();
    let b = insert_or_get(&pool, &record(0xb2)).await.unwrap();
    let landed = "c3".repeat(32);
    let closed = chrono::Utc::now();

    // Another record's recorded hash is never taken as a landed hash.
    assert!(!set_landed(&pool, a.id, &b.hash, "executed", 9, closed)
        .await
        .unwrap());

    assert!(set_landed(&pool, a.id, &landed, "executed", 9, closed)
        .await
        .unwrap());
    let a = find(&pool, chain_id, &a.hash).await.unwrap().unwrap();
    assert_eq!(a.status, "executed");
    assert_eq!(a.ledger, Some(9));
    assert_eq!(a.landed_hash.as_deref(), Some(landed.as_str()));

    // Linking again (already executed) or linking the same transaction to a second record fails.
    assert!(!set_landed(&pool, a.id, &landed, "executed", 9, closed)
        .await
        .unwrap());
    assert!(set_landed(&pool, b.id, &landed, "executed", 9, closed)
        .await
        .is_err());
    let b = find(&pool, chain_id, &b.hash).await.unwrap().unwrap();
    assert_eq!(b.status, "not_on_chain");
    assert_eq!(b.landed_hash, None);

    let mut taken = taken_hashes(
        &pool,
        chain_id,
        &[landed.clone(), b.hash.clone(), "d4".repeat(32)],
    )
    .await
    .unwrap();
    taken.sort();
    assert_eq!(taken, vec![b.hash.clone(), landed.clone()]);

    let by_landed = list(&pool, None, None, Some(&landed), 50, 0).await.unwrap();
    assert_eq!(by_landed.len(), 1);
    assert_eq!(by_landed[0].id, a.id);
}

fn rand_u16() -> u16 {
    (std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .subsec_nanos()
        % 65_536) as u16
}
