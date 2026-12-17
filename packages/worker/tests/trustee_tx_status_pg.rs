// spec: GitHub issue #2844; docs/RELIABILITY.md § DB-backed integration tests
use chrono::{DateTime, TimeDelta, Utc};
use mockito::{Matcher, Server, ServerGuard};
use pipeline_worker::indexer::stellar::rpc::StellarRpc;
use pipeline_worker::trustee_tx_status::poll_chain;
use serde_json::{json, Value};
use sqlx::PgPool;

type Row = (
    String,
    Option<i64>,
    Option<DateTime<Utc>>,
    Option<DateTime<Utc>>,
    Option<DateTime<Utc>>,
);

async fn record(
    pool: &PgPool,
    chain_id: i64,
    hash: &str,
    status: &str,
    created_ago_h: i64,
    valid_until_ago_h: Option<i64>,
    covered_ago_h: Option<(i64, i64)>,
) {
    let now = Utc::now();
    let ago = |h: i64| now - TimeDelta::hours(h);
    sqlx::query(
        "INSERT INTO trustee_transactions (chain_id, hash, unsigned_xdr, contract_address, function, \
         args, description, known, initiator_role, created_at, valid_until, status, \
         rpc_covered_from, rpc_covered_to) \
         VALUES ($1, $2, 'AAAA', 'C', 'cure', '{}', 'd', true, 'trustee', $3, $4, $5, $6, $7)",
    )
    .bind(chain_id)
    .bind(hash)
    .bind(ago(created_ago_h))
    .bind(valid_until_ago_h.map(ago))
    .bind(status)
    .bind(covered_ago_h.map(|(f, _)| ago(f)))
    .bind(covered_ago_h.map(|(_, t)| ago(t)))
    .execute(pool)
    .await
    .unwrap();
}

async fn row(pool: &PgPool, chain_id: i64, hash: &str) -> Row {
    sqlx::query_as(
        "SELECT status, ledger, closed_at, rpc_covered_from, rpc_covered_to \
         FROM trustee_transactions WHERE chain_id = $1 AND hash = $2",
    )
    .bind(chain_id)
    .bind(hash)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn rpc_answers(server: &mut ServerGuard, hash: &str, result: Value) -> mockito::Mock {
    server
        .mock("POST", "/")
        .match_body(Matcher::PartialJson(json!({
            "method": "getTransaction",
            "params": { "hash": hash }
        })))
        .with_header("content-type", "application/json")
        .with_body(json!({ "jsonrpc": "2.0", "id": 1, "result": result }).to_string())
        .create_async()
        .await
}

fn not_found(oldest_ago_h: i64) -> Value {
    let now = Utc::now().timestamp();
    json!({
        "status": "NOT_FOUND",
        "oldestLedgerCloseTime": (now - oldest_ago_h * 3600).to_string(),
        "latestLedgerCloseTime": now.to_string(),
    })
}

#[tokio::test]
async fn poll_chain_writes_each_transition_and_leaves_final_records_alone() {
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
                .subsec_nanos()
                % 1_000_000,
        );
    let h = |n: u8| format!("{chain_id:060x}{n:04x}");
    let (ok, bad, indexed, expired, gap, fin, unk) = (h(1), h(2), h(3), h(4), h(5), h(6), h(7));

    record(&pool, chain_id, &ok, "not_on_chain", 1, None, None).await;
    record(&pool, chain_id, &bad, "not_on_chain", 1, None, None).await;
    record(
        &pool,
        chain_id,
        &indexed,
        "not_on_chain",
        30,
        Some(28),
        None,
    )
    .await;
    record(&pool, chain_id, &expired, "not_on_chain", 2, Some(1), None).await;
    record(
        &pool,
        chain_id,
        &gap,
        "not_on_chain",
        48,
        Some(30),
        Some((72, 47)),
    )
    .await;
    record(&pool, chain_id, &fin, "expired", 2, Some(1), None).await;
    record(&pool, chain_id, &unk, "unknown", 99, Some(90), None).await;
    sqlx::query(
        "INSERT INTO contract_logs (chain_id, contract_address, event_name, block_number, tx_hash, \
         log_index, block_timestamp) VALUES ($1, 'C', 'E', $2, $3, 0, 1800000000)",
    )
    .bind(chain_id)
    .bind(555_i64)
    .bind(&indexed)
    .execute(&pool)
    .await
    .unwrap();

    let mut server = Server::new_async().await;
    let closed = Utc::now().timestamp() - 600;
    let m_ok = rpc_answers(
        &mut server,
        &ok,
        json!({ "status": "SUCCESS", "ledger": 901, "createdAt": closed.to_string() }),
    )
    .await;
    let m_bad = rpc_answers(
        &mut server,
        &bad,
        json!({ "status": "FAILED", "ledger": 902, "createdAt": closed.to_string() }),
    )
    .await;
    let m_indexed = rpc_answers(&mut server, &indexed, not_found(24)).await;
    let m_expired = rpc_answers(&mut server, &expired, not_found(24)).await;
    let m_gap = rpc_answers(&mut server, &gap, not_found(24)).await;
    let m_final = rpc_answers(&mut server, &fin, not_found(24))
        .await
        .expect(0);
    let m_unknown = rpc_answers(&mut server, &unk, not_found(24))
        .await
        .expect(0);
    let rpc = StellarRpc::new(&server.url());

    let changed = poll_chain(&pool, chain_id, &rpc, false, TimeDelta::days(7))
        .await
        .unwrap();
    assert_eq!(changed, 5);

    let closed_at = DateTime::from_timestamp(closed, 0);
    let r = row(&pool, chain_id, &ok).await;
    assert_eq!((r.0.as_str(), r.1, r.2), ("executed", Some(901), closed_at));
    let r = row(&pool, chain_id, &bad).await;
    assert_eq!((r.0.as_str(), r.1, r.2), ("failed", Some(902), closed_at));
    let r = row(&pool, chain_id, &indexed).await;
    assert_eq!(
        (r.0.as_str(), r.1, r.2),
        (
            "executed",
            Some(555),
            DateTime::from_timestamp(1_800_000_000, 0)
        )
    );
    let r = row(&pool, chain_id, &expired).await;
    assert_eq!((r.0.as_str(), r.1), ("expired", None));
    assert!(r.3.is_some() && r.4.is_some());
    let r = row(&pool, chain_id, &gap).await;
    assert_eq!(r.0, "unknown");
    assert!(r.3.unwrap() > Utc::now() - TimeDelta::hours(25));
    assert_eq!(row(&pool, chain_id, &fin).await.0, "expired");
    assert_eq!(row(&pool, chain_id, &unk).await.0, "unknown");

    sqlx::query(
        "INSERT INTO contract_logs (chain_id, contract_address, event_name, block_number, tx_hash, \
         log_index, block_timestamp) VALUES ($1, 'C', 'E', $2, $3, 0, 1800000100)",
    )
    .bind(chain_id)
    .bind(777_i64)
    .bind(&unk)
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(
        poll_chain(&pool, chain_id, &rpc, false, TimeDelta::days(7))
            .await
            .unwrap(),
        0
    );
    assert_eq!(row(&pool, chain_id, &unk).await.0, "unknown");
    let changed = poll_chain(&pool, chain_id, &rpc, true, TimeDelta::days(7))
        .await
        .unwrap();
    assert_eq!(changed, 1);
    let r = row(&pool, chain_id, &unk).await;
    assert_eq!((r.0.as_str(), r.1), ("executed", Some(777)));

    for m in [m_ok, m_bad, m_indexed, m_expired, m_gap, m_final, m_unknown] {
        m.assert_async().await;
    }
}
