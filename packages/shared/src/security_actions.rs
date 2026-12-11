// SecurityRegistry trustee actions: role, route and params of each call, encoded as the current contract's arguments.
// spec: docs/product-specs/trustee-actions-security.md
use serde_json::Value;
use stellar_strkey::Strkey;
use stellar_xdr::curr::{
    AccountId, ContractId, Hash, Int128Parts, PublicKey, ScAddress, ScBytes, ScMap, ScMapEntry,
    ScString, ScSymbol, ScVal, ScVec, UInt128Parts, Uint256,
};

const MAX_TEXT_BYTES: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    /// The registry itself, with the vault as `caller` (the contract checks `can_call` itself).
    Direct,
    /// The registry itself, without a caller (a permissionless function).
    Bare,
    /// AccessManager `execute`.
    Execute,
    /// AccessManager `schedule`, for the Risk Council's delayed calls.
    Schedule,
}

#[derive(Clone, Copy)]
pub(crate) enum F {
    U32,
    U64,
    U128,
    Hash,
    Ref,
    Dec7,
    Amount,
    AmountOrZero,
    Text,
    Addr,
    Addrs,
    Symbol,
    Variant(&'static [&'static str]),
    Map(&'static [(&'static str, F)]),
    OneOf(&'static [&'static [(&'static str, F)]]),
    List(&'static F),
    Zero,
}

pub struct Spec {
    pub function: &'static str,
    pub roles: &'static [&'static str],
    /// `None`: the Risk Council's calls, whose `mode` param (`schedule` | `execute`) picks the route.
    pub(crate) route: Option<Route>,
    pub(crate) args: &'static [(&'static str, F)],
}

pub struct Encoded {
    pub function: &'static str,
    pub route: Route,
    pub args: Vec<ScVal>,
}

const KINDS: &[&str] = &[
    "LoadingTally",
    "DraftSurvey",
    "SamplingAssay",
    "DischargeSurvey",
    "StockCount",
];
const INSPECTION: &[(&str, F)] = &[
    ("certificate_hash", F::Hash),
    ("certificate_no", F::Text),
    ("grade", F::Dec7),
    ("inspected_at", F::U64),
    ("inspector", F::Addr),
    ("kind", F::Variant(KINDS)),
    ("quantity", F::Dec7),
    ("region", F::Text),
    ("site_hash", F::Hash),
];
const TERMS: &[(&str, F)] = &[
    ("advance_ratio_bps", F::U32),
    ("attestation_interval", F::U64),
    ("cure_period", F::U64),
    ("default_rate", F::U32),
    ("grace_period", F::U64),
    ("grade_tolerance_bps", F::U32),
    ("inspection_interval", F::U64),
    ("margin_call_at", F::Zero),
    ("margin_call_ratio_bps", F::U32),
    (
        "payment_term",
        F::Variant(&["Lc", "Dp", "Da", "OpenAccount"]),
    ),
    ("price_stale_after", F::U64),
    ("tolerance_bps", F::U32),
];
const TERMS15: &[(&str, F)] = &[
    ("advance_ratio_bps", F::U32),
    ("attestation_interval", F::U64),
    ("cure_period", F::U64),
    ("default_breach_at", F::Zero),
    ("default_rate", F::U32),
    ("default_ratio_bps", F::U32),
    ("grace_period", F::U64),
    ("grade_tolerance_bps", F::U32),
    ("inspection_interval", F::U64),
    ("margin_call_at", F::Zero),
    ("margin_call_ratio_bps", F::U32),
    ("originator_fee_rate", F::U32),
    (
        "payment_term",
        F::Variant(&["Lc", "Dp", "Da", "OpenAccount"]),
    ),
    ("price_stale_after", F::U64),
    ("tolerance_bps", F::U32),
];

const DOC_KINDS: &[&str] = &[
    "Ebl",
    "WarehouseReceipt",
    "Assay",
    "Insurance",
    "SupplyContract",
    "OfftakeContract",
    "NoticeOfAssignment",
    "LC",
    "Inspection",
    "LegalOpinion",
    "Perfection",
    "Proceeds",
    "Other",
];
const DOC: &[(&str, F)] = &[("kind", F::Variant(DOC_KINDS)), ("sha256", F::Hash)];
const CONTROL: &[(&str, F)] = &[
    (
        "kind",
        F::Variant(&["Agent", "CollateralManager", "StockMonitor", "Bank"]),
    ),
    ("reference", F::Text),
];
const NEW_RECORD: &[(&str, F)] = &[
    ("commodity", F::Text),
    ("control", F::Map(CONTROL)),
    ("docs", F::List(&F::Map(DOC))),
    (
        "perfection",
        F::Variant(&["Endorsement", "Registration", "NoticeAndAcknowledgment"]),
    ),
    (
        "protection",
        F::Variant(&[
            "EndorsedBl",
            "WarehousePledge",
            "CollateralManagement",
            "AssignedReceivable",
            "LcProceeds",
            "CashCover",
            "Prepayment",
            "InsuranceLossPayee",
        ]),
    ),
    ("reference_grade", F::Dec7),
    ("reference_quantity", F::Dec7),
    ("region", F::Text),
    ("release_condition", F::Hash),
    ("site_hash", F::Hash),
    ("unit", F::Variant(&["Dmt", "Mt", "Bbl", "Usd"])),
];

const COUNCIL: &[&str] = &["risk_council"];
const TRUSTEE: &[&str] = &["trustee"];
const AGENT: &[&str] = &["security_agent"];

pub fn spec(action_type: &str) -> Option<Spec> {
    let (function, roles, route, args): (_, _, _, &'static [(&str, F)]) = match action_type {
        "record_inspection" => (
            "record_inspection",
            &["inspection_operator"][..],
            Some(Route::Direct),
            &[("record_id", F::U32), ("inspection", F::Map(INSPECTION))],
        ),
        "set_terms" => (
            "set_terms",
            COUNCIL,
            None,
            &[("loan_id", F::U32), ("terms", F::OneOf(&[TERMS, TERMS15]))],
        ),
        "resolve_flag" => (
            "resolve_flag",
            COUNCIL,
            None,
            &[
                ("record_id", F::U32),
                ("inspection_id", F::U32),
                (
                    "outcome",
                    F::Variant(&["Accepted", "TopUpRequired", "Escalated"]),
                ),
                ("reason_hash", F::Hash),
            ],
        ),
        "release_with_consent" => (
            "release_with_consent",
            COUNCIL,
            None,
            &[("record_id", F::U32), ("consent_hash", F::Hash)],
        ),
        "set_inspectors" => ("set_inspectors", COUNCIL, None, &[("inspectors", F::Addrs)]),
        "revalue" => (
            "revalue",
            TRUSTEE,
            Some(Route::Execute),
            &[
                ("record_id", F::U32),
                ("value_per_unit", F::Dec7),
                ("benchmark", F::Symbol),
                ("report_hash", F::Hash),
            ],
        ),
        "record_extension_consent" => (
            "record_extension_consent",
            TRUSTEE,
            Some(Route::Execute),
            &[
                ("loan_id", F::U32),
                ("new_maturity", F::U64),
                ("consent_hash", F::Hash),
            ],
        ),
        "check_coverage" => (
            "check_coverage",
            TRUSTEE,
            Some(Route::Bare),
            &[("loan_id", F::U32)],
        ),
        "register" => (
            "register",
            AGENT,
            Some(Route::Direct),
            &[
                ("loan_id", F::U32),
                ("lot_id", F::U32),
                ("record", F::Map(NEW_RECORD)),
            ],
        ),
        "perfect" => (
            "perfect",
            AGENT,
            Some(Route::Direct),
            &[("record_id", F::U32), ("evidence_hash", F::Hash)],
        ),
        "handover" => (
            "handover",
            AGENT,
            Some(Route::Direct),
            &[
                ("from_record_id", F::U32),
                ("to_record_id", F::U32),
                ("evidence_hash", F::Hash),
            ],
        ),
        "attest" => (
            "attest",
            AGENT,
            Some(Route::Direct),
            &[("record_id", F::U32)],
        ),
        "add_doc" => (
            "add_doc",
            AGENT,
            Some(Route::Direct),
            &[
                ("record_id", F::U32),
                ("kind", F::Variant(DOC_KINDS)),
                ("sha256", F::Hash),
            ],
        ),
        "release" => (
            "release",
            AGENT,
            Some(Route::Direct),
            &[("record_id", F::U32), ("reason_hash", F::Hash)],
        ),
        "pay_down" => (
            "pay_down",
            AGENT,
            Some(Route::Direct),
            &[
                ("record_id", F::U32),
                ("new_quantity", F::Dec7),
                ("evidence_hash", F::Hash),
            ],
        ),
        "start_enforcement" => (
            "start_enforcement",
            AGENT,
            Some(Route::Direct),
            &[("record_id", F::U32)],
        ),
        "mark_enforced" => (
            "mark_enforced",
            AGENT,
            Some(Route::Direct),
            &[("record_id", F::U32), ("proceeds_hash", F::Hash)],
        ),
        "report_mandate_breach" => (
            "report_mandate_breach",
            AGENT,
            Some(Route::Direct),
            &[("loan_id", F::U32), ("evidence_hash", F::Hash)],
        ),
        _ => return None,
    };
    Some(Spec {
        function,
        roles,
        route,
        args,
    })
}

/// Checks `params` against the call's shape (no unknown or missing keys) and encodes its arguments,
/// without the caller. Whether the contract accepts the values (ratios, record state) is its own check at simulation.
pub fn encode(action_type: &str, params: &Value) -> Result<Encoded, String> {
    let s = spec(action_type).ok_or_else(|| format!("unknown action type {action_type}"))?;
    encode_spec(&s, params)
}

pub(crate) fn encode_spec(s: &Spec, params: &Value) -> Result<Encoded, String> {
    let obj = params.as_object().ok_or("params must be an object")?;
    let mode = obj.get("mode");
    let route = match (s.route, mode.and_then(Value::as_str)) {
        (Some(r), None) => r,
        (None, Some("schedule")) => Route::Schedule,
        (None, Some("execute")) => Route::Execute,
        (None, _) => return Err("mode must be schedule or execute".into()),
        (Some(_), Some(_)) => return Err("unknown param mode".into()),
    };
    let shaped = s.args.len() + usize::from(mode.is_some());
    let args = s
        .args
        .iter()
        .map(|(k, f)| enc(obj.get(*k), *f).map_err(|e| format!("{k}: {e}")))
        .collect::<Result<Vec<_>, _>>()?;
    if obj.len() != shaped {
        return Err("unknown params".into());
    }
    Ok(Encoded {
        function: s.function,
        route,
        args,
    })
}

fn text(v: &Value) -> Result<&str, String> {
    v.as_str().ok_or_else(|| "must be a string".into())
}

fn integer(v: &Value) -> Option<u128> {
    let t = v.as_str()?;
    let digits = !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit());
    digits.then(|| t.parse().ok()).flatten()
}

fn sym(t: &str) -> Result<ScVal, String> {
    let ok =
        (1..=32).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
    let s = ok.then(|| t.as_bytes().to_vec().try_into().ok()).flatten();
    s.map(|s| ScVal::Symbol(ScSymbol(s)))
        .ok_or_else(|| "must be 1 to 32 letters, digits or _".into())
}

fn vec_of(items: Vec<ScVal>) -> Result<ScVal, String> {
    let items = items.try_into().map_err(|_| "too many items")?;
    Ok(ScVal::Vec(Some(ScVec(items))))
}

fn addr(t: &str) -> Result<ScVal, String> {
    Ok(ScVal::Address(match Strkey::from_string(t) {
        Ok(Strkey::PublicKeyEd25519(k)) => {
            ScAddress::Account(AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(k.0))))
        }
        Ok(Strkey::Contract(c)) => ScAddress::Contract(ContractId(Hash(c.0))),
        _ => return Err("must be a Stellar G… or C… address".into()),
    }))
}

fn enc(v: Option<&Value>, f: F) -> Result<ScVal, String> {
    if let F::Zero = f {
        return Ok(ScVal::U64(0));
    }
    let v = v.ok_or("missing")?;
    match f {
        F::U32 => v
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .map(ScVal::U32)
            .ok_or_else(|| "must be a u32".into()),
        F::U64 => v
            .as_u64()
            .map(ScVal::U64)
            .ok_or_else(|| "must be a non-negative integer".into()),
        F::U128 => integer(v)
            .map(|n| {
                ScVal::U128(UInt128Parts {
                    hi: (n >> 64) as u64,
                    lo: n as u64,
                })
            })
            .ok_or_else(|| "must be a non-negative integer string".into()),
        F::Amount | F::AmountOrZero => {
            let zero_ok = matches!(f, F::AmountOrZero);
            integer(v)
                .and_then(|n| i128::try_from(n).ok())
                .filter(|n| zero_ok || *n > 0)
                .map(|n| {
                    ScVal::I128(Int128Parts {
                        hi: (n >> 64) as i64,
                        lo: n as u64,
                    })
                })
                .ok_or_else(|| {
                    let min = if zero_ok { "non-negative" } else { "positive" };
                    format!("must be a {min} integer string")
                })
        }
        F::Hash | F::Ref => {
            let t = text(v)?;
            let ok = t.len() == 64 && t.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
            let bytes = hex::decode(t).ok().filter(|_| ok);
            let bytes = bytes.ok_or("must be 64 lowercase hex characters")?;
            if matches!(f, F::Ref) && bytes.iter().all(|b| *b == 0) {
                return Err("must not be the zero hash".into());
            }
            Ok(ScVal::Bytes(ScBytes(bytes.try_into().expect("32 bytes"))))
        }
        F::Dec7 => {
            let t = text(v)?;
            let (whole, frac) = t.split_once('.').unwrap_or((t, ""));
            let digits = whole
                .bytes()
                .chain(frac.bytes())
                .all(|b| b.is_ascii_digit());
            let raw = (digits && !whole.is_empty() && frac.len() <= 7)
                .then(|| {
                    let scaled = whole.parse::<i128>().ok()?.checked_mul(10_000_000)?;
                    scaled.checked_add(format!("{frac:0<7}").parse::<i128>().ok()?)
                })
                .flatten()
                .ok_or("must be a decimal with at most 7 places")?;
            Ok(ScVal::I128(Int128Parts {
                hi: (raw >> 64) as i64,
                lo: raw as u64,
            }))
        }
        F::Text => {
            let t = text(v)?;
            let s: Option<ScString> = (!t.trim().is_empty() && t.len() <= MAX_TEXT_BYTES)
                .then(|| t.as_bytes().to_vec().try_into().ok())
                .flatten();
            s.map(ScVal::String)
                .ok_or_else(|| format!("must be 1 to {MAX_TEXT_BYTES} bytes"))
        }
        F::Addr => addr(text(v)?),
        F::Addrs => {
            let list = v.as_array().ok_or("must be an array")?;
            let mut seen = std::collections::HashSet::new();
            let items = list
                .iter()
                .map(|a| {
                    let t = text(a)?;
                    if !seen.insert(t) {
                        return Err(format!("duplicate {t}"));
                    }
                    addr(t)
                })
                .collect::<Result<Vec<_>, _>>()?;
            vec_of(items)
        }
        F::Symbol => sym(text(v)?),
        F::Variant(names) => {
            let t = text(v)?;
            if !names.contains(&t) {
                return Err(format!("must be one of {}", names.join(", ")));
            }
            vec_of(vec![sym(t)?])
        }
        F::Map(fields) => {
            let obj = v.as_object().ok_or("must be an object")?;
            let given = fields.iter().filter(|(_, f)| !matches!(f, F::Zero)).count();
            let entries = fields
                .iter()
                .map(|(k, f)| {
                    Ok(ScMapEntry {
                        key: sym(k)?,
                        val: enc(obj.get(*k), *f).map_err(|e| format!("{k}: {e}"))?,
                    })
                })
                .collect::<Result<Vec<_>, String>>()?;
            if obj.len() != given {
                return Err("unknown or missing fields".into());
            }
            let entries = entries.try_into().map_err(|_| "too many fields")?;
            Ok(ScVal::Map(Some(ScMap(entries))))
        }
        F::OneOf(shapes) => {
            let obj = v.as_object().ok_or("must be an object")?;
            let fits = |fields: &&&[(&str, F)]| {
                let mut caller = fields.iter().filter(|(_, f)| !matches!(f, F::Zero));
                caller.clone().count() == obj.len() && caller.all(|(k, _)| obj.contains_key(*k))
            };
            let shape = shapes
                .iter()
                .find(fits)
                .ok_or("unknown or missing fields")?;
            enc(Some(v), F::Map(shape))
        }
        F::List(item) => {
            let list = v.as_array().ok_or("must be an array")?;
            let items = list
                .iter()
                .map(|x| enc(Some(x), *item))
                .collect::<Result<Vec<_>, _>>()?;
            vec_of(items)
        }
        F::Zero => unreachable!("handled above"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const H: &str = "ab00000000000000000000000000000000000000000000000000000000000000";
    const G: &str = "GDH66JAF6T5MD45GUGR7T7ITDRDX3Z5OMISPQZKK6LHJ3CW3VPC53KIU";

    fn inspection() -> Value {
        json!({ "record_id": 7, "inspection": {
            "inspector": G,
            "kind": "StockCount", "inspected_at": 1_700_000_000u64, "region": "Rotterdam",
            "site_hash": H, "quantity": "12.5", "grade": "0", "certificate_hash": H,
            "certificate_no": "C-1" } })
    }

    #[test]
    fn record_inspection_is_direct_and_encodes_the_new_inspection_map() {
        let e = encode("record_inspection", &inspection()).unwrap();
        assert_eq!(e.route, Route::Direct);
        assert_eq!(e.args[0], ScVal::U32(7));
        let ScVal::Map(Some(m)) = &e.args[1] else {
            panic!("map")
        };
        let keys: Vec<_> = m.0.iter().map(|x| format!("{:?}", x.key)).collect();
        let mut sorted = keys.clone();
        sorted.sort();
        assert_eq!(keys, sorted);
        assert_eq!(m.0.len(), 9);
        let quantity = &m.0[6].val;
        assert_eq!(
            *quantity,
            ScVal::I128(Int128Parts {
                hi: 0,
                lo: 125_000_000
            })
        );
    }

    #[test]
    fn resolve_flag_has_four_arguments_and_needs_a_mode() {
        let p = json!({ "mode": "schedule", "record_id": 3, "inspection_id": 9,
            "outcome": "Accepted", "reason_hash": H });
        let e = encode("resolve_flag", &p).unwrap();
        assert_eq!((e.args.len(), e.route), (4, Route::Schedule));
        assert_eq!(e.args[1], ScVal::U32(9));
        let mut no_id = p.clone();
        no_id.as_object_mut().unwrap().remove("inspection_id");
        assert!(encode("resolve_flag", &no_id).is_err());
        let mut no_mode = p;
        no_mode.as_object_mut().unwrap().remove("mode");
        assert!(encode("resolve_flag", &no_mode).is_err());
    }

    #[test]
    fn check_coverage_is_a_bare_trustee_call_with_only_the_loan_id() {
        assert_eq!(spec("check_coverage").unwrap().roles, &["trustee"]);
        let e = encode("check_coverage", &json!({ "loan_id": 4 })).unwrap();
        assert_eq!((e.route, e.args), (Route::Bare, vec![ScVal::U32(4)]));
        for bad in [
            json!({ "loan_id": 4, "mode": "execute" }),
            json!({ "loan_id": 4, "caller": G }),
            json!({}),
        ] {
            assert!(encode("check_coverage", &bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn bad_params_are_refused() {
        let mut bad = inspection();
        bad["inspection"]["kind"] = json!("Nope");
        assert!(encode("record_inspection", &bad).is_err());
        let mut bad = inspection();
        bad["inspection"]["quantity"] = json!("1.123456789");
        assert!(encode("record_inspection", &bad).is_err());
        let mut bad = inspection();
        bad["inspection"]["site_hash"] = json!("AB");
        assert!(encode("record_inspection", &bad).is_err());
        let mut bad = inspection();
        bad["extra"] = json!(1);
        assert!(encode("record_inspection", &bad).is_err());
        let dup = json!({ "mode": "execute", "inspectors": [G, G] });
        assert!(encode("set_inspectors", &dup).is_err());
        assert!(encode("approve_inspection", &json!({ "inspection_id": 1 })).is_err());
    }

    #[test]
    fn only_the_security_agent_vault_may_send_its_ten_calls_directly() {
        for t in [
            "register",
            "perfect",
            "handover",
            "attest",
            "add_doc",
            "release",
            "pay_down",
            "start_enforcement",
            "mark_enforced",
            "report_mandate_breach",
        ] {
            let s = spec(t).unwrap();
            assert_eq!((s.function, s.route), (t, Some(Route::Direct)), "{t}");
            assert_eq!(
                crate::trustee_actions::allowed_roles(t),
                Some(&["security_agent"][..]),
                "{t}"
            );
        }
    }

    #[test]
    fn security_agent_calls_are_direct_and_register_encodes_the_new_record() {
        let record = json!({ "loan_id": 3, "lot_id": 0, "record": {
            "protection": "WarehousePledge", "commodity": "Gold", "unit": "Mt",
            "reference_quantity": "1", "reference_grade": "0", "region": "CH", "site_hash": H,
            "control": { "kind": "CollateralManager", "reference": "CM" },
            "perfection": "Registration", "release_condition": H,
            "docs": [{ "kind": "WarehouseReceipt", "sha256": H }] } });
        let e = encode("register", &record).unwrap();
        assert_eq!((e.route, e.args.len()), (Route::Direct, 3));
        let ScVal::Map(Some(m)) = &e.args[2] else {
            panic!("map")
        };
        assert_eq!(m.0.len(), 11);
        assert!(matches!(&m.0[2].val, ScVal::Vec(Some(v)) if v.0.len() == 1));
        let mut bad = record.clone();
        bad["record"]["docs"][0]["kind"] = json!("Nope");
        assert!(encode("register", &bad).is_err());
        for t in [
            "perfect", "handover", "attest", "add_doc", "release", "pay_down",
        ] {
            assert_eq!(spec(t).unwrap().roles, &["security_agent"], "{t}");
        }
        let e = encode("perfect", &json!({ "record_id": 2, "evidence_hash": H })).unwrap();
        assert_eq!((e.route, e.args.len()), (Route::Direct, 2));
        assert!(encode("attest", &json!({ "record_id": 2, "mode": "execute" })).is_err());
        let p = json!({ "record_id": 2, "new_quantity": "0.5", "evidence_hash": H });
        let e = encode("pay_down", &p).unwrap();
        assert_eq!((e.route, e.args.len()), (Route::Direct, 3));
        assert!(matches!(
            e.args[1],
            ScVal::I128(Int128Parts {
                hi: 0,
                lo: 5_000_000
            })
        ));
    }

    #[test]
    fn set_terms_encodes_the_12_or_15_field_stellar_terms_by_the_given_keys() {
        let p = json!({ "mode": "execute", "loan_id": 1, "terms": {
            "advance_ratio_bps": 6000, "margin_call_ratio_bps": 7000,
            "cure_period": 86400, "price_stale_after": 0, "payment_term": "Lc", "grace_period": 0,
            "default_rate": 0, "attestation_interval": 0,
            "inspection_interval": 0, "tolerance_bps": 200, "grade_tolerance_bps": 200 } });
        let terms_of = |params: &Value| {
            let encoded = encode("set_terms", params).unwrap();
            let ScVal::Map(Some(map)) = &encoded.args[1] else {
                panic!("map")
            };
            map.0
                .iter()
                .map(|entry| match &entry.key {
                    ScVal::Symbol(name) => (name.to_utf8_string_lossy(), entry.val.clone()),
                    _ => panic!("symbol key"),
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(terms_of(&p).len(), 12);
        let mut full = p.clone();
        full["terms"]["default_ratio_bps"] = json!(8000);
        full["terms"]["originator_fee_rate"] = json!(10000);
        let entries = terms_of(&full);
        let names: Vec<_> = entries.iter().map(|(name, _)| name.as_str()).collect();
        let mut sorted = names.clone();
        sorted.sort_unstable();
        assert_eq!((names.len(), &names), (15, &sorted));
        for (k, want) in [
            ("default_breach_at", ScVal::U64(0)),
            ("margin_call_at", ScVal::U64(0)),
            ("default_ratio_bps", ScVal::U32(8000)),
            ("originator_fee_rate", ScVal::U32(10000)),
        ] {
            assert!(entries.contains(&(k.to_string(), want)), "{k}");
        }
        for key in ["default_ratio_bps", "originator_fee_rate"] {
            let mut half = p.clone();
            half["terms"][key] = json!(8000);
            assert!(encode("set_terms", &half).is_err(), "{key}");
        }
        let mut breach = full.clone();
        breach["terms"]["default_breach_at"] = json!(0);
        assert!(encode("set_terms", &breach).is_err());
    }
}
