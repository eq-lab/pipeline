// spec: GitHub issue #2914; docs/RELIABILITY.md § DB-backed integration tests
use std::collections::HashSet;

use alloy::providers::ProviderBuilder;
use chrono::{DateTime, TimeDelta, Utc};
use mockito::{Matcher, Mock, Server, ServerGuard};
use pipeline_worker::evm_http::evm_rpc_client;
use pipeline_worker::trustee_evm_tx_status::poll_chain;
use serde_json::{json, Value};
use sqlx::PgPool;

const VAULT: &str = "0x00000000000000000000000000000000000000a1";
const TARGET: &str = "0x00000000000000000000000000000000000000c1";

type Row = (String, Option<String>, Option<i64>, Option<DateTime<Utc>>);

async fn record(
    pool: &PgPool,
    chain_id: i64,
    calldata: &str,
    status: &str,
    created_ago_h: i64,
    reported_hash: Option<&str>,
) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO trustee_evm_transactions (chain_id, vault_address, contract_address, calldata, \
         value, function, args, description, known, initiator_role, created_at, status, reported_hash) \
         VALUES ($1, $2, $3, $4, '0', 'f', '{}', 'd', true, 'trustee', $5, $6, $7) RETURNING id",
    )
    .bind(chain_id)
    // The API stores checksummed addresses; the worker must compare them case-insensitively.
    .bind("0x00000000000000000000000000000000000000A1")
    .bind("0x00000000000000000000000000000000000000C1")
    .bind(calldata)
    .bind(Utc::now() - TimeDelta::hours(created_ago_h))
    .bind(status)
    .bind(reported_hash)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn row(pool: &PgPool, id: i64) -> Row {
    sqlx::query_as(
        "SELECT status, landed_hash, block_number, block_time FROM trustee_evm_transactions WHERE id = $1",
    )
    .bind(id)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn indexed(pool: &PgPool, chain_id: i64, hash: &str, log_index: i32, at: i64) {
    sqlx::query(
        "INSERT INTO contract_logs (chain_id, contract_address, event_name, block_number, tx_hash, \
         log_index, block_timestamp) VALUES ($1, $2, 'E', 16, $3, $4, $5)",
    )
    .bind(chain_id)
    .bind("0x00000000000000000000000000000000000000C1")
    .bind(format!("0x{hash}"))
    .bind(log_index)
    .bind(at)
    .execute(pool)
    .await
    .unwrap();
}

/// A JSON-RPC answer to `method` (for `hash` when given) that echoes the request id.
async fn answer(server: &mut ServerGuard, method: &str, hash: Option<&str>, result: Value) -> Mock {
    let mut want = json!({ "method": method });
    if let Some(h) = hash {
        want["params"] = json!([format!("0x{h}")]);
    }
    server
        .mock("POST", "/")
        .match_body(Matcher::PartialJson(want))
        .with_header("content-type", "application/json")
        .with_body_from_request(move |req| {
            let body: Value = serde_json::from_slice(req.body().unwrap()).unwrap();
            json!({ "jsonrpc": "2.0", "id": body["id"], "result": result.clone() })
                .to_string()
                .into()
        })
        .create_async()
        .await
}

/// The vault has sent `sent` transactions: its nonce is 0 before block 0x10 and `sent` from it on.
async fn vault_nonces(server: &mut ServerGuard, sent: u64) {
    answer(server, "eth_blockNumber", None, json!("0x20")).await;
    server
        .mock("POST", "/")
        .match_body(Matcher::PartialJson(
            json!({ "method": "eth_getTransactionCount" }),
        ))
        .with_header("content-type", "application/json")
        .with_body_from_request(move |req| {
            let body: Value = serde_json::from_slice(req.body().unwrap()).unwrap();
            let block = body["params"][1].as_str().unwrap().trim_start_matches("0x");
            let n = if u64::from_str_radix(block, 16).unwrap() >= 0x10 {
                sent
            } else {
                0
            };
            json!({ "jsonrpc": "2.0", "id": body["id"], "result": format!("{n:#x}") })
                .to_string()
                .into()
        })
        .create_async()
        .await;
}

/// The vault's nonce at a block is the number of `sent_at` blocks at or before it.
async fn vault_sent_at(server: &mut ServerGuard, sent_at: Vec<u64>) {
    answer(server, "eth_blockNumber", None, json!("0x20")).await;
    server
        .mock("POST", "/")
        .match_body(Matcher::PartialJson(
            json!({ "method": "eth_getTransactionCount" }),
        ))
        .with_header("content-type", "application/json")
        .with_body_from_request(move |req| {
            let body: Value = serde_json::from_slice(req.body().unwrap()).unwrap();
            let block = body["params"][1].as_str().unwrap().trim_start_matches("0x");
            let block = u64::from_str_radix(block, 16).unwrap();
            let n = sent_at.iter().filter(|&&b| b <= block).count();
            json!({ "jsonrpc": "2.0", "id": body["id"], "result": format!("{n:#x}") })
                .to_string()
                .into()
        })
        .create_async()
        .await;
}

/// Block `number` with full transactions `txs`.
async fn full_block(server: &mut ServerGuard, number: u64, timestamp: i64, txs: &[Value]) -> Mock {
    let mut answer = block(timestamp);
    answer["number"] = json!(format!("{number:#x}"));
    answer["transactions"] = Value::Array(txs.to_vec());
    server
        .mock("POST", "/")
        .match_body(Matcher::PartialJson(
            json!({ "method": "eth_getBlockByNumber", "params": [format!("{number:#x}"), true] }),
        ))
        .with_header("content-type", "application/json")
        .with_body_from_request(move |req| {
            let body: Value = serde_json::from_slice(req.body().unwrap()).unwrap();
            json!({ "jsonrpc": "2.0", "id": body["id"], "result": answer.clone() })
                .to_string()
                .into()
        })
        .create_async()
        .await
}

fn tx_with_nonce(hash: &str, input: &str, nonce: u64) -> Value {
    let mut t = tx(hash, input);
    t["nonce"] = json!(format!("{nonce:#x}"));
    t
}

fn b32(byte: &str) -> String {
    format!("0x{}", byte.repeat(32))
}

fn receipt(hash: &str, ok: bool) -> Value {
    json!({
        "transactionHash": format!("0x{hash}"),
        "transactionIndex": "0x0",
        "blockHash": b32("11"),
        "blockNumber": "0x10",
        "from": VAULT,
        "to": TARGET,
        "cumulativeGasUsed": "0x5208",
        "gasUsed": "0x5208",
        "effectiveGasPrice": "0x1",
        "contractAddress": null,
        "logs": [],
        "logsBloom": format!("0x{}", "00".repeat(256)),
        "status": if ok { "0x1" } else { "0x0" },
        "type": "0x2",
    })
}

fn tx(hash: &str, input: &str) -> Value {
    json!({
        "type": "0x2",
        "chainId": "0xa4b1",
        "nonce": "0x0",
        "gas": "0x5208",
        "maxFeePerGas": "0x1",
        "maxPriorityFeePerGas": "0x0",
        "to": TARGET,
        "value": "0x0",
        "input": input,
        "accessList": [],
        "r": "0x1",
        "s": "0x1",
        "yParity": "0x0",
        "v": "0x0",
        "hash": format!("0x{hash}"),
        "blockHash": b32("11"),
        "blockNumber": "0x10",
        "transactionIndex": "0x0",
        "from": VAULT,
    })
}

fn block(timestamp: i64) -> Value {
    json!({
        "hash": b32("11"),
        "parentHash": b32("22"),
        "sha3Uncles": b32("33"),
        "miner": VAULT,
        "stateRoot": b32("44"),
        "transactionsRoot": b32("55"),
        "receiptsRoot": b32("66"),
        "logsBloom": format!("0x{}", "00".repeat(256)),
        "difficulty": "0x0",
        "number": "0x10",
        "gasLimit": "0x1c9c380",
        "gasUsed": "0x0",
        "timestamp": format!("{timestamp:#x}"),
        "extraData": "0x",
        "mixHash": b32("77"),
        "nonce": "0x0000000000000000",
        "baseFeePerGas": "0x1",
        "uncles": [],
        "transactions": [],
    })
}

/// Block 0x10 as Arbitrum serves it: its internal transaction (type 0x6a, which alloy's Ethereum
/// block type cannot parse) first, then `txs`; with hashes only when the request asks for them.
async fn arbitrum_block(server: &mut ServerGuard, timestamp: i64, txs: &[Value]) {
    let internal = json!({
        "type": "0x6a",
        "chainId": "0xa4b1",
        "nonce": "0x0",
        "gas": "0x0",
        "gasPrice": "0x0",
        "to": "0x00000000000000000000000000000000000a4b05",
        "value": "0x0",
        "input": "0x6bf6a42d",
        "r": "0x0",
        "s": "0x0",
        "v": "0x0",
        "hash": b32("6a"),
        "blockHash": b32("11"),
        "blockNumber": "0x10",
        "transactionIndex": "0x0",
        "from": "0x00000000000000000000000000000000000a4b05",
    });
    let all: Vec<Value> = std::iter::once(internal)
        .chain(txs.iter().cloned())
        .collect();
    let hashes: Vec<Value> = all.iter().map(|t| t["hash"].clone()).collect();
    for (full, list) in [(true, all), (false, hashes)] {
        let mut answer = block(timestamp);
        answer["transactions"] = Value::Array(list);
        server
            .mock("POST", "/")
            .match_body(Matcher::PartialJson(
                json!({ "method": "eth_getBlockByNumber", "params": ["0x10", full] }),
            ))
            .with_header("content-type", "application/json")
            .with_body_from_request(move |req| {
                let body: Value = serde_json::from_slice(req.body().unwrap()).unwrap();
                json!({ "jsonrpc": "2.0", "id": body["id"], "result": answer.clone() })
                    .to_string()
                    .into()
            })
            .create_async()
            .await;
    }
}

#[tokio::test]
async fn poll_chain_links_by_hash_and_by_content_and_marks_unknown_after_the_horizon() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let chain_id = 8_100_000_000
        + i64::from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos()
                % 1_000_000,
        );
    let h = |n: u8| format!("{chain_id:060x}{n:04x}");
    let landed_at = Utc::now().timestamp() - 60;

    // By hash: success and revert.
    let ok = record(&pool, chain_id, "0x01", "not_on_chain", 1, Some(&h(1))).await;
    let rev = record(&pool, chain_id, "0x02", "not_on_chain", 1, Some(&h(2))).await;
    // By content: the reported hash was replaced (speed-up) by h(13) with the same call.
    let replaced = record(&pool, chain_id, "0xaa", "not_on_chain", 1, Some(&h(3))).await;
    // Two landed transactions with the same call: no link.
    let two = record(&pool, chain_id, "0xbb", "not_on_chain", 1, None).await;
    // A different call from the same vault: no link.
    let diff = record(&pool, chain_id, "0xcc", "not_on_chain", 1, None).await;
    // Never landed and past the horizon: unknown.
    let old = record(&pool, chain_id, "0xee", "not_on_chain", 24 * 8, None).await;
    // Final records are left alone.
    let abandoned = record(&pool, chain_id, "0x03", "abandoned", 1, Some(&h(7))).await;

    for (i, t) in [13, 14, 15, 16].into_iter().enumerate() {
        indexed(&pool, chain_id, &h(t), i32::try_from(i).unwrap(), landed_at).await;
    }

    let mut server = Server::new_async().await;
    let receipt_of = "eth_getTransactionReceipt";
    let by_hash = "eth_getTransactionByHash";
    let mut mocks = vec![
        answer(&mut server, receipt_of, Some(&h(1)), receipt(&h(1), true)).await,
        answer(&mut server, receipt_of, Some(&h(2)), receipt(&h(2), false)).await,
        answer(&mut server, receipt_of, Some(&h(3)), Value::Null).await,
        answer(&mut server, by_hash, Some(&h(13)), tx(&h(13), "0xaa")).await,
        answer(&mut server, receipt_of, Some(&h(13)), receipt(&h(13), true)).await,
        answer(&mut server, by_hash, Some(&h(14)), tx(&h(14), "0xbb")).await,
        answer(&mut server, receipt_of, Some(&h(14)), receipt(&h(14), true)).await,
        answer(&mut server, by_hash, Some(&h(15)), tx(&h(15), "0xbb")).await,
        answer(&mut server, receipt_of, Some(&h(15)), receipt(&h(15), true)).await,
        answer(&mut server, by_hash, Some(&h(16)), tx(&h(16), "0xdd")).await,
        answer(&mut server, receipt_of, Some(&h(16)), receipt(&h(16), true))
            .await
            .expect(0),
        answer(&mut server, receipt_of, Some(&h(7)), receipt(&h(7), true))
            .await
            .expect(0),
    ];
    answer(&mut server, "eth_getBlockByNumber", None, block(landed_at)).await;
    vault_nonces(&mut server, 0).await;
    let provider = ProviderBuilder::new().on_client(evm_rpc_client(server.url().parse().unwrap()));
    let mut rejected = HashSet::new();

    let changed = poll_chain(
        &pool,
        chain_id,
        &provider,
        TimeDelta::days(7),
        &mut rejected,
    )
    .await
    .unwrap();
    assert_eq!(changed, 4);

    let at = DateTime::from_timestamp(landed_at, 0);
    assert_eq!(
        row(&pool, ok).await,
        ("executed".into(), Some(h(1)), Some(16), at)
    );
    assert_eq!(
        row(&pool, rev).await,
        ("failed".into(), Some(h(2)), Some(16), at)
    );
    assert_eq!(
        row(&pool, replaced).await,
        ("executed".into(), Some(h(13)), Some(16), at)
    );
    assert_eq!(
        row(&pool, two).await,
        ("not_on_chain".into(), None, None, None)
    );
    assert_eq!(
        row(&pool, diff).await,
        ("not_on_chain".into(), None, None, None)
    );
    assert_eq!(row(&pool, old).await, ("unknown".into(), None, None, None));
    assert_eq!(row(&pool, abandoned).await.0, "abandoned");
    for m in mocks.drain(..) {
        m.assert_async().await;
    }

    // A failing RPC call never makes a record `unknown`, even past the horizon.
    let flaky = record(&pool, chain_id, "0xff", "not_on_chain", 24 * 8, Some(&h(8))).await;
    server
        .mock("POST", "/")
        .match_body(Matcher::PartialJson(json!({
            "method": receipt_of,
            "params": [format!("0x{}", h(8))],
        })))
        .with_status(500)
        .create_async()
        .await;
    assert!(poll_chain(
        &pool,
        chain_id,
        &provider,
        TimeDelta::days(7),
        &mut rejected
    )
    .await
    .is_err());
    assert_eq!(row(&pool, flaky).await.0, "not_on_chain");
}

// spec: GitHub issue #2932 (unknown records are rechecked and settle when their transaction lands late)
#[tokio::test]
async fn poll_chain_settles_unknown_records_that_land_late_and_leaves_the_rest_unknown() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let chain_id = 8_200_000_000
        + i64::from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos()
                % 1_000_000,
        );
    let h = |n: u8| format!("{chain_id:060x}{n:04x}");
    let landed_at = Utc::now().timestamp() - 60;

    // Past the horizon and already `unknown`: the reported hash lands late (a stuck transaction).
    let late_hash = record(&pool, chain_id, "0x01", "unknown", 24 * 8, Some(&h(1))).await;
    // Already `unknown` without a hash: a transaction with the same call lands late.
    let late_content = record(&pool, chain_id, "0xaa", "unknown", 24 * 8, None).await;
    // Already `unknown` and still not landed: stays `unknown` and is not counted as a change.
    let still = record(&pool, chain_id, "0xbb", "unknown", 24 * 8, Some(&h(2))).await;
    // #2946: an old `unknown` record retried with the same call; the landing goes to the retry.
    let superseded = record(&pool, chain_id, "0xdd", "unknown", 24 * 8, None).await;
    let retry = record(&pool, chain_id, "0xdd", "not_on_chain", 1, None).await;
    indexed(&pool, chain_id, &h(13), 0, landed_at).await;
    indexed(&pool, chain_id, &h(14), 1, landed_at).await;

    let mut server = Server::new_async().await;
    let receipt_of = "eth_getTransactionReceipt";
    answer(&mut server, receipt_of, Some(&h(1)), receipt(&h(1), true)).await;
    answer(&mut server, receipt_of, Some(&h(2)), Value::Null).await;
    answer(
        &mut server,
        "eth_getTransactionByHash",
        Some(&h(13)),
        tx(&h(13), "0xaa"),
    )
    .await;
    answer(
        &mut server,
        receipt_of,
        Some(&h(13)),
        receipt(&h(13), false),
    )
    .await;
    answer(
        &mut server,
        "eth_getTransactionByHash",
        Some(&h(14)),
        tx(&h(14), "0xdd"),
    )
    .await;
    answer(&mut server, receipt_of, Some(&h(14)), receipt(&h(14), true)).await;
    answer(&mut server, "eth_getBlockByNumber", None, block(landed_at)).await;
    // The pending `retry` record makes the tick search the vault's nonces (#2944).
    vault_nonces(&mut server, 0).await;
    let provider = ProviderBuilder::new().on_client(evm_rpc_client(server.url().parse().unwrap()));
    let mut rejected = HashSet::new();

    let changed = poll_chain(
        &pool,
        chain_id,
        &provider,
        TimeDelta::days(7),
        &mut rejected,
    )
    .await
    .unwrap();
    assert_eq!(changed, 3);
    assert_eq!(row(&pool, retry).await.1, Some(h(14)));
    assert_eq!(row(&pool, superseded).await.0, "unknown");

    let at = DateTime::from_timestamp(landed_at, 0);
    assert_eq!(
        row(&pool, late_hash).await,
        ("executed".into(), Some(h(1)), Some(16), at)
    );
    assert_eq!(
        row(&pool, late_content).await,
        ("failed".into(), Some(h(13)), Some(16), at)
    );
    assert_eq!(
        row(&pool, still).await,
        ("unknown".into(), None, None, None)
    );

    // The next tick changes nothing: settled records are final, `unknown` is not rewritten.
    let changed = poll_chain(
        &pool,
        chain_id,
        &provider,
        TimeDelta::days(7),
        &mut rejected,
    )
    .await
    .unwrap();
    assert_eq!(changed, 0);
    assert_eq!(row(&pool, late_hash).await.0, "executed");
    assert_eq!(row(&pool, late_content).await.0, "failed");
    assert_eq!(row(&pool, still).await.0, "unknown");
}

// spec: GitHub issue #2945 (RPC rechecks of a record stop at its content window)
#[tokio::test]
async fn poll_chain_skips_unknown_records_past_the_content_window_and_bounds_the_log_scan() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let chain_id = 8_400_000_000
        + i64::from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos()
                % 1_000_000,
        );
    let h = |n: u8| format!("{chain_id:060x}{n:04x}");
    let now = Utc::now().timestamp();
    let landed_at = now - 60;
    let day = 24 * 3600;

    // `unknown` and past the 30-day window: neither its hash nor its content is rechecked.
    let stale_hash = record(&pool, chain_id, "0x01", "unknown", 24 * 31, Some(&h(1))).await;
    let stale_content = record(&pool, chain_id, "0xbb", "unknown", 24 * 31, None).await;
    // `unknown` inside the window: still rechecked by its hash.
    let young = record(&pool, chain_id, "0x02", "unknown", 24 * 8, Some(&h(2))).await;
    // Still `not_on_chain` long after creation (the job was down): its log scan ends at its window.
    let old = record(&pool, chain_id, "0xcc", "not_on_chain", 24 * 40, None).await;
    // Inside `old`'s window, a different call: fetched once and rejected.
    indexed(&pool, chain_id, &h(16), 0, now - 35 * day).await;
    // Inside only `stale_content`'s window, its own call.
    indexed(&pool, chain_id, &h(17), 1, now - 2 * day).await;
    // After `old`'s window, its own call.
    indexed(&pool, chain_id, &h(14), 2, landed_at).await;

    let mut server = Server::new_async().await;
    let receipt_of = "eth_getTransactionReceipt";
    let by_hash = "eth_getTransactionByHash";
    let mocks = vec![
        answer(&mut server, receipt_of, Some(&h(1)), receipt(&h(1), true))
            .await
            .expect(0),
        answer(&mut server, receipt_of, Some(&h(2)), receipt(&h(2), true)).await,
        answer(&mut server, by_hash, Some(&h(16)), tx(&h(16), "0xdd")).await,
        answer(&mut server, by_hash, Some(&h(17)), tx(&h(17), "0xbb"))
            .await
            .expect(0),
        answer(&mut server, by_hash, Some(&h(14)), tx(&h(14), "0xcc"))
            .await
            .expect(0),
    ];
    answer(&mut server, "eth_getBlockByNumber", None, block(landed_at)).await;
    let provider = ProviderBuilder::new().on_client(evm_rpc_client(server.url().parse().unwrap()));

    let changed = poll_chain(
        &pool,
        chain_id,
        &provider,
        TimeDelta::days(7),
        &mut HashSet::new(),
    )
    .await
    .unwrap();
    assert_eq!(changed, 2);
    assert_eq!(row(&pool, young).await.0, "executed");
    assert_eq!(row(&pool, old).await, ("unknown".into(), None, None, None));
    assert_eq!(
        row(&pool, stale_hash).await,
        ("unknown".into(), None, None, None)
    );
    assert_eq!(
        row(&pool, stale_content).await,
        ("unknown".into(), None, None, None)
    );
    for m in mocks {
        m.assert_async().await;
    }
}

// spec: GitHub issue #2931 (content match also takes candidates from the target contract's events)
#[tokio::test]
async fn poll_chain_links_by_content_a_call_whose_events_are_only_on_its_target() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let chain_id = 8_300_000_000
        + i64::from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos()
                % 1_000_000,
        );
    let h = |n: u8| format!("{chain_id:060x}{n:04x}");
    let landed_at = Utc::now().timestamp() - 60;

    // AccessManager.execute(target, data) sent to TARGET (the manager) with an inner call to
    // INNER; the reported hash was replaced and only INNER emitted an indexed event.
    let inner = "0x00000000000000000000000000000000000000D1";
    let executed: i64 = sqlx::query_scalar(
        "INSERT INTO trustee_evm_transactions (chain_id, vault_address, contract_address, calldata, \
         value, function, args, target_address, description, known, initiator_role, created_at, \
         status, reported_hash) \
         VALUES ($1, $2, $3, '0xab', '0', 'execute', '{}', $4, 'd', true, 'trustee', $5, \
         'not_on_chain', $6) RETURNING id",
    )
    .bind(chain_id)
    .bind("0x00000000000000000000000000000000000000A1")
    .bind("0x00000000000000000000000000000000000000C1")
    .bind(inner)
    .bind(Utc::now() - TimeDelta::hours(1))
    .bind(h(4))
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO contract_logs (chain_id, contract_address, event_name, block_number, tx_hash, \
         log_index, block_timestamp) VALUES ($1, $2, 'E', 16, $3, 0, $4)",
    )
    .bind(chain_id)
    .bind(inner)
    .bind(format!("0x{}", h(17)))
    .bind(landed_at)
    .execute(&pool)
    .await
    .unwrap();

    let mut server = Server::new_async().await;
    let receipt_of = "eth_getTransactionReceipt";
    let mocks = vec![
        answer(&mut server, receipt_of, Some(&h(4)), Value::Null).await,
        answer(
            &mut server,
            "eth_getTransactionByHash",
            Some(&h(17)),
            tx(&h(17), "0xab"),
        )
        .await,
        answer(&mut server, receipt_of, Some(&h(17)), receipt(&h(17), true)).await,
    ];
    answer(&mut server, "eth_getBlockByNumber", None, block(landed_at)).await;
    vault_nonces(&mut server, 0).await;
    let provider = ProviderBuilder::new().on_client(evm_rpc_client(server.url().parse().unwrap()));

    let changed = poll_chain(
        &pool,
        chain_id,
        &provider,
        TimeDelta::days(7),
        &mut HashSet::new(),
    )
    .await
    .unwrap();
    assert_eq!(changed, 1);
    assert_eq!(
        row(&pool, executed).await,
        (
            "executed".into(),
            Some(h(17)),
            Some(16),
            DateTime::from_timestamp(landed_at, 0)
        )
    );
    for m in mocks {
        m.assert_async().await;
    }
}

// spec: GitHub issue #2970 (a settled or abandoned later record does not end an old record's window)
#[tokio::test]
async fn poll_chain_links_a_late_landing_to_the_old_record_when_later_identical_records_are_final()
{
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let chain_id = 8_400_000_000
        + i64::from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos()
                % 1_000_000,
        );
    let h = |n: u8| format!("{chain_id:060x}{n:04x}");
    let landed_at = Utc::now().timestamp() - 60;

    // An old `unknown` record whose transaction was replaced (no reported hash), then two later
    // records with the same call that are final: one executed by its own hash, one abandoned.
    let old = record(&pool, chain_id, "0xee", "unknown", 24 * 8, None).await;
    let settled = record(&pool, chain_id, "0xee", "executed", 24 * 2, None).await;
    let abandoned = record(&pool, chain_id, "0xee", "abandoned", 24, None).await;
    // The old record's transaction lands after both later records were created.
    indexed(&pool, chain_id, &h(13), 0, landed_at).await;

    let mut server = Server::new_async().await;
    let receipt_of = "eth_getTransactionReceipt";
    let mocks = vec![
        answer(
            &mut server,
            "eth_getTransactionByHash",
            Some(&h(13)),
            tx(&h(13), "0xee"),
        )
        .await,
        answer(&mut server, receipt_of, Some(&h(13)), receipt(&h(13), true)).await,
    ];
    answer(&mut server, "eth_getBlockByNumber", None, block(landed_at)).await;
    let provider = ProviderBuilder::new().on_client(evm_rpc_client(server.url().parse().unwrap()));

    let changed = poll_chain(
        &pool,
        chain_id,
        &provider,
        TimeDelta::days(7),
        &mut HashSet::new(),
    )
    .await
    .unwrap();
    assert_eq!(changed, 1);
    assert_eq!(
        row(&pool, old).await,
        (
            "executed".into(),
            Some(h(13)),
            Some(16),
            DateTime::from_timestamp(landed_at, 0)
        )
    );
    assert_eq!(row(&pool, settled).await.1, None);
    assert_eq!(row(&pool, abandoned).await.0, "abandoned");
    for m in mocks {
        m.assert_async().await;
    }
}

// spec: GitHub issue #2944 (content match finds a replaced-hash transaction that reverted, by the vault's nonce)
#[tokio::test]
async fn poll_chain_links_by_nonce_a_replaced_transaction_that_reverted_without_events() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let chain_id = 8_400_000_000
        + i64::from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos()
                % 1_000_000,
        );
    let h = |n: u8| format!("{chain_id:060x}{n:04x}");
    let landed_at = Utc::now().timestamp() - 60;
    let replaced = record(&pool, chain_id, "0xab", "not_on_chain", 1, Some(&h(4))).await;

    // The same vault on another chain: its nonce 0 is a different call, rejected there. The
    // worker shares one `rejected` set across chains, so that must not hide nonce 0 here.
    let other_chain = chain_id + 1_000_000;
    let other = record(&pool, other_chain, "0xcd", "not_on_chain", 1, Some(&h(5))).await;
    let mut other_server = Server::new_async().await;
    answer(
        &mut other_server,
        "eth_getTransactionReceipt",
        Some(&h(5)),
        Value::Null,
    )
    .await;
    arbitrum_block(&mut other_server, landed_at, &[tx(&h(19), "0xab")]).await;
    vault_nonces(&mut other_server, 1).await;
    let other_provider =
        ProviderBuilder::new().on_client(evm_rpc_client(other_server.url().parse().unwrap()));
    let mut rejected = HashSet::new();
    let changed = poll_chain(
        &pool,
        other_chain,
        &other_provider,
        TimeDelta::days(7),
        &mut rejected,
    )
    .await
    .unwrap();
    assert_eq!(changed, 0);
    assert_eq!(row(&pool, other).await.0, "not_on_chain");

    let mut server = Server::new_async().await;
    let receipt_of = "eth_getTransactionReceipt";
    let mocks = vec![
        answer(&mut server, receipt_of, Some(&h(4)), Value::Null).await,
        answer(
            &mut server,
            "eth_getTransactionByHash",
            Some(&h(18)),
            tx(&h(18), "0xab"),
        )
        .await,
        answer(
            &mut server,
            receipt_of,
            Some(&h(18)),
            receipt(&h(18), false),
        )
        .await,
    ];
    arbitrum_block(&mut server, landed_at, &[tx(&h(18), "0xab")]).await;
    vault_nonces(&mut server, 1).await;
    let provider = ProviderBuilder::new().on_client(evm_rpc_client(server.url().parse().unwrap()));

    let changed = poll_chain(
        &pool,
        chain_id,
        &provider,
        TimeDelta::days(7),
        &mut rejected,
    )
    .await
    .unwrap();
    assert_eq!(changed, 1);
    assert_eq!(
        row(&pool, replaced).await,
        (
            "failed".into(),
            Some(h(18)),
            Some(16),
            DateTime::from_timestamp(landed_at, 0)
        )
    );
    for m in mocks {
        m.assert_async().await;
    }
}

// spec: GitHub issue #2944 (an RPC without historical state, like arb1.arbitrum.io, fails the
// nonce search; the contract_logs match and the horizon still run)
#[tokio::test]
async fn poll_chain_still_links_by_logs_and_marks_unknown_when_the_rpc_has_no_historical_state() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let chain_id = 8_400_000_000
        + i64::from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos()
                % 1_000_000,
        );
    let h = |n: u8| format!("{chain_id:060x}{n:04x}");
    let landed_at = Utc::now().timestamp() - 60;
    let replaced = record(&pool, chain_id, "0xab", "not_on_chain", 1, Some(&h(4))).await;
    let stale = record(&pool, chain_id, "0xcd", "not_on_chain", 8 * 24, None).await;
    indexed(&pool, chain_id, &h(17), 0, landed_at).await;

    let mut server = Server::new_async().await;
    let receipt_of = "eth_getTransactionReceipt";
    let mocks = vec![
        answer(&mut server, receipt_of, Some(&h(4)), Value::Null).await,
        answer(
            &mut server,
            "eth_getTransactionByHash",
            Some(&h(17)),
            tx(&h(17), "0xab"),
        )
        .await,
        answer(
            &mut server,
            receipt_of,
            Some(&h(17)),
            receipt(&h(17), false),
        )
        .await,
    ];
    answer(&mut server, "eth_getBlockByNumber", None, block(landed_at)).await;
    answer(&mut server, "eth_blockNumber", None, json!("0x20")).await;
    // The vault's nonce is known at the latest block only, as arb1.arbitrum.io answers.
    let history = server
        .mock("POST", "/")
        .match_body(Matcher::PartialJson(
            json!({ "method": "eth_getTransactionCount" }),
        ))
        .with_header("content-type", "application/json")
        .with_body_from_request(|req| {
            let body: Value = serde_json::from_slice(req.body().unwrap()).unwrap();
            let answer = if body["params"][1] == "0x20" {
                json!({ "jsonrpc": "2.0", "id": body["id"], "result": "0x1" })
            } else {
                json!({ "jsonrpc": "2.0", "id": body["id"],
                        "error": { "code": -32000, "message": "missing trie node" } })
            };
            answer.to_string().into()
        })
        .expect_at_least(2)
        .create_async()
        .await;
    let provider = ProviderBuilder::new().on_client(evm_rpc_client(server.url().parse().unwrap()));

    let changed = poll_chain(
        &pool,
        chain_id,
        &provider,
        TimeDelta::days(7),
        &mut HashSet::new(),
    )
    .await
    .unwrap();
    assert_eq!(changed, 2);
    assert_eq!(
        row(&pool, replaced).await,
        (
            "failed".into(),
            Some(h(17)),
            Some(16),
            DateTime::from_timestamp(landed_at, 0)
        )
    );
    assert_eq!(row(&pool, stale).await.0, "unknown");
    history.assert_async().await;
    for m in mocks {
        m.assert_async().await;
    }
}

// spec: GitHub issue #2944 (the nonce search walks back past later calls and stops at the oldest pending record)
#[tokio::test]
async fn poll_chain_finds_an_earlier_vault_nonce_and_does_not_search_checked_nonces_again() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let chain_id = 8_400_000_000
        + i64::from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos()
                % 1_000_000,
        );
    let h = |n: u8| format!("{chain_id:060x}{n:04x}");
    let landed_at = Utc::now().timestamp() - 60;
    let replaced = record(&pool, chain_id, "0xab", "not_on_chain", 1, Some(&h(4))).await;
    // Still waiting for its own transaction: keeps the vault searched on the second tick.
    let waiting = record(&pool, chain_id, "0xff", "not_on_chain", 0, None).await;

    // Nonce 0 was sent before both records, nonce 1 is the reverted replacement, nonce 2 a
    // different call sent after it.
    let mut server = Server::new_async().await;
    let receipt_of = "eth_getTransactionReceipt";
    let once = vec![
        full_block(
            &mut server,
            0x08,
            Utc::now().timestamp() - 2 * 3600,
            &[tx_with_nonce(&h(17), "0xab", 0)],
        )
        .await
        .expect(1),
        full_block(
            &mut server,
            0x18,
            landed_at,
            &[tx_with_nonce(&h(19), "0xdd", 2)],
        )
        .await
        .expect(1),
        answer(
            &mut server,
            "eth_getTransactionByHash",
            Some(&h(18)),
            tx_with_nonce(&h(18), "0xab", 1),
        )
        .await
        .expect(1),
        answer(
            &mut server,
            receipt_of,
            Some(&h(18)),
            receipt(&h(18), false),
        )
        .await
        .expect(1),
    ];
    let reported = answer(&mut server, receipt_of, Some(&h(4)), Value::Null).await;
    arbitrum_block(&mut server, landed_at, &[tx_with_nonce(&h(18), "0xab", 1)]).await;
    vault_sent_at(&mut server, vec![0x08, 0x10, 0x18]).await;
    let provider = ProviderBuilder::new().on_client(evm_rpc_client(server.url().parse().unwrap()));
    let mut rejected = HashSet::new();

    for expected in [1, 0] {
        let changed = poll_chain(
            &pool,
            chain_id,
            &provider,
            TimeDelta::days(7),
            &mut rejected,
        )
        .await
        .unwrap();
        assert_eq!(changed, expected);
        assert_eq!(
            row(&pool, replaced).await,
            (
                "failed".into(),
                Some(h(18)),
                Some(16),
                DateTime::from_timestamp(landed_at, 0)
            )
        );
        assert_eq!(row(&pool, waiting).await.0, "not_on_chain");
    }
    reported.assert_async().await;
    for m in once {
        m.assert_async().await;
    }
}
