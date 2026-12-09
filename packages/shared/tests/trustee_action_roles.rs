use serde_json::json;
use shared::trustee_actions::{allowed_roles, call, Mode, RISK_COUNCIL_FNS, UPDATE_MUTABLE};

#[test]
fn risk_council_calls_are_allowed_only_to_the_risk_council_and_update_mutable_only_to_the_trustee()
{
    for f in RISK_COUNCIL_FNS {
        assert_eq!(allowed_roles(f), Some(&["risk_council"][..]), "{f}");
    }
    assert_eq!(allowed_roles(UPDATE_MUTABLE), Some(&["trustee"][..]));
    for f in [
        "reverse_disburse",
        "record_correction",
        "cancel",
        "schedule",
        "execute",
        "",
    ] {
        assert_eq!(allowed_roles(f), None, "{f}");
        assert!(
            call(f, &json!({ "mode": "execute", "loan_id": 1 })).is_err(),
            "{f}"
        );
    }
}

#[test]
fn the_shared_encoder_keeps_the_mode_and_rejects_unknown_keys() {
    let c = call("cure", &json!({ "mode": "schedule", "loan_id": 3 })).unwrap();
    assert_eq!(c.mode, Mode::Schedule);
    assert_eq!(c.function, "cure");
    assert!(call(
        "cure",
        &json!({ "mode": "execute", "loan_id": 3, "extra": 1 })
    )
    .is_err());
    let um = json!({ "loan_id": 3, "status": "Approved", "metadata_uri": "ipfs://x" });
    assert_eq!(call(UPDATE_MUTABLE, &um).unwrap().mode, Mode::Execute);
}
