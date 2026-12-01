// Characterization of today's KYT behavior (#2257), pinned before the provider refactor.
// spec: docs/design-docs/multi-chain-kyc-sharding.md
use serde_json::json;
use shared::crystal::config::CrystalSettings;
use shared::crystal::models::RiskSignals;
use shared::elliptic::config::EllipticSettings;
use shared::elliptic::models::EllipticResponse;
use shared::kyc_repo::{KytTransferResult, KYT_CLEAR, KYT_FAILED};

fn crystal(hard_fail: &[&str]) -> CrystalSettings {
    CrystalSettings {
        api_key: "k".into(),
        base_url: "http://localhost".into(),
        blockchain: Some("eth".into()),
        token_id: "0".into(),
        risk_score_threshold: 0.7,
        hard_fail_signals: hard_fail.iter().map(|s| (*s).to_owned()).collect(),
    }
}

fn signals(pairs: &[(&str, f64)]) -> RiskSignals {
    pairs.iter().map(|(k, v)| ((*k).to_owned(), *v)).collect()
}

#[test]
fn defaults_crystal_threshold_0_7_all_signals_hard_fail_and_elliptic_threshold_0_5() {
    unsafe {
        std::env::set_var("CRYSTAL_API_KEY", "k");
        std::env::remove_var("CRYSTAL_RISK_SCORE_THRESHOLD");
        std::env::remove_var("CRYSTAL_HARD_FAIL_SIGNALS");
        std::env::remove_var("CRYSTAL_TOKEN_ID");
        std::env::set_var("ELLIPTIC_API_KEY", "k");
        std::env::set_var("ELLIPTIC_API_SECRET", "cw==");
        std::env::remove_var("ELLIPTIC_RISK_THRESHOLD");
    }
    let c = CrystalSettings::from_env().unwrap();
    assert!((c.risk_score_threshold - 0.7).abs() < f64::EPSILON);
    assert_eq!(c.token_id, "0");
    assert_eq!(c.hard_fail_signals.len(), 25);
    for s in ["sanctions", "exchange_licensed", "wallet", "atm", "payment"] {
        assert!(c.hard_fail_signals.iter().any(|h| h == s), "{s}");
    }
    let e = EllipticSettings::from_env().unwrap();
    assert!((e.risk_threshold - 0.5).abs() < f64::EPSILON);
}

#[test]
fn crystal_tx_verdict_is_score_strictly_above_threshold_or_any_hard_fail_signal_above_zero() {
    let s = crystal(&["sanctions"]);
    assert!(!s.is_risky_tx(0.7, None));
    assert!(s.is_risky_tx(0.700_001, None));
    assert!(!s.is_risky_tx(0.0, Some(&signals(&[("sanctions", 0.0)]))));
    assert!(s.is_risky_tx(0.0, Some(&signals(&[("sanctions", 0.000_1)]))));
    assert!(!s.is_risky_tx(0.0, Some(&signals(&[("mixer", 1.0)]))));
}

#[test]
fn crystal_without_data_scores_zero_and_no_signals_which_is_clear() {
    let s = crystal(&["sanctions"]);
    assert!(!s.is_risky_address(0.0, None));
    assert!(!s.is_risky_tx(0.0, None));
}

#[test]
fn elliptic_verdict_is_triggered_rules_nonempty_or_score_at_or_above_threshold() {
    let s = EllipticSettings {
        api_key: "k".into(),
        api_secret: "cw==".into(),
        base_url: "http://localhost".into(),
        asset: "holistic".into(),
        blockchain: "holistic".into(),
        risk_threshold: 0.5,
    };
    let risky =
        |v: serde_json::Value| s.is_risky(&serde_json::from_value::<EllipticResponse>(v).unwrap());
    assert!(!risky(json!({"risk_score": 0.499_999})));
    assert!(risky(json!({"risk_score": 0.5})));
    assert!(!risky(json!({"risk_score": null})));
    assert!(!risky(json!({})));
    assert!(risky(json!({"risk_score": null, "triggered_rules": [{}]})));
    assert!(!risky(json!({"risk_score": 0.1, "triggered_rules": []})));
}

#[test]
fn deposit_result_lands_on_tx_fields_and_withdrawal_result_on_sender_fields() {
    let sig = json!({"sanctions": 0.0});
    let dep = KytTransferResult::screened(true, false, 0.25, sig.clone());
    assert_eq!(dep.kyt_status, KYT_CLEAR);
    assert_eq!(dep.tx_risk, Some(0.25));
    assert_eq!(dep.tx_signals, Some(sig.clone()));
    assert_eq!(dep.sender_risk, None);
    assert_eq!(dep.sender_signals, None);

    let wd = KytTransferResult::screened(false, true, 0.9, sig.clone());
    assert_eq!(wd.kyt_status, KYT_FAILED);
    assert_eq!(wd.tx_risk, None);
    assert_eq!(wd.tx_signals, None);
    assert_eq!(wd.sender_risk, Some(0.9));
    assert_eq!(wd.sender_signals, Some(sig));
}
