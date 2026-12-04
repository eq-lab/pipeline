// spec: docs/product-specs/deposit-routing.md; docs/RELIABILITY.md § DB-backed integration tests
use std::sync::{Arc, Mutex};

use pipeline_worker::relayer::deposit_routing::DepositRouter;
use serde_json::json;
use shared::custody::{CustodyError, CustodyTransfer, Transfer, TransferStatus};
use shared::deposit_routing::{DepositRoutingRepo, RoutingSettings};
use shared::kyc_repo::KycRepo;
use sqlx::PgPool;

#[derive(Default)]
struct FakeCustody {
    sent: Mutex<Vec<Transfer>>,
}

#[async_trait::async_trait]
impl CustodyTransfer for FakeCustody {
    async fn send_transfer(&self, t: &Transfer) -> Result<String, CustodyError> {
        self.sent.lock().unwrap().push(t.clone());
        match t.amount.as_str() {
            "13" => Err(CustodyError::Rejected("policy".into())),
            "17" => Err(CustodyError::Unavailable(anyhow::anyhow!("down"))),
            "19" => Err(CustodyError::Ambiguous {
                idempotence_id: shared::custody::idempotence_id(&t.idempotency_key),
                error: anyhow::anyhow!("timeout"),
            }),
            _ => Ok(format!("tx-{}", t.amount)),
        }
    }

    async fn get_transfer(&self, id: &str) -> Result<TransferStatus, CustodyError> {
        Ok(TransferStatus::Completed {
            tx_hash: format!("hash-{id}"),
        })
    }
}

async fn deposit(pool: &PgPool, chain: i64, rid: i64, amount: &str, kyt: Option<i16>, ago: &str) {
    sqlx::query(
        "INSERT INTO contract_logs (chain_id, contract_address, event_name, block_number, tx_hash, \
         log_index, block_timestamp, params, kyt_status, kyt_screened_at) \
         VALUES ($1, 'dm', 'DepositRequested', $2, 'tx', 0, 0, $3, $4, NOW() + $5::interval)",
    )
    .bind(chain)
    .bind(rid)
    .bind(json!({ "request_id": rid.to_string(), "user": "0xlp", "amount": amount }))
    .bind(kyt)
    .bind(ago)
    .execute(pool)
    .await
    .unwrap();
}

async fn routing(pool: &PgPool, chain: i64, rid: i64) -> Option<(String, String, Option<String>)> {
    sqlx::query_as(
        "SELECT status, destination_address, tx_hash FROM deposit_routings \
         WHERE chain_id = $1 AND request_id = $2",
    )
    .bind(chain)
    .bind(rid)
    .fetch_optional(pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn routes_each_final_verdict_once_and_gates_the_voucher_on_completion() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let p = &pool;
    let c = rand::random::<u32>() as i64 + 1_000_000;
    let (clean, flagged) = (
        "0x00000000000000000000000000000000000000a1",
        "0x00000000000000000000000000000000000000b2",
    );
    let custody = Arc::new(FakeCustody::default());
    let router = || DepositRouter {
        chain_id: c,
        vault_id: "vault".into(),
        settings: RoutingSettings {
            asset: "0x00000000000000000000000000000000000000c3".into(),
            clean_wallet: clean.into(),
            flagged_wallet: flagged.into(),
        },
        custody: custody.clone(),
        repo: DepositRoutingRepo::new(pool.clone()),
    };
    DepositRoutingRepo::new(pool.clone())
        .set_enabled(c, true)
        .await
        .unwrap();

    deposit(p, c, 1, "100", Some(1), "1 second").await;
    deposit(p, c, 2, "200", Some(2), "1 second").await;
    deposit(p, c, 3, "300", None, "1 second").await;
    deposit(p, c, 4, "400", Some(3), "1 second").await;
    deposit(p, c, 5, "500", Some(1), "-1 day").await;
    deposit(p, c, 6, "13", Some(1), "1 second").await;
    deposit(p, c, 7, "17", Some(1), "1 second").await;
    deposit(p, c, 8, "19", Some(1), "1 second").await;

    let kyc = KycRepo::new(pool.clone());
    let voucher_kyt = |rid: &'static str| {
        let kyc = &kyc;
        async move {
            kyc.get_deposit_request(c, rid, "0xlp")
                .await
                .unwrap()
                .unwrap()
                .kyt_status
        }
    };
    assert_eq!(voucher_kyt("1").await, None);
    assert_eq!(voucher_kyt("5").await, Some(1));
    assert_eq!(voucher_kyt("2").await, Some(2));

    let (a, b) = (router(), router());
    tokio::join!(a.run(), b.run());

    assert_eq!(
        routing(p, c, 1).await,
        Some(("completed".into(), clean.into(), Some("hash-tx-100".into())))
    );
    assert_eq!(
        routing(p, c, 2).await,
        Some((
            "completed".into(),
            flagged.into(),
            Some("hash-tx-200".into())
        ))
    );
    for rid in [3, 4, 5] {
        assert_eq!(routing(p, c, rid).await, None, "request {rid}");
    }
    assert_eq!(routing(p, c, 6).await.unwrap().0, "failed");
    assert_eq!(routing(p, c, 7).await.unwrap().0, "new");
    assert_eq!(routing(p, c, 8).await.unwrap().0, "unknown");
    assert_eq!(voucher_kyt("1").await, Some(1));
    assert_eq!(voucher_kyt("6").await, None);

    sqlx::query(
        "UPDATE deposit_routings SET status = 'sending', updated_at = NOW() - INTERVAL '1 hour' \
         WHERE chain_id = $1 AND request_id = 7",
    )
    .bind(c)
    .execute(p)
    .await
    .unwrap();
    router().run().await;
    assert_eq!(routing(p, c, 7).await.unwrap().0, "unknown");

    // Disabling routing drops the cut-over, but a deposit whose routing never completed keeps
    // its voucher withheld: its USDC is not on wallet 1.
    DepositRoutingRepo::new(pool.clone())
        .set_enabled(c, false)
        .await
        .unwrap();
    for rid in ["6", "7", "8"] {
        assert_eq!(voucher_kyt(rid).await, None, "request {rid}");
    }
    assert_eq!(voucher_kyt("1").await, Some(1));
    assert_eq!(voucher_kyt("2").await, Some(2));
    assert_eq!(voucher_kyt("5").await, Some(1));

    let sent = custody.sent.lock().unwrap();
    let mut amounts: Vec<_> = sent.iter().map(|t| t.amount.as_str()).collect();
    amounts.sort_unstable();
    assert_eq!(amounts, ["100", "13", "17", "19", "200"]);
    assert!(sent.iter().all(|t| t.from_vault == "vault"));
}
