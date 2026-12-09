// spec: docs/product-specs/api-authorization-fordefi-roles.md; docs/RELIABILITY.md § DB-backed integration tests
use std::collections::HashMap;
use std::sync::Arc;

use axum::body::{to_bytes, Body};
use axum::http::{Method, Request, StatusCode};
use pipeline_api::auth::JwtKeys;
use pipeline_api::fordefi_roles::{resolve_email_roles, FordefiRoles};
use pipeline_api::AppState;
use shared::fordefi::memberships::{replace, Membership};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

static TABLE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

const CONFIG: &str = r#"{
  "trustee": { "group": "pipeline-trustee", "app_roles": ["trustee"],
               "vaults": { "99000001": { "vault_id": "v", "vault_address": "G" } } },
  "cash_reporter": { "group": "g-cash", "app_roles": ["trustee"] },
  "originator": { "group": "pipeline-originator", "app_roles": ["originator"] }
}"#;

fn config(vars: &[(&str, &str)]) -> Option<FordefiRoles> {
    FordefiRoles::parse(|k| {
        vars.iter()
            .find(|(n, _)| *n == k)
            .map(|(_, v)| v.to_string())
    })
}

#[test]
fn absent_or_broken_config_disables_roles_and_extra_keys_are_ignored() {
    assert!(config(&[]).is_none());
    assert!(config(&[("FORDEFI_ROLES", " ")]).is_none());
    assert!(config(&[("FORDEFI_ROLES", "{not json")]).is_none());
    let c = config(&[
        ("FORDEFI_ROLES", CONFIG),
        ("FORDEFI_ROLE_SYNC_MAX_AGE_SECS", "x"),
    ])
    .unwrap();
    assert_eq!(c.max_age_secs, 900);
    assert_eq!(c.roles["trustee"].vaults[&99_000_001].vault_id, "v");
    let groups = |g: &[(&str, &str)]| {
        g.iter()
            .map(|(a, b)| (a.to_string(), b.to_string()))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        c.app_roles(&groups(&[
            ("id1", "pipeline-trustee"),
            ("g-cash", "renamed")
        ])),
        ["trustee"]
    );
    assert_eq!(
        c.app_roles(&groups(&[
            ("id2", "pipeline-originator"),
            ("id3", "unmapped")
        ])),
        ["originator"]
    );
    assert!(c.app_roles(&groups(&[("id3", "unmapped")])).is_empty());
}

async fn account(pool: &PgPool, email: &str, verified: bool) -> Uuid {
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO accounts (id, email, email_verified_at) \
         VALUES ($1, $2, CASE WHEN $3 THEN now() END)",
    )
    .bind(id)
    .bind(email)
    .bind(verified)
    .execute(pool)
    .await
    .unwrap();
    id
}

fn member(email: &str, group: &str) -> Membership {
    Membership {
        email: email.into(),
        fordefi_user_id: format!("fd-{email}"),
        group_id: format!("id-{group}"),
        group_name: group.into(),
    }
}

#[tokio::test]
async fn sync_matches_verified_accounts_and_stale_rows_grant_nothing() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let _table = TABLE.lock().await;
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let tag = Uuid::new_v4().simple().to_string();
    let email = |n: &str| format!("{n}-{tag}@example.com");
    let trustee = account(&pool, &email("trustee"), true).await;
    let unverified = account(&pool, &email("unverified"), false).await;
    let no_fordefi_user = account(&pool, &email("nofordefi"), true).await;
    let cfg = config(&[("FORDEFI_ROLES", CONFIG)]).unwrap();
    let roles = |id| resolve_email_roles(&pool, Some(&cfg), id);

    let rows = [
        member(&email("TRUSTEE").to_uppercase(), "pipeline-trustee"),
        member(&email("unverified"), "pipeline-trustee"),
        member(&email("stranger"), "pipeline-trustee"),
    ];
    assert_eq!(replace(&pool, &rows).await.unwrap(), 1);
    assert_eq!(roles(trustee).await.unwrap(), ["trustee"]);
    assert!(roles(unverified).await.unwrap().is_empty());
    assert!(roles(no_fordefi_user).await.unwrap().is_empty());
    assert!(resolve_email_roles(&pool, None, trustee)
        .await
        .unwrap()
        .is_empty());

    sqlx::query(
        "UPDATE fordefi_group_memberships SET synced_at = now() - interval '901 seconds' \
         WHERE account_id = $1",
    )
    .bind(trustee)
    .execute(&pool)
    .await
    .unwrap();
    assert!(roles(trustee).await.unwrap().is_empty());

    assert_eq!(replace(&pool, &rows).await.unwrap(), 1);
    assert_eq!(roles(trustee).await.unwrap(), ["trustee"]);
    assert_eq!(replace(&pool, &[]).await.unwrap(), 0);
    assert!(roles(trustee).await.unwrap().is_empty());
}

const PRIVATE_PEM: &str = "-----BEGIN PRIVATE KEY-----\n\
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgi0+E/b6oW/STTwTb\n\
jb04zaaghgOSZwTMzEXQXtuPl12hRANCAAQULPAIPMi2yrYG3Rkc62xSYgZqLxjQ\n\
6HMgpgmI/dCxiqLLt7FaychCTbvEC31F2jniTmN/1l8EhPA2d/Dc/3Yy\n\
-----END PRIVATE KEY-----\n";

const PUBLIC_PEM: &str = "-----BEGIN PUBLIC KEY-----\n\
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEFCzwCDzItsq2Bt0ZHOtsUmIGai8Y\n\
0OhzIKYJiP3QsYqiy7exWsnIQk27xAt9Rdo54k5jf9ZfBITwNnfw3P92Mg==\n\
-----END PUBLIC KEY-----\n";

fn keys() -> JwtKeys {
    JwtKeys::from_pem(PRIVATE_PEM, PUBLIC_PEM).unwrap()
}

fn state(pool: PgPool, fordefi_roles: Option<FordefiRoles>) -> AppState {
    AppState {
        pool: pool.clone(),
        kyc_repo: shared::kyc_repo::KycRepo::new(pool.clone()),
        position_repo: shared::position_repo::PositionRepo::new(pool.clone()),
        contract_logs_repo: shared::contract_logs_repo::ContractLogsRepo::new(pool.clone()),
        default_chain_id: 1,
        chains: vec![],
        sumsub_client: None,
        sumsub_settings: None,
        voucher_signers: HashMap::new(),
        dm_domains: HashMap::new(),
        wq_domains: HashMap::new(),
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
        loan_metadata_fetcher: Arc::new(shared::loan_metadata::HttpLoanMetadataFetcher::new(
            shared::metadata_fetcher::MetadataFetcher::new(
                reqwest::Client::new(),
                "https://ipfs.io/ipfs/".to_owned(),
            ),
        )),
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
        jwt_keys: Some(keys()),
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
        email_sender: Arc::new(shared::email::LoggingEmailSender),
        login_attempt_repo: shared::login_attempt_repo::LoginAttemptRepo::new(pool),
        fordefi_roles,
        password_reset: pipeline_api::password_reset::PasswordResetConfig {
            app_base_url: pipeline_api::password_reset::DEV_APP_BASE_URL.to_owned(),
            ttl_minutes: pipeline_api::password_reset::DEFAULT_PASSWORD_RESET_TTL_MINUTES,
        },
    }
}

async fn me(app: &axum::Router, token: &str) -> Vec<String> {
    let req = Request::builder()
        .method(Method::GET)
        .uri("/auth/me")
        .header("authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    serde_json::from_value(v["roles"].clone()).unwrap()
}

#[tokio::test]
async fn the_extractor_replaces_email_token_roles_and_keeps_wallet_token_roles() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let _table = TABLE.lock().await;
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let tag = Uuid::new_v4().simple().to_string();
    let email = format!("extractor-{tag}@example.com");
    let id = account(&pool, &email, true).await;
    let cfg = config(&[("FORDEFI_ROLES", CONFIG)]);
    let app = pipeline_api::routes::auth::router().with_state(Arc::new(state(pool.clone(), cfg)));
    let k = keys();
    let baked = vec!["trustee".to_owned(), "originator".to_owned()];
    let email_token = k.issue_email_token(id, baked.clone()).unwrap();
    let wallet_token = k.issue_wallet_token("0xabc", 1, id, baked.clone()).unwrap();

    replace(&pool, &[]).await.unwrap();
    assert!(me(&app, &email_token).await.is_empty());
    assert_eq!(me(&app, &wallet_token).await, baked);

    replace(&pool, &[member(&email, "pipeline-trustee")])
        .await
        .unwrap();
    assert_eq!(me(&app, &email_token).await, ["trustee"]);
    assert_eq!(me(&app, &wallet_token).await, baked);

    replace(&pool, &[]).await.unwrap();
    assert!(me(&app, &email_token).await.is_empty());

    replace(&pool, &[member(&email, "pipeline-trustee")])
        .await
        .unwrap();
    let unconfigured = pipeline_api::routes::auth::router().with_state(Arc::new(state(pool, None)));
    assert!(me(&unconfigured, &email_token).await.is_empty());
    assert_eq!(me(&unconfigured, &wallet_token).await, baked);
}
