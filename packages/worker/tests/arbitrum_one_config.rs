//! #2835: the worker's boot-time config parsers accept Stellar plus Arbitrum One (42161)
//! with the `.env.example` / `docs/references/backend.md` values, and the documented
//! 42161 indexer tuning reaches the settings. The same parsers `main.rs` calls on start
//! (`IndexerSettings::all_from_env`, `PricePollerSettings::all_from_env`).
//!
//! Process-global env: every test in this binary holds `ENV_LOCK`.

use std::sync::Mutex;

use pipeline_worker::indexer::config::IndexerSettings;
use pipeline_worker::price_poller::config::PricePollerSettings;

static ENV_LOCK: Mutex<()> = Mutex::new(());

const ARB: i64 = 42161;
const STELLAR: i64 = 99_000_001;

const DM: &str = "0x7598E27C3cF989d670134F418EDf950C27244721";
const WQ: &str = "0x7C05B00Ab08F84c3A4b72502D2132Bb98b20E89e";
const SPLUSD: &str = "0xAe7a2aABD2F59eA4cc76e8295eBBBA9fF24B208c";
const LOAN_REGISTRY: &str = "0x6FEAEc68cf6deCBfb55Bea076B37FB46fDd8A8bB";
const LOAN_REGISTRY_READER: &str = "0xb755a36418f501ab74371EA819D21C4A05e7E8bD";
const MINTER: &str = "0x29453d621F65C38fB3b6909Db4686B99E1C93DE4";
const DEAL_TOKEN_FACTORY: &str = "0x8F27570122481D9382bf5448f3B2637B4B4F46B0";
const PLUSD: &str = "0x3590589264022279c00532C837ce9ACf0c923dd5";
const SECURITY_REGISTRY: &str = "0x72d3928E9Dc1B84fF28795F8B6334F3187973ab0";
const SECURITY_RECORD_NFT: &str = "0x8de13B79B0E4C4581F54b2cFC73b6aA652A9FbEA";
const SECURITY_REGISTRY_READER: &str = "0xD754949E721d7E18004F8ef07e10787a652d55b9";
const ACCESS_MANAGER: &str = "0x12C1215A74fCF3BF3E20D6A115c91f918d6773A6";
const USDC: &str = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";

fn arbitrum_env() -> Vec<(&'static str, &'static str)> {
    vec![
        ("CHAINS", "99000001,42161"),
        ("DEFAULT_CHAIN_ID", "99000001"),
        ("CHAIN_42161_TYPE", "evm"),
        ("CHAIN_42161_EVM_RPC_URL", "https://arb1.arbitrum.io/rpc"),
        ("CHAIN_42161_EVM_START_BLOCK", "533494738"),
        ("CHAIN_42161_EVM_INDEXER_DEPOSIT_MANAGER_ADDRESS", DM),
        ("CHAIN_42161_EVM_INDEXER_WITHDRAWAL_QUEUE_ADDRESS", WQ),
        ("CHAIN_42161_EVM_INDEXER_STAKED_PLUSD_ADDRESS", SPLUSD),
        (
            "CHAIN_42161_EVM_INDEXER_LOAN_REGISTRY_ADDRESS",
            LOAN_REGISTRY,
        ),
        (
            "CHAIN_42161_EVM_INDEXER_LOAN_REGISTRY_READER_ADDRESS",
            LOAN_REGISTRY_READER,
        ),
        ("CHAIN_42161_EVM_INDEXER_MINTER_ADDRESS", MINTER),
        (
            "CHAIN_42161_EVM_INDEXER_DEAL_TOKEN_FACTORY_ADDRESS",
            DEAL_TOKEN_FACTORY,
        ),
        ("CHAIN_42161_EVM_INDEXER_PLUSD_ADDRESS", PLUSD),
        (
            "CHAIN_42161_EVM_INDEXER_SECURITY_REGISTRY_ADDRESS",
            SECURITY_REGISTRY,
        ),
        (
            "CHAIN_42161_EVM_INDEXER_SECURITY_RECORD_NFT_ADDRESS",
            SECURITY_RECORD_NFT,
        ),
        (
            "CHAIN_42161_EVM_INDEXER_SECURITY_REGISTRY_READER_ADDRESS",
            SECURITY_REGISTRY_READER,
        ),
        (
            "CHAIN_42161_EVM_INDEXER_ACCESS_MANAGER_ADDRESS",
            ACCESS_MANAGER,
        ),
        ("JOB_INDEXER_EVM_42161_ASSET_ADDRESS", USDC),
        ("CHAIN_42161_EVM_INDEXER_POLLING_BLOCK_RANGE", "10000"),
        ("CHAIN_42161_EVM_INDEXER_POLLING_INTERVAL_MS", "1000"),
        ("CHAIN_42161_EVM_INDEXER_LOG_CONFIRMATIONS_DELAY", "20"),
        ("CHAIN_42161_EVM_PRICE_POLLER_STAKED_PLUSD_ADDRESS", SPLUSD),
        ("CHAIN_99000001_TYPE", "stellar"),
        (
            "CHAIN_99000001_STELLAR_RPC_URL",
            "https://soroban-testnet.stellar.org",
        ),
        (
            "CHAIN_99000001_STELLAR_INDEXER_DEPOSIT_MANAGER_ADDRESS",
            "CB62UZDTBJOQWTLTQCHQUJJAYO4BSZC6QHVDHCJWD3XOPWP4M3ALJCOO",
        ),
        (
            "CHAIN_99000001_STELLAR_INDEXER_WITHDRAWAL_QUEUE_ADDRESS",
            "CB5CTBW2GALG7CT2FU3AEIHHWPYMME6WWIZWQ6M3V4VJO5JJ6CMOG2SL",
        ),
        (
            "CHAIN_99000001_STELLAR_INDEXER_STAKED_PLUSD_ADDRESS",
            "CDO4X3HCPR44UGXJ5PE35JBB4SYVDRQETXXOPQZLB7THN6FOTBTRKLW5",
        ),
        (
            "CHAIN_99000001_STELLAR_PRICE_POLLER_STAKED_PLUSD_ADDRESS",
            "CDO4X3HCPR44UGXJ5PE35JBB4SYVDRQETXXOPQZLB7THN6FOTBTRKLW5",
        ),
    ]
}

fn with_env<F: FnOnce()>(f: F) {
    let _guard = ENV_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let set = arbitrum_env();
    for key in [
        "JOB_INDEXER_POLLING_BLOCK_RANGE",
        "JOB_INDEXER_POLLING_INTERVAL_MS",
        "JOB_INDEXER_LOG_CONFIRMATIONS_DELAY",
    ] {
        // SAFETY: serialized via ENV_LOCK; only one test runs at a time.
        unsafe { std::env::remove_var(key) };
    }
    for (k, v) in &set {
        unsafe { std::env::set_var(k, v) };
    }
    f();
    for (k, _) in &set {
        unsafe { std::env::remove_var(k) };
    }
}

#[test]
fn indexer_starts_with_stellar_and_arbitrum_one() {
    with_env(|| {
        let settings = IndexerSettings::all_from_env().expect("indexer settings parse");
        let ids: Vec<i64> = settings.iter().map(IndexerSettings::chain_id).collect();
        assert_eq!(ids, vec![STELLAR, ARB]);

        let Some(IndexerSettings::Evm(arb)) = settings.iter().find(|s| s.chain_id() == ARB) else {
            panic!("42161 must resolve to the EVM indexer");
        };
        assert!(matches!(
            settings.iter().find(|s| s.chain_id() == STELLAR),
            Some(IndexerSettings::Stellar(_))
        ));

        assert_eq!(arb.start_block, 533_494_738);
        assert_eq!(arb.polling_block_range, 10_000);
        assert_eq!(arb.polling_interval_ms, 1_000);
        assert_eq!(arb.log_confirmations_delay, 20);
        assert_eq!(arb.deposit_manager_address, DM);
        assert_eq!(arb.withdrawal_queue_address, WQ);
        assert_eq!(arb.staked_plusd_address, SPLUSD);
        assert_eq!(arb.loan_registry_address, LOAN_REGISTRY);
        assert_eq!(arb.minter_address, MINTER);
        assert_eq!(
            arb.loan_registry_reader_address.to_checksum(None),
            LOAN_REGISTRY_READER
        );
        assert_eq!(
            arb.deal_token_factory_address.as_deref(),
            Some(DEAL_TOKEN_FACTORY)
        );
        assert_eq!(
            arb.plusd_address.map(|a| a.to_checksum(None)).as_deref(),
            Some(PLUSD)
        );
        assert_eq!(
            arb.access_manager_address
                .map(|a| a.to_checksum(None))
                .as_deref(),
            Some(ACCESS_MANAGER)
        );
        let sr = arb.security_registry.expect("security keys set together");
        assert_eq!(sr.registry.to_checksum(None), SECURITY_REGISTRY);
        assert_eq!(sr.record_nft.to_checksum(None), SECURITY_RECORD_NFT);
        assert_eq!(sr.reader.to_checksum(None), SECURITY_REGISTRY_READER);
        let asset = arb.asset_tracking.as_ref().expect("USDC tracking enabled");
        assert_eq!(asset.asset.to_checksum(None), USDC);
    });
}

#[test]
fn missing_loan_registry_reader_key_fails_config_parsing() {
    with_env(|| {
        let key = "CHAIN_42161_EVM_INDEXER_LOAN_REGISTRY_READER_ADDRESS";
        unsafe { std::env::remove_var(key) };
        let err = IndexerSettings::all_from_env().err().expect("must fail");
        assert!(format!("{err:#}").contains(key), "{err:#}");
    });
}

#[test]
fn arbitrum_one_role_addresses_are_distinct() {
    // run_indexer_job refuses a duplicated role address at start; the documented set must pass.
    let roles = [
        DM,
        WQ,
        SPLUSD,
        LOAN_REGISTRY,
        LOAN_REGISTRY_READER,
        MINTER,
        DEAL_TOKEN_FACTORY,
        PLUSD,
        SECURITY_REGISTRY,
        SECURITY_RECORD_NFT,
        SECURITY_REGISTRY_READER,
        ACCESS_MANAGER,
        USDC,
    ];
    let unique: std::collections::HashSet<String> =
        roles.iter().map(|a| a.to_lowercase()).collect();
    assert_eq!(unique.len(), roles.len());
}

#[test]
fn price_poller_starts_with_stellar_and_arbitrum_one() {
    with_env(|| {
        let settings = PricePollerSettings::all_from_env().expect("price poller settings parse");
        let Some(PricePollerSettings::Evm(arb)) = settings.iter().find(|s| s.chain_id() == ARB)
        else {
            panic!("42161 must resolve to the EVM price poller");
        };
        assert_eq!(arb.rpc_url, "https://arb1.arbitrum.io/rpc");
        assert_eq!(arb.start_block, 533_494_738);
        assert_eq!(arb.staked_plusd_address.to_checksum(None), SPLUSD);
        assert!(matches!(
            settings.iter().find(|s| s.chain_id() == STELLAR),
            Some(PricePollerSettings::Stellar(_))
        ));
    });
}
