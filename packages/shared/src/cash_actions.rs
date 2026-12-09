// Minter cash and wire trustee actions: role, route and params of each call, encoded as the current contract's arguments.
// spec: docs/product-specs/trustee-actions-cash.md
use serde_json::Value;

use crate::security_actions::{encode_spec, Encoded, Route, Spec, F};

const REPAYMENT: &[(&str, F)] = &[
    ("equity_distributed", F::U128),
    ("mgmt_fee", F::U128),
    ("oet_alloc", F::U128),
    ("offtaker_received", F::U128),
    ("perf_fee", F::U128),
    ("senior_interest", F::U128),
    ("senior_principal_repaid", F::U128),
];

const CASH_REPORTER: &[&str] = &["cash_reporter"];
const TRUSTEE: &[&str] = &["trustee"];

pub fn spec(action_type: &str) -> Option<Spec> {
    let (function, roles, route, args): (_, _, _, &'static [(&str, F)]) = match action_type {
        "record_wire_in" => (
            "record_wire_in",
            CASH_REPORTER,
            Route::Direct,
            &[
                ("receiver", F::Addr),
                ("amount", F::Amount),
                ("value_date", F::U64),
                ("ref_hash", F::Ref),
            ],
        ),
        "repay" => (
            "repay",
            CASH_REPORTER,
            Route::Direct,
            &[
                ("loan_id", F::U32),
                ("repayment", F::Map(REPAYMENT)),
                ("value_date", F::U64),
                ("ref_hash", F::Ref),
                ("sale_id", F::U32),
            ],
        ),
        "record_income" => (
            "record_income",
            CASH_REPORTER,
            Route::Direct,
            &[
                ("amount", F::Amount),
                ("value_date", F::U64),
                ("ref_hash", F::Ref),
            ],
        ),
        "disburse" => (
            "disburse",
            TRUSTEE,
            Route::Execute,
            &[
                ("loan_id", F::U32),
                ("amount", F::Amount),
                ("value_date", F::U64),
                ("ref_hash", F::Ref),
            ],
        ),
        "open_ramp" => (
            "open_ramp",
            TRUSTEE,
            Route::Execute,
            &[
                ("direction", F::Variant(&["UsdcToBank", "BankToUsdc"])),
                ("amount", F::Amount),
                ("ref_hash", F::Ref),
            ],
        ),
        "close_ramp" => (
            "close_ramp",
            TRUSTEE,
            Route::Execute,
            &[
                ("id", F::U32),
                ("received", F::AmountOrZero),
                ("ref_hash", F::Ref),
            ],
        ),
        "record_expense" => (
            "record_expense",
            TRUSTEE,
            Route::Execute,
            &[
                ("delta", F::Amount),
                ("value_date", F::U64),
                ("ref_hash", F::Ref),
            ],
        ),
        "assign_wire_in" => (
            "assign_wire_in",
            TRUSTEE,
            Route::Execute,
            &[("id", F::U32), ("receiver", F::Addr)],
        ),
        "return_wire_in" => (
            "return_wire_in",
            TRUSTEE,
            Route::Execute,
            &[("id", F::U32), ("ref_hash", F::Ref)],
        ),
        "settle_wire_out" => (
            "settle_wire_out",
            TRUSTEE,
            Route::Execute,
            &[
                ("id", F::U32),
                ("amount", F::Amount),
                ("value_date", F::U64),
                ("ref_hash", F::Ref),
            ],
        ),
        "cancel_wire_out" => (
            "cancel_wire_out",
            TRUSTEE,
            Route::Execute,
            &[("id", F::U32)],
        ),
        _ => return None,
    };
    Some(Spec {
        function,
        roles,
        route: Some(route),
        args,
    })
}

pub fn encode(action_type: &str, params: &Value) -> Result<Encoded, String> {
    let s = spec(action_type).ok_or_else(|| format!("unknown action type {action_type}"))?;
    encode_spec(&s, params)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use stellar_xdr::curr::{Int128Parts, ScVal, UInt128Parts};

    const H: &str = "ab00000000000000000000000000000000000000000000000000000000000000";
    const G: &str = "GDH66JAF6T5MD45GUGR7T7ITDRDX3Z5OMISPQZKK6LHJ3CW3VPC53KIU";

    fn repay() -> Value {
        json!({ "loan_id": 4, "value_date": 1_700_000_000u64, "ref_hash": H, "sale_id": 0,
            "repayment": { "equity_distributed": "0", "mgmt_fee": "1", "oet_alloc": "0",
                "offtaker_received": "0", "perf_fee": "0", "senior_interest": "20",
                "senior_principal_repaid": "500" } })
    }

    #[test]
    fn repay_is_direct_with_the_sorted_u128_repayment_map() {
        let e = encode("repay", &repay()).unwrap();
        assert_eq!((e.route, e.args.len()), (Route::Direct, 5));
        let ScVal::Map(Some(m)) = &e.args[1] else {
            panic!("map")
        };
        assert_eq!(m.0.len(), 7);
        assert_eq!(m.0[6].val, ScVal::U128(UInt128Parts { hi: 0, lo: 500 }));
    }

    #[test]
    fn trustee_calls_go_through_execute_with_raw_amounts() {
        let p = json!({ "loan_id": 2, "amount": "1250000000", "value_date": 1, "ref_hash": H });
        let e = encode("disburse", &p).unwrap();
        assert_eq!((e.route, e.function), (Route::Execute, "disburse"));
        assert_eq!(
            e.args[1],
            ScVal::I128(Int128Parts {
                hi: 0,
                lo: 1_250_000_000
            })
        );
        let closed = json!({ "id": 3, "received": "0", "ref_hash": H });
        assert!(encode("close_ramp", &closed).is_ok());
        assert!(encode("cancel_wire_out", &json!({ "id": 9 })).is_ok());
    }

    #[test]
    fn bad_params_are_refused() {
        let wire = |amount: &str, ref_hash: &str, receiver: &str| json!({ "receiver": receiver, "amount": amount, "value_date": 1, "ref_hash": ref_hash });
        assert!(encode("record_wire_in", &wire("10", H, G)).is_ok());
        assert!(encode("record_wire_in", &wire("0", H, G)).is_err());
        assert!(encode("record_wire_in", &wire("1.5", H, G)).is_err());
        assert!(encode("record_wire_in", &wire("10", &"0".repeat(64), G)).is_err());
        assert!(encode("record_wire_in", &wire("10", H, "nope")).is_err());
        let ramp = json!({ "direction": "Sideways", "amount": "1", "ref_hash": H });
        assert!(encode("open_ramp", &ramp).is_err());
        let mut extra = repay();
        extra["mode"] = json!("execute");
        assert!(encode("repay", &extra).is_err());
        let mut short = repay();
        short["repayment"]
            .as_object_mut()
            .unwrap()
            .remove("perf_fee");
        assert!(encode("repay", &short).is_err());
        assert!(encode("reverse_repay", &json!({})).is_err());
    }
}
