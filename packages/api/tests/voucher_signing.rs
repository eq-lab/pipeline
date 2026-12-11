//! Tests for `pipeline_api::routes::vouchers` pure dispatch helpers.
//!
//! Pure helpers — no DB access, no env-var mutation. The `AppState` is
//! constructed in-memory with a lazy (never-connected) sqlx pool, just so the
//! struct can be built; the helpers themselves only read the per-chain HashMaps.

use std::collections::HashMap;

use alloy::signers::local::PrivateKeySigner;

use pipeline_api::config::ConfiguredChain;
use pipeline_api::routes::vouchers::{
    normalise_wallet, resolve_evm_voucher_signing, resolve_stellar_voucher_signing, VoucherError,
};
use pipeline_api::AppState;
use shared::chains::ChainKind;
use shared::contract_logs_repo::ContractLogsRepo;
use shared::eip712::Eip712Domain;
use shared::kyc_repo::KycRepo;
use shared::position_repo::PositionRepo;

fn make_test_state(chain_id: i64, with_evm_signer: bool) -> AppState {
    // `connect_lazy` does not open a connection; the pool is never actually
    // used because the helpers being tested are pure.
    let pool = sqlx::PgPool::connect_lazy("postgres://localhost/test").unwrap();

    let mut voucher_signers = HashMap::new();
    let mut dm_domains = HashMap::new();
    let mut wq_domains = HashMap::new();

    if with_evm_signer {
        // Well-known Hardhat test private key.
        let signer: PrivateKeySigner =
            "0x4c0883a69102937d6231471b5dbb6e538eba2907d4019aaccc2e0c4694a507a5"
                .parse()
                .unwrap();
        let addr = signer.address();
        let dm = Eip712Domain {
            name: "PipelineDepositManager".to_owned(),
            version: "v1".to_owned(),
            chain_id: chain_id as u64,
            verifying_contract: addr,
        };
        let wq = Eip712Domain {
            name: "PipelineWithdrawalQueue".to_owned(),
            version: "v1".to_owned(),
            chain_id: chain_id as u64,
            verifying_contract: addr,
        };
        voucher_signers.insert(chain_id, signer);
        dm_domains.insert(chain_id, dm);
        wq_domains.insert(chain_id, wq);
    }

    AppState {
        pool: pool.clone(),
        kyc_repo: KycRepo::new(pool.clone()),
        position_repo: PositionRepo::new(pool.clone()),
        contract_logs_repo: ContractLogsRepo::new(pool.clone()),
        default_chain_id: chain_id,
        chains: vec![ConfiguredChain {
            chain_id,
            kind: ChainKind::Evm,
        }],
        sumsub_client: None,
        sumsub_settings: None,
        voucher_signers,
        dm_domains,
        wq_domains,
        stellar_voucher_signers: HashMap::new(),
        transfer_addresses: HashMap::new(),
        withdrawal_queue_wallets: HashMap::new(),
        asset_decimals: HashMap::new(),
        loan_registry_addresses: HashMap::new(),
        minter_addresses: HashMap::new(),
        capital_allocation_from_minter: std::collections::HashSet::new(),
        withdrawal_queue_addresses: HashMap::new(),
        pocket_addresses: HashMap::new(),
        security_registry_addresses: HashMap::new(),
        security_record_nft_addresses: HashMap::new(),
        plusd_addresses: HashMap::new(),
        security_marks: shared::security_marks::MarkSettings::default(),
        screening: shared::screening::ScreeningConfig::default(),
        auth_user_repo: shared::auth_user_repo::AuthUserRepo::new(pool.clone()),
        submitted_loan_repo: shared::submitted_loan_repo::SubmittedLoanRepo::new(pool.clone()),
        loan_metadata_fetcher: std::sync::Arc::new(
            shared::loan_metadata::HttpLoanMetadataFetcher::new(
                shared::metadata_fetcher::MetadataFetcher::new(
                    reqwest::Client::new(),
                    "https://ipfs.io/ipfs/".to_owned(),
                ),
            ),
        ),
        loan_fee_schedule_repo: shared::loan_fee_schedule_repo::LoanFeeScheduleRepo::new(
            pool.clone(),
        ),
        loan_asset_price_repo: shared::loan_asset_price_repo::LoanAssetPriceRepo::new(pool.clone()),
        collateral_valuation_repo: shared::collateral_valuation_repo::CollateralValuationRepo::new(
            pool.clone(),
        ),
        loan_disbursement_repo: shared::loan_disbursement_repo::LoanDisbursementRepo::new(
            pool.clone(),
        ),
        jwt_keys: None,
        loan_capital_transfers_repo:
            shared::loan_capital_transfers_repo::LoanCapitalTransfersRepo::new(pool.clone()),
        lp_repo: shared::lp_repo::LpRepo::new(pool.clone()),
        lp_ledger_repo: shared::lp_ledger_repo::LpLedgerRepo::new(pool.clone()),
        lp_bank_deposit_repo: shared::lp_bank_deposit_repo::LpBankDepositRepo::new(pool.clone()),
        system_configuration_repo: shared::system_configuration_repo::SystemConfigurationRepo::new(
            pool.clone(),
        ),
        lp_requested_bank_details_repo:
            shared::lp_requested_bank_details_repo::LpRequestedBankDetailsRepo::new(pool.clone()),
        kyb_document_repo: shared::kyb_document_repo::KybDocumentRepo::new(pool.clone()),
        // Constructing an `ObjectStore` performs no I/O, so placeholder
        // credentials are enough to build the struct; the helpers under test
        // never touch it.
        object_store: shared::object_store::ObjectStore::new(
            "test-key",
            "test-secret",
            "https://test.digitaloceanspaces.com",
            "test",
            "test-bucket",
        ),
        kyb_limits: pipeline_api::config::KybLimits {
            max_document_bytes: pipeline_api::config::DEFAULT_KYB_MAX_DOCUMENT_BYTES,
            max_files_per_request: pipeline_api::config::DEFAULT_KYB_MAX_FILES_PER_REQUEST,
            max_documents_per_lp: pipeline_api::config::DEFAULT_KYB_MAX_DOCUMENTS_PER_LP,
        },
        account_repo: shared::account_repo::AccountRepo::new(pool.clone()),
        otp_repo: shared::otp_repo::OtpRepo::new(pool.clone()),
        captcha: Box::new(pipeline_api::captcha::DisabledCaptcha),
        email_sender: std::sync::Arc::new(shared::email::LoggingEmailSender),
        login_attempt_repo: shared::login_attempt_repo::LoginAttemptRepo::new(pool),
        fordefi_roles: None,
        password_reset: pipeline_api::password_reset::PasswordResetConfig {
            app_base_url: pipeline_api::password_reset::DEV_APP_BASE_URL.to_owned(),
            ttl_minutes: pipeline_api::password_reset::DEFAULT_PASSWORD_RESET_TTL_MINUTES,
        },
    }
}

// ── EVM dispatch ──────────────────────────────────────────────────────────────

#[tokio::test(flavor = "current_thread")]
async fn resolve_evm_voucher_signing_chain_present() {
    let state = make_test_state(1, true);
    let result = resolve_evm_voucher_signing(&state, 1, true);
    assert!(result.is_ok(), "chain 1 has a signer, should succeed");
}

#[tokio::test(flavor = "current_thread")]
async fn resolve_evm_voucher_signing_chain_missing() {
    let state = make_test_state(1, false);
    let result = resolve_evm_voucher_signing(&state, 1, true);
    assert!(result.is_err());
    let VoucherError::ChainNotConfigured(cid) = result.unwrap_err();
    assert_eq!(cid, 1);
}

#[tokio::test(flavor = "current_thread")]
async fn resolve_evm_voucher_signing_wrong_chain() {
    // State has chain 1 configured; asking for chain 99 → error.
    let state = make_test_state(1, true);
    let result = resolve_evm_voucher_signing(&state, 99, true);
    assert!(result.is_err());
    let VoucherError::ChainNotConfigured(cid) = result.unwrap_err();
    assert_eq!(cid, 99);
}

#[tokio::test(flavor = "current_thread")]
async fn resolve_evm_voucher_signing_wq_domain() {
    let state = make_test_state(42, true);
    let result = resolve_evm_voucher_signing(&state, 42, false);
    assert!(result.is_ok(), "chain 42 should have wq domain");
    let (_, domain) = result.expect("wq domain for chain 42");
    assert_eq!(domain.name, "PipelineWithdrawalQueue");
}

// ── Stellar dispatch ──────────────────────────────────────────────────────────

#[tokio::test(flavor = "current_thread")]
async fn resolve_stellar_voucher_signing_no_config_returns_err() {
    // stellar_voucher_signers is empty — any chain_id returns ChainNotConfigured.
    let state = make_test_state(99_000_001, false);
    let result = resolve_stellar_voucher_signing(&state, 99_000_001);
    assert!(result.is_err());
    let VoucherError::ChainNotConfigured(cid) = result.unwrap_err();
    assert_eq!(cid, 99_000_001);
}

// ── Wallet normalisation ──────────────────────────────────────────────────────

#[test]
fn evm_wallet_lowercased() {
    let result = normalise_wallet(ChainKind::Evm, "0xAbCdEf1234567890AbCdEf1234567890AbCdEf12");
    assert_eq!(
        result.unwrap(),
        "0xabcdef1234567890abcdef1234567890abcdef12"
    );
}

#[test]
fn stellar_wallet_passthrough_valid() {
    let valid = "GDH66JAF6T5MD45GUGR7T7ITDRDX3Z5OMISPQZKK6LHJ3CW3VPC53KIU";
    let result = normalise_wallet(ChainKind::Stellar, valid);
    assert_eq!(result.unwrap(), valid);
}

#[test]
fn stellar_wallet_lowercase_rejected() {
    let result = normalise_wallet(
        ChainKind::Stellar,
        "gc5suaxmrok67lie3ddmjg3ahhevsfdaz55a4ws655xyskin46rg7acm",
    );
    assert!(result.is_err());
}

#[test]
fn u128_overflow_is_detected() {
    // 2^128 overflows u128
    let big = "340282366920938463463374607431768211456"; // 2^128
    let result: Result<u128, _> = big.parse();
    assert!(result.is_err(), "2^128 must not parse as u128");
}
