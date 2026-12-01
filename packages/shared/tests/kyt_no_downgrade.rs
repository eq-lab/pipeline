// spec: docs/design-docs/multi-chain-kyc-sharding.md#kyt-no-downgrade-rule
use shared::kyc_repo::{next_kyt_status, KYT_ADDRESS_SCREENING_SQL, KYT_CLEAR, KYT_FAILED};

#[test]
fn failed_profile_is_never_downgraded() {
    assert_eq!(next_kyt_status(Some(KYT_FAILED), KYT_CLEAR), KYT_FAILED);
    assert_eq!(next_kyt_status(Some(KYT_FAILED), KYT_FAILED), KYT_FAILED);
}

#[test]
fn unscreened_or_clear_profile_takes_the_verdict() {
    for current in [None, Some(KYT_CLEAR)] {
        assert_eq!(next_kyt_status(current, KYT_CLEAR), KYT_CLEAR);
        assert_eq!(next_kyt_status(current, KYT_FAILED), KYT_FAILED);
    }
}

#[test]
fn screening_sql_keeps_failed_rows_failed() {
    assert!(KYT_ADDRESS_SCREENING_SQL.contains("CASE WHEN $6 OR kyt_status = 2 THEN 2 ELSE 1 END"));
}
