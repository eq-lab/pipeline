// spec: docs/product-specs/api-authorization-fordefi-roles.md; docs/RELIABILITY.md § DB-backed integration tests
use std::collections::HashMap;
use std::sync::Arc;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use pipeline_api::auth::JwtKeys;
use pipeline_api::fordefi_roles::{resolve_email_roles, Access, FordefiRoles};
use pipeline_api::AppState;
use shared::fordefi::memberships::{
    fresh_listed, fresh_vaults, invitees, replace, Membership, Snapshot, UnrestrictedVault,
    VaultAccess,
};
use shared::fordefi::roles::{parse_roles, RoleMap};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

static TABLE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

const CONFIG: &str = r#"{
  "trustee": { "group": "pipeline-trustee", "app_roles": ["staff", "trustee"],
               "vaults": { "99000001": { "vault_id": "v", "vault_address": "G" } } },
  "originator": { "group": "pipeline-originator", "app_roles": ["staff", "originator"] }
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
        ("FORDEFI_UNKNOWN", "y"),
    ])
    .unwrap();
    assert_eq!(c.max_age_secs, 900);
    let by_interval = config(&[
        ("FORDEFI_ROLES", CONFIG),
        ("FORDEFI_ROLE_SYNC_INTERVAL_SECS", "60"),
    ])
    .unwrap();
    assert_eq!(by_interval.max_age_secs, 180);
    let access = |g: &[(&str, &str)], vaults: &[&str]| Access {
        groups: g
            .iter()
            .map(|(a, b)| (a.to_string(), b.to_string()))
            .collect(),
        vaults: vaults.iter().map(ToString::to_string).collect(),
    };
    assert!(
        c.app_roles(&access(&[("id1", "pipeline-trustee")], &[]))
            .is_empty(),
        "a vault role is not granted by the user-group name"
    );
    assert_eq!(c.app_roles(&access(&[], &["v"])), ["staff", "trustee"]);
    assert_eq!(
        c.app_roles(&access(&[("id2", "pipeline-originator")], &["other"])),
        ["originator", "staff"]
    );
}

fn vault(email: &str, vault_id: &str) -> VaultAccess {
    VaultAccess {
        email: email.into(),
        fordefi_user_id: format!("fd-{email}"),
        vault_id: vault_id.into(),
    }
}

fn member(email: &str, group_id: &str, group_name: &str) -> Membership {
    Membership {
        email: email.into(),
        fordefi_user_id: format!("fd-{email}"),
        group_id: group_id.into(),
        group_name: group_name.into(),
    }
}

fn worker_roles() -> RoleMap {
    parse_roles(Some(CONFIG)).unwrap().unwrap()
}

fn snap(memberships: &[Membership], vault_access: &[VaultAccess]) -> Snapshot {
    Snapshot {
        memberships: memberships.to_vec(),
        vault_access: vault_access.to_vec(),
        unrestricted: vec![],
        listed: vec!["v".into()],
        invite: invitees(memberships, vault_access, &worker_roles()),
    }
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

    let rows = snap(
        &[],
        &[
            vault(&email("TRUSTEE").to_uppercase(), "v"),
            vault(&email("unverified"), "v"),
            vault(&email("stranger"), "v"),
        ],
    );
    assert_eq!(replace(&pool, &rows).await.unwrap(), (0, 3));
    assert_eq!(roles(trustee).await.unwrap(), ["staff", "trustee"]);
    assert_eq!(roles(unverified).await.unwrap(), ["staff", "trustee"]);
    assert!(roles(no_fordefi_user).await.unwrap().is_empty());
    let invited: (i64, i64) = sqlx::query_as(
        "SELECT count(*), count(password_hash) FROM accounts \
         WHERE email = $1 AND email_verified_at IS NULL",
    )
    .bind(email("stranger"))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        invited,
        (1, 0),
        "a Fordefi user with vault access is invited"
    );
    let total: i64 = sqlx::query_scalar("SELECT count(*) FROM accounts WHERE email LIKE $1")
        .bind(format!("%-{tag}@example.com"))
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        total, 4,
        "an existing account is reused, case-insensitively"
    );
    assert!(resolve_email_roles(&pool, None, trustee)
        .await
        .unwrap()
        .is_empty());
    assert_eq!(
        fresh_listed(&pool, &["v".into(), "unlisted".into()], 900)
            .await
            .unwrap(),
        ["v"]
    );

    let open = Snapshot {
        unrestricted: vec![UnrestrictedVault {
            vault_id: "v".into(),
            vault_group_id: "vg".into(),
            vault_group_name: "Default".into(),
        }],
        ..rows.clone()
    };
    replace(&pool, &open).await.unwrap();
    assert!(
        roles(trustee).await.unwrap().is_empty(),
        "a role vault in an unrestricted vault group grants nothing"
    );

    replace(&pool, &rows).await.unwrap();
    sqlx::query(
        "UPDATE fordefi_vault_access SET synced_at = now() - interval '901 seconds' \
         WHERE account_id = $1",
    )
    .bind(trustee)
    .execute(&pool)
    .await
    .unwrap();
    assert!(
        roles(trustee).await.unwrap().is_empty(),
        "a sync older than the bound grants nothing"
    );

    replace(&pool, &rows).await.unwrap();
    assert_eq!(roles(trustee).await.unwrap(), ["staff", "trustee"]);
    assert_eq!(replace(&pool, &Snapshot::default()).await.unwrap(), (0, 0));
    assert!(roles(trustee).await.unwrap().is_empty());
}

#[tokio::test]
async fn only_role_holders_are_invited_and_every_vault_keeps_its_access_rows() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let _table = TABLE.lock().await;
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let tag = Uuid::new_v4().simple().to_string();
    let email = |n: &str| format!("{n}-{tag}@example.com");
    let existing = account(&pool, &email("existing"), true).await;
    let access = [
        vault(&email("role-user"), "v"),
        vault(&email("other-vault-user"), "other"),
        vault(&email("existing"), "v"),
        vault(&email("existing"), "other"),
    ];
    let groups = [
        member(&email("originator"), "gid-o", "pipeline-originator"),
        member(&email("trustee-group-only"), "gid-t", "pipeline-trustee"),
        member(&email("other-group-user"), "gid-x", "misc"),
        member(&email("existing"), "gid-x", "misc"),
    ];
    let count = |n: &str| {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM accounts WHERE email = $1")
            .bind(email(n))
            .fetch_one(&pool)
    };
    let sync = |roles: RoleMap| Snapshot {
        memberships: groups.to_vec(),
        vault_access: access.to_vec(),
        listed: vec!["v".into(), "other".into()],
        invite: invitees(&groups, &access, &roles),
        ..Snapshot::default()
    };

    assert_eq!(
        replace(&pool, &sync(worker_roles())).await.unwrap(),
        (2, 3),
        "rows of the invited originator and of the existing account; \
         vault rows of the invited role-vault user and of the existing account"
    );
    assert_eq!(
        count("role-user").await.unwrap(),
        1,
        "a role-vault user is invited"
    );
    assert_eq!(
        count("originator").await.unwrap(),
        1,
        "a member of a group-only role's group is invited"
    );
    for (n, why) in [
        (
            "other-vault-user",
            "a user with access to a non-role vault only",
        ),
        (
            "trustee-group-only",
            "a member of a vault role's group without vault access",
        ),
        ("other-group-user", "a member of an unmapped group only"),
    ] {
        assert_eq!(count(n).await.unwrap(), 0, "{why} is not invited");
    }

    let unconfigured = parse_roles(None).unwrap().unwrap_or_default();
    replace(&pool, &sync(unconfigured)).await.unwrap();
    let mut vaults = fresh_vaults(&pool, existing, 900).await.unwrap();
    vaults.sort();
    assert_eq!(
        vaults,
        ["other", "v"],
        "without FORDEFI_ROLES on the worker existing accounts keep their vault access"
    );
    assert_eq!(
        fresh_listed(&pool, &["v".into()], 900).await.unwrap(),
        ["v"],
        "and the role vault stays listed"
    );
    replace(&pool, &Snapshot::default()).await.unwrap();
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
        password_reset: pipeline_api::password_reset::PasswordResetConfig {
            app_base_url: pipeline_api::password_reset::DEV_APP_BASE_URL.to_owned(),
            ttl_minutes: pipeline_api::password_reset::DEFAULT_PASSWORD_RESET_TTL_MINUTES,
        },
        fordefi_roles,
        stellar_tx: HashMap::new(),
    }
}

async fn trustee_endpoint(app: &axum::Router, token: &str) -> StatusCode {
    let req = Request::builder()
        .method(Method::GET)
        .uri("/lp-ledger?lp_id=-1")
        .header("authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    app.clone().oneshot(req).await.unwrap().status()
}

#[tokio::test]
async fn trustee_transactions_refuse_non_staff() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let id = account(
        &pool,
        &format!("tx-{}@example.com", Uuid::new_v4().simple()),
        true,
    )
    .await;
    let app = pipeline_api::routes::trustee_transactions::router()
        .with_state(Arc::new(state(pool.clone(), None)));
    let token = keys().issue_email_token(id, vec![]).unwrap();
    let hash = "a".repeat(64);
    for (method, uri, body) in [
        (Method::GET, "/trustee-transactions".to_owned(), ""),
        (
            Method::POST,
            "/trustee-transactions".to_owned(),
            r#"{"chain_id":1,"xdr":"AAAA"}"#,
        ),
        (Method::GET, format!("/trustee-transactions/1/{hash}"), ""),
        (
            Method::POST,
            format!("/trustee-transactions/1/{hash}/signed-hash"),
            r#"{"signed_hash":"b"}"#,
        ),
        (
            Method::POST,
            format!("/trustee-transactions/1/{hash}/abandon"),
            "",
        ),
    ] {
        let req = Request::builder()
            .method(method)
            .uri(&uri)
            .header("authorization", format!("Bearer {token}"))
            .header("content-type", "application/json")
            .body(Body::from(body))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(req).await.unwrap().status(),
            StatusCode::FORBIDDEN,
            "{uri}"
        );
    }
}

#[tokio::test]
async fn the_extractor_resolves_email_token_roles_on_every_request() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let _table = TABLE.lock().await;
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let tag = Uuid::new_v4().simple().to_string();
    let email = format!("extractor-{tag}@example.com");
    let id = account(&pool, &email, true).await;
    let app = |cfg| {
        pipeline_api::routes::lp_ledger::router().with_state(Arc::new(state(pool.clone(), cfg)))
    };
    let configured = app(config(&[("FORDEFI_ROLES", CONFIG)]));
    let k = keys();
    let baked = k.issue_email_token(id, vec!["trustee".into()]).unwrap();
    let plain = k.issue_email_token(id, vec![]).unwrap();
    let granted = StatusCode::NOT_FOUND;

    replace(&pool, &Snapshot::default()).await.unwrap();
    assert_eq!(
        trustee_endpoint(&configured, &baked).await,
        StatusCode::FORBIDDEN
    );

    replace(&pool, &snap(&[], &[vault(&email, "v")]))
        .await
        .unwrap();
    assert_eq!(trustee_endpoint(&configured, &plain).await, granted);

    replace(&pool, &Snapshot::default()).await.unwrap();
    assert_eq!(
        trustee_endpoint(&configured, &plain).await,
        StatusCode::FORBIDDEN,
        "the same session loses access after the next sync"
    );

    replace(&pool, &snap(&[], &[vault(&email, "v")]))
        .await
        .unwrap();
    assert_eq!(
        trustee_endpoint(&app(None), &plain).await,
        StatusCode::FORBIDDEN
    );
}

async fn set_password(app: &axum::Router, email: &str, code: &str) -> StatusCode {
    let body = serde_json::json!({
        "email": email, "code": code, "password": "Correct-Horse-9-battery"
    });
    let req = Request::builder()
        .method(Method::POST)
        .uri("/auth/trustee/password")
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    app.clone().oneshot(req).await.unwrap().status()
}

async fn passcode(pool: &PgPool, email: &str, code: &str) {
    let id: Uuid = sqlx::query_scalar("SELECT id FROM accounts WHERE email = $1")
        .bind(email)
        .fetch_one(pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO otp_codes (account_id, code_hash, purpose, expires_at) \
         VALUES ($1, $2, 'EmailVerification', now() + interval '60 seconds')",
    )
    .bind(id)
    .bind(pipeline_api::otp::hash_code(id, code))
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
async fn an_invited_trustee_sets_a_first_password_and_everyone_else_is_refused() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let _table = TABLE.lock().await;
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let tag = Uuid::new_v4().simple().to_string();
    let invited = format!("invited-{tag}@example.com");
    let lp = format!("lp-{tag}@example.com");
    account(&pool, &lp, true).await;
    let app = pipeline_api::routes::auth::trustee::router().with_state(Arc::new(state(
        pool.clone(),
        config(&[("FORDEFI_ROLES", CONFIG)]),
    )));

    replace(&pool, &snap(&[], &[vault(&invited.to_uppercase(), "v")]))
        .await
        .unwrap();
    passcode(&pool, &lp, "123456").await;
    assert_eq!(
        set_password(&app, &lp, "123456").await,
        StatusCode::UNAUTHORIZED
    );
    passcode(&pool, &invited, "123456").await;
    assert_eq!(
        set_password(&app, &invited, "000000").await,
        StatusCode::UNAUTHORIZED
    );
    passcode(&pool, &invited, "123456").await;
    assert_eq!(
        set_password(&app, &invited, "123456").await,
        StatusCode::NO_CONTENT
    );
    let set: (bool, bool) = sqlx::query_as(
        "SELECT password_hash IS NOT NULL, email_verified_at IS NOT NULL \
         FROM accounts WHERE email = $1",
    )
    .bind(&invited)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(set, (true, true));
    assert_eq!(
        set_password(&app, &invited, "123456").await,
        StatusCode::UNAUTHORIZED
    );

    replace(&pool, &Snapshot::default()).await.unwrap();
    passcode(&pool, &invited, "654321").await;
    assert_eq!(
        set_password(&app, &invited, "654321").await,
        StatusCode::UNAUTHORIZED,
        "revoked in Fordefi: no password reset"
    );
}

async fn request_code(app: &axum::Router, ip: &str) -> StatusCode {
    let req = Request::builder()
        .method(Method::POST)
        .uri("/auth/trustee/code")
        .header("content-type", "application/json")
        .header("x-forwarded-for", ip)
        .body(Body::from(
            serde_json::json!({ "email": "nobody@example.com" }).to_string(),
        ))
        .unwrap();
    app.clone().oneshot(req).await.unwrap().status()
}

async fn exhaust(pool: &PgPool, key: &str) {
    sqlx::query(
        "INSERT INTO login_attempts (scope, key, window_start, attempts) \
         VALUES ('password_reset_ip', $1, now(), 1000) \
         ON CONFLICT (scope, key) DO UPDATE SET window_start = now(), attempts = 1000",
    )
    .bind(key)
    .execute(pool)
    .await
    .unwrap();
}

// #2741: the trustee code request has its own per-IP bucket, so LP forgot-password traffic
// from the same address does not lock trustees out, and the trustee limit still applies.
#[tokio::test]
async fn trustee_code_requests_do_not_share_the_lp_reset_bucket() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let _table = TABLE.lock().await;
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let ip = format!("test-{}", Uuid::new_v4().simple());
    let app = pipeline_api::routes::auth::trustee::router().with_state(Arc::new(state(
        pool.clone(),
        config(&[("FORDEFI_ROLES", CONFIG)]),
    )));

    exhaust(&pool, &ip).await;
    assert_eq!(
        request_code(&app, &ip).await,
        StatusCode::ACCEPTED,
        "an exhausted LP forgot-password bucket does not block the trustee code request"
    );
    exhaust(&pool, &format!("trustee:{ip}")).await;
    assert_eq!(request_code(&app, &ip).await, StatusCode::TOO_MANY_REQUESTS);
}

const SIGNING_CONFIG: &str = r#"{
  "risk_council": { "app_roles": ["staff", "risk_council"],
                    "vaults": { "99000001": { "vault_id": "rc", "vault_address": "G1" } } },
  "inspection_operator": { "app_roles": ["staff", "inspection_operator"],
                           "vaults": { "99000001": { "vault_id": "io", "vault_address": "G2" } } }
}"#;

async fn post_json(
    app: &axum::Router,
    token: &str,
    uri: &str,
    body: serde_json::Value,
) -> (StatusCode, serde_json::Value) {
    let req = Request::builder()
        .method(Method::POST)
        .uri(uri)
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null),
    )
}

// The handlers ask the policy table with their own action (#2797): an inspection_operator-only
// session cannot reject a submission or decide KYB; a risk_council one passes the role check
// of the submission review (an unknown id is then a 404).
#[tokio::test]
async fn handlers_check_their_own_row_of_the_policy_table() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let _table = TABLE.lock().await;
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let tag = Uuid::new_v4().simple().to_string();
    let council_email = format!("council-{tag}@example.com");
    let inspector_email = format!("inspector-{tag}@example.com");
    let council = account(&pool, &council_email, true).await;
    let inspector = account(&pool, &inspector_email, true).await;
    replace(
        &pool,
        &Snapshot {
            memberships: vec![],
            vault_access: vec![vault(&council_email, "rc"), vault(&inspector_email, "io")],
            unrestricted: vec![],
            listed: vec!["rc".into(), "io".into()],
            invite: vec![],
        },
    )
    .await
    .unwrap();
    let state = state(pool.clone(), config(&[("FORDEFI_ROLES", SIGNING_CONFIG)]));
    let kyb_limits = state.kyb_limits;
    let app = pipeline_api::routes::loan_book::router()
        .merge(pipeline_api::routes::lps::router(kyb_limits))
        .with_state(Arc::new(state));
    let k = keys();
    let council = k.issue_email_token(council, vec![]).unwrap();
    let inspector = k.issue_email_token(inspector, vec![]).unwrap();
    let review = "/loan-book/submissions/9000000000000/review";
    let reject = serde_json::json!({ "decision": "Rejected", "reason": "no" });
    let kyb = "/lps/9000000000000/kyb";
    let fail = serde_json::json!({ "decision": "Failed", "reason": "no" });
    let refused = |roles: &[&str]| {
        (
            StatusCode::FORBIDDEN,
            serde_json::json!({ "error": "role_required", "roles": roles }),
        )
    };

    assert_eq!(
        post_json(&app, &inspector, review, reject.clone()).await,
        refused(&["risk_council"])
    );
    assert_eq!(
        post_json(&app, &inspector, kyb, fail.clone()).await,
        refused(&["trustee"])
    );
    assert_eq!(
        post_json(&app, &council, kyb, fail).await,
        refused(&["trustee"])
    );
    assert_eq!(
        post_json(&app, &council, review, reject).await.0,
        StatusCode::NOT_FOUND
    );
    replace(&pool, &Snapshot::default()).await.unwrap();
}

const MATRIX_CONFIG: &str = r#"{
  "risk_council": { "app_roles": ["staff", "risk_council"],
                    "vaults": { "99000001": { "vault_id": "m-rc", "vault_address": "G1" } } },
  "trustee": { "app_roles": ["staff", "trustee"],
               "vaults": { "99000001": { "vault_id": "m-tr", "vault_address": "G2" } } },
  "cash_reporter": { "app_roles": ["staff", "cash_reporter"],
                     "vaults": { "99000001": { "vault_id": "m-cr", "vault_address": "G3" } } },
  "inspection_operator": { "app_roles": ["staff", "inspection_operator"],
                           "vaults": { "99000001": { "vault_id": "m-io", "vault_address": "G4" } } }
}"#;

// Every write of the #2797 matrix asks its own row of the policy table: a staff session
// without one of the row's roles gets `403 role_required` with them, one with an allowed
// role passes the role check (an unknown id or a malformed loan id then fails later).
#[tokio::test]
async fn every_matrix_write_asks_its_own_row_of_the_policy_table() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let _table = TABLE.lock().await;
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let tag = Uuid::new_v4().simple().to_string();
    let mut accounts = Vec::new();
    let mut vault_access = Vec::new();
    for (name, vault_id) in [
        ("council", "m-rc"),
        ("trustee", "m-tr"),
        ("cash", "m-cr"),
        ("inspector", "m-io"),
    ] {
        let email = format!("{name}-{tag}@example.com");
        accounts.push(account(&pool, &email, true).await);
        vault_access.push(vault(&email, vault_id));
    }
    replace(
        &pool,
        &Snapshot {
            memberships: vec![],
            vault_access,
            unrestricted: vec![],
            listed: ["m-rc", "m-tr", "m-cr", "m-io"].map(Into::into).to_vec(),
            invite: vec![],
        },
    )
    .await
    .unwrap();
    let mut state = state(pool.clone(), config(&[("FORDEFI_ROLES", MATRIX_CONFIG)]));
    state.chains = vec![pipeline_api::config::ConfiguredChain {
        chain_id: 99_000_001,
        kind: shared::chains::ChainKind::Stellar,
    }];
    let kyb_limits = state.kyb_limits;
    let app = pipeline_api::routes::lps::router(kyb_limits)
        .merge(pipeline_api::routes::lp_bank_deposits::router())
        .merge(pipeline_api::routes::ramp::router())
        .merge(pipeline_api::routes::collateral_valuation::router())
        .merge(pipeline_api::routes::loan_transfers::router())
        .merge(pipeline_api::routes::loan_book::router())
        .with_state(Arc::new(state));
    let k = keys();
    let [council, trustee, cash, inspector] =
        [0, 1, 2, 3].map(|i| k.issue_email_token(accounts[i], vec![]).unwrap());
    let chain = "chain_id=99000001";
    let assay =
        serde_json::json!({ "assay_status": "Provisional", "assays": [], "effective_at": 1 });
    let offtake = serde_json::json!({
        "payable_terms": [], "treatment_charge_per_dmt": "0", "realisation_costs": "0", "effective_at": 1
    });
    let transfers = serde_json::json!({
        "is_loan_deployed": false, "on_ramp_transferred": "0", "off_ramp_transferred": "0",
        "trust_account_deposit": "0", "trust_account_withdrawal": "0"
    });
    let deposit = serde_json::json!({
        "amount": "1.00", "payment_reference": format!("ref-{tag}"), "occurred_at": "2026-10-05T15:41:00Z"
    });
    // (endpoint, body, a refused staff token, an allowed token, the row's roles)
    let rows: [(String, serde_json::Value, &str, &str, &[&str]); 8] = [
        (
            "/lps/9000000000000/kyb".into(),
            serde_json::json!({ "decision": "Failed", "reason": "no" }),
            &cash,
            &trustee,
            &["trustee"],
        ),
        (
            "/lps/9000000000000/documents/9000000000000/review".into(),
            serde_json::json!({ "decision": "Verified" }),
            &council,
            &trustee,
            &["trustee"],
        ),
        (
            "/lps/9000000000000/bank-deposits".into(),
            deposit,
            &council,
            &cash,
            &["cash_reporter", "trustee"],
        ),
        (
            "/ramp/events/9000000000000/review".into(),
            serde_json::json!({ "decision": "Approved" }),
            &cash,
            &trustee,
            &["trustee"],
        ),
        (
            format!("/loan-book/abc/assay?{chain}"),
            assay,
            &trustee,
            &inspector,
            &["security_agent", "inspection_operator", "risk_council"],
        ),
        (
            format!("/loan-book/abc/offtake?{chain}"),
            offtake,
            &cash,
            &council,
            &["security_agent", "inspection_operator", "risk_council"],
        ),
        (
            format!("/loan-book/abc/transfers?{chain}"),
            transfers,
            &council,
            &trustee,
            &["trustee"],
        ),
        (
            format!("/loan-book/abc/disbursement/complete?{chain}"),
            serde_json::json!({}),
            &inspector,
            &trustee,
            &["trustee"],
        ),
    ];

    for (uri, body, refused, allowed, roles) in rows {
        assert_eq!(
            post_json(&app, refused, &uri, body.clone()).await,
            (
                StatusCode::FORBIDDEN,
                serde_json::json!({ "error": "role_required", "roles": roles }),
            ),
            "{uri}"
        );
        let (status, reply) = post_json(&app, allowed, &uri, body).await;
        assert_ne!(status, StatusCode::FORBIDDEN, "{uri}: {reply}");
        assert!(status.is_client_error(), "{uri}: {status} {reply}");
    }
    replace(&pool, &Snapshot::default()).await.unwrap();
}

async fn get_status(app: &axum::Router, token: Option<&str>, uri: &str) -> StatusCode {
    let mut req = Request::builder().method(Method::GET).uri(uri);
    if let Some(token) = token {
        req = req.header("authorization", format!("Bearer {token}"));
    }
    let req = req.body(Body::empty()).unwrap();
    app.clone().oneshot(req).await.unwrap().status()
}

#[tokio::test]
async fn submissions_list_requires_a_signing_role() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let _table = TABLE.lock().await;
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let tag = Uuid::new_v4().simple().to_string();
    let email = |n: &str| format!("{n}-{tag}@example.com");
    let trustee = account(&pool, &email("trustee"), true).await;
    let originator = account(&pool, &email("originator"), true).await;
    let plain = account(&pool, &email("plain"), true).await;
    replace(
        &pool,
        &snap(
            &[member(&email("originator"), "gid-o", "pipeline-originator")],
            &[vault(&email("trustee"), "v")],
        ),
    )
    .await
    .unwrap();
    let app = pipeline_api::routes::loan_book::router().with_state(Arc::new(state(
        pool.clone(),
        config(&[("FORDEFI_ROLES", CONFIG)]),
    )));
    let k = keys();
    let [trustee, originator, plain] =
        [trustee, originator, plain].map(|id| k.issue_email_token(id, vec![]).unwrap());
    let uri = "/loan-book/submissions";

    assert_eq!(get_status(&app, None, uri).await, StatusCode::UNAUTHORIZED);
    assert_eq!(
        get_status(&app, Some("not-a-token"), uri).await,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        get_status(&app, Some(&originator), uri).await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        get_status(&app, Some(&plain), uri).await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(get_status(&app, Some(&trustee), uri).await, StatusCode::OK);
    assert_eq!(
        get_status(&app, Some(&originator), "/loan-book/submissions/mine").await,
        StatusCode::OK
    );
    replace(&pool, &Snapshot::default()).await.unwrap();
}
