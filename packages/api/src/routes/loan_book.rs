//! Loan Book endpoint (`GET /v1/loan-book`).
//!
//! Read-only aggregation backing the Loan Book section of the Protocol Dashboard:
//! portfolio-level summary cards plus the active-loan table. Conventions match
//! `routes::stats` / `routes::portfolio` — Axum handler, utoipa schema, base-6
//! decimal strings for USDC amounts, decimal-fraction strings for rates, and
//! `chain_id?` — omitted = all configured chains (per-loan routes require `chain_id`).

use std::collections::{HashMap, HashSet};
use std::str::FromStr;
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use bigdecimal::{BigDecimal, RoundingMode, ToPrimitive};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use utoipa::{IntoParams, OpenApi, ToSchema};

use shared::access_manager_repo::AccessManagerRepo;
use shared::book_weighting::{current_tenor_days, ppm_to_fraction_string, weighted_mean};
use shared::chains::{normalize_usdc_amount, ChainKind};
use shared::collateral_valuation::{ccr_bps, compute_collateral};
use shared::collateral_valuation_repo::{
    AssayRow, CollateralValuationRepo, CollateralValuationRow, OfftakeTermsRow, ValuationMode,
};
use shared::contract_logs_repo::{LifecycleRow, LoanSnapshotRow};
use shared::loan_fee_schedule_repo::LoanFeeScheduleRepo;
use shared::loan_metadata::LoanMetadataFetcher;
use shared::loan_status::LoanTimeline;
use shared::pocket::{fold_pockets, PocketFold};
use shared::pocket_repo::PocketRepo;
use shared::price_provider::{is_known_provider, known_provider_keys};
use shared::security_registry_repo::SecurityRegistryRepo;
use shared::submitted_loan_repo::{SubmissionStatus, SubmittedLoanRepo, SubmittedLoanRow};

use crate::auth::{AuthClaims, SecurityAddon, ORIGINATOR_ROLE};
use crate::error::ApiError;
use crate::formatting::base6_to_decimal_string;
use crate::pending_operations::{
    chain_scope, group_by_loan, PendingOperation, PendingOperationState, PendingTargetKind,
};
use crate::policy::{require, Action};
use crate::routes::common::{
    chain_kind, loan_registry_address, trustee_indexed_loan_guard, ChainScope, LenientChainFilter,
    RequiredChain,
};
use crate::routes::lp_bank_deposits::reference_hash;
use crate::security_state::{loan_book_security_fields, LoanBookSecurityFields};
use crate::AppState;

/// Derived display status: the loan is drawn but its USDC off-ramp is not yet marked
/// complete. Overrides `Performing` / `WatchList`. See [`display_status`].
pub const STATUS_DISBURSING: &str = "Disbursing";
/// Derived display status: past the current (rollover-adjusted) maturity and still
/// `Performing` / `WatchList`. See [`display_status`].
pub const STATUS_PAST_DUE: &str = "Past Due";

/// Compute the **displayed** loan status, layering two derived states over the raw
/// on-chain status:
///
/// * `Disbursing` — the USDC off-ramp is not yet marked complete (`off_ramp_complete`
///   is `false`). This is the default right after a loan is drawn; a trustee flips it
///   via `POST /v1/loan-book/{loan_id}/disbursement/complete`.
/// * `Past Due` — `now` is past the loan's current (rollover-adjusted) maturity.
///
/// Precedence: terminal on-chain states (`Default`, `Closed`) are never overridden;
/// `Disbursing` outranks `Past Due` (a freshly-drawn loan can't be overdue before its
/// off-ramp completes). Only `Performing` / `WatchList` are ever overridden — any other
/// raw status (e.g. an unknown value) passes through unchanged.
pub fn display_status(
    raw: &str,
    off_ramp_complete: bool,
    now: i64,
    current_maturity: i64,
) -> String {
    match raw {
        "Performing" | "WatchList" if !off_ramp_complete => STATUS_DISBURSING.to_owned(),
        "Performing" | "WatchList" if now > current_maturity => STATUS_PAST_DUE.to_owned(),
        _ => raw.to_owned(),
    }
}

// ── Constants ────────────────────────────────────────────────────────────────

/// Seconds per day. Matches `routes::portfolio::SECS_PER_DAY`; duplicated here to
/// keep this module self-contained.
const SECS_PER_DAY: i64 = 86_400;

// ── DTOs ─────────────────────────────────────────────────────────────────────

/// Portfolio-level aggregates for the Loan Book header cards. Computed over the
/// *active* loan set (`shared::loan_status`: originated and Approved / Performing /
/// WatchList at `now`), the same set every money/rate endpoint uses.
#[derive(Debug, Serialize, ToSchema)]
pub struct LoanBookSummary {
    /// Total capital deployed = Σ (senior + equity tranche) over active loans,
    /// USDC (6-decimal string).
    pub total_deployed: String,
    /// Total collateral value = Σ per-loan collateral over active loans, USDC
    /// (6-decimal string). Each loan's collateral is valued from its
    /// collateral-valuation record (the `loan_collateral_valuations` anchor, which
    /// carries quantity, plus the latest assay / offtake inputs) and the newest
    /// `loan_asset_prices` row for its asset.
    ///
    /// `null` when no active loan has a configured asset with a stored price.
    pub total_collateral: Option<String>,
    /// Senior debt coverage = `Σ collateral of active loans with outstanding senior > 0 /
    /// Σ outstanding senior` (the book-level CCR), 2-decimal string (e.g. `"1.50"`). The
    /// denominator is `deployed_senior`, over **all** active loans (not just priced ones),
    /// so unpriced loans make coverage more conservative; collateral of a loan with nothing
    /// outstanding (not yet disbursed, or fully repaid) covers no debt and is left out.
    ///
    /// `null` when no active loan with outstanding senior has a priced collateral value, or
    /// Σ outstanding senior is zero.
    pub senior_debt_coverage: Option<String>,
    /// Outstanding-senior-weighted current senior interest rate as a decimal fraction
    /// (e.g. `"0.112000"` = 11.2 %), 6-decimal string:
    /// `Σ(outstanding_senior × current_rate) / Σ outstanding_senior` over the active set.
    /// `null` when no loans are active or nothing is outstanding.
    ///
    /// Also backs the Trustee "Loans" page **Weighted rate** tile.
    pub avg_yield: Option<String>,
    /// Outstanding-senior-weighted current full term in days
    /// (`current_maturity − origination`), rounded. `null` when no loans are active or
    /// nothing is outstanding.
    ///
    /// Also backs the Trustee "Loans" page **Weighted tenor** tile.
    pub avg_duration_days: Option<i64>,
    /// Σ **outstanding** senior (`disbursed − repaid − written_down`, floored at 0) over active
    /// loans, USDC (6-decimal string). Distinct from `total_deployed` (senior + equity,
    /// original). Backs the Trustee "Loans" page **Deployed senior** tile; shares the
    /// outstanding-senior basis with the Senior-outst. column and the at-risk/concentration figures.
    pub deployed_senior: String,
    /// Outstanding-senior-weighted current senior interest rate (6-decimal fraction
    /// string), over active loans. Backs the **Weighted rate** tile. Same value and
    /// method as `avg_yield` (kept as a dedicated field for the Trustee contract);
    /// `null` when no loans are active or nothing is outstanding.
    pub weighted_rate: Option<String>,
    /// Outstanding-senior-weighted current full term in days, rounded, over active
    /// loans. Backs the **Weighted tenor** tile. Same value as `avg_duration_days`;
    /// `null` when no loans are active or nothing is outstanding.
    pub weighted_tenor_days: Option<i64>,
    /// Σ outstanding senior (`disbursed − repaid − written_down`, floored at 0) of
    /// at-risk loans — status `WatchList` or `Default`, over all open (originated,
    /// non-closed) loans, **including defaulted loans excluded from the active set**.
    /// USDC 6-decimal string; `"0.000000"` when none. Backs the **At-risk (WL +
    /// Default)** tile (absolute sub-figure).
    pub at_risk_wl_and_default_senior: String,
    /// At-risk senior over whole-book NAV (active-loan collateral + at-risk-default
    /// collateral), 4-decimal fraction string (e.g. `"0.0430"`), clamped to ≤ `"1.0000"`.
    /// Backs the **At-risk (WL + Default)** tile headline %. `null` when no collateral
    /// is available for the relevant book.
    pub at_risk_wl_and_default_pct: Option<String>,
    /// Largest single-commodity exposure by **outstanding**-senior share over active
    /// loans. Backs the **Top concentration** tile. `null` when Σ outstanding senior is zero.
    pub top_concentration: Option<TopConcentration>,
}

/// Per-loan spot-price inputs, keyed by `loan_ref`. Assembled by the handler from
/// the loan's collateral-valuation anchor (asset + provider) and the price series,
/// then passed into [`compute_loan_book`] so the pure computation stays DB-free.
#[derive(Debug, Clone, Default)]
pub struct LoanSpot {
    /// Latest spot price of the underlying asset (USD, decimal string).
    pub price: Option<String>,
    /// Trailing 7-day change as a decimal fraction string (e.g. `"0.0080"`).
    pub change_7d: Option<String>,
}

/// Largest single-commodity (underlying) exposure in the active loan book —
/// several loans of the same commodity are summed. Backs the Trustee "Loans"
/// page **Top concentration** tile (the policy limit is frontend-owned).
#[derive(Debug, Serialize, ToSchema)]
pub struct TopConcentration {
    /// Underlying commodity with the largest senior exposure.
    pub commodity: String,
    /// That commodity's share of Σ outstanding senior, 4-decimal fraction (e.g. `"0.0720"`).
    pub share: String,
}

/// One row in the Loan Book table.
#[derive(Debug, Serialize, ToSchema)]
pub struct LoanBookEntry {
    /// Chain the loan is drawn on.
    pub chain_id: i64,
    /// On-chain loan id (`uint256`, decimal string). Serialized as a string because a
    /// `uint256` exceeds `u64` and JSON's safe-integer range — same convention as
    /// `SubmissionView.loan_id`.
    pub loan_id: String,
    /// Originating party (e.g. `"Open Mineral"`).
    pub originator: String,
    /// Borrower identifier from the loan snapshot.
    pub borrower: String,
    /// Underlying commodity (e.g. `"Copper Concentrate"`).
    pub commodity: String,
    /// Principal = senior tranche + equity tranche, USDC (6-decimal string).
    pub principal: String,
    /// Outstanding senior = `disbursed − repaid − written_down` (floored at 0; zero until disbursed), USDC
    /// (6-decimal string). Backs the Trustee Loans table **Senior outst.** column
    /// (distinct from `principal`, which is the original senior + equity).
    pub senior_outstanding: String,
    /// Original senior tranche (deployed), USDC (6-decimal string) — distinct from
    /// `senior_outstanding` (net of repayment and write-down; zero until disbursed) and from `LoanBookSummary.deployed_senior`
    /// (the book-wide Σ *outstanding* senior). Backs the "Facility / senior" tile pairing
    /// with `principal`.
    pub original_senior_tranche: String,
    /// Rollover-aware maturity (`current_maturity_timestamp`, Unix seconds). Backs the
    /// **Maturity** column; reflects rollovers, unlike the origination-fixed term
    /// behind `duration_days`.
    pub maturity: i64,
    /// Next scheduled payment (Unix seconds). For today's **bullet loans** this equals
    /// the current rollover-adjusted maturity (`current_maturity_timestamp`, the same
    /// value as `maturity`); it is a distinct field so a future intra-loan schedule can
    /// diverge without a breaking change. Backs the Trustee **Nearest payment** value.
    pub next_payment_timestamp: i64,
    /// Whole days past `next_payment_timestamp`, or `null` when `now <=
    /// next_payment_timestamp`. Pure date math — non-null whenever past the next payment
    /// date, independent of loan status (a terminal `Closed`/`Default` loan past its
    /// maturity still reports a count). Computed server-side, same precedent as
    /// `days_on_watchlist`; backs the "N days late" form of **Nearest payment**.
    pub days_overdue: Option<i64>,
    /// Latest spot price of the loan's underlying asset (USD, decimal string), from the
    /// loan's configured price provider. `null` when the loan has no priced asset.
    pub spot_price: Option<String>,
    /// Trailing 7-day change of the underlying spot price, decimal fraction string
    /// (e.g. `"0.0080"` = +0.8 %, `"-0.0120"` = −1.2 %). `null` when a 7-day-prior
    /// price is unavailable or zero.
    pub spot_change_7d: Option<String>,
    /// Collateral value in USDC (6-decimal string), computed from the loan's
    /// collateral-valuation record (`loan_collateral_valuations` anchor, which carries
    /// quantity, plus latest assay / offtake) and the newest `loan_asset_prices` row
    /// for its asset.
    ///
    /// `null` when the loan has no valuation anchor or its asset has no price.
    pub collateral: Option<String>,
    /// Loan-to-value = `principal / collateral`, 4-decimal string (e.g. `"0.8511"`).
    ///
    /// `null` when `collateral` is unavailable or zero.
    pub ltv: Option<String>,
    /// Collateral Coverage Ratio in basis points (`14000` = 140 %) =
    /// `collateral / outstanding senior principal`. `null` when collateral is
    /// unavailable or the senior principal is fully repaid. Computed off-chain; the
    /// contract no longer reports a CCR.
    pub ccr_bps: Option<u32>,
    /// Current full loan term in days (`current_maturity − origination`, rollover-aware;
    /// the original maturity when the current one is absent).
    pub duration_days: i64,
    /// Current-epoch senior interest rate (`current_rate`, falling back to the genesis
    /// rate on pre-rework rows) as a decimal fraction, 6-decimal string (e.g. `"0.112000"`
    /// = 11.2 %). Matches the `apy` / `avg_yield` format used across the API.
    pub rate: String,
    /// Trade-finance protection instrument (e.g. "LC at sight", "Doc. coll.").
    ///
    /// Sourced from the loan metadata (`LoanSnapshot.protection`); `null` when the
    /// loan has no protection recorded (empty string in the snapshot).
    pub protection: Option<String>,
    /// Displayed loan status. The raw on-chain snapshot status (`Performing`,
    /// `WatchList`, `Default`, `Closed`) with two derived overrides layered on:
    /// `Disbursing` (USDC off-ramp not yet complete) and `Past Due` (past the current
    /// maturity). See [`display_status`].
    pub status: String,
    /// Raw on-chain loan status from the latest snapshot, with no display overrides:
    /// `Approved` | `Performing` | `WatchList` | `Default` | `Closed` (`Unknown` for an
    /// unrecognised on-chain value). Use it when the real chain state matters (e.g. a
    /// `Disbursing` / `Past Due` loan that is `WatchList` on chain). Old-registry loans
    /// may read shifted, see "Known limitation" in docs/product-specs/loan-status-timeline.md.
    pub onchain_status: String,
    /// Documents referenced in the loan metadata (Agreement, License, T&Cs, …).
    /// Empty when the loan's metadata records none.
    pub documents: Vec<LoanDocumentDto>,
    /// Cumulative offtaker cash received to date, USDC (6-decimal string). Backs the
    /// "Repaid to date" tile (`RepaymentSnapshot.offtaker_received`).
    pub repaid_to_date: String,
    /// Whether the loan's USDC off-ramp has been marked complete. Backs the
    /// "Facility / disbursed" tile (paired with `principal`, the facility amount).
    /// Mirrors the flag already used internally to derive the `Disbursing` status
    /// override (see [`display_status`]) — the protocol tracks only this binary
    /// flag, no partial-disbursement amount.
    pub disbursed: bool,
    /// Days since the loan's most recent transition into `WatchList` status.
    /// `null` unless the loan's current `status` is `WatchList`, or (rare) no
    /// matching on-chain transition event is found before `to`.
    pub days_on_watchlist: Option<i64>,
    /// Unix timestamp of the loan's most recent transition into `WatchList` status —
    /// the raw source `days_on_watchlist` is derived from, exposed so the frontend can
    /// render an exact "since `<date>`" sub-label instead of back-computing an
    /// approximate date from the day count. Same nullability as `days_on_watchlist`.
    pub watchlist_entered_at: Option<i64>,
    pub pocket: Option<LoanPocket>,
    pub ltv_bps: Option<u32>,
    pub margin_call_open: Option<bool>,
    pub price_stale: Option<bool>,
    pub pending_operations: Vec<PendingOperation>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct LoanPocket {
    pub snapshot_ledger: u32,
    pub supply_at_snapshot: String,
    pub opened: Option<String>,
    pub held: String,
    pub released_total: String,
    pub burned_total: String,
    pub claimed_total: String,
    pub complete: bool,
}

/// A single document reference (name + URI) from the loan metadata document.
#[derive(Debug, Clone, Deserialize, Serialize, ToSchema)]
pub struct LoanDocumentDto {
    pub name: String,
    pub uri: String,
}

/// Response for `GET /v1/loan-book`.
#[derive(Debug, Serialize, ToSchema)]
pub struct LoanBookResponse {
    pub summary: LoanBookSummary,
    /// Active loans (sorted by `principal` descending), followed by terminal
    /// (`Default` / `Closed`) loans, also sorted by `principal` descending among
    /// themselves. Terminal loans are visible here but excluded from every
    /// `summary` aggregate — see [`compute_loan_book`].
    pub loans: Vec<LoanBookEntry>,
}

// ── Submission DTOs ────────────────────────────────────────────────────────

/// Loan economics fixed at origination — the inputs behind the contract's
/// `ImmutableLoanData`. USDC amounts are human-unit decimal strings with up to 6
/// fractional digits; the validator parses and checks the same invariants `draw_loan`
/// enforces on-chain, and `draw_loan` in the response serves the converted values.
#[derive(Debug, Clone, Deserialize, Serialize, ToSchema)]
pub struct EconomicsInput {
    /// Total facility size, USDC human-unit decimal string. Must equal senior + equity.
    pub original_facility_size: String,
    /// Senior tranche, USDC human-unit decimal string.
    pub original_senior_tranche: String,
    /// Equity tranche, USDC human-unit decimal string.
    pub original_equity_tranche: String,
    /// Offtaker price, USDC human-unit decimal string. Must be `>= original_facility_size`.
    pub original_offtaker_price: String,
    /// Senior interest rate in basis points.
    pub senior_interest_rate_bps: u32,
    /// Origination timestamp (Unix seconds).
    pub origination_date: u64,
    /// Original maturity timestamp (Unix seconds). Must be after `origination_date`.
    pub original_maturity_date: u64,
}

/// Initial collateral location — mirrors the contract's `LocationUpdate`.
#[derive(Debug, Clone, Deserialize, Serialize, ToSchema)]
pub struct LocationInput {
    /// One of `Vessel`, `Warehouse`, `TankFarm`, `Other`.
    pub location_type: String,
    pub location_identifier: String,
    pub tracking_url: String,
    /// Report timestamp (Unix seconds).
    pub updated_at: u64,
}

/// Per-loan collateral-valuation anchor input — the data behind
/// `loan_collateral_valuations` (see `docs/product-specs/collateral-valuation.md`).
/// `commodity` is not repeated here; the anchor reuses `SubmitLoanRequest::commodity`.
#[derive(Debug, Clone, Deserialize, Serialize, ToSchema)]
pub struct CollateralValuationInput {
    /// One of `StandardGoods`, `MetalConcentrate`.
    pub valuation_mode: String,
    /// Headline symbol for the price feed (e.g. `XAU`).
    pub asset: String,
    /// Selects the `PriceProvider` implementation.
    pub price_provider: String,
    /// Haircut applied to collateral value — decimal fraction string in `[0, 1]`.
    pub haircut_pct: String,
    /// Current collateral quantity in dry metric tonnes (original less delivered) —
    /// non-negative decimal string.
    pub quantity_dmt: String,
}

/// Per-loan protocol fee schedule input — the data behind `loan_fee_schedule` (see
/// `docs/product-specs/yield.md` "Waterfall components"). All rates are basis points
/// (1 bp = 1/10_000).
#[derive(Debug, Clone, Deserialize, Serialize, ToSchema)]
pub struct FeeScheduleInput {
    /// Annualised management fee, applied to `senior_deployed * (tenor / 365)`.
    pub mgmt_fee_rate_bps: u32,
    /// Performance fee as a fraction of (gross interest − management fee); e.g. 2000 = 20%.
    /// Not annualised.
    pub perf_fee_rate_bps: u32,
    /// Annualised OET allocation, applied to `senior_deployed * (tenor / 365)`.
    pub oet_alloc_rate_bps: u32,
}

/// Request body for `POST /v1/loan-book/loan`. Carries the `draw_loan` inputs
/// (`metadata_uri`, `economics`, `data_room_id`), the off-chain metadata document
/// fields, and the collateral-valuation and fee-schedule anchors. Persisted for
/// trustee review.
#[derive(Debug, Clone, Deserialize, Serialize, ToSchema)]
pub struct SubmitLoanRequest {
    /// Deprecated: no longer a `draw_loan` input; accepted and stored verbatim, never validated.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(deprecated)]
    pub to: Option<String>,
    /// On-chain metadata URI pointer (`draw_loan`'s `metadata_uri`).
    pub metadata_uri: String,
    /// The borrower's data-room id, trimmed at ingest; its sha256 is `borrower_ref`.
    /// Optional for now and required in a later release.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_room_id: Option<String>,
    // ── Off-chain metadata document fields (the `LoanMetadataJson` shape) ──
    pub originator: String,
    pub borrower_id: String,
    pub commodity: String,
    pub corridor: String,
    pub governing_law: String,
    /// Trade-finance protection instrument (e.g. "LC at sight").
    #[serde(default)]
    pub protection: String,
    /// Optional secondary URI inside the metadata document.
    #[serde(default)]
    pub secondary_metadata_uri: Option<String>,
    /// Documents referenced in the metadata document (Agreement, License, T&Cs, …).
    #[serde(default)]
    pub documents: Vec<LoanDocumentDto>,
    /// Loan economics fixed at origination.
    pub economics: EconomicsInput,
    /// Deprecated: no longer a `draw_loan` input; accepted and stored verbatim, never validated.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(deprecated)]
    pub initial_ccr: Option<u32>,
    /// Deprecated: no longer a `draw_loan` input; accepted and stored verbatim, never validated.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(deprecated)]
    pub initial_location: Option<LocationInput>,
    /// Collateral-valuation anchor for this loan. Written to
    /// `loan_collateral_valuations` once the loan is drawn and linked.
    pub collateral_valuation: CollateralValuationInput,
    /// Protocol fee schedule for this loan. Written to `loan_fee_schedule` once the
    /// loan is drawn and linked.
    pub fee_schedule: FeeScheduleInput,
}

/// Response for `POST /v1/loan-book/loan`.
#[derive(Debug, Serialize, ToSchema)]
pub struct SubmitLoanResponse {
    /// Identifier of the newly created submission (the `submitted_loans` PK — not
    /// the on-chain `loan_id`, which does not exist until the loan is drawn).
    pub id: i64,
    /// Contract-ready `draw_loan` arguments for this submission. `null` only for an
    /// unconfigured `target_chain_id`.
    pub draw_loan: Option<DrawLoanArgs>,
}

/// Contract-ready arguments of the loan-registry `draw_loan` / `drawLoan(metadata_uri, economics)`,
/// derived at read time from the stored submission. Units are in
/// `docs/product-specs/api-authorization-loan-submission.md`.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct DrawLoanArgs {
    /// `draw_loan`'s `metadata_uri`; `null` when absent from the submission.
    pub metadata_uri: Option<String>,
    /// The `ImmutableLoanData` argument.
    pub economics: DrawLoanEconomics,
    /// Names of inputs that are absent or not representable in the contract type
    /// (`metadata_uri`, `data_room_id`, `economics.<input key>`), in a fixed order.
    pub missing_inputs: Vec<String>,
}

/// The contract's `ImmutableLoanData`; keys are the exact contract field names and each is
/// `null` when its input is absent or not representable.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct DrawLoanEconomics {
    /// sha256 of the trimmed `data_room_id` (UTF-8), 64 lowercase hex characters without `0x`.
    pub borrower_ref: Option<String>,
    /// u128 base units of the target chain's loan money (7 dp Stellar, 6 dp EVM), as a plain integer string.
    pub original_facility_size: Option<String>,
    /// u128 base units of the target chain's loan money (7 dp Stellar, 6 dp EVM), as a plain integer string.
    pub original_senior_tranche: Option<String>,
    /// u128 base units of the target chain's loan money (7 dp Stellar, 6 dp EVM), as a plain integer string.
    pub original_equity_tranche: Option<String>,
    /// u128 base units of the target chain's loan money (7 dp Stellar, 6 dp EVM), as a plain integer string.
    pub original_offtaker_price: Option<String>,
    /// u32 fixed-point with `ONE = 1_000_000` = 100 %/yr, i.e. `senior_interest_rate_bps * 100`.
    pub senior_interest_rate: Option<u32>,
    /// u64 unix seconds.
    pub origination_date: Option<u64>,
    /// u64 unix seconds.
    pub original_maturity_date: Option<u64>,
}

pub const STELLAR_LOAN_MONEY_DECIMALS: u32 = 7;
pub const EVM_LOAN_MONEY_DECIMALS: u32 = 6;

pub fn normalize_collateral_valuation(cv: &mut CollateralValuationInput) {
    cv.asset = cv.asset.trim().to_ascii_uppercase();
    cv.price_provider = cv.price_provider.trim().to_ascii_lowercase();
}

pub fn normalize_data_room_id(raw: Option<String>) -> Option<String> {
    raw.and_then(|s| {
        let t = s.trim();
        (!t.is_empty()).then(|| t.to_owned())
    })
}

pub fn borrower_ref_hex(data_room_id: &str) -> Option<String> {
    normalize_data_room_id(Some(data_room_id.to_owned())).map(|id| hex::encode(reference_hash(&id)))
}

const MAX_U128_INTEGER_DIGITS: usize = 39;

pub fn is_usdc_decimal(amount: &str, max_fraction_digits: usize) -> bool {
    let (int, frac) = match amount.split_once('.') {
        Some((i, f)) => (i, Some(f)),
        None => (amount, None),
    };
    let digits = |p: &str| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit());
    digits(int)
        && int.len() <= MAX_U128_INTEGER_DIGITS
        && frac.is_none_or(|f| digits(f) && f.len() <= max_fraction_digits)
}

pub fn usdc_to_base_units(amount: &str, decimals: u32) -> Option<String> {
    let decimals = decimals as usize;
    if !is_usdc_decimal(amount, decimals) {
        return None;
    }
    let (int, frac) = amount.split_once('.').unwrap_or((amount, ""));
    let padded = format!("{int}{frac:0<decimals$}");
    padded.parse::<u128>().ok().map(|v| v.to_string())
}

pub fn draw_loan_args(loan_data: &serde_json::Value) -> DrawLoanArgs {
    draw_loan_args_at(loan_data, STELLAR_LOAN_MONEY_DECIMALS)
}

pub fn draw_loan_args_at(loan_data: &serde_json::Value, money_decimals: u32) -> DrawLoanArgs {
    let mut missing: Vec<String> = Vec::new();
    let mut take = |name: &str, v: Option<String>| -> Option<String> {
        if v.is_none() {
            missing.push(name.to_owned());
        }
        v
    };
    let str_of = |v: &serde_json::Value, key: &str| -> Option<String> {
        v.get(key).and_then(|x| x.as_str()).map(str::to_owned)
    };
    let money = |econ: &serde_json::Value, key: &str| -> Option<String> {
        str_of(econ, key).and_then(|a| usdc_to_base_units(&a, money_decimals))
    };
    let empty = serde_json::Value::Null;
    let econ = loan_data.get("economics").unwrap_or(&empty);

    let metadata_uri = take(
        "metadata_uri",
        str_of(loan_data, "metadata_uri").filter(|s| !s.trim().is_empty()),
    );
    let borrower_ref = take(
        "data_room_id",
        str_of(loan_data, "data_room_id").and_then(|s| borrower_ref_hex(&s)),
    );
    let original_facility_size = take(
        "economics.original_facility_size",
        money(econ, "original_facility_size"),
    );
    let original_senior_tranche = take(
        "economics.original_senior_tranche",
        money(econ, "original_senior_tranche"),
    );
    let original_equity_tranche = take(
        "economics.original_equity_tranche",
        money(econ, "original_equity_tranche"),
    );
    let original_offtaker_price = take(
        "economics.original_offtaker_price",
        money(econ, "original_offtaker_price"),
    );
    let rate = econ
        .get("senior_interest_rate_bps")
        .and_then(serde_json::Value::as_u64)
        .and_then(|x| u32::try_from(x).ok())
        .and_then(|x| x.checked_mul(100));
    if rate.is_none() {
        missing.push("economics.senior_interest_rate_bps".to_owned());
    }
    let origination_date = econ
        .get("origination_date")
        .and_then(serde_json::Value::as_u64);
    if origination_date.is_none() {
        missing.push("economics.origination_date".to_owned());
    }
    let original_maturity_date = econ
        .get("original_maturity_date")
        .and_then(serde_json::Value::as_u64);
    if original_maturity_date.is_none() {
        missing.push("economics.original_maturity_date".to_owned());
    }

    DrawLoanArgs {
        metadata_uri,
        economics: DrawLoanEconomics {
            borrower_ref,
            original_facility_size,
            original_senior_tranche,
            original_equity_tranche,
            original_offtaker_price,
            senior_interest_rate: rate,
            origination_date,
            original_maturity_date,
        },
        missing_inputs: missing,
    }
}

pub fn draw_loan_for(
    kind: Option<ChainKind>,
    loan_data: &serde_json::Value,
) -> Option<DrawLoanArgs> {
    match kind {
        Some(ChainKind::Stellar) => Some(draw_loan_args_at(loan_data, STELLAR_LOAN_MONEY_DECIMALS)),
        Some(ChainKind::Evm) => Some(draw_loan_args_at(loan_data, EVM_LOAN_MONEY_DECIMALS)),
        None => None,
    }
}

/// Query params for `GET /v1/loan-book/submissions`.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct SubmissionsQuery {
    /// Filter by lifecycle status (`InReview`, `Approved`, `Rejected`,
    /// `ChangesRequested`). Omit for all.
    pub status: Option<String>,
}

/// One submission as returned to a trustee.
#[derive(Debug, Serialize, ToSchema)]
pub struct SubmissionView {
    pub id: i64,
    /// Lifecycle status. While pre-drawn this is the trustee **review** state
    /// (`InReview` | `Approved` | `Rejected` | `ChangesRequested`). Once the loan is
    /// drawn (`loan_id` set), it is the loan's **live on-chain** status (`Performing`
    /// | `WatchList` | `Default` | `Closed`), derived at read time from
    /// `contract_logs` — the weak bridge never copies on-chain state onto the
    /// submission row.
    pub status: String,
    /// Rejection/feedback reason; present iff the (stored review) status is
    /// `Rejected` or `ChangesRequested`.
    pub reason: Option<String>,
    /// The submitter's wallet address; `null` for a submission from an email session.
    pub originator: Option<String>,
    pub target_chain_id: i64,
    /// Chain the linked loan was drawn on; `null` while pre-drawn.
    pub chain_id: Option<i64>,
    /// On-chain loan id (`uint256`, decimal string) once the submission's loan is drawn
    /// and linked by `metadata_uri`; `null` while pre-drawn. Read-only pointer — the
    /// loan's live state lives in the on-chain loan book (`GET /v1/loan-book`); here it
    /// backs the derived `status` above. Serialized as a string because a `uint256`
    /// exceeds `u64` and JSON's safe-integer range.
    pub loan_id: Option<String>,
    /// Submission timestamp (RFC 3339).
    pub created_at: String,
    /// Last update timestamp (RFC 3339).
    pub updated_at: String,
    /// Documents referenced in the submitted metadata (Agreement, License, T&Cs, …),
    /// lifted from `loan_data.documents` for direct consumption. Empty for legacy
    /// submissions that predate the field (`loan_data` still carries it verbatim).
    pub documents: Vec<LoanDocumentDto>,
    /// `null` for an unconfigured `target_chain_id`, or once the submission is drawn or
    /// `Rejected`.
    pub draw_loan: Option<DrawLoanArgs>,
    /// The submitted payload, verbatim (legacy rows may carry `to`/`initial_ccr`/`initial_location`).
    pub loan_data: serde_json::Value,
}

/// Lift the `documents` array out of a stored submission payload. Missing or
/// malformed `documents` yields an empty vec (legacy submissions predate the field).
pub fn extract_documents(loan_data: &serde_json::Value) -> Vec<LoanDocumentDto> {
    loan_data
        .get("documents")
        .and_then(|v| serde_json::from_value::<Vec<LoanDocumentDto>>(v.clone()).ok())
        .unwrap_or_default()
}

impl SubmissionView {
    pub fn from_row(r: SubmittedLoanRow, kind: Option<ChainKind>) -> Self {
        let draw_possible = r.loan_id.is_none() && r.status != SubmissionStatus::Rejected.as_str();
        let draw_loan = draw_possible
            .then(|| draw_loan_for(kind, &r.loan_data))
            .flatten();
        SubmissionView {
            id: r.id,
            status: r.status,
            reason: r.reason,
            originator: r.originator,
            target_chain_id: r.target_chain_id,
            chain_id: r.chain_id,
            loan_id: r.loan_id.map(|id| loan_key(&id)),
            created_at: r.created_at.to_rfc3339(),
            updated_at: r.updated_at.to_rfc3339(),
            documents: extract_documents(&r.loan_data),
            draw_loan,
            loan_data: r.loan_data,
        }
    }
}

/// The trustee decision in `POST /v1/loan-book/submissions/{id}/review`.
///
/// `Approved` and `Rejected` are terminal — no further review is accepted once a
/// submission reaches either. `ChangesRequested` is non-final: the submission stays
/// open for a later review that can move it to `Approved`, `Rejected`, or another
/// round of `ChangesRequested`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, ToSchema)]
pub enum ReviewDecision {
    Approved,
    Rejected,
    ChangesRequested,
}

/// Request body for `POST /v1/loan-book/submissions/{id}/review`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct ReviewRequest {
    /// `Approved`, `Rejected`, or `ChangesRequested`.
    pub decision: ReviewDecision,
    /// Required when `decision` is `Rejected` or `ChangesRequested`; must be
    /// omitted/empty when `Approved`.
    #[serde(default)]
    pub reason: Option<String>,
}

/// OpenAPI doc bundle for the loan-book route.
#[derive(OpenApi)]
#[openapi(
    paths(
        get_loan_book,
        submit_loan,
        resubmit_loan,
        list_submissions,
        my_submissions,
        review_submission,
        complete_disbursement
    ),
    components(schemas(
        LoanBookResponse,
        LoanBookSummary,
        TopConcentration,
        LoanBookEntry,
        LoanPocket,
        PendingOperation,
        PendingOperationState,
        PendingTargetKind,
        LoanDocumentDto,
        SubmitLoanRequest,
        SubmitLoanResponse,
        EconomicsInput,
        DrawLoanArgs,
        DrawLoanEconomics,
        LocationInput,
        CollateralValuationInput,
        FeeScheduleInput,
        SubmissionView,
        ReviewRequest,
        ReviewDecision,
    )),
    modifiers(&SecurityAddon),
    tags((name = "LoanBook", description = "Protocol loan book aggregation"))
)]
pub struct LoanBookDoc;

// ── Router ───────────────────────────────────────────────────────────────────

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/loan-book", get(get_loan_book))
        .route("/loan-book/loan", post(submit_loan))
        .route("/loan-book/submissions/{id}/resubmit", post(resubmit_loan))
        .route("/loan-book/submissions", get(list_submissions))
        .route("/loan-book/submissions/mine", get(my_submissions))
        .route(
            "/loan-book/submissions/{id}/review",
            post(review_submission),
        )
        .route(
            "/loan-book/{loan_id}/disbursement/complete",
            post(complete_disbursement),
        )
}

// ── Handler ──────────────────────────────────────────────────────────────────

#[utoipa::path(
    get,
    path = "/v1/loan-book",
    params(LenientChainFilter),
    responses(
        (status = 200, description = "Loan book aggregates (active loans only) and the loan table (active loans, then terminal Default/Closed loans) for the selected chain, or for all configured chains when `chain_id` is omitted", body = LoanBookResponse),
        (status = 400, description = "Malformed or repeated chain_id"),
        (status = 500, description = "Internal server error"),
    ),
    tag = "LoanBook"
)]
async fn get_loan_book(
    State(state): State<Arc<AppState>>,
    chain: LenientChainFilter,
) -> Result<Json<LoanBookResponse>, ApiError> {
    handle_loan_book(&state, &chain.chain_ids(&state.chains))
        .await
        .map(Json)
}

/// Submit loan data. Restricted to callers holding the `originator` role
/// (authenticate via `POST /v1/auth/verify`, then send the JWT as
/// `Authorization: Bearer <token>`).
///
/// Validates the payload against the same invariants `draw_loan` enforces (`data_room_id`
/// is optional for now), then persists it as an `InReview` submission for trustee review.
/// The submitting account is recorded, and for a wallet session its address as the
/// originator (an email session has none). The
/// response carries the contract-ready `draw_loan` args for a Stellar target.
#[utoipa::path(
    post,
    path = "/v1/loan-book/loan",
    params(RequiredChain),
    request_body = SubmitLoanRequest,
    responses(
        (status = 201, description = "Submission accepted; awaiting trustee review. Carries the `draw_loan` args (`null` for an unconfigured target chain)", body = SubmitLoanResponse),
        (status = 400, description = "Payload failed validation, or missing, malformed, or unknown chain_id"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "Caller lacks the `originator` role"),
    ),
    security(("bearer_auth" = [])),
    tag = "LoanBook"
)]
async fn submit_loan(
    RequiredChain(chain): RequiredChain,
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Json(mut payload): Json<SubmitLoanRequest>,
) -> Result<(StatusCode, Json<SubmitLoanResponse>), ApiError> {
    if !claims.has_role(ORIGINATOR_ROLE) {
        return Err(ApiError::Forbidden(format!(
            "this endpoint requires the `{ORIGINATOR_ROLE}` role"
        )));
    }

    payload.data_room_id = normalize_data_room_id(payload.data_room_id.take());
    normalize_collateral_valuation(&mut payload.collateral_valuation);
    validate_submission(&payload).map_err(ApiError::BadRequest)?;

    // Structural checks pass; now confirm the on-chain metadata pointer resolves to a
    // document the indexer will accept. Fetching after validate_submission keeps the cheap
    // checks first and only pays the network round-trip for otherwise-valid payloads.
    validate_metadata_uri(state.loan_metadata_fetcher.as_ref(), &payload.metadata_uri)
        .await
        .map_err(ApiError::BadRequest)?;

    // Persist the payload verbatim; serialization of an owned struct cannot fail.
    let loan_data = serde_json::to_value(&payload)
        .map_err(|e| ApiError::Internal(anyhow::anyhow!("failed to serialize payload: {e}")))?;

    // One transaction: the submission and its valuation anchor / fee schedule land
    // together or not at all.
    let mut tx = state.pool.begin().await?;

    let address = claims.chain_id.map(|_| claims.sub.as_str());
    let id = SubmittedLoanRepo::insert(
        &mut tx,
        &loan_data,
        address,
        claims.account_id,
        chain.chain_id,
    )
    .await?;
    insert_valuation_and_fee_rows(&mut tx, id, &payload).await?;

    tx.commit().await?;

    let draw_loan = draw_loan_for(Some(chain.kind), &loan_data);
    Ok((
        StatusCode::CREATED,
        Json(SubmitLoanResponse { id, draw_loan }),
    ))
}

/// Parse a validated submission's typed valuation / fee fields and write its
/// `loan_collateral_valuations` + `loan_fee_schedule` rows on the caller's transaction.
/// Shared by [`submit_loan`] (fresh submission) and [`resubmit_loan`] (after the prior
/// rows are deleted). Re-parses the decimal/enum fields `validate_submission` already
/// checked so the typed writes below can bind them.
async fn insert_valuation_and_fee_rows(
    tx: &mut PgConnection,
    submitted_loan_id: i64,
    payload: &SubmitLoanRequest,
) -> Result<(), ApiError> {
    let valuation_mode =
        ValuationMode::try_from(payload.collateral_valuation.valuation_mode.clone())
            .map_err(|e| ApiError::BadRequest(e.to_string()))?;
    let haircut_pct =
        BigDecimal::from_str(&payload.collateral_valuation.haircut_pct).map_err(|_| {
            ApiError::BadRequest(format!(
                "haircut_pct is not a valid decimal: {}",
                payload.collateral_valuation.haircut_pct
            ))
        })?;
    let quantity_dmt =
        BigDecimal::from_str(&payload.collateral_valuation.quantity_dmt).map_err(|_| {
            ApiError::BadRequest(format!(
                "quantity_dmt is not a valid decimal: {}",
                payload.collateral_valuation.quantity_dmt
            ))
        })?;

    CollateralValuationRepo::insert_pending(
        &mut *tx,
        submitted_loan_id,
        &payload.commodity,
        valuation_mode,
        &payload.collateral_valuation.asset,
        &payload.collateral_valuation.price_provider,
        &haircut_pct,
        &quantity_dmt,
    )
    .await?;

    LoanFeeScheduleRepo::insert_pending(
        &mut *tx,
        submitted_loan_id,
        payload.fee_schedule.mgmt_fee_rate_bps as i32,
        payload.fee_schedule.perf_fee_rate_bps as i32,
        payload.fee_schedule.oet_alloc_rate_bps as i32,
    )
    .await?;

    Ok(())
}

/// Resubmit a `ChangesRequested` submission with a corrected payload, reopening it for
/// trustee review. Originator-only. Full replace: the entire `SubmitLoanRequest` is
/// re-validated (identically to [`submit_loan`]) and overwrites `loan_data`, the
/// valuation anchor, and the fee schedule; `status` resets to `InReview` and `reason`
/// clears. Only `ChangesRequested` submissions may be resubmitted — `InReview` (already
/// open) and the terminal `Approved`/`Rejected` states return `409`.
#[utoipa::path(
    post,
    path = "/v1/loan-book/submissions/{id}/resubmit",
    params(("id" = i64, Path, description = "Submission id")),
    request_body = SubmitLoanRequest,
    responses(
        (status = 200, description = "Resubmission accepted; submission reopened as InReview. Carries the `draw_loan` args (`null` for an unconfigured target chain)", body = SubmitLoanResponse),
        (status = 400, description = "Payload failed validation"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "Caller lacks the `originator` role"),
        (status = 404, description = "No submission with that id owned by the caller"),
        (status = 409, description = "Submission is not in ChangesRequested, or metadata_uri collides with another undrawn submission"),
    ),
    security(("bearer_auth" = [])),
    tag = "LoanBook"
)]
async fn resubmit_loan(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(mut payload): Json<SubmitLoanRequest>,
) -> Result<(StatusCode, Json<SubmitLoanResponse>), ApiError> {
    if !claims.has_role(ORIGINATOR_ROLE) {
        return Err(ApiError::Forbidden(format!(
            "this endpoint requires the `{ORIGINATOR_ROLE}` role"
        )));
    }

    payload.data_room_id = normalize_data_room_id(payload.data_room_id.take());
    normalize_collateral_valuation(&mut payload.collateral_valuation);
    validate_submission(&payload).map_err(ApiError::BadRequest)?;
    validate_metadata_uri(state.loan_metadata_fetcher.as_ref(), &payload.metadata_uri)
        .await
        .map_err(ApiError::BadRequest)?;

    // Distinguish "not found" (404) from "not resubmittable" (409): the guarded UPDATE
    // in `resubmit` only touches `ChangesRequested` rows, so a `false` result on an
    // existing row means the submission is InReview/Approved/Rejected.
    let existing = state
        .submitted_loan_repo
        .find(id)
        .await?
        .filter(|row| row.is_owned_by(claims.account_id, &claims.sub))
        .ok_or_else(|| ApiError::NotFound(format!("no submission with id {id}")))?;

    let loan_data = serde_json::to_value(&payload)
        .map_err(|e| ApiError::Internal(anyhow::anyhow!("failed to serialize payload: {e}")))?;

    // One transaction: the payload swap and its rewritten valuation anchor / fee schedule
    // land together or not at all.
    let mut tx = state.pool.begin().await?;

    // A unique violation here means the new `metadata_uri` collides with another undrawn
    // submission (partial unique index `submitted_loans_metadata_uri_unlinked_uk`) —
    // surface it as a 409, not a 500.
    let reopened =
        SubmittedLoanRepo::resubmit(&mut tx, id, &loan_data, claims.account_id, &claims.sub)
            .await
            .map_err(|e| match e {
                sqlx::Error::Database(ref db) if db.code().as_deref() == Some("23505") => {
                    ApiError::Conflict(format!(
                        "metadata_uri `{}` is already used by another undrawn submission",
                        payload.metadata_uri
                    ))
                }
                other => ApiError::from(other),
            })?;
    if !reopened {
        return Err(ApiError::Conflict(format!(
            "submission {id} is not in ChangesRequested and cannot be resubmitted"
        )));
    }

    // Full replace: drop the prior valuation / fee rows (each PK'd on submitted_loan_id)
    // and rewrite them from the new payload.
    CollateralValuationRepo::delete_for_submission(&mut tx, id).await?;
    LoanFeeScheduleRepo::delete_for_submission(&mut tx, id).await?;
    insert_valuation_and_fee_rows(&mut tx, id, &payload).await?;

    tx.commit().await?;

    let draw_loan = draw_loan_for(chain_kind(&state, existing.target_chain_id), &loan_data);
    Ok((StatusCode::OK, Json(SubmitLoanResponse { id, draw_loan })))
}

/// List loan submissions. Public — no authentication required. Optionally filter
/// by `status`; omit the query param to return all submissions, newest first.
#[utoipa::path(
    get,
    path = "/v1/loan-book/submissions",
    params(
        SubmissionsQuery,
        ("chain_id" = Option<i64>, Query, description = "Filter by target chain. Optional — omit for all submissions. A well-formed id not in CHAINS → 200 with an empty list. Malformed or repeated → 400.")
    ),
    responses(
        (status = 200, description = "Submissions (filtered by status and target chain if provided)", body = [SubmissionView]),
        (status = 400, description = "Unknown `status` filter value, or malformed/repeated chain_id"),
    ),
    tag = "LoanBook"
)]
async fn list_submissions(
    State(state): State<Arc<AppState>>,
    LenientChainFilter(scope): LenientChainFilter,
    Query(query): Query<SubmissionsQuery>,
) -> Result<Json<Vec<SubmissionView>>, ApiError> {
    let status = match query.status.as_deref() {
        None | Some("") => None,
        Some(s) => Some(SubmissionStatus::from_str(s).map_err(ApiError::BadRequest)?),
    };

    let target_chain = match scope {
        ChainScope::All => None,
        ChainScope::One(c) => Some(c.chain_id),
        ChainScope::Unconfigured(_) => return Ok(Json(Vec::new())),
    };

    let rows = state.submitted_loan_repo.list(status, target_chain).await?;
    submission_views(&state, rows).await
}

/// The caller's own submissions (by account, or by address for pre-#2721 rows), newest
/// first. `originator` only.
#[utoipa::path(
    get,
    path = "/v1/loan-book/submissions/mine",
    responses(
        (status = 200, description = "The caller's submissions", body = [SubmissionView]),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "Caller lacks the `originator` role"),
    ),
    security(("bearer_auth" = [])),
    tag = "LoanBook"
)]
async fn my_submissions(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<SubmissionView>>, ApiError> {
    if !claims.has_role(ORIGINATOR_ROLE) {
        return Err(ApiError::Forbidden(format!(
            "this endpoint requires the `{ORIGINATOR_ROLE}` role"
        )));
    }
    let mut rows = state.submitted_loan_repo.list(None, None).await?;
    rows.retain(|r| r.is_owned_by(claims.account_id, &claims.sub));
    submission_views(&state, rows).await
}

async fn submission_views(
    state: &AppState,
    rows: Vec<SubmittedLoanRow>,
) -> Result<Json<Vec<SubmissionView>>, ApiError> {
    // Weak bridge: a drawn submission's live status lives in `contract_logs`, not on
    // the submission row (whose stored `status` is frozen at the review outcome). Derive
    // it at read time — group the drawn rows by chain, fetch each loan's latest on-chain
    // status, and override the view's `status` for those rows.
    let mut ids_by_chain: HashMap<i64, Vec<BigDecimal>> = HashMap::new();
    for r in &rows {
        if let (Some(chain_id), Some(loan_id)) = (r.chain_id, r.loan_id.as_ref()) {
            ids_by_chain
                .entry(chain_id)
                .or_default()
                .push(loan_id.clone());
        }
    }
    let mut onchain_status: HashMap<(i64, String), String> = HashMap::new();
    for (chain_id, loan_ids) in &ids_by_chain {
        // A historical chain_id that is no longer configured keeps its stored status.
        let Ok(registry) = loan_registry_address(state, *chain_id) else {
            continue;
        };
        for (loan_id, status) in state
            .contract_logs_repo
            .latest_status_by_loans(&state.pool, *chain_id, registry, loan_ids)
            .await?
        {
            onchain_status.insert((*chain_id, loan_key(&loan_id)), status);
        }
    }

    let kinds: HashMap<i64, ChainKind> =
        state.chains.iter().map(|c| (c.chain_id, c.kind)).collect();
    let views = rows
        .into_iter()
        .map(|r| {
            let kind = kinds.get(&r.target_chain_id).copied();
            let mut view = SubmissionView::from_row(r, kind);
            if let (Some(chain_id), Some(loan_id)) = (view.chain_id, view.loan_id.as_ref()) {
                if let Some(status) = onchain_status.get(&(chain_id, loan_id.clone())) {
                    view.status.clone_from(status);
                }
            }
            view
        })
        .collect();
    Ok(Json(views))
}

/// Approve, reject, or request changes on a submission. Trustee-only. A rejection
/// or a changes-requested decision must carry a non-empty `reason`; an approval
/// must not. `Approved` and `Rejected` are terminal. `ChangesRequested` is
/// non-final — the submission stays open for review from `InReview` or
/// `ChangesRequested`; reviewing a submission already `Approved`/`Rejected`
/// returns `409 Conflict`.
#[utoipa::path(
    post,
    path = "/v1/loan-book/submissions/{id}/review",
    params(("id" = i64, Path, description = "Submission id")),
    request_body = ReviewRequest,
    responses(
        (status = 200, description = "Decision applied (Approved/Rejected are terminal; ChangesRequested remains open for another review)"),
        (status = 400, description = "Reject/ChangesRequested without a reason, or approve with one"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "role_required: the caller holds none of the accepted roles"),
        (status = 404, description = "No submission with that id"),
        (status = 409, description = "Submission is already Approved or Rejected (terminal)"),
    ),
    security(("bearer_auth" = [])),
    tag = "LoanBook"
)]
async fn review_submission(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(req): Json<ReviewRequest>,
) -> Result<StatusCode, ApiError> {
    require(&claims, Action::ReviewSubmission)?;

    let (new_status, reason) = resolve_review(&req).map_err(ApiError::BadRequest)?;

    // Distinguish "not found" (404) from "already decided" (409): the conditional
    // UPDATE only touches `InReview`/`ChangesRequested` rows, so a `false` result
    // means either "no such row" or "row exists but is terminal (Approved/Rejected)".
    if state.submitted_loan_repo.find(id).await?.is_none() {
        return Err(ApiError::NotFound(format!("no submission with id {id}")));
    }
    let updated = state
        .submitted_loan_repo
        .review(id, new_status, reason)
        .await?;
    if !updated {
        return Err(ApiError::Conflict(format!(
            "submission {id} has already been decided"
        )));
    }

    Ok(StatusCode::OK)
}

/// Mark a loan's USDC off-ramp complete, flipping it out of `Disbursing` so the API
/// surfaces its live on-chain status. Trustee-only. Idempotent — completing an
/// already-complete loan just refreshes the actor/timestamp. Returns `404` when no
/// loan with that id is indexed on the chain.
#[utoipa::path(
    post,
    path = "/v1/loan-book/{loan_id}/disbursement/complete",
    params(
        ("loan_id" = String, Path, description = "On-chain loan id"),
        RequiredChain,
    ),
    responses(
        (status = 200, description = "Off-ramp marked complete"),
        (status = 400, description = "Missing, malformed, or unknown chain_id; or malformed loan id"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "role_required: the caller holds none of the accepted roles"),
        (status = 404, description = "Loan not indexed on this chain"),
    ),
    security(("bearer_auth" = [])),
    tag = "LoanBook"
)]
async fn complete_disbursement(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Path(loan_id): Path<String>,
    RequiredChain(chain): RequiredChain,
) -> Result<StatusCode, ApiError> {
    // Trustee 403 / malformed-id 400 / not-indexed 404 — shared with
    // `routes::loan_transfers` so the guard semantics cannot drift (#1027).
    let chain_id = chain.chain_id;
    let loan_id = trustee_indexed_loan_guard(
        &claims,
        Action::CompleteDisbursement,
        &state,
        chain_id,
        &loan_id,
    )
    .await?;

    state
        .loan_disbursement_repo
        .mark_complete(chain_id, &loan_id, &claims.sub)
        .await?;

    Ok(StatusCode::OK)
}

/// Validate a review request and map it to the `(status, reason)` the repo expects.
/// Pure (no I/O) so it is unit-testable. Reject/ChangesRequested ⇒ a non-empty
/// `reason` is required; Approve ⇒ no reason may be supplied.
///
/// Public so the unit test in `packages/api/tests/loan_submission.rs` can exercise
/// it without the HTTP/DB layers.
pub fn resolve_review(req: &ReviewRequest) -> Result<(SubmissionStatus, Option<&str>), String> {
    match req.decision {
        ReviewDecision::Rejected => resolve_reason_required(req, SubmissionStatus::Rejected),
        ReviewDecision::ChangesRequested => {
            resolve_reason_required(req, SubmissionStatus::ChangesRequested)
        }
        ReviewDecision::Approved => {
            if req.reason.as_deref().is_some_and(|r| !r.trim().is_empty()) {
                return Err("`reason` must not be set when approving a submission".to_owned());
            }
            Ok((SubmissionStatus::Approved, None))
        }
    }
}

/// Shared branch for the two decisions (`Rejected`, `ChangesRequested`) that
/// require a non-empty `reason`.
fn resolve_reason_required(
    req: &ReviewRequest,
    status: SubmissionStatus,
) -> Result<(SubmissionStatus, Option<&str>), String> {
    let reason = req
        .reason
        .as_deref()
        .map(str::trim)
        .filter(|r| !r.is_empty())
        .ok_or_else(|| {
            "a non-empty `reason` is required to reject or request changes on a submission"
                .to_owned()
        })?;
    Ok((status, Some(reason)))
}

/// Validate a loan submission against the same invariants `draw_loan` enforces.
/// Pure (no I/O) so it is unit-testable without the HTTP/DB layers.
///
/// Public so the unit test in `packages/api/tests/loan_submission.rs` can exercise
/// it without the HTTP/DB layers.
pub fn validate_submission(req: &SubmitLoanRequest) -> Result<(), String> {
    if req.metadata_uri.trim().is_empty() {
        return Err("`metadata_uri` must not be empty".to_owned());
    }

    let parse = |label: &str, s: &str| -> Result<BigDecimal, String> {
        BigDecimal::from_str(s).map_err(|_| format!("`{label}` is not a valid decimal: {s}"))
    };
    for (label, v) in [
        (
            "original_facility_size",
            &req.economics.original_facility_size,
        ),
        (
            "original_senior_tranche",
            &req.economics.original_senior_tranche,
        ),
        (
            "original_equity_tranche",
            &req.economics.original_equity_tranche,
        ),
        (
            "original_offtaker_price",
            &req.economics.original_offtaker_price,
        ),
    ] {
        if !is_usdc_decimal(v, 6) {
            return Err(format!(
                "`{label}` must be a non-negative decimal with at most 6 fractional digits: {v}"
            ));
        }
    }
    let facility = parse(
        "original_facility_size",
        &req.economics.original_facility_size,
    )?;
    let senior = parse(
        "original_senior_tranche",
        &req.economics.original_senior_tranche,
    )?;
    let equity = parse(
        "original_equity_tranche",
        &req.economics.original_equity_tranche,
    )?;
    let offtaker = parse(
        "original_offtaker_price",
        &req.economics.original_offtaker_price,
    )?;

    if &senior + &equity != facility {
        return Err("senior + equity tranche must equal facility size".to_owned());
    }
    if offtaker < facility {
        return Err("original_offtaker_price must be >= original_facility_size".to_owned());
    }
    if req.economics.original_maturity_date <= req.economics.origination_date {
        return Err("original_maturity_date must be after origination_date".to_owned());
    }

    match req.collateral_valuation.valuation_mode.as_str() {
        "StandardGoods" | "MetalConcentrate" => {}
        other => {
            return Err(format!(
                "unknown valuation_mode `{other}` (expected StandardGoods or MetalConcentrate)"
            ))
        }
    }
    if !shared::security_marks::valid_asset(&req.collateral_valuation.asset) {
        return Err(format!(
            "`asset` must be 1-16 characters of A-Z, 0-9, `_` or `-` (got `{}`)",
            req.collateral_valuation
                .asset
                .chars()
                .take(32)
                .collect::<String>()
        ));
    }
    if !is_known_provider(&req.collateral_valuation.price_provider) {
        return Err(format!(
            "unknown price_provider `{}` (expected one of: {})",
            req.collateral_valuation.price_provider,
            known_provider_keys().join(", ")
        ));
    }
    let haircut_pct = parse("haircut_pct", &req.collateral_valuation.haircut_pct)?;
    // BigDecimal only implements `PartialOrd<i32>` (not the reverse), so
    // `RangeInclusive::contains` doesn't type-check here.
    #[allow(clippy::manual_range_contains)]
    let out_of_range = haircut_pct < 0 || haircut_pct > 1;
    if out_of_range {
        return Err(format!(
            "haircut_pct must be between 0 and 1; got {haircut_pct}"
        ));
    }
    let quantity_dmt = parse("quantity_dmt", &req.collateral_valuation.quantity_dmt)?;
    if quantity_dmt <= 0 {
        return Err(format!("quantity_dmt must be > 0; got {quantity_dmt}"));
    }

    if req.fee_schedule.perf_fee_rate_bps > 10_000 {
        return Err(format!(
            "perf_fee_rate_bps must be <= 10000 (100%); got {}",
            req.fee_schedule.perf_fee_rate_bps
        ));
    }

    Ok(())
}

/// Fetch the document at `uri` and confirm it deserialises into `LoanMetadataJson` —
/// the exact type the worker's indexer parses. This catches a broken or malformed
/// metadata pointer at submission time rather than after the loan is drawn on-chain.
///
/// Any fetch or parse failure (unreachable URI, non-JSON body, unknown/missing field —
/// `LoanMetadataJson` is `deny_unknown_fields`) maps to a `BadRequest` message: the
/// submitter's URI is the input under validation, so the failure is theirs to fix.
///
/// Kept separate from the pure [`validate_submission`] (which does no I/O) and `pub` so
/// the unit test in `packages/api/tests/loan_submission.rs` can exercise it with a mock
/// fetcher.
pub async fn validate_metadata_uri(
    fetcher: &dyn LoanMetadataFetcher,
    uri: &str,
) -> Result<(), String> {
    fetcher.fetch_metadata(uri).await.map(|_| ()).map_err(|e| {
        format!("`metadata_uri` did not resolve to a valid loan-metadata document: {e}")
    })
}

pub async fn handle_loan_book(
    state: &AppState,
    chain_ids: &[i64],
) -> Result<LoanBookResponse, ApiError> {
    // As-of "now" — this endpoint reports the current loan book, matching the
    // window-ends-at-now semantics of the other read endpoints.
    let to = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;

    let mut loans: Vec<LoanSnapshotRow> = Vec::new();
    let mut events: Vec<LifecycleRow> = Vec::new();
    let mut anchors: Vec<CollateralValuationRow> = Vec::new();
    let mut assays: HashMap<LoanRef, AssayRow> = HashMap::new();
    let mut offtakes: HashMap<LoanRef, OfftakeTermsRow> = HashMap::new();
    let mut disbursement_by_loan: HashMap<LoanRef, bool> = HashMap::new();
    let mut watchlist_entry_by_loan: HashMap<LoanRef, i64> = HashMap::new();

    // Sequential per-chain reads: latency grows linearly with the configured chain count.
    for &chain_id in chain_ids {
        // A chain the API is not configured for has no registry to read: skipped, not 400.
        let Some(registry) = state.loan_registry_addresses.get(&chain_id) else {
            continue;
        };

        let chain_loans = state
            .contract_logs_repo
            .list_latest_loan_snapshots(&state.pool, chain_id, registry, to)
            .await?;
        if chain_loans.is_empty() {
            continue;
        }

        events.extend(
            state
                .contract_logs_repo
                .list_loan_lifecycle_events_for_registry(&state.pool, chain_id, registry, to)
                .await?,
        );

        let chain_anchors = state
            .collateral_valuation_repo
            .all_anchors(chain_id)
            .await?;
        if !chain_anchors.is_empty() {
            let repo = &state.collateral_valuation_repo;
            assays.extend(
                repo.latest_assays(chain_id)
                    .await?
                    .into_iter()
                    .map(|r| (loan_ref(r.chain_id, &r.loan_id), r)),
            );
            offtakes.extend(
                repo.latest_offtakes(chain_id)
                    .await?
                    .into_iter()
                    .map(|r| (loan_ref(r.chain_id, &r.loan_id), r)),
            );
        }

        // Per-loan USDC off-ramp completion. Absent → not complete (Disbursing).
        disbursement_by_loan.extend(
            state
                .loan_disbursement_repo
                .list_for_chain(chain_id)
                .await?
                .into_iter()
                .map(|(loan_id, complete)| (loan_ref(chain_id, &loan_id), complete)),
        );

        // Per-loan timestamp of the most recent WatchList entry. Backs
        // `days_on_watchlist` — absent → no known transition (null field).
        watchlist_entry_by_loan.extend(
            state
                .contract_logs_repo
                .latest_watchlist_entry_by_chain(&state.pool, chain_id, registry, to)
                .await?
                .into_iter()
                .map(|(loan_id, ts)| (loan_ref(chain_id, &loan_id), ts)),
        );

        loans.extend(chain_loans);
        anchors.extend(chain_anchors);
    }

    if loans.is_empty() {
        return Ok(empty_response());
    }

    // Prices are global (not chain-scoped): fetched ONCE and shared by both builders.
    let latest_prices: HashMap<(String, String), BigDecimal> = state
        .loan_asset_price_repo
        .latest_prices()
        .await?
        .into_iter()
        .map(|(asset, provider, price)| ((asset, provider), price))
        .collect();

    let collateral_by_loan = collateral_by_loan(&anchors, &assays, &offtakes, &latest_prices)?;
    let spot_by_loan = spot_by_loan(state, to, &anchors, &latest_prices).await?;

    let mut resp = compute_loan_book(
        &loans,
        &events,
        to,
        &collateral_by_loan,
        &spot_by_loan,
        &disbursement_by_loan,
        &watchlist_entry_by_loan,
    );
    let pockets = pockets_by_loan(state, chain_ids).await?;
    attach_pockets(&mut resp, &pockets);
    let security = security_by_loan(state, chain_ids).await?;
    attach_security(&mut resp, &security);
    let pending = pending_ops_by_loan(state, chain_ids, to).await?;
    attach_pending_operations(&mut resp, pending);
    Ok(resp)
}

async fn pockets_by_loan(
    state: &AppState,
    chain_ids: &[i64],
) -> Result<HashMap<LoanRef, (ChainKind, PocketFold)>, ApiError> {
    let repo = PocketRepo::new(state.pool.clone());
    let mut out = HashMap::new();
    for &chain_id in chain_ids {
        let Some(pocket) = state.pocket_addresses.get(&chain_id) else {
            continue;
        };
        let Some(kind) = chain_kind(state, chain_id) else {
            continue;
        };
        let (events, claims, seeds) = tokio::try_join!(
            repo.list_events(chain_id, pocket),
            repo.list_claim_totals(chain_id, pocket),
            repo.list_seeds(chain_id, pocket),
        )?;
        for (loan_id, fold) in fold_pockets(&events, &claims, &seeds) {
            out.insert(loan_ref(chain_id, &loan_id), (kind, fold));
        }
    }
    Ok(out)
}

async fn security_by_loan(
    state: &AppState,
    chain_ids: &[i64],
) -> Result<HashMap<LoanRef, LoanBookSecurityFields>, ApiError> {
    let repo = SecurityRegistryRepo::new(state.pool.clone());
    let mut out = HashMap::new();
    for &chain_id in chain_ids {
        let Some(contract) = state.security_registry_addresses.get(&chain_id) else {
            continue;
        };
        for row in repo.list_loan_book_security(chain_id, contract).await? {
            out.insert(
                (chain_id, row.loan_id.to_string()),
                loan_book_security_fields(&row),
            );
        }
    }
    Ok(out)
}

async fn pending_ops_by_loan(
    state: &AppState,
    chain_ids: &[i64],
    now: i64,
) -> Result<HashMap<LoanRef, Vec<PendingOperation>>, ApiError> {
    let repo = AccessManagerRepo::new(state.pool.clone());
    let mut out = HashMap::new();
    for &chain_id in chain_ids {
        let scope = chain_scope(
            chain_id,
            &state.loan_registry_addresses,
            &state.minter_addresses,
            &state.security_registry_addresses,
        );
        let targets = scope.targets();
        if targets.is_empty() {
            continue;
        }
        let rows = repo
            .list_pending_loan_ops(chain_id, &targets, scope.security_registry, None)
            .await?;
        out.extend(group_by_loan(chain_id, &rows, &scope, now));
    }
    Ok(out)
}

pub fn attach_pending_operations<S: std::hash::BuildHasher>(
    resp: &mut LoanBookResponse,
    mut by_loan: HashMap<LoanRef, Vec<PendingOperation>, S>,
) {
    for entry in &mut resp.loans {
        entry.pending_operations = by_loan
            .remove(&(entry.chain_id, entry.loan_id.clone()))
            .unwrap_or_default();
    }
}

pub fn attach_security<S: std::hash::BuildHasher>(
    resp: &mut LoanBookResponse,
    by_loan: &HashMap<LoanRef, LoanBookSecurityFields, S>,
) {
    for entry in &mut resp.loans {
        let fields = by_loan
            .get(&(entry.chain_id, entry.loan_id.clone()))
            .copied()
            .unwrap_or_default();
        entry.ltv_bps = fields.ltv_bps;
        entry.margin_call_open = fields
            .margin_call_open
            .map(|o| o && entry.status != "Closed");
        entry.price_stale = fields.price_stale;
    }
}

pub fn loan_pocket(kind: ChainKind, fold: &PocketFold) -> LoanPocket {
    let usdc = |raw: &BigDecimal| base6_to_decimal_string(&normalize_usdc_amount(kind, raw));
    LoanPocket {
        snapshot_ledger: fold.snapshot_ledger as u32,
        supply_at_snapshot: fold.supply_at_snapshot.to_plain_string(),
        opened: fold.opened.as_ref().map(usdc),
        held: usdc(&fold.held),
        released_total: usdc(&fold.released_total),
        burned_total: usdc(&fold.burned_total),
        claimed_total: usdc(&fold.claimed_total),
        complete: fold.complete,
    }
}

pub fn attach_pockets<S: std::hash::BuildHasher>(
    resp: &mut LoanBookResponse,
    pockets: &HashMap<LoanRef, (ChainKind, PocketFold), S>,
) {
    for entry in &mut resp.loans {
        let key = (entry.chain_id, entry.loan_id.clone());
        entry.pocket = pockets
            .get(&key)
            .map(|(kind, fold)| loan_pocket(*kind, fold));
    }
}

/// Build the per-loan spot map: `(chain_id, loan_id) → { latest price, trailing 7-day change }`,
/// for the underlying asset each loan's collateral-valuation anchor names (asset +
/// price provider). `latest` is the pre-fetched latest price per (asset, provider);
/// the 7-day change compares it against the newest price in the window
/// `(to − 14d, to − 7d]` (`prices_as_of`) so a stale price can't masquerade as the
/// 7-day-prior value. Loans without an anchor, or an asset/provider with no stored
/// price, are absent (→ `null` fields).
async fn spot_by_loan(
    state: &AppState,
    to: i64,
    anchors: &[CollateralValuationRow],
    latest: &HashMap<(String, String), BigDecimal>,
) -> Result<HashMap<LoanRef, LoanSpot>, ApiError> {
    if anchors.is_empty() {
        return Ok(HashMap::new());
    }

    // Newest price in the trailing window (to−14d, to−7d], per (asset, provider):
    // the "~7 days ago" reference, floored so an ancient price isn't used.
    let cutoff = DateTime::<Utc>::from_timestamp(to - 7 * SECS_PER_DAY, 0)
        .ok_or_else(|| ApiError::Internal(anyhow::anyhow!("invalid `to` timestamp: {to}")))?;
    let not_before = DateTime::<Utc>::from_timestamp(to - 14 * SECS_PER_DAY, 0)
        .ok_or_else(|| ApiError::Internal(anyhow::anyhow!("invalid `to` timestamp: {to}")))?;
    let prior: HashMap<(String, String), BigDecimal> = state
        .loan_asset_price_repo
        .prices_as_of(cutoff, not_before)
        .await?
        .into_iter()
        .map(|(asset, provider, price)| ((asset, provider), price))
        .collect();

    let zero = BigDecimal::from(0);
    let mut map = HashMap::new();
    for anchor in anchors {
        let pair = (anchor.asset.clone(), anchor.price_provider.clone());
        let Some(spot) = latest.get(&pair) else {
            continue;
        };
        // 7-day change as a decimal fraction; null when no in-window prior price (or zero).
        let change_7d = prior.get(&pair).filter(|p| *p > &zero).map(|p| {
            ((spot - p) / p)
                .with_scale_round(4, RoundingMode::HalfUp)
                .to_plain_string()
        });
        map.insert(
            loan_ref(anchor.chain_id, &anchor.loan_id),
            LoanSpot {
                // Full precision — the change above is derived from this same value,
                // and sub-dollar assets must not be truncated to 2 decimals.
                price: Some(spot.to_plain_string()),
                change_7d,
            },
        );
    }
    Ok(map)
}

/// Build the per-loan collateral map: `(chain_id, loan_id) → collateral in micro-USDC`, valued
/// from the collateral-valuation record (anchor, which carries quantity, plus latest
/// assay / offtake) and the latest reference price via [`compute_collateral`].
/// Collateral comes out in USD; the `×1e6` scales it to the base-6 units of the
/// on-chain tranche amounts so `compute_loan_book` can format and ratio it against
/// principal.
///
/// `anchors`, `assays`, `offtakes` and `latest_prices` are pre-fetched by the handler
/// (anchors and prices shared with `spot_by_loan`). Loans whose record is incomplete (missing assay/offtake/price for
/// their mode) are simply absent from the map (→ `null`).
fn collateral_by_loan(
    anchors: &[CollateralValuationRow],
    assays: &HashMap<LoanRef, AssayRow>,
    offtakes: &HashMap<LoanRef, OfftakeTermsRow>,
    latest_prices: &HashMap<(String, String), BigDecimal>,
) -> Result<HashMap<LoanRef, BigDecimal>, ApiError> {
    if anchors.is_empty() {
        return Ok(HashMap::new());
    }
    // Regroup the flat (asset, provider)→price table into provider→(asset→price), so each
    // loan can be priced against every asset its provider serves. A concentrate prices
    // each payable metal by its own asset (gold→XAU, silver→XAG); standard goods uses the
    // anchor's headline asset. All metals of a loan share the anchor's provider.
    let mut prices_by_provider: HashMap<&str, HashMap<String, BigDecimal>> = HashMap::new();
    for ((asset, provider), price) in latest_prices {
        prices_by_provider
            .entry(provider.as_str())
            .or_default()
            .insert(asset.clone(), price.clone());
    }
    let empty = HashMap::new();

    let scale = BigDecimal::from(1_000_000);
    let mut map = HashMap::new();
    for anchor in anchors {
        let key = loan_ref(anchor.chain_id, &anchor.loan_id);
        let prices = prices_by_provider
            .get(anchor.price_provider.as_str())
            .unwrap_or(&empty);
        let computed = compute_collateral(anchor, assays.get(&key), offtakes.get(&key), prices)
            .map_err(ApiError::Internal)?;
        if let Some(c) = computed {
            map.insert(key, c.collateral_value * &scale);
        }
    }
    Ok(map)
}

/// Canonical map key for a loan id: the `NUMERIC(78,0)` rendered at scale 0, so the
/// valuation-anchor `loan_id` and the snapshot `loan_id` agree regardless of the
/// scale each `BigDecimal` happens to carry.
pub fn loan_key(loan_id: &BigDecimal) -> String {
    loan_id
        .with_scale_round(0, RoundingMode::Down)
        .to_plain_string()
}

/// Loan identity across chains: loan ids are only unique within a chain.
pub type LoanRef = (i64, String);

pub fn loan_ref(chain_id: i64, loan_id: &BigDecimal) -> LoanRef {
    (chain_id, loan_key(loan_id))
}

// ── Compute ──────────────────────────────────────────────────────────────────

/// Per-loan principal = senior tranche + equity tranche.
fn principal_of(loan: &LoanSnapshotRow) -> BigDecimal {
    &loan.snapshot.original_senior_tranche + &loan.snapshot.original_equity_tranche
}

/// Pure computation: no DB calls. Builds the Loan Book summary + loan table from
/// pre-fetched loan snapshots and lifecycle events as-of `to`.
///
/// "Active" = `origination_date <= to` and status at `to` is Approved / Performing /
/// WatchList (`shared::loan_status`). Maturity does **not** remove a loan: a
/// past-maturity, still-open loan stays active and surfaces as `Past Due`. Default and
/// Closed move a loan from active to **terminal**; a cure (Default → WatchList) brings
/// it back.
///
/// The returned `loans` table includes *both* sets — active loans first (existing
/// sort), then terminal loans appended after, each sorted by principal descending
/// among themselves — but every `summary` aggregate (`total_deployed`, `avg_yield`,
/// `total_collateral`, etc.) is computed over the active set only, so a default/close
/// event never perturbs the book's headline figures. Terminal loans still feed the
/// separate `at_risk_wl_and_default_*` metrics below, same as before.
///
/// `collateral_by_loan` maps `loan_ref(chain_id, loan_id)` → collateral value in micro-USDC
/// (the valuation record's collateral value × 1e6); loans absent from the map have no
/// priced collateral and serialize `collateral` / `ltv` as `null`. `total_collateral` is
/// `null` when no active loan has a value, `senior_debt_coverage` when no active loan with
/// outstanding senior has one.
///
/// `disbursement_by_loan` maps `loan_ref(chain_id, loan_id)` → `off_ramp_complete`. Loans absent
/// from the map are treated as NOT complete (still `Disbursing`), matching the
/// "default after draw" semantics.
///
/// `watchlist_entry_by_loan` maps `loan_ref(chain_id, loan_id)` → the Unix timestamp of the
/// loan's most recent `LoanStatusUpdated` transition into `WatchList`. Backs
/// `days_on_watchlist`; only consulted for loans whose current `status` is
/// `WatchList` — absent for any other loan, and absent (→ `null`) even for a
/// currently-`WatchList` loan if no matching transition event is found.
///
/// Public so the compute-layer test in `packages/api/tests/loan_book.rs` can
/// exercise it without the HTTP/DB layers.
/// Per-loan ingredients an *active* loan folds into the `LoanBookSummary` aggregates,
/// alongside the entry itself. Returned by [`build_loan_entry`] so the caller decides
/// whether to accumulate them — active loans do, terminal (Default/Closed) loans don't.
struct EntryComputation {
    entry: LoanBookEntry,
    principal: BigDecimal,
    outstanding_senior: BigDecimal,
    rate_ppm: u32,
    duration_days: i64,
    collateral: Option<BigDecimal>,
}

/// Build a single `LoanBookEntry` (plus the raw numeric ingredients an active loan
/// would fold into the summary aggregates) from a loan snapshot and the per-loan
/// lookup maps. Pure — no aggregation side effects; shared by the active and terminal
/// loops in [`compute_loan_book`].
fn build_loan_entry<S: std::hash::BuildHasher>(
    loan: &LoanSnapshotRow,
    to: i64,
    collateral_by_loan: &HashMap<LoanRef, BigDecimal, S>,
    spot_by_loan: &HashMap<LoanRef, LoanSpot, S>,
    disbursement_by_loan: &HashMap<LoanRef, bool, S>,
    watchlist_entry_by_loan: &HashMap<LoanRef, i64, S>,
) -> EntryComputation {
    let zero = BigDecimal::from(0);
    let s = &loan.snapshot;
    let key = loan_ref(loan.chain_id, &loan.loan_id);
    let principal = principal_of(loan);
    let duration_days = current_tenor_days(s);
    let rate_ppm = s.current_rate_ppm();
    let rate = ppm_to_fraction_string(&BigDecimal::from(i64::from(rate_ppm)));

    // Outstanding senior = disbursed − repaid − written_down, floored at zero. Drives the
    // "Senior outst." column, the CCR denominator, deployed_senior, and the top-concentration tile.
    let outstanding_senior = s.outstanding_senior_principal();

    // Collateral value (micro-USDC) from the valuation record, keyed by loan_id.
    // Absent → null; present-but-zero → value 0 with null LTV/CCR (no division).
    // CCR = collateral / outstanding senior principal (both micro-USDC, so the
    // ratio is unit-free).
    let (collateral, ltv, ccr, collateral_raw) = match collateral_by_loan.get(&key) {
        Some(c) => {
            let ltv = (c > &zero).then(|| {
                (&principal / c)
                    .with_scale_round(4, RoundingMode::HalfUp)
                    .to_plain_string()
            });
            let ccr =
                (c > &zero && outstanding_senior > zero).then(|| ccr_bps(c, &outstanding_senior));
            (Some(base6_to_decimal_string(c)), ltv, ccr, Some(c.clone()))
        }
        None => (None, None, None, None),
    };

    let spot = spot_by_loan.get(&key);

    // Displayed status = raw on-chain status with the Disbursing / Past Due
    // overrides layered on. Absent disbursement row → not complete (Disbursing).
    let off_ramp_complete = disbursement_by_loan.get(&key).copied().unwrap_or(false);
    let status = display_status(
        &s.status,
        off_ramp_complete,
        to,
        s.current_maturity_timestamp,
    );

    // Most recent WatchList-entry timestamp. Only meaningful while the loan is
    // CURRENTLY WatchList — a stale entry timestamp from a loan that has since
    // left WatchList must not leak through as a non-null value.
    let watchlist_entered_at = (s.status == "WatchList")
        .then(|| watchlist_entry_by_loan.get(&key).copied())
        .flatten();
    let days_on_watchlist = watchlist_entered_at.map(|entered_at| (to - entered_at) / SECS_PER_DAY);

    // Next scheduled payment: for bullet loans, the current rollover-adjusted maturity.
    // `days_overdue` is pure date math — whole days past it, `null` until then, with no
    // dependency on status (see the field docs on `LoanBookEntry`).
    let next_payment_timestamp = s.current_maturity_timestamp;
    let days_overdue =
        (to > next_payment_timestamp).then(|| (to - next_payment_timestamp) / SECS_PER_DAY);

    let entry = LoanBookEntry {
        chain_id: loan.chain_id,
        loan_id: loan_key(&loan.loan_id),
        originator: s.originator.clone(),
        borrower: s.borrower_id.clone(),
        commodity: s.commodity.clone(),
        principal: base6_to_decimal_string(&principal),
        senior_outstanding: base6_to_decimal_string(&outstanding_senior),
        original_senior_tranche: base6_to_decimal_string(&s.original_senior_tranche),
        maturity: s.current_maturity_timestamp,
        next_payment_timestamp,
        days_overdue,
        spot_price: spot.and_then(|sp| sp.price.clone()),
        spot_change_7d: spot.and_then(|sp| sp.change_7d.clone()),
        collateral,
        ltv,
        ccr_bps: ccr,
        duration_days,
        rate,
        // Protection instrument from the loan metadata; empty string ⇒ null.
        protection: (!s.protection.is_empty()).then(|| s.protection.clone()),
        status,
        onchain_status: s.status.clone(),
        documents: s
            .documents
            .iter()
            .map(|d| LoanDocumentDto {
                name: d.name.clone(),
                uri: d.uri.clone(),
            })
            .collect(),
        repaid_to_date: base6_to_decimal_string(&s.repayment.offtaker_received),
        disbursed: off_ramp_complete,
        days_on_watchlist,
        watchlist_entered_at,
        pocket: None,
        ltv_bps: None,
        margin_call_open: None,
        price_stale: None,
        pending_operations: Vec::new(),
    };

    EntryComputation {
        entry,
        principal,
        outstanding_senior,
        rate_ppm,
        duration_days,
        collateral: collateral_raw,
    }
}

pub fn compute_loan_book<S: std::hash::BuildHasher>(
    loans: &[LoanSnapshotRow],
    events: &[LifecycleRow],
    to: i64,
    collateral_by_loan: &HashMap<LoanRef, BigDecimal, S>,
    spot_by_loan: &HashMap<LoanRef, LoanSpot, S>,
    disbursement_by_loan: &HashMap<LoanRef, bool, S>,
    watchlist_entry_by_loan: &HashMap<LoanRef, i64, S>,
) -> LoanBookResponse {
    let timelines: Vec<LoanTimeline> = loans
        .iter()
        .map(|loan| LoanTimeline::for_loan(loan, events))
        .collect();

    // Active loan set, sorted by principal (senior + equity) descending.
    let mut active: Vec<&LoanSnapshotRow> = loans
        .iter()
        .zip(&timelines)
        .filter(|(_, tl)| tl.is_active_at(to))
        .map(|(loan, _)| loan)
        .collect();
    active.sort_by_cached_key(|loan| {
        (
            std::cmp::Reverse(principal_of(loan)),
            loan.chain_id,
            loan.loan_id.clone(),
        )
    });

    // Terminal loan set (Default/Closed, already originated) — visible as rows but
    // excluded from every summary aggregate below, sorted separately by principal
    // descending and appended after the active entries.
    let mut terminal: Vec<&LoanSnapshotRow> = loans
        .iter()
        .zip(&timelines)
        .filter(|(_, tl)| tl.is_terminal_at(to))
        .map(|(loan, _)| loan)
        .collect();
    terminal.sort_by_cached_key(|loan| {
        (
            std::cmp::Reverse(principal_of(loan)),
            loan.chain_id,
            loan.loan_id.clone(),
        )
    });

    if active.is_empty() && terminal.is_empty() {
        return empty_response();
    }

    let mut entries = Vec::with_capacity(active.len() + terminal.len());
    let mut total_deployed = BigDecimal::from(0);
    // (outstanding senior, current rate bps) and (outstanding senior, tenor days) per active loan.
    let mut rate_pairs: Vec<(BigDecimal, BigDecimal)> = Vec::new();
    let mut tenor_pairs: Vec<(BigDecimal, BigDecimal)> = Vec::new();
    // Collateral aggregation (micro-USDC). `any_collateral` tracks whether at least
    // one active loan had a priced value, so a book with none reports `null`.
    let mut total_collateral = BigDecimal::from(0);
    // total_outstanding_senior = Σ OUTSTANDING senior (net of repaid), used by
    // deployed_senior, senior_debt_coverage and top_concentration so all "senior
    // exposure" figures share a basis. covered_collateral = collateral of the loans
    // that have outstanding senior (the coverage numerator).
    let mut total_outstanding_senior = BigDecimal::from(0);
    let mut covered_collateral = BigDecimal::from(0);
    let mut any_covered_collateral = false;
    // Outstanding senior per commodity, for the top-concentration tile.
    let mut senior_by_commodity: HashMap<&str, BigDecimal> = HashMap::new();
    let mut any_collateral = false;
    let zero = BigDecimal::from(0);

    for loan in &active {
        let comp = build_loan_entry(
            loan,
            to,
            collateral_by_loan,
            spot_by_loan,
            disbursement_by_loan,
            watchlist_entry_by_loan,
        );
        let s = &loan.snapshot;

        total_deployed += &comp.principal;
        rate_pairs.push((
            comp.outstanding_senior.clone(),
            BigDecimal::from(i64::from(comp.rate_ppm)),
        ));
        tenor_pairs.push((
            comp.outstanding_senior.clone(),
            BigDecimal::from(comp.duration_days),
        ));
        total_outstanding_senior += &comp.outstanding_senior;
        *senior_by_commodity
            .entry(s.commodity.as_str())
            .or_insert_with(|| BigDecimal::from(0)) += &comp.outstanding_senior;
        if let Some(c) = &comp.collateral {
            any_collateral = true;
            total_collateral += c;
            if comp.outstanding_senior > zero {
                any_covered_collateral = true;
                covered_collateral += c;
            }
        }

        entries.push(comp.entry);
    }

    // Terminal (Default/Closed) loans: same per-loan entry shape as active loans, but
    // excluded from every aggregate above — they've already left the active book.
    for loan in &terminal {
        let comp = build_loan_entry(
            loan,
            to,
            collateral_by_loan,
            spot_by_loan,
            disbursement_by_loan,
            watchlist_entry_by_loan,
        );
        entries.push(comp.entry);
    }

    // Σ(outstanding senior × current rate) / Σ outstanding senior; `null` when nothing is outstanding.
    let avg_yield: Option<String> = weighted_mean(rate_pairs).map(|m| ppm_to_fraction_string(&m));

    // Outstanding-senior-weighted current full term, rounded to the nearest day.
    let avg_duration_days: Option<i64> = weighted_mean(tenor_pairs)
        .and_then(|m| m.with_scale_round(0, RoundingMode::HalfUp).to_i64());

    // total_collateral = Σ per-loan collateral (only loans that had a value);
    // null when none did. Coverage = covered_collateral / Σ outstanding senior, 2 decimals.
    let total_collateral_str = any_collateral.then(|| base6_to_decimal_string(&total_collateral));
    let senior_debt_coverage =
        (any_covered_collateral && total_outstanding_senior > zero).then(|| {
            (&covered_collateral / &total_outstanding_senior)
                .with_scale_round(2, RoundingMode::HalfUp)
                .to_plain_string()
        });

    // ── Trustee "Loans" page metrics ──────────────────────────────────────────
    // At-risk = Σ outstanding senior of at-risk loans, computed over the FULL `loans`
    // slice. At risk = status at `to` is WatchList or Default (a past-maturity WatchList
    // loan is `Past Due` and still at risk); Default counts even though it drops out of
    // the `active` set, until the loan is closed.
    let active_keys: HashSet<LoanRef> = active
        .iter()
        .map(|l| loan_ref(l.chain_id, &l.loan_id))
        .collect();
    let mut at_risk_wl_and_default_senior = BigDecimal::from(0);
    // NAV denominator spans the same book the numerator draws from: active-loan
    // collateral (total_collateral) plus the collateral of at-risk loans that fell out
    // of the active set (defaults), so the ratio reflects whole-book NAV.
    let mut at_risk_extra_collateral = BigDecimal::from(0);
    let mut any_extra_collateral = false;
    for (loan, timeline) in loans.iter().zip(&timelines) {
        let s = &loan.snapshot;
        if !timeline.is_at_risk_at(to) {
            continue;
        }
        at_risk_wl_and_default_senior += s.outstanding_senior_principal();
        // Add collateral of at-risk loans not already summed into total_collateral.
        let key = loan_ref(loan.chain_id, &loan.loan_id);
        if !active_keys.contains(&key) {
            if let Some(c) = collateral_by_loan.get(&key) {
                at_risk_extra_collateral += c;
                any_extra_collateral = true;
            }
        }
    }
    // Share over whole-book NAV, clamped to ≤ 100%. Null when no collateral is
    // available for the relevant book.
    let nav_denom = &total_collateral + &at_risk_extra_collateral;
    let at_risk_wl_and_default_pct = ((any_collateral || any_extra_collateral) && nav_denom > zero)
        .then(|| {
            let ratio = &at_risk_wl_and_default_senior / &nav_denom;
            let one = BigDecimal::from(1);
            let capped = if ratio > one { one } else { ratio };
            capped
                .with_scale_round(4, RoundingMode::HalfUp)
                .to_plain_string()
        });

    // Top concentration = largest single-commodity OUTSTANDING-senior exposure over
    // active loans, as a share of total outstanding senior (consistent with the
    // Senior-outst. column and the at-risk figure). `senior_by_commodity` was
    // accumulated in the entry loop.
    let top_concentration = (total_outstanding_senior > zero)
        .then(|| {
            // Max by exposure; ties broken by commodity name for determinism.
            senior_by_commodity
                .into_iter()
                .max_by(|(a_name, a_sen), (b_name, b_sen)| {
                    a_sen.cmp(b_sen).then_with(|| b_name.cmp(a_name))
                })
                .map(|(commodity, sen)| TopConcentration {
                    commodity: commodity.to_owned(),
                    share: (&sen / &total_outstanding_senior)
                        .with_scale_round(4, RoundingMode::HalfUp)
                        .to_plain_string(),
                })
        })
        .flatten();

    LoanBookResponse {
        summary: LoanBookSummary {
            total_deployed: base6_to_decimal_string(&total_deployed),
            total_collateral: total_collateral_str,
            senior_debt_coverage,
            avg_yield: avg_yield.clone(),
            avg_duration_days,
            deployed_senior: base6_to_decimal_string(&total_outstanding_senior),
            // Weighted rate/tenor: same outstanding-weighted definition as the two
            // fields above, exposed under Trustee-facing names.
            weighted_rate: avg_yield,
            weighted_tenor_days: avg_duration_days,
            at_risk_wl_and_default_senior: base6_to_decimal_string(&at_risk_wl_and_default_senior),
            at_risk_wl_and_default_pct,
            top_concentration,
        },
        loans: entries,
    }
}

/// Empty loan book: zeroed deployed, null optionals, no rows. Returned when the
/// chain has no loans (or none active).
fn empty_response() -> LoanBookResponse {
    LoanBookResponse {
        summary: LoanBookSummary {
            total_deployed: base6_to_decimal_string(&BigDecimal::from(0)),
            total_collateral: None,
            senior_debt_coverage: None,
            avg_yield: None,
            avg_duration_days: None,
            deployed_senior: base6_to_decimal_string(&BigDecimal::from(0)),
            weighted_rate: None,
            weighted_tenor_days: None,
            at_risk_wl_and_default_senior: base6_to_decimal_string(&BigDecimal::from(0)),
            at_risk_wl_and_default_pct: None,
            top_concentration: None,
        },
        loans: vec![],
    }
}
