//! Guard for #2851: every EVM event and function signature the worker binds in a `sol!` block must
//! exist in the vendored `pipeline-contracts` sources (`packages/shared/vendor/pipeline-contracts`,
//! commit in `COMMIT`). Signatures are compared in canonical form (`Name(type,type,...)`, structs
//! expanded to tuples, enums as `uint8`, contract types as `address`), which is exactly what the
//! event topic and the function selector are hashed from.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

/// Signatures that come from OpenZeppelin or token standards, not from `pipeline-contracts/src`.
const EXTERNAL_STANDARD: &[&str] = &[
    // OpenZeppelin AccessManager events.
    "OperationScheduled(bytes32,uint32,uint48,address,address,bytes)",
    "OperationExecuted(bytes32,uint32)",
    "OperationCanceled(bytes32,uint32)",
    "RoleLabel(uint64,string)",
    "RoleGranted(uint64,address,uint32,uint48,bool)",
    "RoleRevoked(uint64,address)",
    "RoleAdminChanged(uint64,uint64)",
    "RoleGuardianChanged(uint64,uint64)",
    "RoleGrantDelayChanged(uint64,uint32,uint48)",
    "TargetClosed(address,bool)",
    "TargetFunctionRoleUpdated(address,bytes4,uint64)",
    "TargetAdminDelayUpdated(address,uint32,uint48)",
    // ERC-20 / ERC-721 / ERC-4626.
    "Transfer(address,address,uint256)",
    "Approval(address,address,uint256)",
    "ApprovalForAll(address,address,bool)",
    "Deposit(address,address,uint256,uint256)",
    "Withdraw(address,address,address,uint256,uint256)",
    "convertToAssets(uint256)",
    "decimals()",
    "asset()",
    // OpenZeppelin Initializable / UUPS / Pausable / AccessManaged.
    "Initialized(uint64)",
    "Upgraded(address)",
    "Paused(address)",
    "Unpaused(address)",
    "AuthorityUpdated(address)",
    "upgradeToAndCall(address,bytes)",
    "setAuthority(address)",
    "pause()",
    "unpause()",
    "paused()",
];

/// Hoodi-era decoders the worker still carries and that are absent from the vendored sources.
/// Removing them is open work on #2851 (exec plan, "Open" item 1); the guard fails if any other
/// signature is missing, and fails when one of these is no longer bound so the list only shrinks.
const PENDING_REMOVAL: &[&str] = &[
    // deal_token_parsers.rs: Hoodi DealTokenFactory.
    "DealRegistered(uint256,address,address)",
    "CargoSynced(uint256,uint256,uint256,uint256,uint256)",
    // security_registry_parsers.rs: f92d719 12-field TermsSet and the Hoodi approval step.
    "TermsSet(uint256,(uint32,uint32,uint64,uint64,uint8,uint64,uint32,uint64,uint64,uint32,uint32,uint64))",
    "InspectionApproved(uint256,uint256,uint256,address,int32,int32,int32,bool)",
    // collateral_registry_parsers.rs: Hoodi collateral registry.
    "Pledged(uint256,uint256)",
    "HaircutSet(uint256,uint256,uint32)",
    "FloorSet(uint256,uint32)",
    "StageUpdated(uint256,uint256,uint8,bool,(uint8,string,string))",
    "ControlUpdated(uint256,uint256,(uint8,string))",
    "QuantityAdjusted(uint256,uint256,uint256,uint256,string,bytes32)",
    "Released(uint256,uint256,uint256,uint8,bytes32)",
    "Liquidated(uint256,uint256,uint256,uint256)",
    "MarginCall(uint256,uint32,uint32)",
];

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn files(dir: &Path, ext: &str, out: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).unwrap_or_else(|e| panic!("read_dir {}: {e}", dir.display())) {
        let path = entry.unwrap().path();
        if path.is_dir() {
            files(&path, ext, out);
        } else if path.extension().is_some_and(|e| e == ext) {
            out.push(path);
        }
    }
}

fn strip_comments(src: &str) -> String {
    let mut out = String::with_capacity(src.len());
    let bytes = src.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i..].starts_with(b"//") {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
        } else if bytes[i..].starts_with(b"/*") {
            i += 2;
            while i + 1 < bytes.len() && !bytes[i..].starts_with(b"*/") {
                i += 1;
            }
            i += 2;
        } else {
            out.push(bytes[i] as char);
            i += 1;
        }
    }
    out
}

/// Bodies of every `sol! { ... }` invocation in a Rust source.
fn sol_blocks(src: &str) -> Vec<String> {
    let mut blocks = Vec::new();
    let mut rest = src;
    while let Some(pos) = rest.find("sol!") {
        let after = &rest[pos + 4..];
        let Some(open) = after.find(['{', '(']) else {
            break;
        };
        let (o, c) = if after.as_bytes()[open] == b'{' {
            ('{', '}')
        } else {
            ('(', ')')
        };
        let mut depth = 0usize;
        let mut end = None;
        for (i, ch) in after[open..].char_indices() {
            if ch == o {
                depth += 1;
            } else if ch == c {
                depth -= 1;
                if depth == 0 {
                    end = Some(open + i);
                    break;
                }
            }
        }
        let end = end.expect("unbalanced sol! block");
        blocks.push(after[open + 1..end].to_string());
        rest = &after[end..];
    }
    blocks
}

fn ident_after<'a>(s: &'a str, keyword: &str) -> Vec<(usize, &'a str)> {
    let mut found = Vec::new();
    let mut start = 0;
    while let Some(pos) = s[start..].find(keyword) {
        let at = start + pos;
        start = at + keyword.len();
        let before_ok = at == 0
            || !s.as_bytes()[at - 1].is_ascii_alphanumeric() && s.as_bytes()[at - 1] != b'_';
        let after = &s[start..];
        if !before_ok || !after.starts_with(char::is_whitespace) {
            continue;
        }
        let trimmed = after.trim_start();
        let len = trimmed
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .unwrap_or(trimmed.len());
        if len > 0 {
            found.push((start + (after.len() - trimmed.len()) + len, &trimmed[..len]));
        }
    }
    found
}

#[derive(Default)]
struct Decls {
    structs: BTreeMap<String, Vec<String>>,
    enums: BTreeSet<String>,
    /// (name, raw parameter list)
    items: Vec<(String, String)>,
}

fn parse_decls(src: &str, decls: &mut Decls) {
    for (end, name) in ident_after(src, "struct") {
        let body = &src[end..];
        let Some(open) = body.find('{') else { continue };
        let close = body[open..].find('}').expect("struct body") + open;
        let fields = body[open + 1..close]
            .split(';')
            .map(str::trim)
            .filter(|f| !f.is_empty())
            .map(|f| f.split_whitespace().next().unwrap().to_string())
            .collect();
        decls.structs.insert(name.to_string(), fields);
    }
    for (_, name) in ident_after(src, "enum") {
        decls.enums.insert(name.to_string());
    }
    for keyword in ["event", "function"] {
        for (end, name) in ident_after(src, keyword) {
            let body = src[end..].trim_start();
            if !body.starts_with('(') {
                continue;
            }
            let close = body.find(')').expect("parameter list");
            decls
                .items
                .push((name.to_string(), body[1..close].to_string()));
        }
    }
}

fn canonical_type(raw: &str, decls: &Decls) -> String {
    let (base, suffix) = match raw.find('[') {
        Some(i) => (&raw[..i], &raw[i..]),
        None => (raw, ""),
    };
    let base = base.rsplit('.').next().unwrap();
    let base = match base {
        "uint" => "uint256".to_string(),
        "int" => "int256".to_string(),
        _ if decls.structs.contains_key(base) => {
            let inner: Vec<String> = decls.structs[base]
                .iter()
                .map(|f| canonical_type(f, decls))
                .collect();
            format!("({})", inner.join(","))
        }
        _ if decls.enums.contains(base) => "uint8".to_string(),
        _ if base.starts_with(|c: char| c.is_ascii_uppercase()) => "address".to_string(),
        _ => base.to_string(),
    };
    format!("{base}{suffix}")
}

fn signatures(decls: &Decls) -> BTreeSet<String> {
    decls
        .items
        .iter()
        .map(|(name, params)| {
            let types: Vec<String> = params
                .split(',')
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .map(|p| canonical_type(p.split_whitespace().next().unwrap(), decls))
                .collect();
            format!("{name}({})", types.join(","))
        })
        .collect()
}

fn vendored_signatures() -> BTreeSet<String> {
    let mut paths = Vec::new();
    files(
        &repo_root().join("packages/shared/vendor/pipeline-contracts/src"),
        "sol",
        &mut paths,
    );
    assert!(
        !paths.is_empty(),
        "no vendored pipeline-contracts sources found"
    );
    let mut decls = Decls::default();
    for path in paths {
        parse_decls(
            &strip_comments(&fs::read_to_string(path).unwrap()),
            &mut decls,
        );
    }
    signatures(&decls)
}

/// Signatures bound by the worker, keyed by signature, valued by the file that binds them.
fn worker_signatures() -> BTreeMap<String, String> {
    let mut paths = Vec::new();
    files(&repo_root().join("packages/worker/src"), "rs", &mut paths);
    let mut out = BTreeMap::new();
    for path in paths {
        let src = strip_comments(&fs::read_to_string(&path).unwrap());
        for block in sol_blocks(&src) {
            let mut decls = Decls::default();
            parse_decls(&block, &mut decls);
            for sig in signatures(&decls) {
                out.entry(sig).or_insert_with(|| path.display().to_string());
            }
        }
    }
    out
}

#[test]
fn vendored_sources_parse_into_known_0bbec7b_signatures() {
    let vendored = vendored_signatures();
    for sig in [
        "CashRepaid(uint256,uint256,uint256,uint256,uint256,uint64,bytes32)",
        "resolveFlag(uint256,uint256,uint8,bytes32)",
        "amendEconomics(uint256,uint32,uint64)",
        "RecordFlagged(uint256,uint256,uint256)",
        "YieldBooked(uint256,uint256)",
    ] {
        assert!(
            vendored.contains(sig),
            "{sig} not parsed from the vendored sources"
        );
    }
    assert!(!vendored.contains("approveInspection(uint256)"));
}

#[test]
fn every_worker_signature_exists_in_the_vendored_0bbec7b_sources() {
    let vendored = vendored_signatures();
    let used = worker_signatures();
    assert!(
        used.len() > 50,
        "too few sol! signatures found: {}",
        used.len()
    );

    let missing: Vec<String> = used
        .iter()
        .filter(|(sig, _)| {
            !vendored.contains(sig.as_str())
                && !EXTERNAL_STANDARD.contains(&sig.as_str())
                && !PENDING_REMOVAL.contains(&sig.as_str())
        })
        .map(|(sig, file)| format!("{sig} ({file})"))
        .collect();
    assert!(
        missing.is_empty(),
        "signatures missing from pipeline-contracts@0bbec7b:\n{}",
        missing.join("\n")
    );

    let stale: Vec<&&str> = PENDING_REMOVAL
        .iter()
        .filter(|sig| !used.contains_key(**sig))
        .collect();
    assert!(
        stale.is_empty(),
        "no longer bound, drop from PENDING_REMOVAL: {stale:?}"
    );
}
