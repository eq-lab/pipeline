// spec: GitHub issue #2913 — decode and describe an EVM call trustee is about to send through the wallet.
// Signatures mirror packages/wallet-connect/src/evm/contracts/* and the vendored pipeline-contracts (COMMIT 0bbec7b).
use alloy::dyn_abi::{DynSolValue, JsonAbiExt};
use alloy::json_abi::{Function, Param};
use alloy::primitives::Address;
use serde_json::{json, Map, Value};

use crate::trustee_tx::Call;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EvmContractKind {
    LoanRegistry,
    Minter,
    SecurityRegistry,
    SecurityRecordNft,
    DealTokenFactory,
    AccessManager,
}

impl EvmContractKind {
    const fn name(self) -> &'static str {
        match self {
            Self::LoanRegistry => "LoanRegistry",
            Self::Minter => "Minter",
            Self::SecurityRegistry => "SecurityRegistry",
            Self::SecurityRecordNft => "SecurityRecordNft",
            Self::DealTokenFactory => "DealTokenFactory",
            Self::AccessManager => "AccessManager",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct EvmTxChain {
    pub contracts: Vec<(EvmContractKind, Address)>,
}

impl EvmTxChain {
    pub fn from_env(chain_id: i64) -> Self {
        use EvmContractKind::{
            AccessManager, DealTokenFactory, LoanRegistry, Minter, SecurityRecordNft,
            SecurityRegistry,
        };
        let contracts = [
            (LoanRegistry, "LOAN_REGISTRY"),
            (Minter, "MINTER"),
            (SecurityRegistry, "SECURITY_REGISTRY"),
            (SecurityRecordNft, "SECURITY_RECORD_NFT"),
            (DealTokenFactory, "DEAL_TOKEN_FACTORY"),
            (AccessManager, "ACCESS_MANAGER"),
        ]
        .into_iter()
        .filter_map(|(kind, name)| {
            let raw = std::env::var(format!("CHAIN_{chain_id}_EVM_API_{name}_ADDRESS")).ok()?;
            Some((kind, raw.trim().parse().ok()?))
        })
        .collect();
        Self { contracts }
    }

    fn kind_of(&self, address: Address) -> Option<EvmContractKind> {
        self.contracts
            .iter()
            .find(|(_, a)| *a == address)
            .map(|(k, _)| *k)
    }
}

const ECONOMICS: &str = "(bytes32 borrowerRef,uint256 originalFacilitySize,uint256 originalSeniorTranche,uint256 originalEquityTranche,uint256 originalOfftakerPrice,uint32 seniorInterestRate,uint64 originationDate,uint64 originalMaturityDate)";
const REPAYMENT: &str = "(uint256 offtakerReceived,uint256 seniorPrincipalRepaid,uint256 seniorInterest,uint256 equityDistributed,uint256 mgmtFee,uint256 perfFee,uint256 oetAlloc)";
const TERMS: &str = "(uint32 advanceRatioBps,uint32 marginCallRatioBps,uint32 defaultRatioBps,uint64 curePeriod,uint64 priceStaleAfter,uint8 paymentTerm,uint64 gracePeriod,uint32 defaultRate,uint32 originatorFeeRate,uint64 attestationInterval,uint64 inspectionInterval,uint32 toleranceBps,uint32 gradeToleranceBps,uint64 marginCallAt,uint64 defaultBreachAt)";
const NEW_RECORD: &str = "(uint8 protection,uint8 unit,uint256 referenceQuantity,uint256 referenceGrade,(uint8 perfection,string commodity,string region,bytes32 siteHash,bytes32 releaseCondition,(uint8 kind,string ref) control,(uint8 kind,bytes32 hash)[] docs) details)";
const NEW_INSPECTION: &str = "(address inspector,uint8 kind,uint64 inspectedAt,uint256 quantity,uint256 grade,bytes32 siteHash,bytes32 certificateHash,string region,string certificateNo)";

fn catalog() -> Vec<(EvmContractKind, &'static str, String)> {
    use EvmContractKind::{
        AccessManager, DealTokenFactory, LoanRegistry, Minter, SecurityRecordNft, SecurityRegistry,
    };
    let rows: Vec<(EvmContractKind, &str, String)> = vec![
        (LoanRegistry, "Draw a new loan", format!("drawLoan(string metadataURI,{ECONOMICS} economics)")),
        (LoanRegistry, "Roll over a loan", "rollover(uint256 loanId,uint32 newRate,uint64 newMaturityTimestamp)".into()),
        (LoanRegistry, "Update a loan's status and metadata", "updateMutable(uint256 loanId,uint8 newStatus,string metadataURI)".into()),
        (LoanRegistry, "Close a loan", "closeLoan(uint256 loanId,uint8 reason)".into()),
        (LoanRegistry, "Mark a loan as defaulted", "setDefault(uint256 loanId)".into()),
        (LoanRegistry, "Cure a loan default", "cure(uint256 loanId)".into()),
        (LoanRegistry, "Amend a loan's economics", "amendEconomics(uint256 loanId,uint32 newRate,uint64 newMaturityTimestamp)".into()),
        (LoanRegistry, "Adjust a loan's interest", "adjustInterest(uint256 loanId,int256 delta,bytes32 reasonHash)".into()),
        (LoanRegistry, "Write down a loan", "writeDown(uint256 loanId,uint256 amount)".into()),
        (LoanRegistry, "Close a defaulted loan", "closeDefaulted(uint256 loanId,uint8 reason)".into()),
        (Minter, "Record an incoming wire", "recordWireIn(address receiver,uint256 amount,uint64 valueDate,bytes32 refHash)".into()),
        (Minter, "Assign an escrowed wire", "assignWireIn(uint256 id,address receiver)".into()),
        (Minter, "Return an escrowed wire", "returnWireIn(uint256 id,bytes32 refHash)".into()),
        (Minter, "Settle an outgoing wire", "settleWireOut(uint256 id,uint256 amount,uint64 valueDate,bytes32 refHash)".into()),
        (Minter, "Cancel an outgoing wire", "cancelWireOut(uint256 id)".into()),
        (Minter, "Open a ramp", "openRamp(uint8 direction,uint256 amount,bytes32 refHash)".into()),
        (Minter, "Close a ramp", "closeRamp(uint256 id,uint256 received,bytes32 refHash)".into()),
        (Minter, "Record an expense", "recordExpense(uint256 delta,uint64 valueDate,bytes32 refHash)".into()),
        (Minter, "Book income", "mintYield(uint256 amount)".into()),
        (Minter, "Disburse a loan", "disburse(uint256 loanId,uint256 amount,uint64 valueDate,bytes32 refHash)".into()),
        (Minter, "Record a loan repayment", format!("repay(uint256 loanId,{REPAYMENT} repaymentData,uint64 valueDate,bytes32 refHash,uint256 saleId)")),
        (Minter, "Reverse a loan repayment", "reverseRepay(uint256 loanId,uint256 repaymentId,bytes32 refHash)".into()),
        (SecurityRegistry, "Set security terms", format!("setTerms(uint256 loanId,{TERMS} newTerms)")),
        (SecurityRegistry, "Resolve an inspection flag", "resolveFlag(uint256 recordId,uint256 inspectionId,uint8 outcome,bytes32 reasonHash)".into()),
        (SecurityRegistry, "Release a security record with consent", "releaseWithConsent(uint256 recordId,bytes32 consentHash)".into()),
        (SecurityRegistry, "Register a security record", format!("register(uint256 loanId,uint256 lotId,{NEW_RECORD} newRecord)")),
        (SecurityRegistry, "Perfect a security record", "perfect(uint256 recordId,bytes32 evidenceHash)".into()),
        (SecurityRegistry, "Hand over a security record", "handover(uint256 fromRecordId,uint256 toRecordId,bytes32 evidenceHash)".into()),
        (SecurityRegistry, "Attest a security record", "attest(uint256 recordId)".into()),
        (SecurityRegistry, "Release a security record", "release(uint256 recordId,bytes32 reasonHash)".into()),
        (SecurityRegistry, "Report a mandate breach", "reportMandateBreach(uint256 loanId,bytes32 evidenceHash)".into()),
        (SecurityRegistry, "Start enforcement", "startEnforcement(uint256 recordId)".into()),
        (SecurityRegistry, "Mark a security record enforced", "markEnforced(uint256 recordId,bytes32 proceedsHash)".into()),
        (SecurityRecordNft, "Set the inspector panel", "setInspectors(address[] newInspectors)".into()),
        (SecurityRecordNft, "Add a security document", "addDoc(uint256 recordId,uint8 kind,bytes32 hash)".into()),
        (SecurityRecordNft, "Record an inspection", format!("recordInspection(uint256 recordId,{NEW_INSPECTION} newInspection)")),
        (DealTokenFactory, "Register deal tokens", "registerDeal(uint256 loanId)".into()),
        (AccessManager, "Execute", "execute(address target,bytes data)".into()),
        (AccessManager, "Schedule", "schedule(address target,bytes data,uint48 when)".into()),
    ];
    rows
}

const AMOUNTS: [&str; 14] = [
    "amount",
    "received",
    "delta",
    "originalFacilitySize",
    "originalSeniorTranche",
    "originalEquityTranche",
    "originalOfftakerPrice",
    "offtakerReceived",
    "seniorPrincipalRepaid",
    "seniorInterest",
    "equityDistributed",
    "mgmtFee",
    "perfFee",
    "oetAlloc",
];

const DECIMALS_6: [&str; 4] = ["referenceQuantity", "referenceGrade", "quantity", "grade"];

#[derive(Debug, Clone, PartialEq)]
pub struct DecodedEvmTx {
    pub call: Call,
    pub target: Option<Call>,
    pub description: String,
    pub known: bool,
}

struct Parsed {
    label: &'static str,
    kind: EvmContractKind,
    call: Call,
    params: Vec<Param>,
    values: Vec<DynSolValue>,
}

impl Parsed {
    fn describe(&self) -> String {
        let pairs: Vec<String> = self
            .params
            .iter()
            .zip(&self.values)
            .map(|(p, v)| format!("{} {}", p.name, text(p, v)))
            .collect();
        format!(
            "{} on {} — {}",
            self.label,
            self.kind.name(),
            pairs.join(", ")
        )
    }
}

pub fn decode(chain: &EvmTxChain, to: Address, data: &[u8]) -> DecodedEvmTx {
    let Some(own) = chain.kind_of(to).and_then(|k| decode_call(k, to, data)) else {
        return unrecognised(to, data);
    };
    if own.kind != EvmContractKind::AccessManager {
        return DecodedEvmTx {
            description: own.describe(),
            call: own.call,
            target: None,
            known: true,
        };
    }
    let values = &own.values;
    let (Some(DynSolValue::Address(inner_to)), Some(DynSolValue::Bytes(inner_data))) =
        (values.first(), values.get(1))
    else {
        return unrecognised(to, data);
    };
    let inner = chain
        .kind_of(*inner_to)
        .filter(|k| *k != EvmContractKind::AccessManager)
        .and_then(|k| decode_call(k, *inner_to, inner_data));
    let (inner_desc, target, known) = if let Some(p) = inner {
        (p.describe(), p.call, true)
    } else {
        let u = unrecognised(*inner_to, inner_data);
        (u.description, u.call, false)
    };
    let when = match values.get(2) {
        Some(DynSolValue::Uint(w, _)) if w.is_zero() => {
            format!(" — when {}", "earliest (after the council delay)")
        }
        Some(DynSolValue::Uint(w, _)) => {
            let at = i64::try_from(*w)
                .ok()
                .and_then(|t| chrono::DateTime::from_timestamp(t, 0))
                .map_or_else(
                    || w.to_string(),
                    |t| t.format("%Y-%m-%d %H:%M UTC").to_string(),
                );
            format!(" — when {at}")
        }
        _ => String::new(),
    };
    DecodedEvmTx {
        description: format!("{} via AccessManager: {inner_desc}{when}", own.label),
        call: own.call,
        target: Some(target),
        known,
    }
}

fn split_top(s: &str) -> Vec<&str> {
    let (mut depth, mut start, mut out) = (0, 0, vec![]);
    for (i, c) in s.char_indices() {
        match c {
            '(' => depth += 1,
            ')' => depth -= 1,
            ',' if depth == 0 => {
                out.push(&s[start..i]);
                start = i + 1;
            }
            _ => {}
        }
    }
    out.push(&s[start..]);
    out
}

fn parse_function(signature: &str) -> Option<Function> {
    let (name, rest) = signature.split_once('(')?;
    let params = |list: &str| -> Option<Vec<Param>> {
        split_top(list)
            .into_iter()
            .filter(|p| !p.trim().is_empty())
            .map(|p| parse_param(p.trim()))
            .collect()
    };
    Some(Function {
        name: name.to_owned(),
        inputs: params(rest.strip_suffix(')')?)?,
        outputs: vec![],
        state_mutability: alloy::json_abi::StateMutability::NonPayable,
    })
}

fn parse_param(p: &str) -> Option<Param> {
    let (ty, name, components) = if p.starts_with('(') {
        let close = p.rfind(')')?;
        let (suffix, name) = p[close + 1..]
            .trim()
            .rsplit_once(' ')
            .unwrap_or(("", p[close + 1..].trim()));
        let inner = split_top(&p[1..close])
            .into_iter()
            .map(|c| parse_param(c.trim()))
            .collect::<Option<Vec<_>>>()?;
        (format!("tuple{suffix}"), name, inner)
    } else {
        let (ty, name) = p.split_once(' ')?;
        (ty.to_owned(), name, vec![])
    };
    Some(Param {
        ty,
        name: name.to_owned(),
        components,
        internal_type: None,
    })
}

fn decode_call(kind: EvmContractKind, to: Address, data: &[u8]) -> Option<Parsed> {
    let selector = data.get(..4)?;
    catalog()
        .into_iter()
        .filter(|(k, _, _)| *k == kind)
        .find_map(|(_, label, sig)| {
            let f = parse_function(&sig)?;
            if f.selector().as_slice() != selector {
                return None;
            }
            let values = f.abi_decode_input(&data[4..], true).ok()?;
            let args = Value::Object(
                f.inputs
                    .iter()
                    .zip(&values)
                    .map(|(p, v)| (p.name.clone(), to_json(v, p)))
                    .collect(),
            );
            Some(Parsed {
                label,
                kind,
                call: Call {
                    contract_address: to.to_checksum(None),
                    function: f.name,
                    args,
                },
                params: f.inputs,
                values,
            })
        })
}

fn unrecognised(to: Address, data: &[u8]) -> DecodedEvmTx {
    let selector = data
        .get(..4)
        .map_or_else(|| "0x".to_owned(), |s| format!("0x{}", hex::encode(s)));
    let address = to.to_checksum(None);
    DecodedEvmTx {
        description: format!("Unrecognised call: {selector} on contract {address}"),
        call: Call {
            contract_address: address,
            function: selector,
            args: json!({ "data": format!("0x{}", hex::encode(data)) }),
        },
        target: None,
        known: false,
    }
}

fn text(p: &Param, v: &DynSolValue) -> String {
    let join = |parts: Vec<String>| parts.join(", ");
    match v {
        DynSolValue::Tuple(items) => format!(
            "({})",
            join(
                p.components
                    .iter()
                    .zip(items)
                    .map(|(c, i)| format!("{} {}", c.name, text(c, i)))
                    .collect()
            )
        ),
        DynSolValue::Array(items) | DynSolValue::FixedArray(items) => {
            format!("[{}]", join(items.iter().map(|i| text(p, i)).collect()))
        }
        DynSolValue::Uint(_, _) | DynSolValue::Int(_, _) if AMOUNTS.contains(&p.name.as_str()) => {
            format!(
                "{} USDC",
                decimal6(to_json(v, p).as_str().unwrap_or_default())
            )
        }
        DynSolValue::Uint(_, _) if DECIMALS_6.contains(&p.name.as_str()) => {
            decimal6(to_json(v, p).as_str().unwrap_or_default())
        }
        _ => match to_json(v, p) {
            Value::String(s) => s,
            other => other.to_string(),
        },
    }
}

fn decimal6(raw: &str) -> String {
    let (sign, digits) = raw.strip_prefix('-').map_or(("", raw), |d| ("-", d));
    let padded = format!("{digits:0>7}");
    let (whole, frac) = padded.split_at(padded.len() - 6);
    format!("{sign}{whole}.{frac}")
}

fn to_json(v: &DynSolValue, p: &Param) -> Value {
    match v {
        DynSolValue::Bool(b) => json!(b),
        DynSolValue::Int(i, _) => json!(i.to_string()),
        DynSolValue::Uint(u, _) => json!(u.to_string()),
        DynSolValue::Address(a) => json!(a.to_checksum(None)),
        DynSolValue::FixedBytes(b, n) => json!(format!("0x{}", hex::encode(&b[..*n]))),
        DynSolValue::Bytes(b) => json!(format!("0x{}", hex::encode(b))),
        DynSolValue::String(s) => json!(s),
        DynSolValue::Array(items) | DynSolValue::FixedArray(items) => {
            Value::Array(items.iter().map(|i| to_json(i, p)).collect())
        }
        DynSolValue::Tuple(items) => Value::Object(
            p.components
                .iter()
                .zip(items)
                .map(|(c, i)| (c.name.clone(), to_json(i, c)))
                .collect::<Map<_, _>>(),
        ),
        DynSolValue::Function(f) => json!(format!("0x{}", hex::encode(f))),
    }
}
