// spec: docs/product-specs/api-authorization-fordefi-roles.md; docs/RELIABILITY.md § DB-backed integration tests
use std::collections::HashMap;
use std::sync::Arc;

use axum::body::{to_bytes, Body};
use axum::http::{Method, Request, StatusCode};
use pipeline_api::auth::JwtKeys;
use pipeline_api::fordefi_roles::{resolve_email_roles, Access, FordefiRoles};
use pipeline_api::AppState;
use serde_json::json;
use shared::fordefi::memberships::{
    fresh_listed, replace, Membership, Snapshot, UnrestrictedVault, VaultAccess,
};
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
    let access = |g: &[(&str, &str)], vaults: &[&str]| Access {
        groups: g
            .iter()
            .map(|(a, b)| (a.to_string(), b.to_string()))
            .collect(),
        vaults: vaults.iter().map(ToString::to_string).collect(),
    };
    assert_eq!(
        c.app_roles(&access(&[("g-cash", "renamed")], &[])),
        ["trustee"]
    );
    assert!(
        c.app_roles(&access(&[("id1", "pipeline-trustee")], &[]))
            .is_empty(),
        "a vault role is not granted by the user-group name"
    );
    assert_eq!(c.app_roles(&access(&[], &["v"])), ["trustee"]);
    assert!(c.holds("trustee", &access(&[], &["v"]), Some(99_000_001)));
    assert!(!c.holds("trustee", &access(&[], &["v"]), Some(1)));
    assert_eq!(
        c.app_roles(&access(
            &[("id2", "pipeline-originator"), ("id3", "unmapped")],
            &["other"]
        )),
        ["originator"]
    );
    assert!(c.app_roles(&access(&[("id3", "unmapped")], &[])).is_empty());
}

fn vault(email: &str, vault_id: &str) -> VaultAccess {
    VaultAccess {
        email: email.into(),
        fordefi_user_id: format!("fd-{email}"),
        vault_id: vault_id.into(),
    }
}

fn snap(memberships: &[Membership], vault_access: &[VaultAccess]) -> Snapshot {
    Snapshot {
        memberships: memberships.to_vec(),
        vault_access: vault_access.to_vec(),
        unrestricted: vec![],
        listed: vec!["v".into()],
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

    let rows = snap(
        &[],
        &[
            vault(&email("TRUSTEE").to_uppercase(), "v"),
            vault(&email("unverified"), "v"),
            vault(&email("stranger"), "v"),
        ],
    );
    assert_eq!(replace(&pool, &rows).await.unwrap(), (0, 1));
    assert_eq!(roles(trustee).await.unwrap(), ["trustee"]);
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
    assert!(roles(unverified).await.unwrap().is_empty());
    assert!(roles(no_fordefi_user).await.unwrap().is_empty());
    assert!(resolve_email_roles(&pool, None, trustee)
        .await
        .unwrap()
        .is_empty());

    sqlx::query(
        "UPDATE fordefi_vault_access SET synced_at = now() - interval '901 seconds' \
         WHERE account_id = $1",
    )
    .bind(trustee)
    .execute(&pool)
    .await
    .unwrap();
    assert!(roles(trustee).await.unwrap().is_empty());

    assert_eq!(replace(&pool, &rows).await.unwrap(), (0, 1));
    assert_eq!(roles(trustee).await.unwrap(), ["trustee"]);
    assert_eq!(
        replace(
            &pool,
            &snap(&[member(&email("trustee"), "pipeline-trustee")], &[])
        )
        .await
        .unwrap(),
        (1, 0)
    );
    assert!(roles(trustee).await.unwrap().is_empty());
    assert_eq!(replace(&pool, &Snapshot::default()).await.unwrap(), (0, 0));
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
async fn the_extractor_replaces_email_token_roles_and_drops_trustee_from_wallet_tokens() {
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
    assert_eq!(k.decode_token(&wallet_token).unwrap().roles, ["originator"]);
    // A wallet token signed before wallet logins stopped carrying `trustee`.
    let now = chrono::Utc::now().timestamp() as usize;
    let legacy = pipeline_api::auth::Claims {
        sub: "0xabc".to_owned(),
        chain_id: Some(1),
        account_id: id,
        roles: baked.clone(),
        iat: now,
        exp: now + 3600,
    };
    let legacy_token = jsonwebtoken::encode(
        &jsonwebtoken::Header::new(jsonwebtoken::Algorithm::ES256),
        &legacy,
        &jsonwebtoken::EncodingKey::from_ec_pem(PRIVATE_PEM.as_bytes()).unwrap(),
    )
    .unwrap();

    let trustee = snap(&[], &[vault(&email, "v")]);
    replace(&pool, &Snapshot::default()).await.unwrap();
    assert!(me(&app, &email_token).await.is_empty());
    assert_eq!(me(&app, &wallet_token).await, ["originator"]);
    assert_eq!(me(&app, &legacy_token).await, ["originator"]);

    replace(&pool, &trustee).await.unwrap();
    assert_eq!(me(&app, &email_token).await, ["trustee"]);
    assert_eq!(me(&app, &wallet_token).await, ["originator"]);
    assert_eq!(me(&app, &legacy_token).await, ["originator"]);

    replace(&pool, &Snapshot::default()).await.unwrap();
    assert!(me(&app, &email_token).await.is_empty());

    replace(&pool, &trustee).await.unwrap();
    let unconfigured = pipeline_api::routes::auth::router().with_state(Arc::new(state(pool, None)));
    assert!(me(&unconfigured, &email_token).await.is_empty());
    assert_eq!(me(&unconfigured, &legacy_token).await, ["originator"]);
}

async fn call(
    app: &axum::Router,
    method: Method,
    uri: &str,
    token: &str,
    body: Option<serde_json::Value>,
) -> (StatusCode, serde_json::Value) {
    let req = Request::builder()
        .method(method)
        .uri(uri)
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .body(body.map_or_else(Body::empty, |b| Body::from(b.to_string())))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let body = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap_or_default())
}

#[tokio::test]
async fn trustee_actions_check_the_current_role_queue_per_vault_and_rebuild() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let _table = TABLE.lock().await;
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let tag = Uuid::new_v4().simple().to_string();
    let (trustee_email, originator_email) = (
        format!("act-t-{tag}@example.com"),
        format!("act-o-{tag}@example.com"),
    );
    let trustee = account(&pool, &trustee_email, true).await;
    let originator = account(&pool, &originator_email, true).await;
    let vault_id = Uuid::new_v4();
    let address = stellar_strkey::ed25519::PublicKey([7; 32]).to_string();
    let roles = format!(
        r#"{{ "trustee": {{ "group": "pipeline-trustee", "app_roles": ["trustee"],
              "vaults": {{ "99000001": {{ "vault_id": "{vault_id}", "vault_address": "{address}" }} }} }},
             "originator": {{ "group": "pipeline-originator", "app_roles": ["originator"] }} }}"#
    );
    let app = |cfg: Option<FordefiRoles>| {
        let mut s = state(pool.clone(), cfg);
        s.chains = vec![pipeline_api::config::ConfiguredChain {
            chain_id: 99_000_001,
            kind: shared::chains::ChainKind::Stellar,
        }];
        pipeline_api::routes::trustee_actions::router().with_state(Arc::new(s))
    };
    let configured = app(config(&[("FORDEFI_ROLES", roles.as_str())]));
    replace(
        &pool,
        &snap(
            &[
                member(&trustee_email, "pipeline-trustee"),
                member(&originator_email, "pipeline-originator"),
            ],
            &[vault(&trustee_email, &vault_id.to_string())],
        ),
    )
    .await
    .unwrap();
    let k = keys();
    let (trustee_token, originator_token) = (
        k.issue_email_token(trustee, vec![]).unwrap(),
        k.issue_email_token(originator, vec![]).unwrap(),
    );
    let submit = |key: &str, loan: u32| {
        json!({ "chain_id": 99_000_001, "type": "update_mutable", "idempotency_key": key,
                "params": { "loan_id": loan, "status": "WatchList", "metadata_uri": "ipfs://x" } })
    };
    let post = |app: &axum::Router, token: &str, body: serde_json::Value| {
        let (app, token) = (app.clone(), token.to_owned());
        async move { call(&app, Method::POST, "/trustee/actions", &token, Some(body)).await }
    };

    let (s, first) = post(&configured, &trustee_token, submit("k1", 1)).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{first}");
    assert_eq!(
        (&first["status"], &first["role"], &first["vault_id"]),
        (
            &json!("queued"),
            &json!("trustee"),
            &json!(vault_id.to_string())
        )
    );
    let (s, again) = post(&configured, &trustee_token, submit("k1", 1)).await;
    assert_eq!((s, &again["id"]), (StatusCode::ACCEPTED, &first["id"]));
    let (s, behind) = post(&configured, &trustee_token, submit("k2", 2)).await;
    assert_eq!(
        (s, &behind["status"]),
        (StatusCode::ACCEPTED, &json!("queued")),
        "a busy vault queues instead of refusing"
    );
    assert_eq!(
        post(&configured, &originator_token, submit("k3", 3))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    let wallet = k
        .issue_wallet_token("0xabc", 1, trustee, vec!["trustee".into()])
        .unwrap();
    assert_eq!(
        post(&configured, &wallet, submit("k4", 4)).await.0,
        StatusCode::FORBIDDEN
    );
    let mut bad = submit("k5", 5);
    bad["params"]["status"] = json!("Closed");
    assert_eq!(
        post(&configured, &trustee_token, bad).await.0,
        StatusCode::BAD_REQUEST
    );
    let hash = "ab".repeat(32);
    let flag = |key: &str, params: serde_json::Value| json!({ "chain_id": 99_000_001, "type": "resolve_flag", "idempotency_key": key, "params": params });
    let four = json!({ "mode": "schedule", "record_id": 3, "inspection_id": 9,
        "outcome": "Accepted", "reason_hash": hash });
    let three =
        json!({ "mode": "schedule", "record_id": 3, "outcome": "Accepted", "reason_hash": hash });
    assert_eq!(
        post(&configured, &trustee_token, flag("k8", four)).await.0,
        StatusCode::FORBIDDEN,
        "resolve_flag is the risk council's"
    );
    assert_eq!(
        post(&configured, &trustee_token, flag("k9", three)).await.0,
        StatusCode::BAD_REQUEST,
        "resolve_flag needs inspection_id"
    );
    let mut approve = flag("k10", json!({ "inspection_id": 1 }));
    approve["type"] = json!("approve_inspection");
    assert_eq!(
        post(&configured, &trustee_token, approve).await.0,
        StatusCode::BAD_REQUEST
    );
    let cash = |key: &str, kind: &str, ref_hash: &str| {
        json!({ "chain_id": 99_000_001, "type": kind, "idempotency_key": key,
                "params": { "loan_id": 1, "amount": "100", "value_date": 1, "ref_hash": ref_hash } })
    };
    let mut income = cash("k11", "record_income", &hash);
    income["params"].as_object_mut().unwrap().remove("loan_id");
    assert_eq!(
        post(&configured, &trustee_token, income).await.0,
        StatusCode::FORBIDDEN,
        "record_income is the cash reporter's"
    );
    assert_eq!(
        post(
            &configured,
            &trustee_token,
            cash("k12", "disburse", &"0".repeat(64))
        )
        .await
        .0,
        StatusCode::BAD_REQUEST,
        "disburse refuses the zero ref"
    );
    assert_eq!(
        post(&app(None), &trustee_token, submit("k6", 6)).await.0,
        StatusCode::SERVICE_UNAVAILABLE
    );

    let (s, list) = call(
        &configured,
        Method::GET,
        "/trustee/actions",
        &trustee_token,
        None,
    )
    .await;
    assert_eq!((s, list.as_array().unwrap().len()), (StatusCode::OK, 2));
    let one = format!("/trustee/actions/{}", first["id"].as_str().unwrap());
    assert_eq!(
        call(&configured, Method::GET, &one, &trustee_token, None)
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        call(&configured, Method::GET, &one, &originator_token, None)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert!(call(
        &configured,
        Method::GET,
        "/trustee/actions",
        &originator_token,
        None
    )
    .await
    .1
    .as_array()
    .unwrap()
    .is_empty());

    let rebuild_uri = format!("{one}/rebuild");
    let rebuild_as = |token: &str| {
        let (app, token, uri) = (configured.clone(), token.to_owned(), rebuild_uri.clone());
        async move { call(&app, Method::POST, &uri, &token, None).await }
    };
    assert_eq!(rebuild_as(&trustee_token).await.0, StatusCode::CONFLICT);
    // The stored vault stands for the one FORDEFI_ROLES mapped when the action failed.
    sqlx::query(
        "UPDATE trustee_actions SET status = 'rebuild_needed', vault_id = 'old-vault',
             vault_address = 'GOLDVAULT' WHERE id = $1",
    )
    .bind(Uuid::parse_str(first["id"].as_str().unwrap()).unwrap())
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(rebuild_as(&originator_token).await.0, StatusCode::NOT_FOUND);
    let (s, rebuilt) = rebuild_as(&trustee_token).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{rebuilt}");
    assert_eq!(
        (
            &rebuilt["status"],
            &rebuilt["rebuild_of"],
            &rebuilt["params"],
            &rebuilt["vault_id"],
            &rebuilt["vault_address"]
        ),
        (
            &json!("queued"),
            &first["id"],
            &first["params"],
            &json!(vault_id.to_string()),
            &json!(address.as_str())
        ),
        "the rebuild goes to the role's vault in the current FORDEFI_ROLES"
    );
    assert_eq!(rebuild_as(&trustee_token).await.1["id"], rebuilt["id"]);

    let economics = json!({ "borrower_ref": "ab".repeat(32), "original_facility_size": "1000",
        "original_senior_tranche": "800", "original_equity_tranche": "200",
        "original_offtaker_price": "5", "senior_interest_rate": 120_000,
        "origination_date": 1, "original_maturity_date": 2 });
    let loan_calls = [
        (
            "close_loan",
            json!({ "loan_id": 1, "reason": "ScheduledMaturity" }),
        ),
        ("register_deal", json!({ "loan_id": 1 })),
    ];
    let mut bad_economics = economics.clone();
    bad_economics["original_senior_tranche"] = json!("-1");
    let bad_calls = [
        (
            "draw_loan",
            json!({ "mode": "execute", "metadata_uri": "ipfs://d", "economics": bad_economics }),
        ),
        (
            "draw_loan",
            json!({ "mode": "execute", "metadata_uri": "", "economics": economics }),
        ),
        (
            "rollover",
            json!({ "mode": "execute", "loan_id": 1, "new_rate_bps": u32::MAX, "new_maturity": 9 }),
        ),
        (
            "close_loan",
            json!({ "loan_id": 1, "reason": "OtherWriteDown" }),
        ),
        ("register_deal", json!({ "loan_id": 1, "extra": true })),
    ];
    let typed = |t: &str, params: &serde_json::Value, key: &str| json!({ "chain_id": 99_000_001, "type": t, "params": params, "idempotency_key": key });
    for (t, params) in &loan_calls {
        let (s, a) = post(&configured, &trustee_token, typed(t, params, t)).await;
        assert_eq!(
            (s, &a["status"], &a["role"]),
            (StatusCode::ACCEPTED, &json!("queued"), &json!("trustee")),
            "{t}"
        );
        let (s, _) = post(&configured, &originator_token, typed(t, params, t)).await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{t}: wrong role");
    }
    for (t, params) in &bad_calls {
        let (s, _) = post(&configured, &trustee_token, typed(t, params, "bad")).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{t} {params}");
    }

    let draw = json!({ "mode": "schedule", "metadata_uri": "ipfs://d", "economics": economics });
    let (s, _) = post(
        &configured,
        &trustee_token,
        typed("draw_loan", &draw, "draw"),
    )
    .await;
    assert_eq!(
        s,
        StatusCode::FORBIDDEN,
        "draw_loan belongs to the Risk Council"
    );

    replace(
        &pool,
        &snap(
            &[
                member(&trustee_email, "pipeline-trustee"),
                member(&originator_email, "pipeline-originator"),
            ],
            &[],
        ),
    )
    .await
    .unwrap();
    assert_eq!(
        post(&configured, &trustee_token, submit("k7", 7)).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(rebuild_as(&trustee_token).await.0, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn risk_council_actions_need_the_risk_council_role_and_valid_params() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let _table = TABLE.lock().await;
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let tag = Uuid::new_v4().simple().to_string();
    let (rc_email, trustee_email) = (
        format!("rc-r-{tag}@example.com"),
        format!("rc-t-{tag}@example.com"),
    );
    let rc = account(&pool, &rc_email, true).await;
    let trustee = account(&pool, &trustee_email, true).await;
    let (rc_vault, trustee_vault) = (Uuid::new_v4(), Uuid::new_v4());
    let rc_address = stellar_strkey::ed25519::PublicKey([8; 32]).to_string();
    let trustee_address = stellar_strkey::ed25519::PublicKey([9; 32]).to_string();
    let roles = format!(
        r#"{{ "risk_council": {{ "group": "pipeline-risk-council", "app_roles": ["trustee"],
              "vaults": {{ "99000001": {{ "vault_id": "{rc_vault}", "vault_address": "{rc_address}" }} }} }},
             "trustee": {{ "group": "pipeline-trustee", "app_roles": ["trustee"],
              "vaults": {{ "99000001": {{ "vault_id": "{trustee_vault}", "vault_address": "{trustee_address}" }} }} }} }}"#
    );
    let mut s = state(pool.clone(), config(&[("FORDEFI_ROLES", roles.as_str())]));
    s.chains = vec![pipeline_api::config::ConfiguredChain {
        chain_id: 99_000_001,
        kind: shared::chains::ChainKind::Stellar,
    }];
    let app = pipeline_api::routes::trustee_actions::router().with_state(Arc::new(s));
    replace(
        &pool,
        &snap(
            &[],
            &[
                vault(&rc_email, &rc_vault.to_string()),
                vault(&trustee_email, &trustee_vault.to_string()),
            ],
        ),
    )
    .await
    .unwrap();
    let k = keys();
    let (rc_token, trustee_token) = (
        k.issue_email_token(rc, vec![]).unwrap(),
        k.issue_email_token(trustee, vec![]).unwrap(),
    );
    let post = |token: &str, key: &str, t: &str, params: serde_json::Value| {
        let (app, token) = (app.clone(), token.to_owned());
        let body =
            json!({ "chain_id": 99_000_001, "type": t, "idempotency_key": key, "params": params });
        async move { call(&app, Method::POST, "/trustee/actions", &token, Some(body)).await }
    };

    let schedule =
        json!({ "mode": "schedule", "loan_id": 3, "rate_bps": 1450, "maturity": 1_900_000_000u64 });
    let (st, a) = post(&rc_token, "r1", "amend_economics", schedule.clone()).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{a}");
    let amend_id = a["id"].clone();
    assert_eq!(
        (&a["role"], &a["vault_id"], &a["params"]),
        (
            &json!("risk_council"),
            &json!(rc_vault.to_string()),
            &schedule
        )
    );
    let (st, a) = post(
        &rc_token,
        "r2",
        "set_default",
        json!({ "mode": "execute", "loan_id": 3 }),
    )
    .await;
    assert_eq!(
        (st, &a["status"]),
        (StatusCode::ACCEPTED, &json!("queued")),
        "{a}"
    );
    let default_id = a["id"].clone();

    assert_eq!(
        post(
            &trustee_token,
            "t1",
            "set_default",
            json!({ "mode": "execute", "loan_id": 3 })
        )
        .await
        .0,
        StatusCode::FORBIDDEN,
        "the trustee role may not act for the Risk Council"
    );
    assert_eq!(
        post(
            &rc_token,
            "r3",
            "update_mutable",
            json!({ "loan_id": 3, "status": "WatchList", "metadata_uri": "ipfs://x" })
        )
        .await
        .0,
        StatusCode::FORBIDDEN,
        "the Risk Council may not update the lifecycle"
    );
    for (t, params) in [
        ("set_default", json!({ "loan_id": 3 })),
        ("cure", json!({ "mode": "cancel", "loan_id": 3 })),
        (
            "amend_economics",
            json!({ "mode": "schedule", "loan_id": 3, "rate_bps": 10_001, "maturity": 1 }),
        ),
        (
            "write_down",
            json!({ "mode": "schedule", "loan_id": 3, "amount": "0" }),
        ),
        (
            "close_defaulted",
            json!({ "mode": "execute", "loan_id": 3, "reason": "Default", "extra": 1 }),
        ),
        (
            "reverse_disburse",
            json!({ "mode": "execute", "loan_id": 3 }),
        ),
    ] {
        let (st, body) = post(&rc_token, "bad", t, params.clone()).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{t} {params}: {body}");
    }

    let economics = json!({ "borrower_ref": "ab".repeat(32), "original_facility_size": "1000",
        "original_senior_tranche": "800", "original_equity_tranche": "200",
        "original_offtaker_price": "5", "senior_interest_rate": 120_000,
        "origination_date": 1, "original_maturity_date": 2 });
    let draw =
        |mode: &str| json!({ "mode": mode, "metadata_uri": "ipfs://d", "economics": economics });
    let (st, first) = post(&rc_token, "d1", "draw_loan", draw("schedule")).await;
    assert_eq!(
        (st, &first["role"]),
        (StatusCode::ACCEPTED, &json!("risk_council")),
        "{first}"
    );
    let (st, again) = post(&rc_token, "d2", "draw_loan", draw("schedule")).await;
    assert_eq!(st, StatusCode::CONFLICT, "second open schedule: {again}");
    // A done schedule may have expired on chain: a new schedule is accepted.
    sqlx::query("UPDATE trustee_actions SET status = 'done' WHERE id = $1")
        .bind(first["id"].as_str().unwrap().parse::<Uuid>().unwrap())
        .execute(&pool)
        .await
        .unwrap();
    let (st, resched) = post(&rc_token, "d2b", "draw_loan", draw("schedule")).await;
    assert_eq!(st, StatusCode::ACCEPTED, "reschedule after done: {resched}");
    let (st, exec) = post(&rc_token, "d3", "draw_loan", draw("execute")).await;
    assert_eq!(
        st,
        StatusCode::ACCEPTED,
        "execute follows its schedule: {exec}"
    );
    // A second open execute of the same metadata_uri would mint twice: refused, while the
    // caller's idempotent retry returns the first; a failed execute no longer blocks.
    let (st, again) = post(&rc_token, "d4", "draw_loan", draw("execute")).await;
    assert_eq!(st, StatusCode::CONFLICT, "second open execute: {again}");
    let (st, retry) = post(&rc_token, "d3", "draw_loan", draw("execute")).await;
    assert_eq!(
        (st, &retry["id"]),
        (StatusCode::ACCEPTED, &exec["id"]),
        "{retry}"
    );
    let exec_id: Uuid = exec["id"].as_str().unwrap().parse().unwrap();
    sqlx::query("UPDATE trustee_actions SET status = 'failed' WHERE id = $1")
        .bind(exec_id)
        .execute(&pool)
        .await
        .unwrap();
    let (st, after) = post(&rc_token, "d5", "draw_loan", draw("execute")).await;
    assert_eq!(
        st,
        StatusCode::ACCEPTED,
        "a failed execute does not block: {after}"
    );
    assert_ne!(after["id"], exec["id"]);
    // Unlike a done schedule, a done execute has minted: it keeps blocking a new execute.
    sqlx::query("UPDATE trustee_actions SET status = 'done' WHERE id = $1")
        .bind(after["id"].as_str().unwrap().parse::<Uuid>().unwrap())
        .execute(&pool)
        .await
        .unwrap();
    let (st, twice) = post(&rc_token, "d6", "draw_loan", draw("execute")).await;
    assert_eq!(
        st,
        StatusCode::CONFLICT,
        "execute after a done execute: {twice}"
    );
    let roll = json!({ "mode": "schedule", "loan_id": 1, "new_rate_bps": 1250, "new_maturity": 9 });
    let (st, _) = post(&rc_token, "ro1", "rollover", roll.clone()).await;
    assert_eq!(st, StatusCode::ACCEPTED);
    let (st, _) = post(&trustee_token, "ro2", "rollover", roll).await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    let (st, vaults) = call(&app, Method::GET, "/trustee/vaults", &rc_token, None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        vaults,
        json!([{ "role": "risk_council", "chain_id": 99_000_001, "vault_address": rc_address.as_str() }])
    );

    let member_email = format!("rc-m-{tag}@example.com");
    let rc2 = account(&pool, &member_email, true).await;
    replace(
        &pool,
        &snap(
            &[],
            &[
                vault(&rc_email, &rc_vault.to_string()),
                vault(&member_email, &rc_vault.to_string()),
                vault(&trustee_email, &trustee_vault.to_string()),
            ],
        ),
    )
    .await
    .unwrap();
    let member_token = k.issue_email_token(rc2, vec![]).unwrap();
    let in_flight = |token: &str| {
        let (app, token) = (app.clone(), token.to_owned());
        async move {
            call(
                &app,
                Method::GET,
                "/trustee/actions/in-flight?chain_id=99000001",
                &token,
                None,
            )
            .await
        }
    };
    let ours = |list: &serde_json::Value| -> Vec<serde_json::Value> {
        list.as_array()
            .unwrap()
            .iter()
            .filter(|a| a["id"] == amend_id || a["id"] == default_id)
            .cloned()
            .collect()
    };
    let (st, seen) = in_flight(&member_token).await;
    assert_eq!(st, StatusCode::OK, "{seen}");
    let seen = ours(&seen);
    assert_eq!(
        seen.iter().map(|a| &a["id"]).collect::<Vec<_>>(),
        [&amend_id, &default_id],
        "another Risk Council member sees the first member's queued actions"
    );
    assert_eq!(
        (&seen[1]["type"], &seen[1]["params"]["mode"]),
        (&json!("set_default"), &json!("execute"))
    );
    assert!(seen[0].get("created_by").is_none() && seen[0].get("idempotency_key").is_none());
    assert!(ours(&in_flight(&trustee_token).await.1).is_empty());
    let wallet = k
        .issue_wallet_token("0xabc", 1, rc2, vec!["trustee".into()])
        .unwrap();
    assert_eq!(in_flight(&wallet).await.0, StatusCode::FORBIDDEN);

    let done = |id: &serde_json::Value| {
        let (pool, id) = (pool.clone(), id.as_str().unwrap().parse::<Uuid>().unwrap());
        async move {
            sqlx::query("UPDATE trustee_actions SET status = 'done' WHERE id = $1")
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
        }
    };
    let scheduled = |token: &str| {
        let (app, token) = (app.clone(), token.to_owned());
        async move {
            let uri = "/trustee/actions/scheduled?chain_id=99000001";
            let (st, list) = call(&app, Method::GET, uri, &token, None).await;
            assert_eq!(st, StatusCode::OK, "{list}");
            ours(&list)
        }
    };
    done(&amend_id).await;
    done(&default_id).await;
    let seen = scheduled(&member_token).await;
    assert_eq!(
        seen.iter().map(|a| &a["id"]).collect::<Vec<_>>(),
        [&amend_id],
        "another member sees the first member's done schedule, not its execute"
    );
    assert!(seen[0].get("created_by").is_none());
    assert!(scheduled(&trustee_token).await.is_empty());
    let mut execute = schedule.clone();
    execute["mode"] = json!("execute");
    let (st, a) = post(&rc_token, "r4", "amend_economics", execute).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{a}");
    assert_eq!(
        scheduled(&member_token).await.len(),
        1,
        "a queued execute consumes nothing"
    );
    done(&a["id"]).await;
    assert!(
        scheduled(&member_token).await.is_empty(),
        "a done execute of the same call consumes the schedule"
    );
}
