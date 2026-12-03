// Characterization of KYT result fields (#2257).
// spec: docs/design-docs/multi-chain-kyc-sharding.md
use serde_json::json;
use shared::kyc_repo::{KytTransferResult, KYT_CLEAR, KYT_FAILED};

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
