// spec: docs/design-docs/multi-chain-kyc-sharding.md#v1requests-status-per-chain-kind
use shared::chains::ChainKind;
use shared::kyc_repo::{feed_status, kyt_gate_for_kind};

fn voucher_allows(gate: bool, kyt: Option<i16>) -> bool {
    !gate || kyt == Some(1)
}

#[test]
fn feed_matches_voucher_for_every_flag_kind_and_kyt_combination() {
    for screening in [false, true] {
        for kind in [ChainKind::Evm, ChainKind::Stellar] {
            let gate = kyt_gate_for_kind(kind, screening);
            let expected_gate = match kind {
                ChainKind::Evm => true,
                ChainKind::Stellar => screening,
            };
            assert_eq!(gate, expected_gate);
            for kyt in [None, Some(1), Some(2), Some(0)] {
                for allowed in [true, false] {
                    for event in ["DepositRequested", "WithdrawalRequested"] {
                        let claimed = feed_status(event, true, allowed, kyt, gate);
                        assert_eq!(claimed, "Completed");
                        let s = feed_status(event, false, allowed, kyt, gate);
                        let claimable = s == "PendingClaim";
                        assert_eq!(claimable, allowed && voucher_allows(gate, kyt));
                        if gate && kyt.is_some_and(|k| k != 1) {
                            assert_eq!(s, "VerificationFailed");
                        }
                        if !gate {
                            assert_ne!(s, "VerificationFailed");
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn evm_row_is_always_gated_and_stellar_row_follows_screening() {
    let evm = kyt_gate_for_kind(ChainKind::Evm, false);
    assert_eq!(
        feed_status("DepositRequested", false, true, None, evm),
        "PendingVerification"
    );
    let stellar = kyt_gate_for_kind(ChainKind::Stellar, false);
    assert_eq!(
        feed_status("DepositRequested", false, true, None, stellar),
        "PendingClaim"
    );
    let stellar_gated = kyt_gate_for_kind(ChainKind::Stellar, true);
    assert_eq!(
        feed_status("DepositRequested", false, true, None, stellar_gated),
        "PendingVerification"
    );
}

#[test]
fn staking_rows_are_always_completed() {
    for event in ["StakingDeposit", "StakingWithdrawal"] {
        assert_eq!(feed_status(event, false, false, None, true), "Completed");
    }
}
