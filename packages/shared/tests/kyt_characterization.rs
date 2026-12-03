// Characterization of today's KYT behavior (#2257), pinned before the provider refactor.
// spec: docs/design-docs/multi-chain-kyc-sharding.md
use serde_json::json;
use shared::elliptic::config::EllipticSettings;
use shared::elliptic::models::EllipticResponse;
use shared::kyc_repo::{KytTransferResult, KYT_CLEAR, KYT_FAILED};

#[test]
fn defaults_elliptic_threshold_0_5() {
    unsafe {
        std::env::set_var("ELLIPTIC_API_KEY", "k");
        std::env::set_var("ELLIPTIC_API_SECRET", "cw==");
        std::env::remove_var("ELLIPTIC_RISK_THRESHOLD");
    }
    let e = EllipticSettings::from_env().unwrap();
    assert!((e.risk_threshold - 0.5).abs() < f64::EPSILON);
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
