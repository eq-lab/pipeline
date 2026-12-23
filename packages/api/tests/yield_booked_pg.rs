// spec: docs/product-specs/yield-apy-semantics.md § Dashboard cumulative yield; docs/RELIABILITY.md § DB-backed integration tests

use pipeline_api::routes::dashboard::{chain_yield_deltas, compute_summary};
use serde_json::{json, Value};
use shared::chains::ChainKind;
use shared::contract_logs_repo::ContractLogsRepo;
use sqlx::PgPool;
use uuid::Uuid;

const REGISTRY: &str = "0xRegistry";
const NOW: i64 = 1_000;

fn chain() -> i64 {
    (Uuid::new_v4().as_u128() % 1_000_000_000_000) as i64 + 1_000_000
}

async fn log(pool: &PgPool, chain: i64, contract: &str, event: &str, at: i64, params: Value) {
    sqlx::query(
        "INSERT INTO contract_logs (chain_id, contract_address, event_name, block_number, tx_hash, \
         log_index, block_timestamp, params) VALUES ($1, $2, $3, $4, $5, 0, $4, $6)",
    )
    .bind(chain)
    .bind(contract)
    .bind(event)
    .bind(at)
    .bind(format!("0xtx{at}"))
    .bind(params)
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
async fn evm_cumulative_yield_sums_yield_booked_and_not_cash_repaid() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let (evm, other) = (chain(), chain());
    let booked = |amount: &str| json!({ "epoch": "1", "amount": amount });
    let repaid = json!({ "loan_id": "2", "repayment_id": "0", "cash": "100000000", "interest_minted": "9000000", "fees": "0" });
    let recorded = json!({ "loan_id": "2", "event": { "repayment_id": "0", "mgmt_fee": "0", "perf_fee": "0", "oet_alloc": "0" } });

    log(
        &pool,
        evm,
        "0xOldMinter",
        "YieldMinted",
        10,
        json!({ "s_plusd_amount": "1000000", "treasury_amount": "500000" }),
    )
    .await;
    log(&pool, evm, "0xMinter", "YieldBooked", 20, booked("36")).await;
    log(&pool, evm, "0xMinter", "YieldBooked", 30, booked("2000000")).await;
    log(&pool, evm, "0xMinter", "CashRepaid", 40, repaid).await;
    log(&pool, evm, REGISTRY, "PaymentRecorded", 40, recorded).await;
    log(
        &pool,
        evm,
        "0xMinter",
        "YieldBooked",
        NOW + 1,
        booked("5000000"),
    )
    .await;
    log(
        &pool,
        other,
        "0xMinter",
        "YieldBooked",
        20,
        booked("7000000"),
    )
    .await;

    let repo = ContractLogsRepo::new(pool.clone());
    let mints = repo.list_yield_mints(&pool, evm, NOW).await.unwrap();
    let repayments = repo
        .list_repayment_mints(&pool, evm, None, NOW, REGISTRY)
        .await
        .unwrap();
    assert_eq!(repayments.len(), 1);

    let deltas = chain_yield_deltas(ChainKind::Evm, &mints, &repayments);
    let total = |to| compute_summary(&[], &[], &[], &deltas, to).cumulative_yield_total;
    assert_eq!(total(10), "1.000000");
    assert_eq!(total(20), "1.000036");
    assert_eq!(total(NOW), "3.000036");
}
