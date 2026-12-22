// spec: docs/product-specs/loan-security-state.md#api-contract
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::{Arc, LazyLock};

use axum::body::{to_bytes, Body};
use axum::http::{Method, Request, StatusCode};
use bigdecimal::num_bigint::BigInt;
use bigdecimal::BigDecimal;
use chrono::{TimeZone, Utc};
use pipeline_api::config::ConfiguredChain;
use pipeline_api::error::ApiError;
use pipeline_api::routes::loan_security::{
    self, parse_loan_id, resolve_security_registry, security_log_contracts, LoanSecurityDoc,
};
use pipeline_api::security_state::{
    build_security_response, mark_price_pairs, needs_concentrate_inputs, MarkInputs,
};
use pipeline_api::AppState;
use serde_json::{json, Value};
use shared::chains::ChainKind;
use shared::contract_logs_repo::ContractLogsRepo;
use shared::kyc_repo::KycRepo;
use shared::position_repo::PositionRepo;
use shared::security_marks::{CommodityMap, MarkSettings};
use shared::security_registry::{
    ConsentRow, DocRow, InspectionRow, LotRow, MarginCallEventRow, RecordRow, RegistryStateRow,
    SecurityChainParams, TermsRow, ValuationRow, EVM_SECURITY_PARAMS, STELLAR_SECURITY_PARAMS,
};
use shared::security_registry_repo::{LoanSecurityRows, SaleRepaymentRow};
use tower::ServiceExt;
use utoipa::OpenApi;

const EVM: ConfiguredChain = ConfiguredChain {
    chain_id: 1,
    kind: ChainKind::Evm,
};
const STELLAR: ConfiguredChain = ConfiguredChain {
    chain_id: 99_000_001,
    kind: ChainKind::Stellar,
};
const STELLAR_OTHER: ConfiguredChain = ConfiguredChain {
    chain_id: 99_000_002,
    kind: ChainKind::Stellar,
};
const REGISTRY: &str = "CDTUMAT6QBBPUZQFTZWMPHXHVQSLPUWRPDHKVQEMEF2YKCV4QTSCSQVN";
const EVM_REGISTRY: &str = "0xB51E7f13420D106946376A67Fe5921C63B09BE15";
const EVM_NFT: &str = "0xf64302337Ad1F5A66b5f023F8ffd26074a68bA09";
const LOAN_REGISTRY: &str = "CBN4P3NYJQKMRQ5EKMYLY26TBOJRT2CRW4SUTHZFQ2HAK3KXHDIZTLCX";
const NOW: u64 = 1_762_400_000;
const UNIT: i128 = 10_000_000;
const U6: i128 = 1_000_000;

fn make_test_state(security: HashMap<i64, String>) -> AppState {
    let pool = sqlx::PgPool::connect_lazy("postgres://localhost/test").unwrap();

    AppState {
        pool: pool.clone(),
        kyc_repo: KycRepo::new(pool.clone()),
        position_repo: PositionRepo::new(pool.clone()),
        contract_logs_repo: ContractLogsRepo::new(pool.clone()),
        default_chain_id: 1,
        chains: vec![EVM, STELLAR],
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
        security_registry_addresses: security,
        security_record_nft_addresses: HashMap::new(),
        plusd_addresses: HashMap::new(),
        security_marks: shared::security_marks::MarkSettings::default(),
        screening: shared::screening::ScreeningConfig::default(),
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
        password_reset: pipeline_api::password_reset::PasswordResetConfig {
            app_base_url: pipeline_api::password_reset::DEV_APP_BASE_URL.to_owned(),
            ttl_minutes: pipeline_api::password_reset::DEFAULT_PASSWORD_RESET_TTL_MINUTES,
        },
        fordefi_roles: None,
        stellar_tx: std::collections::HashMap::new(),
    }
}

fn registries() -> HashMap<i64, String> {
    HashMap::from([(STELLAR.chain_id, REGISTRY.to_owned())])
}

fn not_found_message(err: ApiError) -> String {
    match err {
        ApiError::NotFound(m) => m,
        other => panic!("expected NotFound, got {other:?}"),
    }
}

async fn get(state: AppState, uri: &str) -> (StatusCode, Vec<u8>) {
    let app = axum::Router::new()
        .nest("/v1", loan_security::router())
        .with_state(Arc::new(state));
    let req = Request::builder()
        .method(Method::GET)
        .uri(uri)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    let status = resp.status();
    let body = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    (status, body.to_vec())
}

fn dec(n: i128) -> BigDecimal {
    BigDecimal::from_str(&n.to_string()).unwrap()
}

fn terms() -> TermsRow {
    TermsRow {
        loan_id: 7,
        advance_ratio_bps: 8000,
        margin_call_ratio_bps: 8500,
        cure_period: dec(604_800),
        price_stale_after: dec(86_400),
        payment_term: "Lc".to_owned(),
        grace_period: dec(0),
        default_rate: 0,
        attestation_interval: dec(0),
        inspection_interval: dec(0),
        tolerance_bps: 200,
        grade_tolerance_bps: 100,
        margin_call_at: dec(0),
        set_ledger: Some(123),
        complete: true,
        default_ratio_bps: None,
        originator_fee_rate: None,
        default_breach_at: None,
    }
}

fn valuation_row(ltv_bps: i64, counted_records: Value) -> ValuationRow {
    ValuationRow {
        loan_id: 7,
        value: dec(12_500 * UNIT),
        stale_value: dec(0),
        flagged_value: dec(0),
        debt: dec(8_000 * UNIT),
        coverage_bps: 15_625,
        ltv_bps,
        margin_call_at: dec(0),
        cure_by: dec(0),
        price_stale: false,
        counted_records,
        detail_ledger: 500,
        loan_registry: LOAN_REGISTRY.to_owned(),
        outstanding: dec(7_900 * UNIT),
        accrued_interest: dec(100 * UNIT),
        money_ledger: 501,
        source_log_id: 40,
        default_breach_at: None,
    }
}

fn fetched_at() -> chrono::DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 11, 6, 12, 0, 0).unwrap()
}

fn record(id: i64, protection: &str, status: &str) -> RecordRow {
    RecordRow {
        record_id: id,
        loan_id: 7,
        lot_id: id,
        protection: protection.to_owned(),
        status: status.to_owned(),
        perfected_at: Some(dec(i128::from(NOW) - 1_000)),
        attested_at: Some(dec(i128::from(NOW) - 1_000)),
        mark_value_per_unit: Some(dec(UNIT)),
        mark_at: Some(dec(i128::from(NOW) - 100)),
        complete: true,
        ..RecordRow::default()
    }
}

fn counted_entry(id: u32, qty: i128, vpu: i128) -> Value {
    json!({
        "record_id": id,
        "counted_quantity": qty.to_string(),
        "value_per_unit": vpu.to_string(),
        "mark_at": (NOW - 100).to_string(),
        "stale": false,
        "flagged": false
    })
}

fn base_rows() -> LoanSecurityRows {
    LoanSecurityRows {
        terms: Some(terms()),
        records: vec![record(1, "WarehousePledge", "Active")],
        lots: vec![LotRow {
            lot_id: 1,
            loan_id: 7,
            latest_inspection_id: None,
            latest_inspected_at: None,
            latest_quantity: None,
            complete: true,
        }],
        registry: Some((
            RegistryStateRow {
                paused: Some(false),
                inspectors: Some(json!(["GINSPECTOR"])),
                loan_registry: Some(LOAN_REGISTRY.to_owned()),
            },
            100,
        )),
        valuation: Some((
            valuation_row(6400, json!([counted_entry(1, 1_000 * UNIT, 2 * UNIT)])),
            fetched_at(),
        )),
        sr_log_id: 90,
        valuation_log_id: 40,
        ..LoanSecurityRows::default()
    }
}

fn build_on(
    chain: ConfiguredChain,
    params: &SecurityChainParams,
    contract: &str,
    rows: &LoanSecurityRows,
    status: Option<&str>,
) -> Value {
    let mut rows = rows.clone();
    rows.loan_status = status.map(str::to_owned);
    serde_json::to_value(build_security_response(
        chain.chain_id,
        params,
        contract,
        "7",
        &rows,
        NOW,
        &MarkInputs::default(),
    ))
    .unwrap()
}

fn build(rows: &LoanSecurityRows, status: Option<&str>) -> Value {
    build_on(STELLAR, &STELLAR_SECURITY_PARAMS, REGISTRY, rows, status)
}

fn build_evm(rows: &LoanSecurityRows, status: Option<&str>) -> Value {
    build_on(EVM, &EVM_SECURITY_PARAMS, EVM_REGISTRY, rows, status)
}

fn sqlx_dec(digits: i64, scale: i64) -> BigDecimal {
    BigDecimal::new(BigInt::from(digits), scale)
}

fn margin_event(block: i64, kind: &str, ltv: i64, cure_by: Option<i128>) -> MarginCallEventRow {
    MarginCallEventRow {
        block_number: block,
        log_index: 0,
        loan_id: 7,
        kind: kind.to_owned(),
        ltv_bps: ltv,
        margin_call_ratio_bps: Some(8500),
        cure_by: cure_by.map(dec),
        block_timestamp: i64::try_from(NOW).unwrap() - 5_000 + block,
        tx_hash: format!("tx{block}"),
        default_ratio_bps: None,
    }
}

fn open_call_rows(ltv: i64, cure_by: i128) -> LoanSecurityRows {
    let mut rows = base_rows();
    let at = i128::from(NOW) - 5_000 + 10;
    rows.terms.as_mut().unwrap().margin_call_at = dec(at);
    rows.margin_events = vec![margin_event(10, "open", 9000, Some(cure_by))];
    let (v, _) = rows.valuation.as_mut().unwrap();
    v.ltv_bps = ltv;
    v.margin_call_at = dec(at);
    v.cure_by = dec(at + 604_800);
    rows
}

fn evm_registries() -> HashMap<i64, String> {
    HashMap::from([(EVM.chain_id, EVM_REGISTRY.to_owned())])
}

fn evm_nfts() -> HashMap<i64, String> {
    HashMap::from([(EVM.chain_id, EVM_NFT.to_owned())])
}

#[test]
fn an_unconfigured_evm_chain_has_no_security_registry() {
    let err = resolve_security_registry(EVM, &registries()).unwrap_err();
    assert_eq!(not_found_message(err), "security_registry_not_configured");
}

#[test]
fn a_configured_evm_chain_resolves() {
    assert_eq!(
        resolve_security_registry(EVM, &evm_registries()).unwrap(),
        EVM_REGISTRY
    );
}

#[test]
fn the_log_contracts_are_the_registry_plus_the_chains_record_nft() {
    assert_eq!(
        security_log_contracts(STELLAR, REGISTRY, &HashMap::new()),
        [REGISTRY]
    );
    assert_eq!(
        security_log_contracts(STELLAR, REGISTRY, &evm_nfts()),
        [REGISTRY]
    );
    assert_eq!(
        security_log_contracts(EVM, EVM_REGISTRY, &evm_nfts()),
        [EVM_REGISTRY, EVM_NFT]
    );
    assert_eq!(
        security_log_contracts(EVM, EVM_REGISTRY, &HashMap::new()),
        [EVM_REGISTRY]
    );
}

#[test]
fn an_unconfigured_stellar_chain_has_no_security_registry() {
    let err = resolve_security_registry(STELLAR_OTHER, &registries()).unwrap_err();
    assert_eq!(not_found_message(err), "security_registry_not_configured");
}

#[test]
fn a_configured_stellar_chain_resolves() {
    assert_eq!(
        resolve_security_registry(STELLAR, &registries()).unwrap(),
        REGISTRY
    );
}

#[test]
fn loan_ids_are_plain_u32() {
    assert_eq!(parse_loan_id("7").unwrap(), 7);
    assert_eq!(parse_loan_id(" 7 ").unwrap(), 7);
    for bad in ["", "abc", "-1", "1.5", "1e9", "99999999999", "1e999999999"] {
        assert!(
            matches!(parse_loan_id(bad), Err(ApiError::BadRequest(_))),
            "{bad}"
        );
    }
}

#[tokio::test]
async fn an_evm_chain_is_404_security_registry_not_configured() {
    let (status, body) = get(
        make_test_state(registries()),
        "/v1/loan-book/7/security?chain_id=1",
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v, json!({"error": "security_registry_not_configured"}));
}

#[tokio::test]
async fn a_missing_or_unknown_chain_id_is_400() {
    for uri in [
        "/v1/loan-book/7/security",
        "/v1/loan-book/7/security?chain_id=abc",
        "/v1/loan-book/7/security?chain_id=5",
    ] {
        let (status, _) = get(make_test_state(registries()), uri).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{uri}");
    }
}

#[tokio::test]
async fn a_malformed_loan_id_is_400_before_any_database_access() {
    for id in ["abc", "1e999999999", "-3"] {
        let (status, _) = get(
            make_test_state(registries()),
            &format!("/v1/loan-book/{id}/security?chain_id=99000001"),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{id}");
    }
}

#[test]
fn the_openapi_document_lists_the_route_and_its_refusals() {
    let doc = serde_json::to_value(LoanSecurityDoc::openapi()).unwrap();
    let get = &doc["paths"]["/v1/loan-book/{loan_id}/security"]["get"];
    assert!(get.is_object());
    for status in ["200", "400", "404", "500"] {
        assert!(get["responses"].get(status).is_some(), "missing {status}");
    }
    assert!(get.get("security").is_none());
    let schemas = &doc["components"]["schemas"];
    assert!(schemas.get("DefaultBreachDto").is_some());
    assert!(schemas.get("DefaultBreachEventDto").is_some());
    assert!(schemas["LoanSecurityResponse"]["properties"]
        .get("default_breach")
        .is_some());
    for key in ["default_ratio_bps", "originator_fee_rate"] {
        assert!(schemas["SecurityTermsDto"]["properties"].get(key).is_some());
    }
}

#[test]
fn empty_rows_give_empty_state() {
    let v = build(&LoanSecurityRows::default(), None);
    assert!(v["terms"].is_null());
    assert!(v["valuation"].is_null());
    assert!(v["margin_call"].is_null());
    assert!(v["prices"].is_null());
    assert_eq!(v["records"], json!([]));
    assert_eq!(v["extension_consents"], json!([]));
    assert_eq!(v["inspectors"], json!([]));
    assert!(v["loan_status"].is_null());
    assert_eq!(v["refresh_pending"], false);
    assert_eq!(v["loan_id"], "7");
    assert_eq!(v["now"], NOW.to_string());
    assert_eq!(v["security_registry"], REGISTRY);
}

#[test]
fn valuation_fields_are_read_verbatim_from_the_snapshot() {
    let mut rows = base_rows();
    let (val, _) = rows.valuation.as_mut().unwrap();
    val.ltv_bps = i64::from(u32::MAX);
    val.coverage_bps = i64::from(u32::MAX);
    val.debt = dec(0);
    val.value = dec(0);
    let v = build(&rows, Some("Performing"));
    let val = &v["valuation"];
    assert_eq!(val["ltv_bps"], json!(4_294_967_295_u64));
    assert!(val["ltv_bps"].is_number());
    assert_eq!(val["coverage_bps"], json!(4_294_967_295_u64));
    assert_eq!(val["value"], "0.0000000");
    assert_eq!(val["debt"], "0.0000000");
    assert_eq!(val["outstanding"], "7900.0000000");
    assert_eq!(val["accrued_interest"], "100.0000000");
    assert_eq!(val["as_of"]["detail_ledger"], 500);
    assert_eq!(val["as_of"]["money_ledger"], 501);
    assert_eq!(val["as_of"]["fetched_at"], "2026-11-06T12:00:00Z");
    assert_eq!(v["loan_status"], "Performing");
}

#[test]
fn amounts_are_plain_7dp_strings_without_exponent() {
    let mut rows = base_rows();
    let (val, _) = rows.valuation.as_mut().unwrap();
    val.value = BigDecimal::from_str("123456789012345678901234567890").unwrap();
    let v = build(&rows, None);
    assert_eq!(v["valuation"]["value"], "12345678901234567890123.4567890");
}

#[test]
fn terms_are_served_with_string_durations_and_numeric_bps() {
    let v = build(&base_rows(), None);
    let t = &v["terms"];
    assert_eq!(t["advance_ratio_bps"], 8000);
    assert_eq!(t["margin_call_ratio_bps"], 8500);
    assert_eq!(t["cure_period"], "604800");
    assert_eq!(t["price_stale_after"], "86400");
    assert_eq!(t["payment_term"], "Lc");
    assert_eq!(t["set_ledger"], 123);
    assert_eq!(t["complete"], true);
    assert_eq!(v["paused"], false);
    assert_eq!(v["inspectors"], json!(["GINSPECTOR"]));
}

#[test]
fn a_record_valuation_joins_counted_records_by_record_id() {
    let mut rows = base_rows();
    rows.records.push(record(2, "InsuranceLossPayee", "Active"));
    rows.records.push(record(3, "EndorsedBl", "Released"));
    let v = build(&rows, None);
    let r1 = &v["records"][0]["valuation"];
    assert_eq!(r1["counted_quantity"], "1000.0000000");
    assert_eq!(r1["value_per_unit"], "2.0000000");
    assert_eq!(r1["value"], "2000.0000000");
    assert_eq!(r1["mark_at"], (NOW - 100).to_string());
    assert_eq!(r1["stale"], false);
    assert!(v["records"][1]["valuation"].is_null());
    assert!(v["records"][2]["valuation"].is_null());
}

#[test]
fn per_record_goods_value_floors_and_other_value_is_the_quantity() {
    let mut rows = base_rows();
    rows.records = vec![
        record(1, "WarehousePledge", "Active"),
        record(2, "CashCover", "Active"),
    ];
    rows.valuation.as_mut().unwrap().0.counted_records = json!([
        counted_entry(1, 1, 5_000_000),
        counted_entry(2, 33 * UNIT, 0)
    ]);
    let v = build(&rows, None);
    assert_eq!(v["records"][0]["valuation"]["value"], "0.0000000");
    assert_eq!(v["records"][1]["valuation"]["value"], "33.0000000");
}

#[test]
fn counts_toward_value_follows_status_and_protection() {
    let mut rows = base_rows();
    rows.records.clear();
    let mut expected = Vec::new();
    for (i, (status, protection, counts)) in [
        ("Active", "WarehousePledge", true),
        ("Active", "EndorsedBl", true),
        ("Active", "CashCover", true),
        ("Active", "InsuranceLossPayee", false),
        ("PendingPerfection", "WarehousePledge", false),
        ("Released", "WarehousePledge", false),
        ("Enforced", "EndorsedBl", false),
    ]
    .into_iter()
    .enumerate()
    {
        rows.records
            .push(record(i64::try_from(i).unwrap() + 1, protection, status));
        expected.push(counts);
    }
    let v = build(&rows, None);
    for (i, counts) in expected.into_iter().enumerate() {
        assert_eq!(v["records"][i]["counts_toward_value"], counts, "{i}");
    }
}

#[test]
fn open_means_not_released_and_not_enforced() {
    let mut rows = base_rows();
    rows.records = vec![
        record(1, "WarehousePledge", "Active"),
        record(2, "WarehousePledge", "PendingPerfection"),
        record(3, "WarehousePledge", "Released"),
        record(4, "WarehousePledge", "Enforced"),
    ];
    let v = build(&rows, None);
    let open: Vec<bool> = (0..4)
        .map(|i| v["records"][i]["open"].as_bool().unwrap())
        .collect();
    assert_eq!(open, [true, true, false, false]);
}

#[test]
fn staleness_flags_are_null_for_non_active_records_and_computed_for_active() {
    let mut rows = base_rows();
    {
        let t = rows.terms.as_mut().unwrap();
        t.attestation_interval = dec(500);
        t.inspection_interval = dec(500);
    }
    rows.records = vec![
        record(1, "WarehousePledge", "Active"),
        record(2, "WarehousePledge", "Released"),
        record(3, "CashCover", "Active"),
    ];
    let v = build(&rows, None);
    assert_eq!(v["records"][0]["attestation_stale"], true);
    assert_eq!(v["records"][0]["inspection_stale"], true);
    assert!(v["records"][1]["attestation_stale"].is_null());
    assert!(v["records"][1]["inspection_stale"].is_null());
    assert_eq!(v["records"][2]["attestation_stale"], true);
    assert_eq!(v["records"][2]["inspection_stale"], false);
}

#[test]
fn the_lots_latest_inspection_resets_the_inspection_clock() {
    let mut rows = base_rows();
    rows.terms.as_mut().unwrap().inspection_interval = dec(500);
    rows.lots[0].latest_inspected_at = Some(dec(i128::from(NOW) - 10));
    rows.lots[0].latest_inspection_id = Some(2);
    let v = build(&rows, None);
    assert_eq!(v["records"][0]["inspection_stale"], false);
}

#[test]
fn mark_staleness_follows_the_price_stale_after_window() {
    let mut rows = base_rows();
    rows.records = vec![
        record(1, "WarehousePledge", "Active"),
        record(2, "WarehousePledge", "Active"),
        record(3, "CashCover", "Active"),
        record(4, "WarehousePledge", "Released"),
    ];
    rows.records[1].mark_at = Some(dec(i128::from(NOW) - 86_401));
    let v = build(&rows, None);
    assert_eq!(v["records"][0]["mark_stale"], false);
    assert_eq!(v["records"][1]["mark_stale"], true);
    assert_eq!(v["records"][2]["mark_stale"], false);
    assert_eq!(v["records"][3]["mark_stale"], false);
}

#[test]
fn an_unmarked_counted_goods_record_is_stale_and_ages_to_the_max() {
    let mut rows = base_rows();
    rows.records[0].mark_value_per_unit = None;
    rows.records[0].mark_at = None;
    let v = build(&rows, None);
    assert_eq!(v["records"][0]["mark_stale"], true);
    assert_eq!(v["prices"]["mark_age"], u64::MAX.to_string());
    assert_eq!(v["prices"]["price_stale"], true);
    assert!(v["records"][0]["mark"].is_null());
}

#[test]
fn prices_use_the_oldest_counted_goods_mark() {
    let mut rows = base_rows();
    rows.records = vec![
        record(1, "WarehousePledge", "Active"),
        record(2, "EndorsedBl", "Active"),
        record(3, "CashCover", "Active"),
    ];
    rows.records[1].mark_at = Some(dec(i128::from(NOW) - 900));
    let v = build(&rows, None);
    assert_eq!(v["prices"]["mark_age"], "900");
    assert_eq!(v["prices"]["price_stale"], false);
    let mut none = base_rows();
    none.records = vec![record(3, "CashCover", "Active")];
    assert_eq!(build(&none, None)["prices"]["mark_age"], "0");
}

#[test]
fn ltv_above_the_ratio_with_no_call_is_flagged() {
    let mut rows = base_rows();
    rows.valuation.as_mut().unwrap().0.ltv_bps = 9000;
    let v = build(&rows, Some("Performing"));
    assert_eq!(v["margin_call"]["ltv_above_ratio_no_onchain_call"], true);
    assert_eq!(v["margin_call"]["open"], false);
    assert_eq!(v["margin_call"]["open_call_curable"], false);
    assert_eq!(v["margin_call"]["cure_overdue"], false);
}

#[test]
fn ltv_equal_to_the_ratio_is_not_flagged() {
    let mut rows = base_rows();
    rows.valuation.as_mut().unwrap().0.ltv_bps = 8500;
    let v = build(&rows, None);
    assert_eq!(v["margin_call"]["ltv_above_ratio_no_onchain_call"], false);
}

#[test]
fn an_open_call_suppresses_the_no_call_flag() {
    let rows = open_call_rows(9000, 1);
    let v = build(&rows, None);
    assert_eq!(v["margin_call"]["ltv_above_ratio_no_onchain_call"], false);
    assert_eq!(v["margin_call"]["open"], true);
}

#[test]
fn without_a_valuation_the_margin_flags_are_false() {
    let mut rows = base_rows();
    rows.valuation = None;
    rows.records[0].status = "Active".to_owned();
    let v = build(&rows, None);
    assert!(v["valuation"].is_null());
    assert_eq!(v["margin_call"]["ltv_above_ratio_no_onchain_call"], false);
    assert_eq!(v["margin_call"]["open_call_curable"], false);
    assert!(v["records"][0]["valuation"].is_null());
    assert!(v["records"][0]["agent_release"].is_null());
}

#[test]
fn a_closed_loan_carries_no_ltv_alarm() {
    let mut rows = base_rows();
    rows.valuation.as_mut().unwrap().0.ltv_bps = 9000;
    let v = build(&rows, Some("Closed"));
    assert_eq!(v["margin_call"]["ltv_above_ratio_no_onchain_call"], false);
}

#[test]
fn cure_overdue_is_strictly_after_cure_by() {
    let cure_by = i128::from(NOW);
    let at = build(&open_call_rows(9000, cure_by), None);
    assert_eq!(at["margin_call"]["cure_overdue"], false);
    let after = build(&open_call_rows(9000, cure_by - 1), None);
    assert_eq!(after["margin_call"]["cure_overdue"], true);
    assert_eq!(after["margin_call"]["cure_by_source"], "event");
}

#[test]
fn an_open_call_is_curable_at_or_below_the_advance_ratio() {
    let curable = build(&open_call_rows(8000, 1), None);
    assert_eq!(curable["margin_call"]["open_call_curable"], true);
    let not = build(&open_call_rows(8001, 1), None);
    assert_eq!(not["margin_call"]["open_call_curable"], false);
}

#[test]
fn a_closed_loan_with_an_open_call_and_open_records_is_served_without_alarm() {
    let mut rows = open_call_rows(0, 1);
    {
        let (v, _) = rows.valuation.as_mut().unwrap();
        v.debt = dec(0);
        v.outstanding = dec(0);
        v.accrued_interest = dec(0);
        v.coverage_bps = i64::from(u32::MAX);
    }
    let v = build(&rows, Some("Closed"));
    assert_eq!(v["records"].as_array().unwrap().len(), 1);
    assert_eq!(v["records"][0]["open"], true);
    assert_eq!(v["records"][0]["agent_release"], "allowed");
    assert_eq!(v["margin_call"]["cure_overdue"], false);
    assert_eq!(v["margin_call"]["open"], false);
    assert_eq!(v["margin_call"]["open_call_curable"], false);
    assert_eq!(v["margin_call"]["ltv_above_ratio_no_onchain_call"], false);
}

#[test]
fn cure_by_comes_from_the_event_even_after_set_terms_changed_the_period() {
    let rows = open_call_rows(9000, 777);
    let v = build(&rows, None);
    assert_eq!(v["margin_call"]["cure_by"], "777");
    assert_eq!(v["margin_call"]["cure_by_source"], "event");
}

#[test]
fn cure_by_falls_back_to_the_snapshot_when_no_event_is_indexed() {
    let mut rows = open_call_rows(9000, 777);
    rows.margin_events.clear();
    let v = build(&rows, None);
    let at = i128::from(NOW) - 5_000 + 10;
    assert_eq!(v["margin_call"]["cure_by"], (at + 604_800).to_string());
    assert_eq!(v["margin_call"]["cure_by_source"], "coverage_detail");
}

#[test]
fn cure_by_is_null_when_neither_source_matches() {
    let mut rows = open_call_rows(9000, 777);
    rows.margin_events.clear();
    rows.valuation.as_mut().unwrap().0.margin_call_at = dec(1);
    let v = build(&rows, None);
    assert!(v["margin_call"]["cure_by"].is_null());
    assert!(v["margin_call"]["cure_by_source"].is_null());
    assert_eq!(v["margin_call"]["open"], true);
}

#[test]
fn without_a_call_there_is_no_cure_by() {
    let v = build(&base_rows(), None);
    assert!(v["margin_call"]["cure_by"].is_null());
    assert!(v["margin_call"]["opened_at"].is_null());
    assert!(v["margin_call"]["cure_by_source"].is_null());
}

#[test]
fn the_latest_event_of_each_kind_is_reported() {
    let mut rows = base_rows();
    rows.margin_events = vec![
        margin_event(1, "open", 9000, Some(10)),
        margin_event(2, "price_stale", 9100, None),
        margin_event(3, "cured", 7000, None),
        margin_event(4, "open", 9500, Some(20)),
        margin_event(5, "price_stale", 9700, None),
    ];
    let v = build(&rows, None);
    let mc = &v["margin_call"];
    assert_eq!(mc["last_margin_call_ltv_bps"], 9500);
    assert_eq!(mc["last_price_stale"]["ltv_bps"], 9700);
    assert_eq!(mc["events"].as_array().unwrap().len(), 5);
    assert_eq!(mc["events"][0]["kind"], "open");
    assert_eq!(mc["events"][0]["cure_by"], "10");
    assert!(mc["events"][1]["cure_by"].is_null());
    assert_eq!(mc["events"][4]["block_number"], 5);
}

#[test]
fn with_no_events_the_last_fields_are_null() {
    let v = build(&base_rows(), None);
    assert!(v["margin_call"]["last_margin_call_ltv_bps"].is_null());
    assert!(v["margin_call"]["last_price_stale"].is_null());
}

fn doc(record_id: i64, position: i32, kind: &str) -> DocRow {
    DocRow {
        record_id,
        position,
        loan_id: 7,
        kind: kind.to_owned(),
        sha256: format!("hash{position}"),
        source: "register".to_owned(),
        ledger: None,
    }
}

fn inspection(id: i64, record_id: i64) -> InspectionRow {
    InspectionRow {
        inspection_id: id,
        loan_id: 7,
        record_id,
        lot_id: record_id,
        inspector: "GINSPECTOR".to_owned(),
        kind: "StockCount".to_owned(),
        quantity: Some(dec(5 * UNIT)),
        complete: true,
        ..InspectionRow::default()
    }
}

#[test]
fn docs_and_inspections_keep_order_and_mark_the_lots_latest() {
    let mut rows = base_rows();
    rows.records.push(record(2, "WarehousePledge", "Active"));
    rows.docs = vec![
        doc(1, 0, "WarehouseReceipt"),
        doc(1, 1, "Invoice"),
        doc(2, 0, "Other"),
    ];
    rows.inspections = vec![inspection(1, 1), inspection(2, 1), inspection(3, 2)];
    rows.lots[0].latest_inspection_id = Some(2);
    let v = build(&rows, None);
    let r1 = &v["records"][0];
    assert_eq!(r1["docs"].as_array().unwrap().len(), 2);
    assert_eq!(r1["docs"][0]["kind"], "WarehouseReceipt");
    assert_eq!(r1["docs"][1]["position"], 1);
    assert_eq!(r1["inspections"][0]["inspection_id"], "1");
    assert_eq!(r1["inspections"][0]["is_lot_latest"], false);
    assert_eq!(r1["inspections"][1]["inspection_id"], "2");
    assert_eq!(r1["inspections"][1]["is_lot_latest"], true);
    assert_eq!(r1["inspections"][1]["quantity"], "5.0000000");
    assert_eq!(v["records"][1]["inspections"].as_array().unwrap().len(), 1);
    assert_eq!(v["records"][1]["inspections"][0]["is_lot_latest"], false);
    assert_eq!(r1["lot"]["latest_inspection_id"], "2");
}

#[test]
fn flagged_by_zero_or_absent_is_null() {
    for flagged in [None, Some(0)] {
        let mut rows = base_rows();
        rows.records[0].flagged_by = flagged;
        assert!(build(&rows, None)["records"][0]["flagged_by"].is_null());
    }
    let mut rows = base_rows();
    rows.records[0].flagged_by = Some(4);
    assert_eq!(build(&rows, None)["records"][0]["flagged_by"], "4");
}

fn repayment(sale: i64, repayment_id: i64, reversed_at: Option<i64>) -> SaleRepaymentRow {
    SaleRepaymentRow {
        params: json!({
            "loan_id": "7",
            "repayment_id": repayment_id.to_string(),
            "sale_id": sale.to_string(),
            "cash": (100 * UNIT).to_string(),
            "interest_minted": (5 * UNIT).to_string(),
            "fee_shares": "250000",
            "value_date": "1762300000",
            "ref_hash": "ab12"
        }),
        tx_hash: format!("tx{repayment_id}"),
        block_timestamp: 1_762_390_000,
        reversed_at,
    }
}

#[test]
fn repayments_attach_to_the_matching_record_only() {
    let mut rows = base_rows();
    rows.records.push(record(2, "WarehousePledge", "Enforced"));
    rows.repayments = vec![
        repayment(2, 3, None),
        repayment(2, 4, Some(1_762_395_000)),
        repayment(9, 5, None),
    ];
    let v = build(&rows, None);
    assert_eq!(v["records"][0]["repayments"], json!([]));
    let r = &v["records"][1]["repayments"];
    assert_eq!(r.as_array().unwrap().len(), 2);
    assert_eq!(r[0]["repayment_id"], "3");
    assert_eq!(r[0]["cash"], "100.0000000");
    assert_eq!(r[0]["interest_minted"], "5.0000000");
    assert_eq!(r[0]["fee_shares"], "0.0250000");
    assert_eq!(r[0]["value_date"], "1762300000");
    assert_eq!(r[0]["ref_hash"], "ab12");
    assert_eq!(r[0]["tx_hash"], "tx3");
    assert!(r[0]["reversed_at"].is_null());
    assert_eq!(r[1]["reversed_at"], "1762395000");
}

#[test]
fn a_repayment_with_unreadable_params_is_skipped() {
    let mut rows = base_rows();
    let mut bad = repayment(1, 3, None);
    bad.params["cash"] = json!("not-a-number");
    rows.repayments = vec![bad];
    assert_eq!(build(&rows, None)["records"][0]["repayments"], json!([]));
}

#[test]
fn refresh_pending_truth_table() {
    let mut rows = base_rows();
    assert_eq!(build(&rows, None)["refresh_pending"], false);

    rows.sr_log_id = 101;
    assert_eq!(build(&rows, None)["refresh_pending"], true);
    rows.sr_log_id = 100;
    assert_eq!(build(&rows, None)["refresh_pending"], false);

    rows.valuation_log_id = 41;
    assert_eq!(build(&rows, None)["refresh_pending"], true);
    rows.valuation_log_id = 40;

    rows.valuation = None;
    assert_eq!(build(&rows, None)["refresh_pending"], true);

    rows.terms = None;
    rows.records.clear();
    assert_eq!(build(&rows, None)["refresh_pending"], false);

    rows.registry = None;
    rows.sr_log_id = 1;
    assert_eq!(build(&rows, None)["refresh_pending"], true);
}

#[test]
fn malformed_counted_records_leave_record_valuations_null_without_failing() {
    for bad in [json!({"not": "an array"}), json!([{"record_id": 1}])] {
        let mut rows = base_rows();
        rows.valuation.as_mut().unwrap().0.counted_records = bad;
        let v = build(&rows, None);
        assert!(v["records"][0]["valuation"].is_null());
        assert!(v["records"][0]["agent_release"].is_null());
        assert!(v["valuation"].is_object());
    }
}

fn release_rows(outstanding: i128, counted: &Value) -> LoanSecurityRows {
    let mut rows = base_rows();
    rows.records = vec![
        record(1, "WarehousePledge", "Active"),
        record(2, "WarehousePledge", "Active"),
    ];
    let (v, _) = rows.valuation.as_mut().unwrap();
    v.outstanding = dec(outstanding);
    v.accrued_interest = dec(0);
    v.counted_records = counted.clone();
    rows
}

#[test]
fn agent_release_needs_consent_when_the_rest_cannot_carry_the_debt() {
    let counted = json!([
        counted_entry(1, 1_000 * UNIT, UNIT),
        counted_entry(2, 1_000 * UNIT, UNIT)
    ]);
    let v = build(&release_rows(1_600 * UNIT, &counted), None);
    assert_eq!(v["records"][0]["agent_release"], "needs_consent");
    assert_eq!(v["records"][1]["agent_release"], "needs_consent");
}

#[test]
fn agent_release_is_allowed_at_exactly_the_advance_ratio() {
    let counted = json!([
        counted_entry(1, 1_000 * UNIT, UNIT),
        counted_entry(2, 1_000 * UNIT, UNIT)
    ]);
    let v = build(&release_rows(800 * UNIT, &counted), None);
    assert_eq!(v["records"][0]["agent_release"], "allowed");
    let v = build(&release_rows(800 * UNIT + 1, &counted), None);
    assert_eq!(v["records"][0]["agent_release"], "needs_consent");
}

#[test]
fn agent_release_is_allowed_for_pending_perfection_loss_payee_and_zero_outstanding() {
    let counted = json!([counted_entry(1, 1_000 * UNIT, UNIT)]);
    let mut rows = release_rows(5_000 * UNIT, &counted);
    rows.records = vec![
        record(1, "WarehousePledge", "Active"),
        record(2, "WarehousePledge", "PendingPerfection"),
        record(3, "InsuranceLossPayee", "Active"),
    ];
    let v = build(&rows, None);
    assert_eq!(v["records"][0]["agent_release"], "needs_consent");
    assert_eq!(v["records"][1]["agent_release"], "allowed");
    assert_eq!(v["records"][2]["agent_release"], "allowed");
    let v = build(&release_rows(0, &counted), None);
    assert_eq!(v["records"][0]["agent_release"], "allowed");
}

#[test]
fn agent_release_is_null_for_a_closed_record() {
    let counted = json!([counted_entry(1, 1_000 * UNIT, UNIT)]);
    let mut rows = release_rows(0, &counted);
    rows.records = vec![record(1, "WarehousePledge", "Released")];
    assert!(build(&rows, None)["records"][0]["agent_release"].is_null());
}

#[test]
fn consents_are_served_in_position_order() {
    let mut rows = base_rows();
    rows.consents = vec![
        ConsentRow {
            loan_id: 7,
            position: 0,
            consent_hash: "aa".to_owned(),
            new_maturity: Some(dec(1_800_000_000)),
            ledger: Some(9),
            block_timestamp: Some(1_762_000_000),
        },
        ConsentRow {
            loan_id: 7,
            position: 1,
            consent_hash: "bb".to_owned(),
            new_maturity: None,
            ledger: None,
            block_timestamp: None,
        },
    ];
    let v = build(&rows, None);
    assert_eq!(v["extension_consents"][0]["consent_hash"], "aa");
    assert_eq!(v["extension_consents"][0]["new_maturity"], "1800000000");
    assert_eq!(v["extension_consents"][0]["at"], "1762000000");
    assert!(v["extension_consents"][1]["new_maturity"].is_null());
}

#[test]
fn a_record_mark_is_served_with_a_7dp_price() {
    let mut rows = base_rows();
    rows.records[0].mark_value_per_unit = Some(dec(25_000_000));
    rows.records[0].mark_benchmark = Some("LME".to_owned());
    rows.records[0].mark_report_hash = Some("ff".to_owned());
    let v = build(&rows, None);
    let m = &v["records"][0]["mark"];
    assert_eq!(m["value_per_unit"], "2.5000000");
    assert_eq!(m["benchmark"], "LME");
    assert_eq!(m["report_hash"], "ff");
    assert_eq!(m["at"], (NOW - 100).to_string());
}

#[test]
fn values_decoded_with_a_negative_exponent_are_served_correctly() {
    let mut rows = open_call_rows(9000, 1);
    {
        let t = rows.terms.as_mut().unwrap();
        t.margin_call_at = sqlx_dec(17_624, -5);
        t.cure_period = sqlx_dec(1, -6);
        t.attestation_interval = sqlx_dec(5, -2);
        t.inspection_interval = sqlx_dec(0, 0);
        t.price_stale_after = sqlx_dec(864, -2);
        let (v, _) = rows.valuation.as_mut().unwrap();
        v.debt = sqlx_dec(8, -10);
        v.value = sqlx_dec(125, -8);
        v.outstanding = sqlx_dec(79, -9);
        v.margin_call_at = sqlx_dec(17_624, -5);
        v.cure_by = sqlx_dec(17_624, -5);
    }
    rows.records[0].attested_at = Some(sqlx_dec(17_623, -5));
    rows.records[0].mark_at = Some(sqlx_dec(17_623, -5));
    rows.records[0].mark_value_per_unit = Some(sqlx_dec(1, -7));
    rows.margin_events.clear();
    let v = build(&rows, None);
    assert_eq!(v["terms"]["cure_period"], "1000000");
    assert_eq!(v["terms"]["attestation_interval"], "500");
    assert_eq!(v["valuation"]["debt"], "8000.0000000");
    assert_eq!(v["valuation"]["value"], "1250.0000000");
    assert_eq!(v["valuation"]["outstanding"], "7900.0000000");
    assert_eq!(v["records"][0]["mark"]["value_per_unit"], "1.0000000");
    assert_eq!(v["records"][0]["mark"]["at"], "1762300000");
    assert_eq!(v["margin_call"]["open"], true);
    assert_eq!(v["margin_call"]["opened_at"], "1762400000");
    assert_eq!(v["margin_call"]["cure_by"], "1762400000");
    assert_eq!(v["margin_call"]["cure_by_source"], "coverage_detail");
    assert_eq!(v["margin_call"]["cure_overdue"], false);
    assert_eq!(v["records"][0]["attestation_stale"], true);
    assert_eq!(v["records"][0]["mark_stale"], true);
    assert_eq!(v["prices"]["mark_age"], "100000");
    assert_eq!(v["prices"]["price_stale"], true);
}

#[test]
fn an_undecodable_number_makes_the_dependent_flags_null_not_zero() {
    let mut rows = base_rows();
    rows.terms.as_mut().unwrap().margin_call_at = sqlx_dec(1, -1_000_000);
    let v = build(&rows, None);
    let mc = &v["margin_call"];
    for key in [
        "open",
        "opened_at",
        "cure_overdue",
        "ltv_above_ratio_no_onchain_call",
        "open_call_curable",
    ] {
        assert!(mc[key].is_null(), "{key}");
    }

    let mut rows = base_rows();
    rows.terms.as_mut().unwrap().attestation_interval = sqlx_dec(1, -1_000_000);
    rows.terms.as_mut().unwrap().price_stale_after = sqlx_dec(1, -1_000_000);
    let v = build(&rows, None);
    assert!(v["terms"]["attestation_interval"].is_null());
    assert!(v["records"][0]["attestation_stale"].is_null());
    assert!(v["records"][0]["mark_stale"].is_null());
    assert!(v["prices"]["price_stale"].is_null());
    assert!(v["prices"]["mark_age"].is_string());

    let mut rows = base_rows();
    rows.terms.as_mut().unwrap().inspection_interval = dec(500);
    rows.records[0].perfected_at = Some(sqlx_dec(1, -1_000_000));
    assert!(build(&rows, None)["records"][0]["inspection_stale"].is_null());

    let mut rows = base_rows();
    rows.records[0].mark_at = Some(sqlx_dec(1, -1_000_000));
    let v = build(&rows, None);
    assert!(v["records"][0]["mark_stale"].is_null());
    assert!(v["prices"]["mark_age"].is_null());
    assert!(v["prices"]["price_stale"].is_null());
}

#[test]
fn a_counted_record_missing_from_the_projection_only_affects_itself() {
    let mut rows = base_rows();
    rows.records = vec![
        record(1, "WarehousePledge", "Active"),
        record(2, "WarehousePledge", "Active"),
    ];
    rows.valuation.as_mut().unwrap().0.counted_records = json!([
        counted_entry(1, 1_000 * UNIT, UNIT),
        counted_entry(2, 1_000 * UNIT, UNIT),
        counted_entry(9, 1_000 * UNIT, UNIT)
    ]);
    let v = build(&rows, None);
    assert_eq!(v["records"][0]["valuation"]["value"], "1000.0000000");
    assert_eq!(v["records"][1]["valuation"]["value"], "1000.0000000");
    assert!(v["records"][0]["agent_release"].is_null());
}

#[test]
fn one_unparsable_counted_entry_leaves_the_other_valuations_intact() {
    let mut rows = base_rows();
    rows.records = vec![
        record(1, "WarehousePledge", "Active"),
        record(2, "WarehousePledge", "Active"),
    ];
    rows.valuation.as_mut().unwrap().0.counted_records = json!([
        counted_entry(1, 1_000 * UNIT, UNIT),
        {"record_id": 2, "counted_quantity": "x", "value_per_unit": "1", "mark_at": "1", "stale": false, "flagged": false}
    ]);
    let v = build(&rows, None);
    assert_eq!(v["records"][0]["valuation"]["value"], "1000.0000000");
    assert!(v["records"][1]["valuation"].is_null());
    assert!(v["records"][0]["agent_release"].is_null());
}

#[test]
fn agent_release_short_circuits_before_the_snapshot_is_needed() {
    let mut rows = base_rows();
    rows.valuation = None;
    rows.records = vec![
        record(1, "WarehousePledge", "PendingPerfection"),
        record(2, "InsuranceLossPayee", "Active"),
        record(3, "WarehousePledge", "Active"),
    ];
    let v = build(&rows, None);
    assert_eq!(v["records"][0]["agent_release"], "allowed");
    assert_eq!(v["records"][1]["agent_release"], "allowed");
    assert!(v["records"][2]["agent_release"].is_null());

    let mut rows = base_rows();
    rows.valuation.as_mut().unwrap().0.counted_records = json!({"bad": true});
    rows.valuation.as_mut().unwrap().0.outstanding = dec(0);
    assert_eq!(build(&rows, None)["records"][0]["agent_release"], "allowed");

    let mut rows = base_rows();
    rows.valuation.as_mut().unwrap().0.counted_records = json!({"bad": true});
    rows.records = vec![record(1, "WarehousePledge", "PendingPerfection")];
    assert_eq!(build(&rows, None)["records"][0]["agent_release"], "allowed");
}

#[test]
fn the_loan_status_comes_from_the_rows() {
    let mut rows = base_rows();
    rows.loan_status = Some("Closed".to_owned());
    let v = serde_json::to_value(build_security_response(
        STELLAR.chain_id,
        &STELLAR_SECURITY_PARAMS,
        REGISTRY,
        "7",
        &rows,
        NOW,
        &MarkInputs::default(),
    ))
    .unwrap();
    assert_eq!(v["loan_status"], "Closed");
}

#[test]
fn repayment_params_may_be_json_numbers_or_strings() {
    let mut rows = base_rows();
    rows.records.push(record(2, "WarehousePledge", "Enforced"));
    let mut numeric = repayment(2, 3, None);
    numeric.params["repayment_id"] = json!(3);
    numeric.params["sale_id"] = json!(2);
    numeric.params["value_date"] = json!(1_762_300_000);
    rows.repayments = vec![numeric];
    let v = build(&rows, None);
    assert_eq!(v["records"][1]["repayments"][0]["repayment_id"], "3");
    assert_eq!(v["records"][1]["repayments"][0]["value_date"], "1762300000");
}

const MARK_MAP: &str = r#"[
 {"commodity":"zinc","mode":"StandardGoods","asset":"XZN","price_provider":"metal_price","quote_unit":"Mt"},
 {"commodity":"gold pyrite concentrate","mode":"MetalConcentrate","asset":"XAU","price_provider":"metal_price"}
]"#;

static MARK_SETTINGS: LazyLock<MarkSettings> =
    LazyLock::new(|| MarkSettings::parse(Some(MARK_MAP), None, None).unwrap());

fn mark_settings() -> &'static MarkSettings {
    &MARK_SETTINGS
}

fn zinc_prices(price: &str) -> shared::security_marks::PriceMap {
    HashMap::from([(
        ("XZN".to_owned(), "metal_price".to_owned()),
        (
            BigDecimal::from_str(price).unwrap(),
            Utc.timestamp_opt(i64::try_from(NOW).unwrap() - 3_600, 0)
                .unwrap(),
        ),
    )])
}

fn marks(price: &str) -> MarkInputs<'static> {
    MarkInputs {
        settings: mark_settings(),
        prices: zinc_prices(price),
        concentrate: None,
    }
}

fn build_marked(rows: &LoanSecurityRows, marks: &MarkInputs<'_>) -> Value {
    serde_json::to_value(build_security_response(
        STELLAR.chain_id,
        &STELLAR_SECURITY_PARAMS,
        REGISTRY,
        "7",
        rows,
        NOW,
        marks,
    ))
    .unwrap()
}

fn build_marked_evm(rows: &LoanSecurityRows, marks: &MarkInputs<'_>) -> Value {
    serde_json::to_value(build_security_response(
        EVM.chain_id,
        &EVM_SECURITY_PARAMS,
        EVM_REGISTRY,
        "7",
        rows,
        NOW,
        marks,
    ))
    .unwrap()
}

fn zinc_rows(mark_vpu: Option<i128>) -> LoanSecurityRows {
    let mut rows = base_rows();
    let r = &mut rows.records[0];
    r.commodity = Some("Zinc".to_owned());
    r.unit = Some("Mt".to_owned());
    r.mark_value_per_unit = mark_vpu.map(dec);
    if mark_vpu.is_none() {
        r.mark_at = None;
    }
    rows
}

#[test]
fn unset_marks_leave_suggestions_unmapped_and_due_from_age_and_missing() {
    let mut rows = base_rows();
    rows.records[0].commodity = Some("zinc".to_owned());
    rows.records[0].unit = Some("Mt".to_owned());
    rows.records[0].mark_value_per_unit = None;
    rows.records[0].mark_at = None;
    rows.records.push(record(2, "InsuranceLossPayee", "Active"));
    rows.records.push(record(3, "WarehousePledge", "Released"));
    let v = build(&rows, None);
    let r = &v["records"][0];
    assert_eq!(r["suggestion_status"], "unmapped");
    assert!(r["suggested_mark"].is_null());
    assert!(r["move_bps"].is_null());
    assert_eq!(r["mark_due"], true);
    assert_eq!(r["mark_due_reasons"], json!(["missing"]));
    assert!(r["mark_due_at"].is_null());
    let usd = &v["records"][1];
    assert!(usd["suggestion_status"].is_null());
    assert!(usd["suggested_mark"].is_null());
    assert_eq!(usd["mark_due"], false);
    assert_eq!(usd["mark_due_reasons"], json!([]));
    let released = &v["records"][2];
    assert!(released["suggestion_status"].is_null());
    assert_eq!(released["mark_due"], false);
    assert_eq!(v["prices"]["marks_due"], 1);
    assert_eq!(v["prices"]["mark_max_age"], "86400");
    assert_eq!(v["prices"]["mark_move_bps"], 200);
}

#[test]
fn a_goods_record_without_commodity_or_unit_reports_why() {
    let mut rows = base_rows();
    let v = build_marked(&rows, &marks("100"));
    assert_eq!(v["records"][0]["suggestion_status"], "unmapped");
    rows.records[0].commodity = Some("zinc".to_owned());
    let v = build_marked(&rows, &marks("100"));
    assert_eq!(v["records"][0]["suggestion_status"], "unsupported_unit");
}

#[test]
fn a_mapped_record_gets_the_exact_suggestion() {
    let v = build_marked(&zinc_rows(Some(UNIT)), &marks("100"));
    let r = &v["records"][0];
    assert_eq!(r["suggestion_status"], "ok");
    let s = &r["suggested_mark"];
    assert_eq!(s["value_per_unit"], "100.0000000");
    assert_eq!(s["benchmark"], "XZN");
    assert_eq!(s["source_price"], "100");
    assert_eq!(s["source_at"], (NOW - 3_600).to_string());
    assert_eq!(s["asset"], "XZN");
    assert_eq!(s["price_provider"], "metal_price");
    assert_eq!(s["quote_unit"], "Mt");
    assert_eq!(s["mode"], "StandardGoods");
    assert!(s["assay_id"].is_null() && s["offtake_id"].is_null());
    assert_eq!(s["report_hash"].as_str().unwrap().len(), 64);
    assert!(s["report"]
        .as_str()
        .unwrap()
        .starts_with("pipeline-mark/v1\nchain_id=99000001\n"));
    assert!(s["report"].as_str().unwrap().contains("\nrecord_id=1\n"));
    assert_eq!(r["move_bps"], 990_000);
    assert_eq!(r["mark_due"], true);
    assert_eq!(r["mark_due_reasons"], json!(["moved"]));
    assert_eq!(r["mark_due_at"], (NOW - 100 + 86_400).to_string());
    assert_eq!(v["prices"]["marks_due"], 1);
}

#[test]
fn a_mark_equal_to_the_suggestion_is_not_due() {
    let v = build_marked(&zinc_rows(Some(100 * UNIT)), &marks("100"));
    let r = &v["records"][0];
    assert_eq!(r["move_bps"], 0);
    assert_eq!(r["mark_due"], false);
    assert_eq!(r["mark_due_reasons"], json!([]));
    assert_eq!(v["prices"]["marks_due"], 0);
}

#[test]
fn a_missing_price_degrades_to_no_price_without_blocking_age() {
    let inputs = MarkInputs {
        settings: mark_settings(),
        ..MarkInputs::default()
    };
    let v = build_marked(&zinc_rows(Some(UNIT)), &inputs);
    let r = &v["records"][0];
    assert_eq!(r["suggestion_status"], "no_price");
    assert!(r["suggested_mark"].is_null());
    assert!(r["move_bps"].is_null());
    assert_eq!(r["mark_due"], false);
}

#[test]
fn a_pending_perfection_record_is_suggested_but_not_due() {
    let mut rows = zinc_rows(None);
    rows.records[0].status = "PendingPerfection".to_owned();
    let v = build_marked(&rows, &marks("100"));
    let r = &v["records"][0];
    assert_eq!(r["suggestion_status"], "ok");
    assert!(r["suggested_mark"].is_object());
    assert_eq!(r["mark_due"], false);
    assert_eq!(r["mark_due_reasons"], json!([]));
    assert_eq!(v["prices"]["marks_due"], 0);
}

#[test]
fn an_under_enforcement_record_is_still_suggested() {
    let mut rows = zinc_rows(Some(UNIT));
    rows.records[0].status = "UnderEnforcement".to_owned();
    let v = build_marked(&rows, &marks("100"));
    assert_eq!(v["records"][0]["suggestion_status"], "ok");
}

#[test]
fn an_unreadable_mark_time_makes_due_unknown() {
    let mut rows = zinc_rows(Some(UNIT));
    rows.records[0].mark_at = Some(sqlx_dec(1, -41));
    let v = build_marked(&rows, &marks("100"));
    let r = &v["records"][0];
    assert!(r["mark_due"].is_null());
    assert_eq!(r["mark_due_reasons"], json!([]));
    assert!(r["mark_due_at"].is_null());
    assert!(r["move_bps"].is_null());
    assert!(v["prices"]["marks_due"].is_null());
}

#[test]
fn an_unreadable_mark_value_makes_due_unknown() {
    let mut rows = zinc_rows(Some(UNIT));
    rows.records[0].mark_value_per_unit = Some(sqlx_dec(1, -41));
    let v = build_marked(&rows, &marks("100"));
    assert!(v["records"][0]["mark_due"].is_null());
    assert!(v["prices"]["marks_due"].is_null());
}

#[test]
fn an_unreadable_price_stale_after_makes_due_and_the_age_unknown() {
    let mut rows = zinc_rows(Some(UNIT));
    rows.terms.as_mut().unwrap().price_stale_after = sqlx_dec(1, -41);
    let v = build_marked(&rows, &marks("100"));
    assert!(v["records"][0]["mark_due"].is_null());
    assert!(v["prices"]["mark_max_age"].is_null());
    assert!(v["prices"]["marks_due"].is_null());
}

#[test]
fn negative_scale_marks_decode() {
    let mut rows = zinc_rows(Some(UNIT));
    rows.records[0].mark_value_per_unit = Some(sqlx_dec(2, -9));
    rows.records[0].mark_at = Some(sqlx_dec(176_230_000, 0));
    let v = build_marked(&rows, &marks("100"));
    assert_eq!(v["records"][0]["move_bps"], -5_000);
}

#[test]
fn without_terms_the_age_policy_alone_applies() {
    let mut rows = zinc_rows(Some(UNIT));
    rows.terms = None;
    rows.records[0].mark_at = Some(dec(i128::from(NOW) - 90_000));
    let v = build_marked(&rows, &MarkInputs::default());
    assert_eq!(v["records"][0]["mark_due"], true);
    assert_eq!(v["records"][0]["mark_due_reasons"], json!(["age"]));
    assert!(v["prices"].is_null());
}

#[test]
fn a_shorter_loan_staleness_window_sets_the_effective_age() {
    let mut rows = zinc_rows(Some(100 * UNIT));
    rows.terms.as_mut().unwrap().price_stale_after = dec(60);
    let v = build_marked(&rows, &marks("100"));
    assert_eq!(v["prices"]["mark_max_age"], "60");
    assert_eq!(v["records"][0]["mark_due"], true);
    assert_eq!(v["records"][0]["mark_due_reasons"], json!(["age"]));
    assert_eq!(v["records"][0]["mark_due_at"], (NOW - 100 + 60).to_string());
}

#[test]
fn a_custom_policy_is_echoed() {
    let custom = MarkSettings::parse(None, Some("0"), Some("50")).unwrap();
    let inputs = MarkInputs {
        settings: &custom,
        ..MarkInputs::default()
    };
    let v = build_marked(&zinc_rows(Some(UNIT)), &inputs);
    assert_eq!(v["prices"]["mark_move_bps"], 50);
    assert_eq!(v["prices"]["mark_max_age"], "86400");
}

#[test]
fn the_price_pairs_follow_the_mapped_open_goods_records() {
    let map: &CommodityMap = &mark_settings().map;
    let mut rows = zinc_rows(Some(UNIT));
    rows.records.push(record(2, "WarehousePledge", "Released"));
    rows.records[1].commodity = Some("gold pyrite concentrate".to_owned());
    assert_eq!(
        mark_price_pairs(&rows, map, None),
        vec![("XZN".to_owned(), "metal_price".to_owned())]
    );
    assert!(!needs_concentrate_inputs(&rows, map));
    rows.records[1].status = "Active".to_owned();
    assert!(needs_concentrate_inputs(&rows, map));
    assert_eq!(
        mark_price_pairs(&rows, map, None),
        vec![
            ("XZN".to_owned(), "metal_price".to_owned()),
            ("XAU".to_owned(), "metal_price".to_owned()),
        ]
    );
    assert!(mark_price_pairs(&rows, &CommodityMap::default(), None).is_empty());
    assert!(!needs_concentrate_inputs(&rows, &CommodityMap::default()));
}

#[test]
fn the_openapi_document_lists_the_suggestion_schema() {
    let doc = serde_json::to_value(LoanSecurityDoc::openapi()).unwrap();
    let schemas = &doc["components"]["schemas"];
    let suggested = &schemas["SuggestedMarkDto"]["properties"];
    for key in [
        "value_per_unit",
        "benchmark",
        "source_price",
        "source_at",
        "asset",
        "price_provider",
        "quote_unit",
        "mode",
        "assay_id",
        "offtake_id",
        "report",
        "report_hash",
    ] {
        assert!(suggested.get(key).is_some(), "missing {key}");
    }
    let record = &schemas["SecurityRecordDto"]["properties"];
    for key in [
        "suggested_mark",
        "suggestion_status",
        "move_bps",
        "mark_due",
        "mark_due_reasons",
        "mark_due_at",
    ] {
        assert!(record.get(key).is_some(), "missing {key}");
    }
    let prices = &schemas["PricesDto"]["properties"];
    for key in ["mark_max_age", "mark_move_bps", "marks_due"] {
        assert!(prices.get(key).is_some(), "missing {key}");
    }
}

#[tokio::test]
async fn an_evm_chain_stays_404_with_marks_configured() {
    let mut state = make_test_state(registries());
    state.security_marks = mark_settings().clone();
    let (status, body) = get(state, "/v1/loan-book/7/security?chain_id=1").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v, json!({"error": "security_registry_not_configured"}));
}

#[test]
fn an_out_of_range_mark_on_a_non_goods_or_closed_record_stays_quiet() {
    let mut rows = zinc_rows(Some(UNIT));
    rows.records.push(record(2, "InsuranceLossPayee", "Active"));
    rows.records.push(record(3, "WarehousePledge", "Released"));
    rows.records[1].mark_value_per_unit = Some(sqlx_dec(1, -41));
    rows.records[2].mark_value_per_unit = Some(sqlx_dec(1, -41));
    let v = build_marked(&rows, &marks("100"));
    assert_eq!(v["prices"]["marks_due"], 1);
    assert_eq!(v["records"][1]["mark_due"], false);
    assert_eq!(v["records"][2]["mark_due"], false);
    assert!(v["records"][0]["mark_due"].is_boolean());
}

#[test]
fn a_long_scale_price_gives_a_suggestion() {
    let digits = "3".repeat(99);
    let long = BigDecimal::from_str(&format!("0.{digits}")).unwrap();
    let mut inputs = marks("100");
    inputs.prices.insert(
        ("XZN".to_owned(), "metal_price".to_owned()),
        (long, Utc.timestamp_opt(1_762_396_400, 0).unwrap()),
    );
    let v = build_marked(&zinc_rows(Some(UNIT)), &inputs);
    assert_eq!(v["records"][0]["suggestion_status"], "ok");
    assert_eq!(
        v["records"][0]["suggested_mark"]["value_per_unit"],
        "0.3333333"
    );
}

fn evm_terms() -> TermsRow {
    TermsRow {
        default_ratio_bps: Some(9000),
        originator_fee_rate: Some(10_000),
        default_breach_at: Some(dec(0)),
        ..terms()
    }
}

fn evm_rows() -> LoanSecurityRows {
    let mut rows = base_rows();
    rows.terms = Some(evm_terms());
    rows.records[0].mark_value_per_unit = Some(dec(U6));
    let (v, _) = rows.valuation.as_mut().unwrap();
    v.value = dec(12_500 * U6);
    v.debt = dec(8_000 * U6);
    v.outstanding = dec(7_900 * U6);
    v.accrued_interest = dec(100 * U6);
    v.counted_records = json!([counted_entry(1, 1_000 * U6, 2 * U6)]);
    rows
}

#[test]
fn evm_amounts_are_exact_6dp_strings() {
    let v = build_evm(&evm_rows(), None);
    let val = &v["valuation"];
    assert_eq!(val["value"], "12500.000000");
    assert_eq!(val["debt"], "8000.000000");
    assert_eq!(val["outstanding"], "7900.000000");
    assert_eq!(val["accrued_interest"], "100.000000");
    let r = &v["records"][0]["valuation"];
    assert_eq!(r["counted_quantity"], "1000.000000");
    assert_eq!(r["value_per_unit"], "2.000000");
    assert_eq!(r["value"], "2000.000000");
    assert_eq!(v["records"][0]["mark"]["value_per_unit"], "1.000000");
}

#[test]
fn evm_amounts_cover_sub_unit_negative_large_and_negative_exponent_values() {
    let mut rows = evm_rows();
    let (val, _) = rows.valuation.as_mut().unwrap();
    val.value = dec(1_000_000);
    val.stale_value = dec(1);
    val.flagged_value = dec(-1_500_000);
    val.debt = BigDecimal::from_str("123456789012345678901234567890").unwrap();
    val.outstanding = sqlx_dec(125, -6);
    val.accrued_interest = sqlx_dec(1_500_000_000, 3);
    let v = build_evm(&rows, None);
    let val = &v["valuation"];
    assert_eq!(val["value"], "1.000000");
    assert_eq!(val["stale_value"], "0.000001");
    assert_eq!(val["flagged_value"], "-1.500000");
    assert_eq!(val["debt"], "123456789012345678901234.567890");
    assert_eq!(val["outstanding"], "125.000000");
    assert_eq!(val["accrued_interest"], "1.500000");
}

#[test]
fn evm_goods_value_floors_at_1e6_and_other_value_is_the_quantity() {
    let mut rows = evm_rows();
    rows.records = vec![
        record(1, "WarehousePledge", "Active"),
        record(2, "CashCover", "Active"),
    ];
    rows.valuation.as_mut().unwrap().0.counted_records =
        json!([counted_entry(1, 1, 500_000), counted_entry(2, 33 * U6, 0)]);
    let v = build_evm(&rows, None);
    assert_eq!(v["records"][0]["valuation"]["value"], "0.000000");
    assert_eq!(v["records"][1]["valuation"]["value"], "33.000000");
}

#[test]
fn evm_quantities_grades_and_inspections_are_6dp() {
    let mut rows = evm_rows();
    rows.records[0].reference_quantity = Some(dec(2_500 * U6));
    rows.records[0].reference_grade = Some(dec(U6 / 2));
    rows.lots[0].latest_quantity = Some(dec(7));
    let mut i = inspection(3, 1);
    i.quantity = Some(dec(1_250_000));
    i.grade = Some(dec(999_999));
    rows.inspections = vec![i];
    let v = build_evm(&rows, None);
    let r = &v["records"][0];
    assert_eq!(r["reference_quantity"], "2500.000000");
    assert_eq!(r["reference_grade"], "0.500000");
    assert_eq!(r["lot"]["latest_quantity"], "0.000007");
    assert_eq!(r["inspections"][0]["quantity"], "1.250000");
    assert_eq!(r["inspections"][0]["grade"], "0.999999");
}

#[test]
fn inspection_approval_follows_the_chain_params() {
    assert_eq!(build_evm(&evm_rows(), None)["inspection_approval"], false);
    assert_eq!(
        build(&LoanSecurityRows::default(), None)["inspection_approval"],
        false
    );
}

#[test]
fn evm_repayments_are_6dp() {
    let mut rows = evm_rows();
    rows.records.push(record(2, "WarehousePledge", "Enforced"));
    let mut r = repayment(2, 3, None);
    r.params["cash"] = json!((100 * U6).to_string());
    r.params["interest_minted"] = json!((5 * U6).to_string());
    r.params["fee_shares"] = json!("250000");
    rows.repayments = vec![r];
    let v = build_evm(&rows, None);
    let rep = &v["records"][1]["repayments"][0];
    assert_eq!(rep["cash"], "100.000000");
    assert_eq!(rep["interest_minted"], "5.000000");
    assert_eq!(rep["fee_shares"], "0.250000");
    assert!(rep["fees"].is_null());
}

/// #2851: the worker writes 0bbec7b EVM `CashRepaid` rows with `fees` and no `fee_shares`;
/// such a repayment must still be listed, not skipped as unreadable.
#[test]
fn an_evm_0bbec7b_repayment_with_fees_and_no_fee_shares_is_listed() {
    let mut rows = evm_rows();
    rows.records.push(record(2, "WarehousePledge", "Enforced"));
    let mut r = repayment(2, 3, None);
    r.params["cash"] = json!((100 * U6).to_string());
    r.params["interest_minted"] = json!("0");
    if let Some(obj) = r.params.as_object_mut() {
        obj.remove("fee_shares");
    }
    r.params["fees"] = json!((2 * U6).to_string());
    rows.repayments = vec![r];
    let v = build_evm(&rows, None);
    let reps = v["records"][1]["repayments"].as_array().unwrap();
    assert_eq!(reps.len(), 1, "{v}");
    assert_eq!(reps[0]["cash"], "100.000000");
    assert_eq!(reps[0]["fees"], "2.000000");
    assert!(reps[0]["fee_shares"].is_null());
}

#[test]
fn an_evm_suggested_mark_and_report_are_6dp() {
    let v = build_marked_evm(&zinc_rows(Some(U6)), &marks("100"));
    let s = &v["records"][0]["suggested_mark"];
    assert_eq!(s["value_per_unit"], "100.000000");
    let report = s["report"].as_str().unwrap();
    assert!(report.contains("\nvalue_per_unit=100.000000\n"), "{report}");
    assert!(report.contains(&format!("\nsecurity_registry={EVM_REGISTRY}\n")));
    assert_eq!(
        s["report_hash"],
        shared::security_marks::report_hash(report)
    );
    assert_eq!(
        s["report_hash"],
        "e13fe824880cf05b6c1b9e675bbbbfadd6f0c918e2c13b661f1b57c16a27b156"
    );
    assert_eq!(v["records"][0]["move_bps"], 990_000);
}

#[test]
fn a_stellar_suggested_mark_report_and_hash_are_unchanged() {
    let v = build_marked(&zinc_rows(Some(UNIT)), &marks("100"));
    let s = &v["records"][0]["suggested_mark"];
    assert_eq!(s["value_per_unit"], "100.0000000");
    assert!(s["report"]
        .as_str()
        .unwrap()
        .contains("\nvalue_per_unit=100.0000000\n"));
    assert_eq!(
        s["report_hash"],
        "0542f946c5af80595590f23832f6b6b682f694540489d4b97eb98f88a6413a96"
    );
}

fn facility_rows(outstanding: i128, accrued: i128, debt: i128) -> LoanSecurityRows {
    let counted = json!([
        counted_entry(1, 1_000 * U6, U6),
        counted_entry(2, 1_000 * U6, U6)
    ]);
    let mut rows = release_rows(outstanding, &counted);
    let (v, _) = rows.valuation.as_mut().unwrap();
    v.accrued_interest = dec(accrued);
    v.debt = dec(debt);
    rows
}

#[test]
fn evm_agent_release_uses_the_facility_debt_not_outstanding_plus_accrued() {
    let v = build_evm(&facility_rows(700 * U6, 0, 900 * U6), None);
    assert_eq!(v["records"][0]["agent_release"], "needs_consent");
    let v = build_evm(&facility_rows(900 * U6, 0, 700 * U6), None);
    assert_eq!(v["records"][0]["agent_release"], "allowed");
    let v = build_evm(&facility_rows(900 * U6, 0, 800 * U6), None);
    assert_eq!(v["records"][0]["agent_release"], "allowed");
    let v = build_evm(&facility_rows(700 * U6, 0, 800 * U6 + 1), None);
    assert_eq!(v["records"][0]["agent_release"], "needs_consent");
}

#[test]
fn evm_agent_release_with_an_unreadable_facility_debt_is_null() {
    let mut rows = facility_rows(700 * U6, 0, 700 * U6);
    rows.valuation.as_mut().unwrap().0.debt = sqlx_dec(1, -99_999);
    let v = build_evm(&rows, None);
    assert_eq!(v["records"][0]["agent_release"], Value::Null);
}

#[test]
fn evm_agent_release_keeps_the_unconditional_cases() {
    let mut rows = facility_rows(0, 0, 900 * U6);
    assert_eq!(
        build_evm(&rows, None)["records"][0]["agent_release"],
        "allowed"
    );
    rows = facility_rows(5_000 * U6, 0, 5_000 * U6);
    rows.records[1].status = "PendingPerfection".to_owned();
    assert_eq!(
        build_evm(&rows, None)["records"][1]["agent_release"],
        "allowed"
    );
}

#[test]
fn stellar_agent_release_still_uses_outstanding_plus_accrued() {
    let counted = json!([
        counted_entry(1, 1_000 * UNIT, UNIT),
        counted_entry(2, 1_000 * UNIT, UNIT)
    ]);
    let mut rows = release_rows(700 * UNIT, &counted);
    {
        let (v, _) = rows.valuation.as_mut().unwrap();
        v.accrued_interest = dec(100 * UNIT);
        v.debt = dec(900 * UNIT);
    }
    assert_eq!(build(&rows, None)["records"][0]["agent_release"], "allowed");
    rows.valuation.as_mut().unwrap().0.accrued_interest = dec(100 * UNIT + 1);
    assert_eq!(
        build(&rows, None)["records"][0]["agent_release"],
        "needs_consent"
    );
}

#[test]
fn evm_terms_carry_the_extra_fields() {
    let v = build_evm(&evm_rows(), None);
    assert_eq!(v["terms"]["default_ratio_bps"], 9000);
    assert_eq!(v["terms"]["originator_fee_rate"], 10_000);
}

#[test]
fn evm_f92d719_terms_serve_null_extras_and_no_default_breach() {
    let f92 = |mut rows: LoanSecurityRows| {
        let t = rows.terms.get_or_insert_with(evm_terms);
        t.default_ratio_bps = None;
        t.originator_fee_rate = None;
        t.default_breach_at = None;
        rows.margin_events = vec![margin_event(10, "open", 9000, Some(100))];
        rows
    };
    let v = build_evm(&f92(facility_rows(900 * U6, 0, 700 * U6)), None);
    assert!(v["terms"]["default_ratio_bps"].is_null());
    assert!(v["terms"]["originator_fee_rate"].is_null());
    assert!(v.get("default_breach").is_some());
    assert!(v["default_breach"].is_null());
    assert!(!v["margin_call"].is_null());
    assert_eq!(v["records"][0]["agent_release"], "allowed");
    let v = build_evm(&f92(facility_rows(700 * U6, 0, 900 * U6)), None);
    assert_eq!(v["records"][0]["agent_release"], "needs_consent");
}

#[test]
fn a_stellar_response_serializes_the_evm_only_keys_as_null() {
    let v = build(&base_rows(), None);
    assert!(v["terms"]["default_ratio_bps"].is_null());
    assert!(v["terms"]["originator_fee_rate"].is_null());
    assert!(v.get("default_breach").is_some());
    assert!(v["default_breach"].is_null());
    let mut rows = evm_rows();
    rows.margin_events = vec![evm_breach_event(10, "default_breach", 9500)];
    assert!(build(&rows, None)["default_breach"].is_null());
}

fn evm_breach_event(block: i64, kind: &str, ltv: i64) -> MarginCallEventRow {
    MarginCallEventRow {
        margin_call_ratio_bps: None,
        default_ratio_bps: Some(9000),
        ..margin_event(block, kind, ltv, None)
    }
}

fn breach_rows(breach_at: Option<BigDecimal>, ltv: i64) -> LoanSecurityRows {
    let mut rows = evm_rows();
    rows.terms.as_mut().unwrap().default_breach_at = breach_at;
    rows.valuation.as_mut().unwrap().0.ltv_bps = ltv;
    rows
}

#[test]
fn default_breach_is_null_without_terms() {
    let v = build_evm(&LoanSecurityRows::default(), None);
    assert!(v["default_breach"].is_null());
}

#[test]
fn default_breach_open_is_true_false_or_unknown() {
    let at = i128::from(NOW) - 4_000;
    let v = build_evm(&breach_rows(Some(dec(at)), 9500), None);
    assert_eq!(v["default_breach"]["open"], true);
    assert_eq!(v["default_breach"]["opened_at"], at.to_string());
    let v = build_evm(&breach_rows(Some(dec(0)), 9500), None);
    assert_eq!(v["default_breach"]["open"], false);
    assert!(v["default_breach"]["opened_at"].is_null());
    for unknown in [None, Some(sqlx_dec(1, -99_999))] {
        let v = build_evm(&breach_rows(unknown, 9500), None);
        let b = &v["default_breach"];
        assert!(b["open"].is_null());
        assert!(b["opened_at"].is_null());
        assert!(b["ltv_above_ratio_no_onchain_breach"].is_null());
        assert!(b["open_breach_clearable"].is_null());
    }
}

#[test]
fn default_breach_last_fields_pick_the_last_row_of_each_kind() {
    let mut rows = breach_rows(Some(dec(0)), 9500);
    rows.margin_events = vec![
        evm_breach_event(10, "default_breach", 9100),
        evm_breach_event(11, "default_breach_price_stale", 9200),
        evm_breach_event(12, "default_breach", 9300),
        evm_breach_event(13, "default_breach_price_stale", 9400),
        evm_breach_event(14, "default_breach_cleared", 8000),
    ];
    let v = build_evm(&rows, None);
    let b = &v["default_breach"];
    assert_eq!(b["last_default_breach_ltv_bps"], 9300);
    assert_eq!(b["last_price_stale"]["ltv_bps"], 9400);
    assert_eq!(
        b["last_price_stale"]["at"],
        (i64::try_from(NOW).unwrap() - 5_000 + 13).to_string()
    );
}

#[test]
fn default_breach_without_events_has_null_last_fields_and_no_events() {
    let v = build_evm(&breach_rows(Some(dec(0)), 9500), None);
    let b = &v["default_breach"];
    assert!(b["last_default_breach_ltv_bps"].is_null());
    assert!(b["last_price_stale"].is_null());
    assert_eq!(b["events"], json!([]));
}

#[test]
fn ltv_above_the_default_ratio_with_no_breach_is_flagged_strictly() {
    let flag = |v: &Value| v["default_breach"]["ltv_above_ratio_no_onchain_breach"].clone();
    assert_eq!(
        flag(&build_evm(&breach_rows(Some(dec(0)), 9001), None)),
        true
    );
    assert_eq!(
        flag(&build_evm(&breach_rows(Some(dec(0)), 9000), None)),
        false
    );
    assert_eq!(
        flag(&build_evm(&breach_rows(Some(dec(0)), 9001), Some("Closed"))),
        false
    );
    let mut no_val = breach_rows(Some(dec(0)), 9001);
    no_val.valuation = None;
    assert_eq!(flag(&build_evm(&no_val, None)), false);
    assert_eq!(
        flag(&build_evm(&breach_rows(Some(dec(5)), 9500), None)),
        false
    );
    let mut no_ratio = breach_rows(Some(dec(0)), 9500);
    no_ratio.terms.as_mut().unwrap().default_ratio_bps = None;
    assert!(flag(&build_evm(&no_ratio, None)).is_null());
}

#[test]
fn an_open_breach_is_clearable_at_or_below_the_default_ratio() {
    let at = dec(i128::from(NOW) - 4_000);
    let clear = |v: &Value| v["default_breach"]["open_breach_clearable"].clone();
    assert_eq!(
        clear(&build_evm(&breach_rows(Some(at.clone()), 9000), None)),
        true
    );
    assert_eq!(
        clear(&build_evm(&breach_rows(Some(at.clone()), 9001), None)),
        false
    );
    assert_eq!(
        clear(&build_evm(&breach_rows(Some(dec(0)), 8000), None)),
        false
    );
    let mut no_ratio = breach_rows(Some(at), 8000);
    no_ratio.terms.as_mut().unwrap().default_ratio_bps = None;
    assert!(clear(&build_evm(&no_ratio, None)).is_null());
}

#[test]
fn default_breach_events_keep_order_and_carry_the_ratio() {
    let mut rows = breach_rows(Some(dec(0)), 9500);
    rows.margin_events = vec![
        evm_breach_event(10, "default_breach", 9100),
        evm_breach_event(11, "default_breach_price_stale", 9200),
        evm_breach_event(12, "default_breach_cleared", 8000),
    ];
    let v = build_evm(&rows, None);
    let events = v["default_breach"]["events"].as_array().unwrap();
    let kinds: Vec<&str> = events.iter().map(|e| e["kind"].as_str().unwrap()).collect();
    assert_eq!(
        kinds,
        [
            "default_breach",
            "default_breach_price_stale",
            "default_breach_cleared"
        ]
    );
    assert_eq!(events[0]["ltv_bps"], 9100);
    assert_eq!(events[0]["default_ratio_bps"], 9000);
    assert_eq!(events[0]["block_number"], 10);
    assert_eq!(events[0]["tx_hash"], "tx10");
    assert_eq!(
        events[0]["at"],
        (i64::try_from(NOW).unwrap() - 5_000 + 10).to_string()
    );
}

#[test]
fn margin_call_and_default_breach_events_stay_separate() {
    let mut rows = open_call_rows(9000, 1_762_000_000);
    rows.terms.as_mut().unwrap().default_ratio_bps = Some(9000);
    rows.terms.as_mut().unwrap().default_breach_at = Some(dec(0));
    rows.margin_events.extend([
        margin_event(11, "price_stale", 8700, None),
        evm_breach_event(12, "default_breach", 9500),
        evm_breach_event(13, "default_breach_price_stale", 9600),
        evm_breach_event(14, "default_breach_cleared", 8000),
    ]);
    let v = build_evm(&rows, None);
    let mc = &v["margin_call"];
    let kinds: Vec<&str> = mc["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, ["open", "price_stale"]);
    assert_eq!(mc["last_price_stale"]["ltv_bps"], 8700);
    assert_eq!(mc["last_margin_call_ltv_bps"], 9000);
    assert_eq!(v["default_breach"]["last_price_stale"]["ltv_bps"], 9600);
    assert_eq!(v["default_breach"]["events"].as_array().unwrap().len(), 3);
}

#[test]
fn a_margin_call_keeps_its_cure_by_on_evm() {
    let v = build_evm(&open_call_rows(9000, 1_762_000_000), None);
    assert_eq!(v["margin_call"]["cure_by"], "1762000000");
    assert_eq!(v["margin_call"]["cure_by_source"], "event");
}
