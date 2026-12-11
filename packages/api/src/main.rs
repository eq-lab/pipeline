use std::collections::HashMap;
use std::sync::Arc;

use axum::Router;
use pipeline_api::auth::JwtKeys;
use pipeline_api::captcha::TurnstileVerifier;
use pipeline_api::config::{ipfs_gateway_url_from_env, ChainsConfig, KybStorageConfig};
use pipeline_api::password_reset::PasswordResetConfig;
use pipeline_api::AppState;
use shared::account_repo::AccountRepo;
use shared::auth_user_repo::AuthUserRepo;
use shared::collateral_valuation_repo::CollateralValuationRepo;
use shared::contract_logs_repo::ContractLogsRepo;
use shared::email::EmailConfig;
use shared::kyb_document_repo::KybDocumentRepo;
use shared::kyc_repo::KycRepo;
use shared::loan_asset_price_repo::LoanAssetPriceRepo;
use shared::loan_capital_transfers_repo::LoanCapitalTransfersRepo;
use shared::loan_disbursement_repo::LoanDisbursementRepo;
use shared::loan_fee_schedule_repo::LoanFeeScheduleRepo;
use shared::loan_metadata::HttpLoanMetadataFetcher;
use shared::login_attempt_repo::LoginAttemptRepo;
use shared::lp_bank_deposit_repo::LpBankDepositRepo;
use shared::lp_ledger_repo::LpLedgerRepo;
use shared::lp_repo::LpRepo;
use shared::lp_requested_bank_details_repo::LpRequestedBankDetailsRepo;
use shared::metadata_fetcher::MetadataFetcher;
use shared::otp_repo::OtpRepo;
use shared::position_repo::PositionRepo;
use shared::submitted_loan_repo::SubmittedLoanRepo;
use shared::sumsub::client::SumsubClient;
use shared::sumsub::config::SumsubSettings;
use shared::system_configuration_repo::SystemConfigurationRepo;
use tower_http::cors::CorsLayer;
use tower_http::trace::{DefaultMakeSpan, DefaultOnResponse, TraceLayer};
use tracing::Level;
use utoipa::OpenApi;
use utoipa_swagger_ui::SwaggerUi;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt::init();

    let postgres_url = std::env::var("POSTGRES_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))
        .map_err(|_| anyhow::anyhow!("POSTGRES_URL is not set"))?;

    let pool = sqlx::PgPool::connect(&postgres_url).await?;

    let sumsub = match SumsubSettings::from_env() {
        Ok(settings) => {
            let client = SumsubClient::new(settings.clone());
            Some((client, settings))
        }
        Err(e) => {
            tracing::warn!("Sumsub not configured, KYC endpoints will be unavailable: {e}");
            None
        }
    };
    let kyc_repo = KycRepo::new(pool.clone());
    let position_repo = PositionRepo::new(pool.clone());
    let contract_logs_repo = ContractLogsRepo::new(pool.clone());
    let auth_user_repo = AuthUserRepo::new(pool.clone());
    let submitted_loan_repo = SubmittedLoanRepo::new(pool.clone());
    let loan_fee_schedule_repo = LoanFeeScheduleRepo::new(pool.clone());
    let loan_asset_price_repo = LoanAssetPriceRepo::new(pool.clone());
    let collateral_valuation_repo = CollateralValuationRepo::new(pool.clone());
    let loan_disbursement_repo = LoanDisbursementRepo::new(pool.clone());
    let loan_capital_transfers_repo = LoanCapitalTransfersRepo::new(pool.clone());
    let lp_repo = LpRepo::new(pool.clone());
    let lp_ledger_repo = LpLedgerRepo::new(pool.clone());
    let lp_bank_deposit_repo = LpBankDepositRepo::new(pool.clone());
    let system_configuration_repo = SystemConfigurationRepo::new(pool.clone());
    let lp_requested_bank_details_repo = LpRequestedBankDetailsRepo::new(pool.clone());
    let kyb_document_repo = KybDocumentRepo::new(pool.clone());

    // Required, not optional: an API that booted without storage would accept
    // signups and LP registrations and only fail at the upload step, long after
    // the misconfiguration shipped.
    let kyb_storage = KybStorageConfig::from_env()?;
    let kyb_limits = kyb_storage.limits;
    let object_store = kyb_storage.object_store();
    // Same required-not-optional pattern as kyb_storage above (docs/product-specs/api-authorization-email.md#email-delivery).
    let email_config = EmailConfig::from_env()?;
    let password_reset =
        PasswordResetConfig::from_env(matches!(email_config, EmailConfig::DevLog))?;
    let email_sender = email_config.sender();
    let account_repo = AccountRepo::new(pool.clone());
    let otp_repo = OtpRepo::new(pool.clone());
    let login_attempt_repo = LoginAttemptRepo::new(pool.clone());
    let captcha = TurnstileVerifier::from_env();

    // Loan-metadata fetcher for `submit_loan`'s `metadata_uri` validation. Single
    // attempt (no retry backoff) — this is a synchronous write path, so a dead URI
    // must fail fast rather than block the request for the default ~36s of retries;
    // the submitter can retry.
    let loan_metadata_fetcher = Arc::new(HttpLoanMetadataFetcher::new(
        MetadataFetcher::new(
            shared::http_client::http_client(),
            ipfs_gateway_url_from_env(),
        )
        .with_backoffs(vec![]),
    ));

    // JWT keys are optional — when unset the auth endpoints are unavailable but
    // the rest of the API still boots (mirrors the Sumsub / per-chain handling).
    let jwt_keys = JwtKeys::from_env()?;

    // Parse multi-chain config (CHAINS, DEFAULT_CHAIN_ID, per-chain signer keys).
    let chains_config = ChainsConfig::from_env()?;
    shared::migrations::run(&pool, Some(chains_config.default_chain_id)).await?;

    let (sumsub_client, sumsub_settings) = match sumsub {
        Some((client, settings)) => (Some(client), Some(settings)),
        None => (None, None),
    };

    // Decompose per-chain EVM voucher config into separate maps for AppState.
    let mut voucher_signers = HashMap::new();
    let mut dm_domains = HashMap::new();
    let mut wq_domains = HashMap::new();
    for (chain_id, vcfg) in chains_config.voucher {
        voucher_signers.insert(chain_id, vcfg.signer);
        dm_domains.insert(chain_id, vcfg.dm_domain);
        wq_domains.insert(chain_id, vcfg.wq_domain);
    }
    // Stellar voucher config maps directly — one entry per configured Stellar chain.
    let stellar_voucher_signers = chains_config.stellar_voucher;
    // Custody/ramp address sets for the capital-allocation in_transit bucket.
    let transfer_addresses = chains_config.transfer_addresses;
    // Withdrawal Queue Wallet addresses + shared asset decimals for the
    // capital-allocation withdrawal_queue bucket.
    let withdrawal_queue_wallets = chains_config.withdrawal_queue_wallets;
    let asset_decimals = chains_config.asset_decimals;
    let loan_registry_addresses = chains_config.loan_registry_addresses;
    let minter_addresses = chains_config.minter_addresses;
    let capital_allocation_from_minter = chains_config.capital_allocation_from_minter;
    let withdrawal_queue_addresses = chains_config.withdrawal_queue_addresses;
    let pocket_addresses = chains_config.pocket_addresses;
    let security_registry_addresses = chains_config.security_registry_addresses;
    let security_record_nft_addresses = chains_config.security_record_nft_addresses;
    let plusd_addresses = chains_config.plusd_addresses;
    let security_marks = shared::security_marks::MarkSettings::from_env()?;
    tracing::info!(
        mapped = security_marks.map.len(),
        max_age = security_marks.policy.max_age,
        move_bps = security_marks.policy.move_bps,
        "security mark suggestions configured"
    );

    let screening = shared::screening::ScreeningConfig::from_env(
        chains_config.chains.iter().map(|c| (c.chain_id, c.kind)),
    )?;
    for c in &chains_config.chains {
        if !screening.gate(c.chain_id, c.kind) {
            tracing::warn!(chain_id = c.chain_id, "AML/KYT screening is off on this Stellar chain: linked settlement addresses of KYB LPs on Stellar are not screened (TD-184)");
        }
    }

    let state = Arc::new(AppState {
        pool: pool.clone(),
        kyc_repo,
        position_repo,
        contract_logs_repo,
        default_chain_id: chains_config.default_chain_id,
        chains: chains_config.chains,
        sumsub_client,
        sumsub_settings,
        voucher_signers,
        dm_domains,
        wq_domains,
        stellar_voucher_signers,
        transfer_addresses,
        withdrawal_queue_wallets,
        asset_decimals,
        loan_registry_addresses,
        minter_addresses,
        capital_allocation_from_minter,
        withdrawal_queue_addresses,
        pocket_addresses,
        security_registry_addresses,
        security_record_nft_addresses,
        plusd_addresses,
        security_marks,
        screening,
        auth_user_repo,
        submitted_loan_repo,
        loan_metadata_fetcher,
        loan_fee_schedule_repo,
        loan_asset_price_repo,
        collateral_valuation_repo,
        loan_disbursement_repo,
        jwt_keys,
        loan_capital_transfers_repo,
        lp_repo,
        lp_ledger_repo,
        lp_bank_deposit_repo,
        system_configuration_repo,
        lp_requested_bank_details_repo,
        kyb_document_repo,
        object_store,
        kyb_limits,
        account_repo,
        otp_repo,
        captcha,
        email_sender,
        login_attempt_repo,
        password_reset,
        fordefi_roles: pipeline_api::fordefi_roles::FordefiRoles::from_env(),
    });

    let mut api_docs = pipeline_api::routes::kyc::ApiDoc::openapi();
    api_docs.merge(pipeline_api::routes::emails::EmailsDoc::openapi());
    api_docs.merge(pipeline_api::routes::vouchers::VouchersDoc::openapi());
    api_docs.merge(pipeline_api::routes::analytics::AnalyticsDoc::openapi());
    api_docs.merge(pipeline_api::routes::pnl::PnlDoc::openapi());
    api_docs.merge(pipeline_api::routes::stats::StatsDoc::openapi());
    api_docs.merge(pipeline_api::routes::portfolio::YieldDoc::openapi());
    api_docs.merge(pipeline_api::routes::loan_book::LoanBookDoc::openapi());
    api_docs.merge(pipeline_api::routes::financial_position::FinancialPositionDoc::openapi());
    api_docs.merge(pipeline_api::routes::capital_allocation::CapitalAllocationDoc::openapi());
    api_docs.merge(pipeline_api::routes::withdrawal_queue::WithdrawalQueueDoc::openapi());
    api_docs.merge(pipeline_api::routes::auth::AuthDoc::openapi());
    api_docs.merge(pipeline_api::routes::dashboard::DashboardDoc::openapi());
    api_docs.merge(pipeline_api::routes::collateral_valuation::CollateralValuationDoc::openapi());
    api_docs.merge(pipeline_api::routes::loan_financials::LoanFinancialsDoc::openapi());
    api_docs.merge(pipeline_api::routes::ccr_history::CcrHistoryDoc::openapi());
    api_docs.merge(pipeline_api::routes::waterfall::WaterfallDoc::openapi());
    api_docs.merge(pipeline_api::routes::loan_transfers::LoanTransfersDoc::openapi());
    api_docs.merge(pipeline_api::routes::ramp::RampDoc::openapi());
    api_docs.merge(pipeline_api::routes::audit_log::AuditLogDoc::openapi());
    api_docs.merge(pipeline_api::routes::lps::LpsDoc::openapi());
    api_docs.merge(pipeline_api::routes::lp_settlement_address::LpSettlementAddressDoc::openapi());
    api_docs.merge(pipeline_api::routes::lp_ledger::LpLedgerDoc::openapi());
    api_docs.merge(pipeline_api::routes::lp_bank_deposits::LpBankDepositsDoc::openapi());
    api_docs.merge(pipeline_api::routes::cash_book::CashBookDoc::openapi());
    api_docs.merge(pipeline_api::routes::loan_security::LoanSecurityDoc::openapi());
    api_docs.merge(pipeline_api::routes::chains::ChainsDoc::openapi());
    api_docs.merge(pipeline_api::routes::attention_counts::AttentionCountsDoc::openapi());
    api_docs.merge(pipeline_api::routes::trustee_actions::TrusteeActionsDoc::openapi());

    let app = Router::new()
        .nest("/v1/emails", pipeline_api::routes::emails::router())
        .nest("/v1", pipeline_api::routes::auth::router())
        .nest("/v1/kyc", pipeline_api::routes::kyc::router())
        .nest("/v1", pipeline_api::routes::vouchers::router())
        .nest("/v1", pipeline_api::routes::analytics::router())
        .nest("/v1", pipeline_api::routes::pnl::router())
        .nest("/v1", pipeline_api::routes::stats::router())
        .nest("/v1", pipeline_api::routes::portfolio::router())
        .nest("/v1", pipeline_api::routes::loan_book::router())
        .nest("/v1", pipeline_api::routes::financial_position::router())
        .nest("/v1", pipeline_api::routes::capital_allocation::router())
        .nest("/v1", pipeline_api::routes::withdrawal_queue::router())
        .nest("/v1", pipeline_api::routes::dashboard::router())
        .nest("/v1", pipeline_api::routes::collateral_valuation::router())
        .nest("/v1", pipeline_api::routes::loan_financials::router())
        .nest("/v1", pipeline_api::routes::ccr_history::router())
        .nest("/v1", pipeline_api::routes::waterfall::router())
        .nest("/v1", pipeline_api::routes::loan_transfers::router())
        .nest("/v1", pipeline_api::routes::ramp::router())
        .nest("/v1", pipeline_api::routes::audit_log::router())
        .nest("/v1", pipeline_api::routes::lps::router(kyb_limits))
        .nest("/v1", pipeline_api::routes::lp_settlement_address::router())
        .nest("/v1", pipeline_api::routes::lp_ledger::router())
        .nest("/v1", pipeline_api::routes::lp_bank_deposits::router())
        .nest("/v1", pipeline_api::routes::cash_book::router())
        .nest("/v1", pipeline_api::routes::loan_security::router())
        .nest("/v1", pipeline_api::routes::chains::router())
        .nest("/v1", pipeline_api::routes::attention_counts::router())
        .nest("/v1", pipeline_api::routes::trustee_actions::router())
        .merge(SwaggerUi::new("/swagger").url("/api-docs/openapi.json", api_docs))
        .layer(CorsLayer::very_permissive())
        .layer(
            TraceLayer::new_for_http()
                .make_span_with(DefaultMakeSpan::new().level(Level::INFO))
                .on_response(DefaultOnResponse::new().level(Level::INFO)),
        )
        .with_state(state);

    let port = std::env::var("API_PORT").unwrap_or_else(|_| "8080".to_owned());
    let addr = format!("0.0.0.0:{port}");
    tracing::info!("API listening on {addr}");

    let listener = tokio::net::TcpListener::bind(&addr).await?;
    axum::serve(listener, app).await?;

    Ok(())
}
