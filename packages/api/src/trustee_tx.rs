// spec: GitHub issue #2843 — decode, hash and describe a Stellar transaction trustee is about to sign.
// Function names and argument order mirror packages/wallet-connect/src/stellar/contracts/*.ts.
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use stellar_xdr::curr::{
    Hash, HostFunction, Limits, OperationBody, Preconditions, ReadXdr, ScAddress, ScVal,
    TransactionEnvelope, TransactionSignaturePayload, TransactionSignaturePayloadTaggedTransaction,
    WriteXdr,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContractKind {
    LoanRegistry,
    Minter,
    SecurityRegistry,
    DealTokenFactory,
    AccessManager,
}

impl ContractKind {
    fn name(self) -> &'static str {
        match self {
            Self::LoanRegistry => "LoanRegistry",
            Self::Minter => "Minter",
            Self::SecurityRegistry => "SecurityRegistry",
            Self::DealTokenFactory => "DealTokenFactory",
            Self::AccessManager => "AccessManager",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct StellarTxChain {
    pub network_passphrase: String,
    pub contracts: Vec<(ContractKind, String)>,
}

impl StellarTxChain {
    fn kind_of(&self, address: &str) -> Option<ContractKind> {
        self.contracts
            .iter()
            .find(|(_, a)| a == address)
            .map(|(k, _)| *k)
    }
}

type Spec = (
    ContractKind,
    &'static str,
    &'static str,
    &'static [&'static str],
);

const CATALOG: &[Spec] = {
    use ContractKind::{AccessManager, DealTokenFactory, LoanRegistry, Minter, SecurityRegistry};
    &[
        (
            LoanRegistry,
            "draw_loan",
            "Draw a new loan",
            &["metadata_uri", "economics"],
        ),
        (
            LoanRegistry,
            "rollover",
            "Roll over a loan",
            &["loan_id", "new_rate", "new_maturity_timestamp"],
        ),
        (
            LoanRegistry,
            "update_mutable",
            "Update a loan's status and metadata",
            &["loan_id", "status", "metadata_uri"],
        ),
        (
            LoanRegistry,
            "close_loan",
            "Close a loan",
            &["loan_id", "reason"],
        ),
        (
            LoanRegistry,
            "set_default",
            "Mark a loan as defaulted",
            &["loan_id"],
        ),
        (LoanRegistry, "cure", "Cure a loan default", &["loan_id"]),
        (
            LoanRegistry,
            "amend_economics",
            "Amend a loan's economics",
            &["loan_id", "new_rate", "new_maturity_timestamp"],
        ),
        (
            LoanRegistry,
            "adjust_interest",
            "Adjust a loan's interest",
            &["loan_id", "delta", "reason_hash"],
        ),
        (
            LoanRegistry,
            "write_down",
            "Write down a loan",
            &["loan_id", "amount"],
        ),
        (
            LoanRegistry,
            "close_defaulted",
            "Close a defaulted loan",
            &["loan_id", "reason"],
        ),
        (
            Minter,
            "record_wire_in",
            "Record an incoming wire",
            &["caller", "receiver", "amount", "value_date", "ref_hash"],
        ),
        (
            Minter,
            "repay",
            "Record a loan repayment",
            &[
                "caller",
                "loan_id",
                "repayment",
                "value_date",
                "ref_hash",
                "sale_id",
            ],
        ),
        (
            Minter,
            "record_income",
            "Record income",
            &["caller", "amount", "value_date", "ref_hash"],
        ),
        (
            Minter,
            "disburse",
            "Disburse a loan",
            &["loan_id", "amount", "value_date", "ref_hash"],
        ),
        (
            Minter,
            "reverse_repay",
            "Reverse a loan repayment",
            &["loan_id", "repayment_id", "ref_hash"],
        ),
        (
            Minter,
            "settle_wire_out",
            "Settle an outgoing wire",
            &["id", "amount", "value_date", "ref_hash"],
        ),
        (
            Minter,
            "cancel_wire_out",
            "Cancel an outgoing wire",
            &["id"],
        ),
        (
            Minter,
            "open_ramp",
            "Open a ramp",
            &["direction", "amount", "ref_hash"],
        ),
        (
            Minter,
            "close_ramp",
            "Close a ramp",
            &["id", "received", "ref_hash"],
        ),
        (
            Minter,
            "record_expense",
            "Record an expense",
            &["delta", "value_date", "ref_hash"],
        ),
        (
            Minter,
            "assign_wire_in",
            "Assign an escrowed wire",
            &["id", "receiver"],
        ),
        (
            Minter,
            "return_wire_in",
            "Return an escrowed wire",
            &["id", "ref_hash"],
        ),
        (
            SecurityRegistry,
            "set_terms",
            "Set security terms",
            &["loan_id", "terms"],
        ),
        (
            SecurityRegistry,
            "resolve_flag",
            "Resolve an inspection flag",
            &["record_id", "inspection_id", "outcome", "reason_hash"],
        ),
        (
            SecurityRegistry,
            "release_with_consent",
            "Release a security record with consent",
            &["record_id", "consent_hash"],
        ),
        (
            SecurityRegistry,
            "set_inspectors",
            "Set the inspector panel",
            &["inspectors"],
        ),
        (
            SecurityRegistry,
            "revalue",
            "Revalue a security record",
            &["record_id", "value_per_unit", "benchmark", "report_hash"],
        ),
        (
            SecurityRegistry,
            "record_extension_consent",
            "Record a buyer extension consent",
            &["loan_id", "new_maturity", "consent_hash"],
        ),
        (
            SecurityRegistry,
            "check_coverage",
            "Check a loan's coverage",
            &["loan_id"],
        ),
        (
            SecurityRegistry,
            "record_inspection",
            "Record an inspection",
            &["caller", "record_id", "inspection"],
        ),
        (
            SecurityRegistry,
            "register",
            "Register a security record",
            &["caller", "loan_id", "lot_id", "record"],
        ),
        (
            SecurityRegistry,
            "perfect",
            "Perfect a security record",
            &["caller", "record_id", "evidence_hash"],
        ),
        (
            SecurityRegistry,
            "handover",
            "Hand over a security record",
            &["caller", "from_record_id", "to_record_id", "evidence_hash"],
        ),
        (
            SecurityRegistry,
            "attest",
            "Attest a security record",
            &["caller", "record_id"],
        ),
        (
            SecurityRegistry,
            "add_doc",
            "Add a security document",
            &["caller", "record_id", "kind", "sha256"],
        ),
        (
            SecurityRegistry,
            "release",
            "Release a security record",
            &["caller", "record_id", "reason_hash"],
        ),
        (
            SecurityRegistry,
            "report_mandate_breach",
            "Report a mandate breach",
            &["caller", "loan_id", "evidence_hash"],
        ),
        (
            SecurityRegistry,
            "start_enforcement",
            "Start enforcement",
            &["caller", "record_id"],
        ),
        (
            SecurityRegistry,
            "mark_enforced",
            "Mark a security record enforced",
            &["caller", "record_id", "proceeds_hash"],
        ),
        (
            DealTokenFactory,
            "register_deal",
            "Register deal tokens",
            &["loan_id"],
        ),
        (
            AccessManager,
            "schedule",
            "Schedule",
            &["target", "function", "args", "when", "caller"],
        ),
        (
            AccessManager,
            "execute",
            "Execute",
            &["target", "function", "args", "caller"],
        ),
    ]
};

#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    pub contract_address: String,
    pub function: String,
    pub args: Value,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DecodedTx {
    pub hash: String,
    pub call: Call,
    pub target: Option<Call>,
    pub description: String,
    pub known: bool,
    pub valid_until: Option<i64>,
}

pub fn decode(xdr_b64: &str, chain: &StellarTxChain) -> Result<DecodedTx, String> {
    let envelope = TransactionEnvelope::from_xdr_base64(xdr_b64.trim(), Limits::len(1 << 20))
        .map_err(|e| format!("not a base64 transaction envelope: {e}"))?;
    let TransactionEnvelope::Tx(env) = envelope else {
        return Err("only a v1 transaction envelope is accepted".to_owned());
    };
    let [op] = env.tx.operations.as_slice() else {
        return Err(format!(
            "expected exactly one operation, got {}",
            env.tx.operations.len()
        ));
    };
    let OperationBody::InvokeHostFunction(invoke) = &op.body else {
        return Err("the operation is not InvokeHostFunction".to_owned());
    };
    let HostFunction::InvokeContract(invoke) = &invoke.host_function else {
        return Err("the host function is not a contract call".to_owned());
    };
    let hash = tx_hash(&env.tx, &chain.network_passphrase)?;
    let address = address_str(&invoke.contract_address);
    let function = invoke.function_name.0.to_utf8_string_lossy();
    let args: Vec<ScVal> = invoke.args.to_vec();
    let time_bounds = match &env.tx.cond {
        Preconditions::None => None,
        Preconditions::Time(tb) => Some(tb.clone()),
        Preconditions::V2(v2) => v2.time_bounds.clone(),
    };
    let valid_until = time_bounds
        .map(|tb| tb.max_time.0)
        .filter(|t| *t != 0)
        .and_then(|t| i64::try_from(t).ok());

    let kind = chain.kind_of(&address);
    let spec = kind.and_then(|k| find_spec(k, &function, args.len()));
    let when = match spec {
        Some((ContractKind::AccessManager, "schedule", _, _)) => when_text(&args),
        _ => None,
    };
    let mut target = None;
    let (description, known) = match spec {
        Some((ContractKind::AccessManager, _, label, _)) => match relayed(&args) {
            Some((t_addr, t_fn, t_args)) => {
                let t_spec = chain
                    .kind_of(&t_addr)
                    .filter(|k| *k != ContractKind::AccessManager)
                    .and_then(|k| find_spec(k, &t_fn, t_args.len()));
                let inner = match t_spec {
                    Some(s) => describe(s, &t_args),
                    None => generic(&t_addr, &t_fn),
                };
                target = Some(Call {
                    args: named_args(t_spec, &t_args),
                    contract_address: t_addr,
                    function: t_fn,
                });
                let when = when
                    .as_ref()
                    .map_or_else(String::new, |w| format!(" — when {w}"));
                (
                    format!("{label} via AccessManager: {inner}{when}"),
                    t_spec.is_some(),
                )
            }
            None => (generic(&address, &function), false),
        },
        Some(s) => (describe(s, &args), true),
        None => (generic(&address, &function), false),
    };
    let mut call_args = named_args(spec, &args);
    if let (Some(w), Some(slot)) = (when, call_args.get_mut("when")) {
        *slot = Value::String(w);
    }
    Ok(DecodedTx {
        hash,
        call: Call {
            args: call_args,
            contract_address: address,
            function,
        },
        target,
        description,
        known,
        valid_until,
    })
}

pub fn tx_hash(tx: &stellar_xdr::curr::Transaction, passphrase: &str) -> Result<String, String> {
    let payload = TransactionSignaturePayload {
        network_id: Hash(Sha256::digest(passphrase.as_bytes()).into()),
        tagged_transaction: TransactionSignaturePayloadTaggedTransaction::Tx(tx.clone()),
    };
    let bytes = payload
        .to_xdr(Limits::none())
        .map_err(|e| format!("cannot encode the signature payload: {e}"))?;
    Ok(hex::encode(Sha256::digest(bytes)))
}

fn find_spec(kind: ContractKind, function: &str, arity: usize) -> Option<Spec> {
    CATALOG
        .iter()
        .find(|(k, f, _, names)| *k == kind && *f == function && names.len() == arity)
        .copied()
}

fn relayed(args: &[ScVal]) -> Option<(String, String, Vec<ScVal>)> {
    let (ScVal::Address(target), ScVal::Symbol(function), ScVal::Vec(Some(inner))) =
        (args.first()?, args.get(1)?, args.get(2)?)
    else {
        return None;
    };
    Some((
        address_str(target),
        function.0.to_utf8_string_lossy(),
        inner.0.to_vec(),
    ))
}

fn when_text(args: &[ScVal]) -> Option<String> {
    let [_, _, _, ScVal::U64(when), _] = args else {
        return None;
    };
    if *when == 0 {
        return Some("earliest (after the council delay)".to_owned());
    }
    let at = i64::try_from(*when)
        .ok()
        .and_then(|t| chrono::DateTime::from_timestamp(t, 0));
    Some(at.map_or_else(
        || when.to_string(),
        |t| t.format("%Y-%m-%d %H:%M UTC").to_string(),
    ))
}

fn named_args(spec: Option<Spec>, args: &[ScVal]) -> Value {
    match spec {
        Some((_, _, _, names)) => Value::Object(
            names
                .iter()
                .zip(args)
                .map(|(n, v)| ((*n).to_owned(), scval_json(v)))
                .collect(),
        ),
        None => Value::Array(args.iter().map(scval_json).collect()),
    }
}

fn describe((kind, _, label, names): Spec, args: &[ScVal]) -> String {
    let pairs: Vec<String> = names
        .iter()
        .zip(args)
        .map(|(n, v)| format!("{n} {}", text(&scval_json(v))))
        .collect();
    format!("{label} on {} — {}", kind.name(), pairs.join(", "))
}

fn generic(address: &str, function: &str) -> String {
    format!("Unrecognised call: {function} on contract {address}")
}

fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(a) if a.len() == 1 && a[0].is_string() => text(&a[0]),
        other => other.to_string(),
    }
}

fn address_str(a: &ScAddress) -> String {
    match a {
        ScAddress::Account(id) => {
            let stellar_xdr::curr::PublicKey::PublicKeyTypeEd25519(k) = &id.0;
            stellar_strkey::ed25519::PublicKey(k.0)
                .to_string()
                .to_string()
        }
        ScAddress::Contract(id) => stellar_strkey::Contract(id.0 .0).to_string().to_string(),
        other => format!("{other:?}"),
    }
}

pub fn scval_json(v: &ScVal) -> Value {
    match v {
        ScVal::Bool(b) => json!(b),
        ScVal::Void => Value::Null,
        ScVal::U32(n) => json!(n),
        ScVal::I32(n) => json!(n),
        ScVal::U64(n) => json!(n.to_string()),
        ScVal::I64(n) => json!(n.to_string()),
        ScVal::Timepoint(t) => json!(t.0.to_string()),
        ScVal::Duration(d) => json!(d.0.to_string()),
        ScVal::U128(p) => json!(((u128::from(p.hi) << 64) | u128::from(p.lo)).to_string()),
        ScVal::I128(p) => json!(((i128::from(p.hi) << 64) | i128::from(p.lo)).to_string()),
        ScVal::Bytes(b) => json!(hex::encode(b.0.as_slice())),
        ScVal::String(s) => json!(s.0.to_utf8_string_lossy()),
        ScVal::Symbol(s) => json!(s.0.to_utf8_string_lossy()),
        ScVal::Vec(Some(items)) => Value::Array(items.0.iter().map(scval_json).collect()),
        ScVal::Map(Some(map)) => {
            let keyed: Option<Map<String, Value>> = map
                .0
                .iter()
                .map(|e| match scval_json(&e.key) {
                    Value::String(k) => Some((k, scval_json(&e.val))),
                    _ => None,
                })
                .collect();
            keyed.map_or_else(
                || {
                    Value::Array(
                        map.0
                            .iter()
                            .map(|e| json!([scval_json(&e.key), scval_json(&e.val)]))
                            .collect(),
                    )
                },
                Value::Object,
            )
        }
        ScVal::Address(a) => json!(address_str(a)),
        other => json!(format!("{other:?}")),
    }
}
