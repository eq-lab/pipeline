// `#[async_trait]` expands each method to a `Pin<Box<dyn Future>>` that already
// carries `#[must_use]`, which clippy 1.99 reads as a doubled one — a warning
// about macro output we do not write. See TD-115.
#![allow(clippy::double_must_use)]

pub mod account_status;
pub mod auth;
pub mod captcha;
pub mod config;
pub mod error;
pub mod fordefi_roles;
pub mod formatting;
pub mod intervals;
mod middleware;
pub mod minter_cash_book;
pub mod otp;
pub mod password;
pub mod password_reset;
pub mod pending_operations;
pub mod policy;
pub mod routes;
pub mod security_state;
pub mod total_balance;
pub mod trustee_evm_tx;
pub mod trustee_tx;

use std::collections::HashMap;
use std::sync::Arc;

use alloy::signers::local::PrivateKeySigner;
use shared::account_repo::AccountRepo;
use shared::collateral_valuation_repo::CollateralValuationRepo;
use shared::contract_logs_repo::ContractLogsRepo;
use shared::eip712::Eip712Domain;
use shared::email::EmailSender;
use shared::kyb_document_repo::KybDocumentRepo;
use shared::kyc_repo::KycRepo;
use shared::loan_asset_price_repo::LoanAssetPriceRepo;
use shared::loan_capital_transfers_repo::LoanCapitalTransfersRepo;
use shared::loan_disbursement_repo::LoanDisbursementRepo;
use shared::loan_fee_schedule_repo::LoanFeeScheduleRepo;
use shared::loan_metadata::LoanMetadataFetcher;
use shared::login_attempt_repo::LoginAttemptRepo;
use shared::lp_bank_deposit_repo::LpBankDepositRepo;
use shared::lp_ledger_repo::LpLedgerRepo;
use shared::lp_repo::LpRepo;
use shared::lp_requested_bank_details_repo::LpRequestedBankDetailsRepo;
use shared::object_store::ObjectStore;
use shared::otp_repo::OtpRepo;
use shared::position_repo::PositionRepo;
use shared::submitted_loan_repo::SubmittedLoanRepo;
use shared::sumsub::client::SumsubClient;
use shared::sumsub::config::SumsubSettings;
use shared::system_configuration_repo::SystemConfigurationRepo;

use crate::auth::JwtKeys;
use crate::captcha::CaptchaVerifier;
use crate::config::{KybLimits, StellarVoucherChainConfig, TransferAddressSets};
use crate::password_reset::PasswordResetConfig;

pub struct AppState {
    pub pool: sqlx::PgPool,
    pub kyc_repo: KycRepo,
    pub position_repo: PositionRepo,
    pub contract_logs_repo: ContractLogsRepo,
    /// The fallback chain ID used when no explicit `chain_id` query param is supplied.
    pub default_chain_id: i64,
    pub chains: Vec<crate::config::ConfiguredChain>,
    pub sumsub_client: Option<SumsubClient>,
    pub sumsub_settings: Option<SumsubSettings>,
    /// EVM voucher signers keyed by chain_id. Only chains with a configured signer appear here.
    pub voucher_signers: HashMap<i64, PrivateKeySigner>,
    /// EIP-712 domains for DepositManager contracts, keyed by chain_id.
    pub dm_domains: HashMap<i64, Eip712Domain>,
    /// EIP-712 domains for WithdrawalQueue contracts, keyed by chain_id.
    pub wq_domains: HashMap<i64, Eip712Domain>,
    /// Stellar voucher signing config keyed by chain_id.
    pub stellar_voucher_signers: HashMap<i64, StellarVoucherChainConfig>,
    /// Custody + ramp address sets keyed by chain_id, for the Capital Allocation
    /// `in_transit` bucket. Absent for chains without both lists configured.
    pub transfer_addresses: HashMap<i64, TransferAddressSets>,
    /// Withdrawal Queue Wallet Strkey keyed by chain_id, for the Capital
    /// Allocation `withdrawal_queue` bucket (Issue #933). Absent for chains
    /// without a configured wallet.
    pub withdrawal_queue_wallets: HashMap<i64, String>,
    /// Tracked asset's on-chain decimal scale keyed by chain_id, shared by the
    /// `in_transit` and `withdrawal_queue` buckets for normalization.
    pub asset_decimals: HashMap<i64, u32>,
    /// LoanRegistry address keyed by chain_id (EIP-55 / Strkey, as the indexer writes it);
    /// scopes the LoanBook readers. Every configured chain has an entry.
    pub loan_registry_addresses: HashMap<i64, String>,
    pub minter_addresses: HashMap<i64, String>,
    pub capital_allocation_from_minter: std::collections::HashSet<i64>,
    pub withdrawal_queue_addresses: HashMap<i64, String>,
    pub pocket_addresses: HashMap<i64, String>,
    pub security_registry_addresses: HashMap<i64, String>,
    pub security_record_nft_addresses: HashMap<i64, String>,
    pub plusd_addresses: HashMap<i64, String>,
    pub security_marks: shared::security_marks::MarkSettings,
    /// Per-chain AML/KYT config, read like the worker's; decides the voucher and feed KYT gates.
    pub screening: shared::screening::ScreeningConfig,
    /// Originator-submitted loan applications awaiting trustee review.
    pub submitted_loan_repo: SubmittedLoanRepo,
    /// Fetches the off-chain document at a submission's `metadata_uri` so `submit_loan`
    /// can validate it parses as `LoanMetadataJson` (the same type the indexer parses).
    /// Trait object so tests can inject a mock without an HTTP server.
    pub loan_metadata_fetcher: Arc<dyn LoanMetadataFetcher>,
    /// Per-loan protocol fee schedule (`loan_fee_schedule`), for the repayment waterfall.
    pub loan_fee_schedule_repo: LoanFeeScheduleRepo,
    /// Collected per-asset USD prices (`loan_asset_prices`), for collateral valuation.
    pub loan_asset_price_repo: LoanAssetPriceRepo,
    /// Per-loan collateral valuation record (anchor + assay/offtake/quantity).
    pub collateral_valuation_repo: CollateralValuationRepo,
    /// Per-loan USDC off-ramp completion flag, backing the `Disbursing` status.
    pub loan_disbursement_repo: LoanDisbursementRepo,
    /// JWT signing/verification keys. `None` when not configured (auth disabled).
    pub jwt_keys: Option<JwtKeys>,
    /// Trustee-entered per-loan capital movement record
    /// (`loan_capital_transfers`), backing `capital-allocation`'s reworked
    /// `deployed` / `in_transit` / `trust_account` buckets (#1027).
    pub loan_capital_transfers_repo: LoanCapitalTransfersRepo,
    /// LP (business entity) registry for the custom KYB service (`lps`).
    pub lp_repo: LpRepo,
    /// Append-only ledger of every movement of an LP's claim (`lp_ledger`),
    /// backing `GET /v1/lp-ledger` and the paired write behind
    /// `POST /v1/lps/{id}/bank-deposits`.
    pub lp_ledger_repo: LpLedgerRepo,
    /// The trustee's record of wires received from an LP (`lp_bank_deposits`),
    /// backing `GET`/`POST /v1/lps/{id}/bank-deposits`.
    pub lp_bank_deposit_repo: LpBankDepositRepo,
    pub system_configuration_repo: SystemConfigurationRepo,
    pub lp_requested_bank_details_repo: LpRequestedBankDetailsRepo,
    /// KYB supporting documents (`kyb_documents`) — untyped files per LP.
    pub kyb_document_repo: KybDocumentRepo,
    /// Private Spaces bucket holding the bytes behind `kyb_documents.file_ref`.
    pub object_store: ObjectStore,
    /// Size and count ceilings on KYB uploads. Carried on the state (not just
    /// applied at the router) because the per-file and per-LP limits are
    /// enforced inside the handler, where the body limit cannot reach.
    pub kyb_limits: KybLimits,
    /// The API's principals (`accounts`) — what both the wallet and the
    /// email/password credential resolve to.
    pub account_repo: AccountRepo,
    /// Outstanding email-verification passcodes and password-reset tokens (`otp_codes`).
    pub otp_repo: OtpRepo,
    /// Bot defense on the unauthenticated auth endpoints. Trait object so
    /// handlers can be exercised without a network round-trip, and so the
    /// provider is a one-impl swap.
    pub captcha: Box<dyn CaptchaVerifier>,
    /// Transactional email. Currently a logging stand-in — real delivery is
    /// tracked as its own blocking issue (see `shared::email`).
    pub email_sender: Arc<dyn EmailSender>,
    /// Failed sign-in counters (`login_attempts`) — `login`'s only bound, since
    /// it carries no captcha.
    pub login_attempt_repo: LoginAttemptRepo,
    pub password_reset: PasswordResetConfig,
    pub fordefi_roles: Option<crate::fordefi_roles::FordefiRoles>,
    /// Network passphrase and known contracts per Stellar chain, for trustee transactions.
    pub stellar_tx: HashMap<i64, crate::trustee_tx::StellarTxChain>,
}
