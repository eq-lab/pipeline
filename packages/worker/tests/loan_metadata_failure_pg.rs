// spec: GitHub issue #2894; docs/RELIABILITY.md § DB-backed integration tests
//
// A LoanDrawn whose IPFS metadata cannot be fetched must still be recorded (the
// cursor moves on), must still link the originator's submission by the on-chain
// metadataURI, and the next lifecycle event must retry the fetch.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use alloy::primitives::{I256, U256};
use async_trait::async_trait;
use bigdecimal::BigDecimal;
use serde_json::json;
use sqlx::PgPool;

use pipeline_worker::indexer::{
    loan_mapper::{LoanEvent, LoanEventMapper},
    loan_metadata::{
        BlockHint, ImmutableDataResolver, ImmutableLoanDataView, LoanMetadataFetcher,
        LoanMetadataJson, MutableDataResolver, MutableLoanDataView, RepaymentDataView,
    },
    stellar::loan_registry_reader::StellarAddress,
};
use shared::{
    contract_logs_repo::ContractLogsRepo, db::EventRepo, loan_snapshot::LoanSnapshot,
    log_mapper::LogMapper,
};

struct Immutable;

#[async_trait]
impl ImmutableDataResolver<StellarAddress, u32> for Immutable {
    async fn immutable_loan_data(
        &self,
        _contract: &StellarAddress,
        _loan_id: u32,
    ) -> anyhow::Result<ImmutableLoanDataView> {
        Ok(ImmutableLoanDataView {
            borrower_ref: None,
            original_facility_size: U256::from(500_000_u64),
            original_senior_tranche: U256::from(400_000_u64),
            original_equity_tranche: U256::from(100_000_u64),
            original_offtaker_price: U256::from(500_000_u64),
            senior_interest_rate_ppm: 80_000,
            origination_date: 1_700_000_000,
            original_maturity_date: 1_800_000_000,
        })
    }
}

struct Mutable {
    uri: String,
}

#[async_trait]
impl MutableDataResolver<StellarAddress, u32> for Mutable {
    async fn mutable_loan_data(
        &self,
        _contract: &StellarAddress,
        _loan_id: u32,
        _block: BlockHint,
    ) -> anyhow::Result<MutableLoanDataView> {
        Ok(MutableLoanDataView {
            next_economics_epochs_id: U256::from(1_u64),
            next_repayment_id: U256::from(0_u64),
            status: 1,
            current_maturity_timestamp: 1_800_000_000,
            current_rate_ppm: 80_000,
            closure_reason: 0,
            carved_out: false,
            disbursed: U256::from(400_000_u64),
            repaid: U256::from(0_u64),
            written_down: U256::from(0_u64),
            interest_adjustment: I256::ZERO,
            metadata_uri: self.uri.clone(),
        })
    }

    async fn cumulative_repayment_data(
        &self,
        _contract: &StellarAddress,
        _loan_id: u32,
        _block: BlockHint,
    ) -> anyhow::Result<Option<RepaymentDataView>> {
        Ok(Some(RepaymentDataView::default()))
    }
}

/// Fails while `down` is set, then serves the document.
struct Gateway {
    down: AtomicBool,
}

#[async_trait]
impl LoanMetadataFetcher for Gateway {
    async fn fetch_metadata(&self, _uri: &str) -> anyhow::Result<LoanMetadataJson> {
        if self.down.load(Ordering::SeqCst) {
            anyhow::bail!("gateway timeout");
        }
        Ok(LoanMetadataJson {
            originator: "Acme".to_owned(),
            borrower_id: "BRW-1".to_owned(),
            commodity: "Cotton".to_owned(),
            corridor: "US-NG".to_owned(),
            governing_law: "EN".to_owned(),
            ..LoanMetadataJson::default()
        })
    }
}

struct Stand {
    pool: PgPool,
    chain_id: i64,
    contract: String,
    uri: String,
    gateway: Arc<Gateway>,
}

impl Stand {
    async fn index(&self, event_name: &str, block_number: u64) {
        let event = LoanEvent {
            contract_address: StellarAddress(self.contract.clone()),
            event_name: event_name.to_owned(),
            block_number,
            tx_hash: format!("{block_number:064x}"),
            log_index: 0,
            block_timestamp: 1_700_000_000 + block_number,
            params: json!({ "loan_id": "1" }),
        };
        let mapper = LoanEventMapper::<StellarAddress, u32>::new(
            event,
            self.chain_id,
            Arc::new(EventRepo::new(self.pool.clone())),
            Arc::new(ContractLogsRepo::new(self.pool.clone())),
            self.gateway.clone(),
            Arc::new(Immutable),
            Arc::new(Mutable {
                uri: self.uri.clone(),
            }),
        );
        let mut conn = self.pool.acquire().await.unwrap();
        mapper.insert(&mut conn).await.unwrap();
    }

    async fn snapshot(&self) -> LoanSnapshot {
        let mut conn = self.pool.acquire().await.unwrap();
        ContractLogsRepo::new(self.pool.clone())
            .get_latest_loan_snapshot(
                &mut conn,
                self.chain_id,
                &self.contract,
                &BigDecimal::from(1),
            )
            .await
            .unwrap()
            .unwrap()
    }
}

#[tokio::test]
async fn loan_drawn_with_unreachable_metadata_is_recorded_linked_and_retried() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .subsec_nanos();
    let chain_id = 8_100_000_000 + i64::from(nanos % 1_000_000);
    let stand = Stand {
        pool: pool.clone(),
        chain_id,
        contract: format!("C{chain_id:0>55}"),
        uri: format!("ipfs://Qm{chain_id}"),
        gateway: Arc::new(Gateway {
            down: AtomicBool::new(true),
        }),
    };

    let submission: i64 = sqlx::query_scalar(
        "WITH a AS (INSERT INTO accounts (id) VALUES (gen_random_uuid()) RETURNING id) \
         INSERT INTO submitted_loans (loan_data, originator_account_id, target_chain_id) \
         SELECT $1, a.id, $2 FROM a RETURNING id",
    )
    .bind(json!({ "metadata_uri": stand.uri }))
    .bind(chain_id)
    .fetch_one(&pool)
    .await
    .unwrap();

    // Gateway down: the draw is recorded without IPFS fields and the submission linked.
    stand.index("LoanDrawn", 10).await;
    let drawn = stand.snapshot().await;
    assert_eq!(drawn.status, "Performing");
    assert_eq!(drawn.originator, "");
    assert_eq!(drawn.metadata_uri_onchain, "");
    let link: (Option<i64>, Option<BigDecimal>) =
        sqlx::query_as("SELECT chain_id, loan_id FROM submitted_loans WHERE id = $1")
            .bind(submission)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(link, (Some(chain_id), Some(BigDecimal::from(1))));

    // Still down on the next lifecycle event: recorded, retry stays armed.
    stand.index("LoanStatusUpdated", 11).await;
    let still_down = stand.snapshot().await;
    assert_eq!(still_down.originator, "");
    assert_eq!(still_down.metadata_uri_onchain, "");

    // Gateway back: the next lifecycle event fills the IPFS fields.
    stand.gateway.down.store(false, Ordering::SeqCst);
    stand.index("LoanStatusUpdated", 12).await;
    let healed = stand.snapshot().await;
    assert_eq!(healed.originator, "Acme");
    assert_eq!(healed.metadata_uri_onchain, stand.uri);
}
