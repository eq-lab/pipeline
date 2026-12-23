//! Compute-layer tests for the per-loan financials API: exercise `build_response`
//! directly against fixture rows, no HTTP/DB layer involved.
//!
//! Lives under `packages/api/tests/` to match the project-wide convention (all tests
//! in `tests/`, feature-named, no inline `#[cfg(test)]` modules in `src/`). Pure unit
//! tests — no `DATABASE_URL` / `POSTGRES_URL`, no Postgres connection.

use bigdecimal::BigDecimal;

use pipeline_api::routes::loan_financials::{build_response, recorded_gross};
use shared::contract_logs_repo::{EconomicsEventRow, LoanSnapshotRow};
use shared::loan_snapshot::{LoanSnapshot, RepaymentSnapshot};

// ── Fixture helpers ─────────────────────────────────────────────────────────

fn repayment(senior_interest: i64, mgmt: i64, perf: i64, offtaker_recv: i64) -> RepaymentSnapshot {
    RepaymentSnapshot {
        offtaker_received: BigDecimal::from(offtaker_recv),
        senior_principal_repaid: BigDecimal::from(0),
        senior_interest: BigDecimal::from(senior_interest),
        equity_distributed: BigDecimal::from(0),
        mgmt_fee: BigDecimal::from(mgmt),
        perf_fee: BigDecimal::from(perf),
        oet_alloc: BigDecimal::from(0),
    }
}

fn snapshot(
    status: &str,
    senior_tranche: i64,
    equity_tranche: i64,
    offtaker_price: i64,
    repayment: RepaymentSnapshot,
) -> LoanSnapshot {
    LoanSnapshot {
        originator: String::new(),
        borrower_id: String::new(),
        commodity: String::new(),
        corridor: String::new(),
        governing_law: String::new(),
        protection: String::new(),
        metadata_uri: None,
        documents: vec![],
        original_facility_size: BigDecimal::from(senior_tranche + equity_tranche),
        original_senior_tranche: BigDecimal::from(senior_tranche),
        original_equity_tranche: BigDecimal::from(equity_tranche),
        original_offtaker_price: BigDecimal::from(offtaker_price),
        senior_interest_rate_bps: 1_200,
        senior_interest_rate_ppm: None,
        origination_date: 0,
        original_maturity_date: 0,
        next_economics_epochs_id: BigDecimal::from(0),
        next_repayment_id: BigDecimal::from(0),
        status: status.to_owned(),
        current_maturity_timestamp: 0,
        current_rate: 1_200,
        current_rate_ppm: None,
        closure_reason: String::new(),
        carved_out: false,
        disbursed: BigDecimal::from(0),
        repaid: BigDecimal::from(0),
        written_down: BigDecimal::from(0),
        interest_adjustment: BigDecimal::from(0),
        metadata_uri_onchain: String::new(),
        repayment,
    }
}

fn row(snapshot: LoanSnapshot) -> LoanSnapshotRow {
    LoanSnapshotRow {
        chain_id: 1,
        loan_id: BigDecimal::from(42),
        block_number: 0,
        log_index: 0,
        event_name: "PaymentRecorded".to_owned(),
        block_timestamp: 0,
        snapshot,
    }
}

fn econ_event(name: &str, new_rate: i64, new_maturity: i64) -> EconomicsEventRow {
    EconomicsEventRow {
        event_name: name.to_owned(),
        new_rate,
        new_maturity_timestamp: new_maturity,
        block_timestamp: 0,
    }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

#[test]
fn derives_realized_figures_and_outstanding() {
    // 1000 USDC offtaker, 900 principal (800 senior + 100 equity),
    // 50 interest + (30 mgmt + 20 perf) fees realized, 40 minted,
    // 600 offtaker received.
    let snap = snapshot(
        "Performing",
        800_000_000,
        100_000_000,
        1_000_000_000,
        repayment(50_000_000, 30_000_000, 20_000_000, 600_000_000),
    );
    // off_ramp complete + now == maturity(0) → the raw on-chain status shows through.
    let resp = build_response(&row(snap), &BigDecimal::from(40_000_000), &[], true, 0);

    assert_eq!(resp.loan_id, "42");
    assert_eq!(resp.status, "Performing");
    assert_eq!(resp.offtaker, "1000.000000");
    assert_eq!(resp.principal, "900.000000");
    assert_eq!(resp.interest, "50.000000");
    assert_eq!(resp.fees, "50.000000");
    assert_eq!(resp.minted_yield, "40.000000");
    // (50 + 50) − 40 = 60
    assert_eq!(resp.not_minted_yield, "60.000000");
    // 1000 − 600 = 400
    assert_eq!(resp.offtaker_outstanding, "400.000000");
    // No events → epoch 1 at the origination rate (1_200 bps).
    assert_eq!(resp.epoch.number, 1);
    assert_eq!(resp.epoch.current_apy_bps, 1_200);
}

#[test]
fn evm_minted_yield_is_the_recorded_gross_so_nothing_is_left_to_mint() {
    let mut repayment = repayment(36, 3, 2, 100);
    repayment.oet_alloc = BigDecimal::from(1);
    let snap = snapshot("Performing", 100, 0, 100, repayment);
    let minted = recorded_gross(&snap);
    assert_eq!(minted, BigDecimal::from(42));
    let resp = build_response(&row(snap), &minted, &[], true, 0);
    assert_eq!(resp.not_minted_yield, "0.000000");
}

#[test]
fn not_minted_yield_clamps_at_zero() {
    let snap = snapshot(
        "Performing",
        100_000_000,
        0,
        100_000_000,
        repayment(10_000_000, 0, 0, 0),
    );
    // minted (25) exceeds realized interest+fees (10) → clamp to 0.
    let resp = build_response(&row(snap), &BigDecimal::from(25_000_000), &[], true, 0);
    assert_eq!(resp.not_minted_yield, "0.000000");
}

#[test]
fn not_minted_yield_is_zero_when_minted_covers_interest_and_all_fee_legs() {
    let mut repaid = repayment(50_000_000, 30_000_000, 20_000_000, 0);
    repaid.oet_alloc = BigDecimal::from(5_000_000);
    let snap = snapshot("Performing", 100_000_000, 0, 100_000_000, repaid);
    let resp = build_response(&row(snap), &BigDecimal::from(105_000_000), &[], true, 0);
    assert_eq!(resp.minted_yield, "105.000000");
    assert_eq!(resp.not_minted_yield, "0.000000");
}

#[test]
fn not_minted_yield_counts_oet_alloc_on_the_realized_side() {
    let mut repaid = repayment(50_000_000, 30_000_000, 20_000_000, 0);
    repaid.oet_alloc = BigDecimal::from(5_000_000);
    let snap = snapshot("Performing", 100_000_000, 0, 100_000_000, repaid);
    let resp = build_response(&row(snap), &BigDecimal::from(100_000_000), &[], true, 0);
    assert_eq!(resp.interest, "50.000000");
    assert_eq!(resp.fees, "50.000000");
    // (50 + 50 + 5) − 100 = 5
    assert_eq!(resp.not_minted_yield, "5.000000");
}

#[test]
fn epoch_folds_rollover_then_amendment() {
    // Epoch 1: draw at 2026-01-01, matures 2026-04-01, 1_000 bps.
    let mut snap = snapshot(
        "Performing",
        100_000_000,
        0,
        100_000_000,
        repayment(0, 0, 0, 0),
    );
    let jan1 = 1_767_225_600; // 2026-01-01T00:00:00Z
    let apr1 = 1_775_001_600; // 2026-04-01T00:00:00Z
    let jul1 = 1_782_864_000; // 2026-07-01T00:00:00Z
    snap.origination_date = jan1;
    snap.original_maturity_date = apr1;
    snap.senior_interest_rate_bps = 1_000;

    // Rollover: opens epoch 2 (start = apr1), new maturity jul1, rate 15%
    // (150_000 in the contract's 1e6 scale). Then an amendment on epoch 2:
    // rate 16% (160_000), maturity nudged +1 day.
    let jul2 = jul1 + 86_400;
    let events = [
        econ_event("LoanRolledOver", 150_000, jul1),
        econ_event("EconomicsAmended", 160_000, jul2),
    ];
    // `maturity_date` is sourced from the snapshot's on-chain read, not the folded
    // event params — set it to what the amendment above actually produced on-chain.
    snap.current_maturity_timestamp = jul2;

    let resp = build_response(&row(snap), &BigDecimal::from(0), &events, true, 0);
    // Rollover advanced the ordinal; the amendment did not.
    assert_eq!(resp.epoch.number, 2);
    // Amendment overwrote the rate in place → 160_000 / 100 = 1_600 bps (16%).
    assert_eq!(resp.epoch.current_apy_bps, 1_600);
    // Epoch 2 starts at epoch 1's maturity (apr1).
    assert_eq!(resp.epoch.start_date, "2026-04-01T00:00:00Z");
    // Amendment overwrote the maturity → jul1 + 1 day.
    assert_eq!(resp.epoch.maturity_date, "2026-07-02T00:00:00Z");
}

#[test]
fn epoch_maturity_date_uses_snapshot_not_malformed_event_param() {
    // The snapshot's `current_maturity_timestamp` is authoritative for the reported maturity.
    let mut snap = snapshot(
        "Performing",
        100_000_000,
        0,
        100_000_000,
        repayment(0, 0, 0, 0),
    );
    let jan1 = 1_767_225_600; // 2026-01-01T00:00:00Z
    let jul1 = 1_782_864_000; // 2026-07-01T00:00:00Z
    snap.origination_date = jan1;
    snap.original_maturity_date = jul1;
    snap.senior_interest_rate_bps = 1_000;
    snap.current_maturity_timestamp = jul1 + 86_400; // real on-chain value

    let events = [econ_event("LoanRolledOver", 150_000, 0)];

    let resp = build_response(&row(snap), &BigDecimal::from(0), &events, true, 0);
    assert_eq!(resp.epoch.maturity_date, "2026-07-02T00:00:00Z");
    assert_ne!(resp.epoch.maturity_date, "1970-01-01T00:00:00Z");
}

#[test]
fn epoch_start_date_is_prior_epoch_maturity_after_rollover() {
    let mut snap = snapshot(
        "Performing",
        100_000_000,
        0,
        100_000_000,
        repayment(0, 0, 0, 0),
    );
    let jan1 = 1_767_225_600; // 2026-01-01T00:00:00Z
    let apr1 = 1_775_001_600; // 2026-04-01T00:00:00Z
    let may1 = 1_777_593_600; // 2026-05-01T00:00:00Z
    let jul1 = 1_782_864_000; // 2026-07-01T00:00:00Z
    snap.origination_date = jan1;
    snap.original_maturity_date = apr1;
    snap.current_maturity_timestamp = jul1;

    let events = [
        econ_event("EconomicsAmended", 100_000, may1),
        econ_event("LoanRolledOver", 150_000, jul1),
    ];

    let resp = build_response(&row(snap), &BigDecimal::from(0), &events, true, 0);
    assert_eq!(resp.epoch.number, 2);
    assert_eq!(resp.epoch.start_date, "2026-05-01T00:00:00Z");
}

#[test]
fn status_is_disbursing_when_off_ramp_incomplete() {
    // A performing loan whose USDC off-ramp is not yet complete → Disbursing.
    let snap = snapshot(
        "Performing",
        100_000_000,
        0,
        100_000_000,
        repayment(0, 0, 0, 0),
    );
    let resp = build_response(&row(snap), &BigDecimal::from(0), &[], false, 0);
    assert_eq!(resp.status, "Disbursing");
}

#[test]
fn status_is_past_due_when_complete_and_past_maturity() {
    // Off-ramp complete, but `now` is past the current maturity → Past Due.
    let mut snap = snapshot(
        "Performing",
        100_000_000,
        0,
        100_000_000,
        repayment(0, 0, 0, 0),
    );
    snap.current_maturity_timestamp = 1_000;
    let resp = build_response(&row(snap), &BigDecimal::from(0), &[], true, 2_000);
    assert_eq!(resp.status, "Past Due");
}

#[test]
fn epoch_amendment_without_rollover_keeps_ordinal() {
    // Epoch 1 draws at 8% bps; an amendment (no rollover) changes only the
    // rate/maturity in place, so the ordinal stays 1 and the start stays at
    // origination. Guards that the two rate scales are not conflated: the
    // seed is bps (800 → 8%) and the amendment is 1e6-scaled (95_000 → 950 bps).
    let mut snap = snapshot(
        "Performing",
        100_000_000,
        0,
        100_000_000,
        repayment(0, 0, 0, 0),
    );
    let jan1 = 1_767_225_600; // 2026-01-01T00:00:00Z
    let apr1 = 1_775_001_600; // 2026-04-01T00:00:00Z
    let may1 = 1_777_593_600; // 2026-05-01T00:00:00Z
    snap.origination_date = jan1;
    snap.original_maturity_date = apr1;
    snap.senior_interest_rate_bps = 800;
    // `maturity_date` is sourced from the snapshot's on-chain read, not the folded
    // event params — set it to what the amendment above actually produced on-chain.
    snap.current_maturity_timestamp = may1;

    let events = [econ_event("EconomicsAmended", 95_000, may1)];

    let resp = build_response(&row(snap), &BigDecimal::from(0), &events, true, 0);
    // No rollover → still epoch 1, still starting at origination.
    assert_eq!(resp.epoch.number, 1);
    assert_eq!(resp.epoch.start_date, "2026-01-01T00:00:00Z");
    // Amendment overwrote the rate (95_000 / 100 = 950 bps = 9.5%) and maturity.
    assert_eq!(resp.epoch.current_apy_bps, 950);
    assert_eq!(resp.epoch.maturity_date, "2026-05-01T00:00:00Z");
}

#[test]
fn next_payment_equals_current_maturity_and_not_overdue_before_it() {
    // Next payment is the current (rollover-adjusted) maturity; `now` before it →
    // days_overdue is null.
    let mut snap = snapshot(
        "Performing",
        100_000_000,
        0,
        100_000_000,
        repayment(0, 0, 0, 0),
    );
    snap.current_maturity_timestamp = 5_000;
    let resp = build_response(&row(snap), &BigDecimal::from(0), &[], true, 1_000);
    assert_eq!(resp.next_payment_timestamp, 5_000);
    assert_eq!(resp.days_overdue, None);
}

#[test]
fn days_overdue_counts_whole_days_past_the_payment() {
    // current maturity at day 1 (86_400s); now at day 4 → 3 whole days overdue.
    let mut snap = snapshot(
        "Performing",
        100_000_000,
        0,
        100_000_000,
        repayment(0, 0, 0, 0),
    );
    snap.current_maturity_timestamp = 86_400;
    let resp = build_response(&row(snap), &BigDecimal::from(0), &[], true, 4 * 86_400);
    assert_eq!(resp.next_payment_timestamp, 86_400);
    assert_eq!(resp.days_overdue, Some(3));
}

#[test]
fn response_echoes_the_rows_chain_id() {
    let snap = snapshot(
        "Performing",
        800_000_000,
        100_000_000,
        1_000_000_000,
        repayment(0, 0, 0, 0),
    );
    let mut stellar_row = row(snap);
    stellar_row.chain_id = 99_000_001;
    let resp = build_response(&stellar_row, &BigDecimal::from(0), &[], true, 0);
    assert_eq!(resp.chain_id, 99_000_001);
}

#[test]
fn legacy_minted_yield_includes_the_treasury_leg_so_not_minted_is_zero() {
    use shared::chains::ChainKind;
    use shared::minted_yield::loan_minted_yield;
    let snap = snapshot(
        "Performing",
        800_000_000,
        100_000_000,
        1_000_000_000,
        repayment(100_000_000, 20_000_000, 13_000_000, 0),
    );
    let legacy_raw = BigDecimal::from(100_000_000 + 33_000_000);
    let minted = loan_minted_yield(ChainKind::Evm, &legacy_raw, &[], i64::MAX);
    let resp = build_response(&row(snap), &minted, &[], true, 0);
    assert_eq!(resp.minted_yield, "133.000000");
    assert_eq!(resp.not_minted_yield, "0.000000");
}

// ── onchain_status (#1649) ─────────────────────────────────────────────────

#[test]
fn onchain_status_is_the_raw_snapshot_status_when_display_says_disbursing() {
    // WatchList on chain, off-ramp incomplete → displays Disbursing, raw stays WatchList.
    let snap = snapshot(
        "WatchList",
        100_000_000,
        0,
        100_000_000,
        repayment(0, 0, 0, 0),
    );
    let resp = build_response(&row(snap), &BigDecimal::from(0), &[], false, 0);
    assert_eq!(resp.status, "Disbursing");
    assert_eq!(resp.onchain_status, "WatchList");
}

#[test]
fn onchain_status_is_the_raw_snapshot_status_when_display_says_past_due() {
    let mut snap = snapshot(
        "WatchList",
        100_000_000,
        0,
        100_000_000,
        repayment(0, 0, 0, 0),
    );
    snap.current_maturity_timestamp = 1_000;
    let resp = build_response(&row(snap), &BigDecimal::from(0), &[], true, 2_000);
    assert_eq!(resp.status, "Past Due");
    assert_eq!(resp.onchain_status, "WatchList");
}

#[test]
fn onchain_status_passes_every_raw_status_through() {
    for raw in ["Performing", "Approved", "Default", "Closed"] {
        let snap = snapshot(raw, 100_000_000, 0, 100_000_000, repayment(0, 0, 0, 0));
        let resp = build_response(&row(snap), &BigDecimal::from(0), &[], false, 0);
        assert_eq!(resp.onchain_status, raw);
    }
}

#[test]
fn epoch_apy_floors_the_ppm_rate_to_whole_bps() {
    let mut snap = snapshot(
        "Performing",
        100_000_000,
        0,
        100_000_000,
        repayment(0, 0, 0, 0),
    );
    snap.senior_interest_rate_ppm = Some(72_550);
    let resp = build_response(&row(snap.clone()), &BigDecimal::from(0), &[], true, 0);
    assert_eq!(resp.epoch.current_apy_bps, 725);

    let events = [econ_event("EconomicsAmended", 112_599, 0)];
    let resp = build_response(&row(snap), &BigDecimal::from(0), &events, true, 0);
    assert_eq!(resp.epoch.current_apy_bps, 1_125);
}
