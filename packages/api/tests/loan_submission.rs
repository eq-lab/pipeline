//! Unit tests for the loan-submission workflow: payload validation, review-request
//! resolution, status round-trip, and payload serde. Pure — no HTTP/DB layer
//! (matches the project-wide convention: all tests in `tests/`, no live Postgres).

use async_trait::async_trait;
use pipeline_api::routes::loan_book::{
    extract_documents, normalize_collateral_valuation, normalize_data_room_id, resolve_review,
    validate_metadata_uri, validate_submission, CollateralValuationInput, EconomicsInput,
    FeeScheduleInput, LoanBookDoc, LoanDocumentDto, LocationInput, ReviewDecision, ReviewRequest,
    SubmissionView, SubmitLoanRequest,
};
use shared::chains::ChainKind;
use shared::loan_metadata::{LoanMetadataFetcher, LoanMetadataJson};
use shared::submitted_loan_repo::{SubmissionStatus, SubmittedLoanRow};
use utoipa::OpenApi;

fn valid_request() -> SubmitLoanRequest {
    SubmitLoanRequest {
        to: Some("GORIGINATOR".to_owned()),
        metadata_uri: "ipfs://Qm_doc".to_owned(),
        data_room_id: Some("DR-0001".to_owned()),
        originator: "Open Mineral".to_owned(),
        borrower_id: "BRW-1".to_owned(),
        commodity: "Copper Concentrate".to_owned(),
        corridor: "PE-CN".to_owned(),
        governing_law: "EN".to_owned(),
        protection: "LC at sight".to_owned(),
        secondary_metadata_uri: None,
        documents: Vec::new(),
        economics: EconomicsInput {
            original_facility_size: "100000.000000".to_owned(),
            original_senior_tranche: "80000.000000".to_owned(),
            original_equity_tranche: "20000.000000".to_owned(),
            original_offtaker_price: "105000.000000".to_owned(),
            senior_interest_rate_bps: 1200,
            origination_date: 1_700_000_000,
            original_maturity_date: 1_715_000_000,
        },
        initial_ccr: Some(1_500_000),
        initial_location: Some(LocationInput {
            location_type: "Warehouse".to_owned(),
            location_identifier: "WH-1".to_owned(),
            tracking_url: "https://track.example.com/WH-1".to_owned(),
            updated_at: 1_700_000_000,
        }),
        collateral_valuation: CollateralValuationInput {
            valuation_mode: "StandardGoods".to_owned(),
            asset: "XCU".to_owned(),
            price_provider: "metal_price".to_owned(),
            haircut_pct: "0.20".to_owned(),
            quantity_dmt: "1000".to_owned(),
        },
        fee_schedule: FeeScheduleInput {
            mgmt_fee_rate_bps: 50,
            perf_fee_rate_bps: 2000,
            oet_alloc_rate_bps: 10,
        },
    }
}

// ── validate_submission ──────────────────────────────────────────────────────

#[test]
fn valid_submission_passes() {
    assert!(validate_submission(&valid_request()).is_ok());
}

fn legacy_json(with_legacy: bool, with_data_room: bool) -> serde_json::Value {
    let mut v = serde_json::json!({
        "metadata_uri": "ipfs://doc",
        "originator": "O",
        "borrower_id": "B",
        "commodity": "C",
        "corridor": "X-Y",
        "governing_law": "EN",
        "economics": {
            "original_facility_size": "100000.000000",
            "original_senior_tranche": "80000.000000",
            "original_equity_tranche": "20000.000000",
            "original_offtaker_price": "105000.000000",
            "senior_interest_rate_bps": 1200,
            "origination_date": 1_700_000_000_u64,
            "original_maturity_date": 1_715_000_000_u64
        },
        "collateral_valuation": {
            "valuation_mode": "StandardGoods",
            "asset": "XCU",
            "price_provider": "metal_price",
            "haircut_pct": "0.20",
            "quantity_dmt": "1000"
        },
        "fee_schedule": {
            "mgmt_fee_rate_bps": 50,
            "perf_fee_rate_bps": 2000,
            "oet_alloc_rate_bps": 10
        }
    });
    let obj = v.as_object_mut().unwrap();
    if with_legacy {
        obj.insert("to".into(), "GADDR".into());
        obj.insert("initial_ccr".into(), 1_500_000.into());
        obj.insert(
            "initial_location".into(),
            serde_json::json!({
                "location_type": "Vessel",
                "location_identifier": "V-1",
                "tracking_url": "https://track/V-1",
                "updated_at": 1_700_000_000_u64
            }),
        );
    }
    if with_data_room {
        obj.insert("data_room_id".into(), "DR-0001".into());
    }
    v
}

#[test]
fn legacy_fields_are_not_validated() {
    let mut r = valid_request();
    r.to = Some("  ".to_owned());
    r.initial_ccr = Some(0);
    r.initial_location.as_mut().unwrap().location_type = "Moon".to_owned();
    assert!(validate_submission(&r).is_ok());
}

#[test]
fn submission_still_sending_legacy_fields_is_accepted() {
    let req: SubmitLoanRequest = serde_json::from_value(legacy_json(true, false)).unwrap();
    assert!(validate_submission(&req).is_ok());
    let v = serde_json::to_value(&req).unwrap();
    assert_eq!(v["to"], "GADDR");
    assert_eq!(v["initial_ccr"], 1_500_000);
    assert_eq!(v["initial_location"]["location_type"], "Vessel");
}

#[test]
fn submission_without_legacy_fields_is_accepted() {
    let req: SubmitLoanRequest = serde_json::from_value(legacy_json(false, true)).unwrap();
    assert!(validate_submission(&req).is_ok());
    let v = serde_json::to_value(&req).unwrap();
    for k in ["to", "initial_ccr", "initial_location"] {
        assert!(v.get(k).is_none(), "{k} must be absent, not null");
    }
}

#[test]
fn submission_without_data_room_id_is_accepted() {
    let req: SubmitLoanRequest = serde_json::from_value(legacy_json(false, false)).unwrap();
    assert!(validate_submission(&req).is_ok());
    assert_eq!(req.data_room_id, None);
    assert!(serde_json::to_value(&req)
        .unwrap()
        .get("data_room_id")
        .is_none());
}

#[test]
fn collateral_valuation_is_still_required() {
    let mut v = legacy_json(false, true);
    v.as_object_mut().unwrap().remove("collateral_valuation");
    assert!(serde_json::from_value::<SubmitLoanRequest>(v).is_err());
}

#[test]
fn normalize_data_room_id_trims_and_drops_empty() {
    assert_eq!(
        normalize_data_room_id(Some("  DR-0001\n".to_owned())),
        Some("DR-0001".to_owned())
    );
    assert_eq!(normalize_data_room_id(Some("   ".to_owned())), None);
    assert_eq!(normalize_data_room_id(None), None);
}

#[test]
fn empty_metadata_uri_is_rejected() {
    let mut r = valid_request();
    r.metadata_uri = String::new();
    assert!(validate_submission(&r).is_err());
}

#[test]
fn tranches_must_sum_to_facility() {
    let mut r = valid_request();
    r.economics.original_equity_tranche = "19999.000000".to_owned();
    let err = validate_submission(&r).unwrap_err();
    assert!(err.contains("facility size"), "unexpected error: {err}");
}

#[test]
fn maturity_must_be_after_origination() {
    let mut r = valid_request();
    r.economics.original_maturity_date = r.economics.origination_date;
    let err = validate_submission(&r).unwrap_err();
    assert!(err.contains("maturity"), "unexpected error: {err}");
}

#[test]
fn offtaker_price_must_cover_facility() {
    let mut r = valid_request();
    r.economics.original_offtaker_price = "99999.000000".to_owned();
    let err = validate_submission(&r).unwrap_err();
    assert!(err.contains("offtaker_price"), "unexpected error: {err}");
}

#[test]
fn amounts_outside_the_decimal_format_are_rejected_with_field_name() {
    for bad in [
        "1e3",
        "1_000",
        "+1",
        ".5",
        "1.",
        " 1",
        "-1",
        "1.1234567",
        "1e9223372036854775800",
    ] {
        let mut r = valid_request();
        r.economics.original_offtaker_price = bad.to_owned();
        let err = validate_submission(&r).unwrap_err();
        assert!(err.contains("original_offtaker_price"), "{bad}: {err}");
    }
}

#[test]
fn non_decimal_amount_is_rejected() {
    let mut r = valid_request();
    r.economics.original_facility_size = "not-a-number".to_owned();
    assert!(validate_submission(&r).is_err());
}

#[test]
fn unknown_valuation_mode_is_rejected() {
    let mut r = valid_request();
    r.collateral_valuation.valuation_mode = "Moon".to_owned();
    let err = validate_submission(&r).unwrap_err();
    assert!(err.contains("valuation_mode"), "unexpected error: {err}");
}

#[test]
fn unknown_price_provider_is_rejected() {
    let mut r = valid_request();
    r.collateral_valuation.price_provider = "LME".to_owned();
    let err = validate_submission(&r).unwrap_err();
    assert!(err.contains("price_provider"), "unexpected error: {err}");
}

#[test]
fn empty_asset_is_rejected() {
    let mut r = valid_request();
    r.collateral_valuation.asset = "   ".to_owned();
    let err = validate_submission(&r).unwrap_err();
    assert!(err.contains("asset"), "unexpected error: {err}");
}

#[test]
fn static_provider_is_accepted_at_submission() {
    // `static` is a known registry key, so submission validation accepts it — the
    // market-vs-non-market guard is enforced at price-resolution time and worker
    // startup (both respect the dev/test escape hatch), not here.
    let mut r = valid_request();
    r.collateral_valuation.price_provider = "static".to_owned();
    assert!(validate_submission(&r).is_ok());
}

#[test]
fn haircut_pct_above_one_is_rejected() {
    let mut r = valid_request();
    r.collateral_valuation.haircut_pct = "1.01".to_owned();
    let err = validate_submission(&r).unwrap_err();
    assert!(err.contains("haircut_pct"), "unexpected error: {err}");
}

#[test]
fn haircut_pct_below_zero_is_rejected() {
    let mut r = valid_request();
    r.collateral_valuation.haircut_pct = "-0.01".to_owned();
    let err = validate_submission(&r).unwrap_err();
    assert!(err.contains("haircut_pct"), "unexpected error: {err}");
}

#[test]
fn haircut_pct_bounds_are_allowed() {
    let mut r = valid_request();
    r.collateral_valuation.haircut_pct = "0".to_owned();
    assert!(validate_submission(&r).is_ok());
    r.collateral_valuation.haircut_pct = "1".to_owned();
    assert!(validate_submission(&r).is_ok());
}

#[test]
fn quantity_dmt_below_zero_is_rejected() {
    let mut r = valid_request();
    r.collateral_valuation.quantity_dmt = "-0.01".to_owned();
    let err = validate_submission(&r).unwrap_err();
    assert!(err.contains("quantity_dmt"), "unexpected error: {err}");
}

#[test]
fn quantity_dmt_zero_is_rejected() {
    let mut r = valid_request();
    r.collateral_valuation.quantity_dmt = "0".to_owned();
    let err = validate_submission(&r).unwrap_err();
    assert!(err.contains("quantity_dmt"), "unexpected error: {err}");
}

#[test]
fn quantity_dmt_non_decimal_is_rejected() {
    let mut r = valid_request();
    r.collateral_valuation.quantity_dmt = "not-a-number".to_owned();
    let err = validate_submission(&r).unwrap_err();
    assert!(err.contains("quantity_dmt"), "unexpected error: {err}");
}

#[test]
fn perf_fee_rate_above_10000_bps_is_rejected() {
    let mut r = valid_request();
    r.fee_schedule.perf_fee_rate_bps = 10_001;
    let err = validate_submission(&r).unwrap_err();
    assert!(err.contains("perf_fee_rate_bps"), "unexpected error: {err}");
}

#[test]
fn perf_fee_rate_at_10000_bps_is_allowed() {
    let mut r = valid_request();
    r.fee_schedule.perf_fee_rate_bps = 10_000;
    assert!(validate_submission(&r).is_ok());
}

// ── resolve_review ───────────────────────────────────────────────────────────

#[test]
fn reject_without_reason_is_rejected() {
    let req = ReviewRequest {
        decision: ReviewDecision::Rejected,
        reason: None,
    };
    assert!(resolve_review(&req).is_err());

    let req = ReviewRequest {
        decision: ReviewDecision::Rejected,
        reason: Some("   ".to_owned()),
    };
    assert!(resolve_review(&req).is_err());
}

#[test]
fn reject_with_reason_resolves_to_rejected() {
    let req = ReviewRequest {
        decision: ReviewDecision::Rejected,
        reason: Some("insufficient collateral".to_owned()),
    };
    let (status, reason) = resolve_review(&req).unwrap();
    assert_eq!(status, SubmissionStatus::Rejected);
    assert_eq!(reason, Some("insufficient collateral"));
}

#[test]
fn approve_without_reason_resolves_to_approved() {
    let req = ReviewRequest {
        decision: ReviewDecision::Approved,
        reason: None,
    };
    let (status, reason) = resolve_review(&req).unwrap();
    assert_eq!(status, SubmissionStatus::Approved);
    assert_eq!(reason, None);
}

#[test]
fn approve_with_reason_is_rejected() {
    let req = ReviewRequest {
        decision: ReviewDecision::Approved,
        reason: Some("looks good".to_owned()),
    };
    assert!(resolve_review(&req).is_err());
}

#[test]
fn changes_requested_without_reason_is_rejected() {
    let req = ReviewRequest {
        decision: ReviewDecision::ChangesRequested,
        reason: None,
    };
    assert!(resolve_review(&req).is_err());

    let req = ReviewRequest {
        decision: ReviewDecision::ChangesRequested,
        reason: Some("   ".to_owned()),
    };
    assert!(resolve_review(&req).is_err());
}

#[test]
fn changes_requested_with_reason_resolves_to_changes_requested() {
    let req = ReviewRequest {
        decision: ReviewDecision::ChangesRequested,
        reason: Some("please add the missing collateral valuation doc".to_owned()),
    };
    let (status, reason) = resolve_review(&req).unwrap();
    assert_eq!(status, SubmissionStatus::ChangesRequested);
    assert_eq!(
        reason,
        Some("please add the missing collateral valuation doc")
    );
}

// ── SubmissionStatus round-trip ──────────────────────────────────────────────

#[test]
fn submission_status_round_trips() {
    for s in [
        SubmissionStatus::InReview,
        SubmissionStatus::Approved,
        SubmissionStatus::Rejected,
        SubmissionStatus::ChangesRequested,
    ] {
        let parsed: SubmissionStatus = s.as_str().parse().unwrap();
        assert_eq!(parsed, s);
    }
}

#[test]
fn submission_status_rejects_unknown() {
    assert!("Pending".parse::<SubmissionStatus>().is_err());
    assert!("".parse::<SubmissionStatus>().is_err());
}

#[test]
fn submission_status_parses_changes_requested() {
    assert_eq!(
        "ChangesRequested".parse::<SubmissionStatus>().unwrap(),
        SubmissionStatus::ChangesRequested
    );
}

// ── payload serde ────────────────────────────────────────────────────────────

#[test]
fn submit_request_round_trips_through_json() {
    let req = valid_request();
    let value = serde_json::to_value(&req).expect("serialize");
    let back: SubmitLoanRequest = serde_json::from_value(value).expect("deserialize");
    // Spot-check a few representative fields across the nested structures.
    assert_eq!(back.to, req.to);
    assert_eq!(back.data_room_id.as_deref(), Some("DR-0001"));
    assert_eq!(back.protection, "LC at sight");
    assert_eq!(
        back.economics.original_facility_size,
        req.economics.original_facility_size
    );
    assert_eq!(back.initial_ccr, req.initial_ccr);
    assert_eq!(
        back.initial_location.unwrap().location_type,
        req.initial_location.unwrap().location_type
    );
}

#[test]
fn submit_request_defaults_optional_fields() {
    // `protection` and `secondary_metadata_uri` are optional in the wire format.
    let json = serde_json::json!({
        "to": "GADDR",
        "metadata_uri": "ipfs://doc",
        "originator": "O",
        "borrower_id": "B",
        "commodity": "C",
        "corridor": "X-Y",
        "governing_law": "EN",
        "economics": {
            "original_facility_size": "100000.000000",
            "original_senior_tranche": "80000.000000",
            "original_equity_tranche": "20000.000000",
            "original_offtaker_price": "105000.000000",
            "senior_interest_rate_bps": 1200,
            "origination_date": 1_700_000_000_u64,
            "original_maturity_date": 1_715_000_000_u64
        },
        "initial_ccr": 1_500_000,
        "initial_location": {
            "location_type": "Vessel",
            "location_identifier": "V-1",
            "tracking_url": "https://track/V-1",
            "updated_at": 1_700_000_000_u64
        },
        "collateral_valuation": {
            "valuation_mode": "StandardGoods",
            "asset": "XCU",
            "price_provider": "metal_price",
            "haircut_pct": "0.20",
            "quantity_dmt": "1000"
        },
        "fee_schedule": {
            "mgmt_fee_rate_bps": 50,
            "perf_fee_rate_bps": 2000,
            "oet_alloc_rate_bps": 10
        }
    });
    let req: SubmitLoanRequest = serde_json::from_value(json).expect("deserialize");
    assert_eq!(req.protection, "");
    assert_eq!(req.secondary_metadata_uri, None);
    assert!(req.documents.is_empty());
    assert!(validate_submission(&req).is_ok());
}

// ── documents: POST accepts, GET view lifts from the stored payload ───────────

#[test]
fn extract_documents_reads_populated_array() {
    let loan_data = serde_json::json!({
        "documents": [
            { "name": "Agreement", "uri": "ipfs://QmA" },
            { "name": "License", "uri": "ipfs://QmB" }
        ]
    });
    let docs = extract_documents(&loan_data);
    assert_eq!(docs.len(), 2);
    assert_eq!(docs[0].name, "Agreement");
    assert_eq!(docs[1].uri, "ipfs://QmB");
}

#[test]
fn extract_documents_defaults_empty_for_legacy_payload() {
    // A submission blob that predates the `documents` field.
    let loan_data = serde_json::json!({ "originator": "Open Mineral" });
    assert!(extract_documents(&loan_data).is_empty());
}

#[test]
fn documents_round_trip_from_submit_request_to_view() {
    // The POST handler stores `serde_json::to_value(&payload)` verbatim; the GET
    // view then lifts `documents` back out of that stored blob.
    let mut req = valid_request();
    req.documents = vec![LoanDocumentDto {
        name: "Agreement".to_owned(),
        uri: "ipfs://QmA".to_owned(),
    }];
    let loan_data = serde_json::to_value(&req).expect("serialize submission");
    let docs = extract_documents(&loan_data);
    assert_eq!(docs.len(), 1);
    assert_eq!(docs[0].name, "Agreement");
    assert_eq!(docs[0].uri, "ipfs://QmA");
}

// ── metadata_uri validation ──────────────────────────────────────────────────

/// Stand-in for the HTTP metadata fetch. `ok` returns a valid `LoanMetadataJson`;
/// otherwise it errors, simulating a 404 / non-JSON / unknown-field document.
struct MockFetcher {
    ok: bool,
}

#[async_trait]
impl LoanMetadataFetcher for MockFetcher {
    async fn fetch_metadata(&self, _uri: &str) -> anyhow::Result<LoanMetadataJson> {
        if self.ok {
            Ok(serde_json::from_value(serde_json::json!({
                "originator": "Open Mineral",
                "borrowerId": "BRW-1",
                "commodity": "Copper Concentrate",
                "corridor": "PE-CN",
                "governingLaw": "EN"
            }))
            .expect("valid LoanMetadataJson fixture"))
        } else {
            Err(anyhow::anyhow!("HTTP 404 from gateway"))
        }
    }
}

#[tokio::test(flavor = "current_thread")]
async fn metadata_uri_resolving_to_valid_document_passes() {
    let fetcher = MockFetcher { ok: true };
    assert!(validate_metadata_uri(&fetcher, "ipfs://Qm_doc")
        .await
        .is_ok());
}

#[tokio::test(flavor = "current_thread")]
async fn metadata_uri_fetch_failure_is_rejected() {
    let fetcher = MockFetcher { ok: false };
    let err = validate_metadata_uri(&fetcher, "ipfs://Qm_bad")
        .await
        .unwrap_err();
    assert!(err.contains("metadata_uri"), "unexpected error: {err}");
}

// ── LoanMetadataJson contract (shared type the indexer parses) ────────────────

#[test]
fn loan_metadata_json_parses_indexer_shape() {
    // The full document shape the indexer accepts (camelCase keys, optional fields).
    let json = serde_json::json!({
        "originator": "Open Mineral",
        "borrowerId": "BRW-1",
        "commodity": "Copper Concentrate",
        "corridor": "PE-CN",
        "governingLaw": "EN",
        "protection": "LC at sight",
        "metadataURI": "ipfs://secondary",
        "documents": [{ "name": "Agreement", "uri": "ipfs://QmA" }]
    });
    let doc: LoanMetadataJson = serde_json::from_value(json).expect("parse");
    assert_eq!(doc.borrower_id, "BRW-1");
    assert_eq!(doc.governing_law, "EN");
    assert_eq!(doc.protection, "LC at sight");
    assert_eq!(doc.metadata_uri.as_deref(), Some("ipfs://secondary"));
    assert_eq!(doc.documents.len(), 1);
}

#[test]
fn loan_metadata_json_rejects_unknown_field() {
    // `deny_unknown_fields` — a document with an extra key must fail (this is exactly
    // the class of failure the submission-time check is meant to catch early).
    let json = serde_json::json!({
        "originator": "O",
        "borrowerId": "B",
        "commodity": "C",
        "corridor": "X-Y",
        "governingLaw": "EN",
        "surpriseField": "nope"
    });
    assert!(serde_json::from_value::<LoanMetadataJson>(json).is_err());
}

// ── target chain ──

fn row(chain_id: Option<i64>, loan_id: Option<&str>) -> SubmittedLoanRow {
    SubmittedLoanRow {
        id: 1,
        loan_data: serde_json::json!({}),
        status: "InReview".to_owned(),
        reason: None,
        originator: Some("GORIGINATOR".to_owned()),
        originator_account_id: None,
        target_chain_id: 7,
        chain_id,
        loan_id: loan_id.map(|l| l.parse().unwrap()),
        created_at: chrono::Utc::now(),
        updated_at: chrono::Utc::now(),
    }
}

#[test]
fn resubmit_ownership_is_by_account_with_address_fallback_for_legacy_rows() {
    let me = uuid::Uuid::new_v4();
    let other = uuid::Uuid::new_v4();

    let legacy = row(None, None);
    assert!(legacy.is_owned_by(me, "GORIGINATOR"));
    assert!(!legacy.is_owned_by(me, &me.to_string()));

    let email = SubmittedLoanRow {
        originator: None,
        originator_account_id: Some(me),
        ..row(None, None)
    };
    assert!(email.is_owned_by(me, &me.to_string()));
    assert!(email.is_owned_by(me, "GANYWALLET"));
    assert!(!email.is_owned_by(other, &other.to_string()));
    assert!(!email.is_owned_by(other, &me.to_string()));

    let wallet = SubmittedLoanRow {
        originator_account_id: Some(me),
        ..row(None, None)
    };
    assert!(!wallet.is_owned_by(other, "GORIGINATOR"));

    let v = serde_json::to_value(SubmissionView::from_row(email, None)).unwrap();
    assert!(v["originator"].is_null());
    assert!(v.get("originator_account_id").is_none());
}

#[test]
fn submission_view_exposes_target_chain_for_undrawn_row() {
    let v = serde_json::to_value(SubmissionView::from_row(
        row(None, None),
        Some(ChainKind::Stellar),
    ))
    .unwrap();
    assert_eq!(v["target_chain_id"], 7);
    assert!(v["chain_id"].is_null());
}

#[test]
fn submission_view_exposes_both_chains_for_drawn_row() {
    let v = serde_json::to_value(SubmissionView::from_row(
        row(Some(7), Some("3")),
        Some(ChainKind::Stellar),
    ))
    .unwrap();
    assert_eq!(v["target_chain_id"], 7);
    assert_eq!(v["chain_id"], 7);
}

#[test]
fn submission_view_unconfigured_chain_has_null_draw_loan() {
    let v = serde_json::to_value(SubmissionView::from_row(row(None, None), None)).unwrap();
    assert!(v["draw_loan"].is_null());
}

fn param<'a>(
    spec: &'a serde_json::Value,
    path: &str,
    method: &str,
    name: &str,
) -> &'a serde_json::Value {
    spec["paths"][path][method]["parameters"]
        .as_array()
        .expect("parameters array")
        .iter()
        .find(|p| p["name"] == name)
        .unwrap_or_else(|| panic!("param {name} missing on {method} {path}"))
}

#[test]
fn openapi_submit_requires_chain_id_and_documents_400() {
    let spec = serde_json::to_value(LoanBookDoc::openapi()).unwrap();
    let p = param(&spec, "/v1/loan-book/loan", "post", "chain_id");
    assert_eq!(p["in"], "query");
    assert_eq!(p["required"], true);
    assert!(spec["paths"]["/v1/loan-book/loan"]["post"]["responses"]["400"].is_object());
}

#[test]
fn openapi_list_submissions_chain_id_is_optional() {
    let spec = serde_json::to_value(LoanBookDoc::openapi()).unwrap();
    let p = param(&spec, "/v1/loan-book/submissions", "get", "chain_id");
    assert_eq!(p["in"], "query");
    assert!(!p["required"].as_bool().unwrap_or(false));
    param(&spec, "/v1/loan-book/submissions", "get", "status");
}

#[test]
fn openapi_submission_view_requires_target_chain_id() {
    let spec = serde_json::to_value(LoanBookDoc::openapi()).unwrap();
    let schema = &spec["components"]["schemas"]["SubmissionView"];
    assert!(schema["properties"]["target_chain_id"].is_object());
    assert!(schema["required"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r == "target_chain_id"));
}

#[test]
fn openapi_list_submissions_chain_id_is_lenient() {
    let spec = serde_json::to_value(LoanBookDoc::openapi()).unwrap();
    let p = param(&spec, "/v1/loan-book/submissions", "get", "chain_id");
    let d = p["description"].as_str().unwrap();
    assert!(d.contains("200 with an empty list"));
    assert!(!d.contains("not in CHAINS → 400"));
}

#[test]
fn openapi_submit_request_schema_relaxes_legacy_fields() {
    let spec = serde_json::to_value(LoanBookDoc::openapi()).unwrap();
    let schema = &spec["components"]["schemas"]["SubmitLoanRequest"];
    let required: Vec<&str> = schema["required"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r.as_str().unwrap())
        .collect();
    for k in ["to", "initial_ccr", "initial_location", "data_room_id"] {
        assert!(!required.contains(&k), "{k} must not be required");
        assert!(
            schema["properties"][k].is_object(),
            "{k} must be a property"
        );
    }
    for k in [
        "metadata_uri",
        "economics",
        "collateral_valuation",
        "fee_schedule",
    ] {
        assert!(required.contains(&k), "{k} must stay required");
    }
}

#[test]
fn openapi_serves_draw_loan_on_view_and_response() {
    let spec = serde_json::to_value(LoanBookDoc::openapi()).unwrap();
    let schemas = &spec["components"]["schemas"];
    assert!(schemas["SubmissionView"]["properties"]["draw_loan"].is_object());
    assert!(schemas["SubmitLoanResponse"]["properties"]["draw_loan"].is_object());
    assert!(schemas["DrawLoanArgs"].is_object());
    assert!(schemas["DrawLoanEconomics"].is_object());
}

#[test]
fn collateral_valuation_is_trimmed_and_case_normalized() {
    let mut r = valid_request();
    r.collateral_valuation.asset = "  xau\n".to_owned();
    r.collateral_valuation.price_provider = " Metal_Price ".to_owned();
    normalize_collateral_valuation(&mut r.collateral_valuation);
    assert_eq!(r.collateral_valuation.asset, "XAU");
    assert_eq!(r.collateral_valuation.price_provider, "metal_price");
}

#[test]
fn normalized_asset_and_static_provider_are_accepted() {
    let mut r = valid_request();
    r.collateral_valuation.asset = " xau ".to_owned();
    r.collateral_valuation.price_provider = " Static ".to_owned();
    normalize_collateral_valuation(&mut r.collateral_valuation);
    validate_submission(&r).expect("normalized anchor is valid");
}

#[test]
fn malformed_asset_symbols_are_rejected() {
    for bad in ["XAU/USD", "X AU", "xau", "ABCDEFGHIJKLMNOPQ"] {
        let mut r = valid_request();
        r.collateral_valuation.asset = bad.to_owned();
        let err = validate_submission(&r).unwrap_err();
        assert!(err.contains("asset"), "{bad}: unexpected error: {err}");
    }
}

#[test]
fn well_formed_asset_symbols_are_accepted() {
    for ok in ["BRENT", "XCU", "LME-XCU", "A", "ABCDEFGHIJKLMNOP"] {
        let mut r = valid_request();
        r.collateral_valuation.asset = ok.to_owned();
        validate_submission(&r).unwrap_or_else(|e| panic!("{ok}: {e}"));
    }
}
