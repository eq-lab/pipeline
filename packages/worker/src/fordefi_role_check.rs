// Checks that each FORDEFI_ROLES role vault holds its role on the AccessManager, reading the
// guarding role (`get_target_function_role`) and the delay (`can_call`) from the contract,
// on Stellar and on EVM (`getTargetFunctionRole` / `canCall`, #2836).
// Warns only: the chain stays the authority and login is never blocked.
// spec: docs/product-specs/api-authorization-fordefi-sync.md#on-chain-role-check
use std::collections::BTreeMap;

use alloy::primitives::{Address, FixedBytes};
use alloy::providers::{ProviderBuilder, RootProvider};
use alloy::sol;
use alloy::transports::http::{Client, Http};
use async_trait::async_trait;
use shared::fordefi::roles::RoleMap;
use stellar_strkey::{ed25519::PublicKey as Ed25519Pub, Contract as ContractStrkey};
use stellar_xdr::curr::ScVal;

use crate::evm_http::evm_rpc_client;
use crate::indexer::access_manager_evm_parsers::{
    selector_by_name, DealTokenFactoryAbi, LoanRegistryAbi, MinterAbi, RecordNftAbi,
    SecurityRegistryAbi,
};
use crate::indexer::config::{IndexerJobSettings, IndexerSettings, StellarIndexerSettings};
use crate::indexer::stellar::loan_registry_reader::{expect_map, map_bool, map_u64, simulate_view};
use crate::indexer::stellar::rpc::StellarRpc;
use crate::stellar::tx::{address_account, address_contract, symbol};

/// The AccessManager's `CanCall { delay: u64, immediate: bool }`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CanCall {
    pub immediate: bool,
    pub delay: u64,
}

/// Decodes the `can_call` return value (an ScVal map with `delay: u64` and `immediate: bool`).
pub fn decode_can_call(value: &ScVal) -> anyhow::Result<CanCall> {
    let map = expect_map(value, "can_call")?;
    Ok(CanCall {
        immediate: map_bool(&map, "immediate", "can_call")?,
        delay: map_u64(&map, "delay", "can_call")?,
    })
}

#[async_trait]
pub trait CanCallSource: Send + Sync {
    async fn can_call(&self, caller: &str, target: &str, function: &str)
        -> anyhow::Result<CanCall>;
    /// The role that guards `function` on `target`: a name on Stellar, a decimal id on EVM.
    async fn target_function_role(&self, target: &str, function: &str) -> anyhow::Result<String>;
    /// The role `role`'s functions must be guarded by, given the guards read for them;
    /// `None` when no guard read qualifies.
    fn expected_role(&self, role: &str, _found: &[String]) -> Option<String> {
        Some(role.to_uppercase())
    }
}

/// Contracts a role function lives on (the chain's indexer addresses).
#[derive(Debug, Clone, Default)]
pub struct Targets {
    pub minter: Option<String>,
    pub security_registry: Option<String>,
    pub loan_registry: Option<String>,
    pub deal_token_factory: Option<String>,
    /// EVM only: inspections, documents and inspectors live on the record NFT there.
    pub record_nft: Option<String>,
}

#[derive(Clone, Copy)]
pub enum Target {
    Minter,
    SecurityRegistry,
    LoanRegistry,
    DealTokenFactory,
    RecordNft,
}

const ALL_TARGETS: [Target; 5] = [
    Target::Minter,
    Target::SecurityRegistry,
    Target::LoanRegistry,
    Target::DealTokenFactory,
    Target::RecordNft,
];

impl Targets {
    fn get(&self, t: Target) -> Option<&String> {
        match t {
            Target::Minter => self.minter.as_ref(),
            Target::SecurityRegistry => self.security_registry.as_ref(),
            Target::LoanRegistry => self.loan_registry.as_ref(),
            Target::DealTokenFactory => self.deal_token_factory.as_ref(),
            Target::RecordNft => self.record_nft.as_ref(),
        }
    }
}

pub type RoleCalls = (&'static str, &'static [(Target, &'static [&'static str])]);

/// role → per target, the Stellar functions the trustee dashboard calls for it
/// (docs/frontend/trustee-flows.md). The contract's role name is the upper-case key
/// (`risk_council` → `RISK_COUNCIL`). Delays are read from the contract, never set here.
const CHECKS: &[RoleCalls] = &[
    (
        "trustee",
        &[
            (
                Target::Minter,
                &[
                    "disburse",
                    "settle_wire_out",
                    "cancel_wire_out",
                    "assign_wire_in",
                    "return_wire_in",
                    "open_ramp",
                    "close_ramp",
                    "record_expense",
                ],
            ),
            (
                Target::SecurityRegistry,
                &["revalue", "record_extension_consent"],
            ),
            (Target::DealTokenFactory, &["register_deal"]),
            (Target::LoanRegistry, &["update_mutable", "close_loan"]),
        ],
    ),
    (
        "cash_reporter",
        &[(
            Target::Minter,
            &["record_income", "record_wire_in", "repay"],
        )],
    ),
    (
        "risk_council",
        &[
            // draw_loan and rollover belong to RISK_COUNCIL on Stellar (trustee-flows.md#2713).
            (
                Target::LoanRegistry,
                &[
                    "draw_loan",
                    "rollover",
                    "set_default",
                    "cure",
                    "write_down",
                    "close_defaulted",
                    "amend_economics",
                    "adjust_interest",
                ],
            ),
            (
                Target::SecurityRegistry,
                &[
                    "set_terms",
                    "resolve_flag",
                    "release_with_consent",
                    "set_inspectors",
                ],
            ),
            (Target::Minter, &["reverse_repay"]),
        ],
    ),
    (
        "security_agent",
        &[(
            Target::SecurityRegistry,
            &[
                "register",
                "perfect",
                "handover",
                "attest",
                "add_doc",
                "release",
                "report_mandate_breach",
                "start_enforcement",
                "mark_enforced",
            ],
        )],
    ),
    (
        "inspection_operator",
        &[(Target::SecurityRegistry, &["record_inspection"])],
    ),
];

/// The same dashboard calls on EVM (pipeline-contracts@0bbec7b), by Solidity name. Not on EVM
/// and so not checked: `record_income` (no `recordIncome` in 0bbec7b). Inspections, documents
/// and inspectors live on the record NFT.
const EVM_CHECKS: &[RoleCalls] = &[
    (
        "trustee",
        &[
            (
                Target::Minter,
                &[
                    "disburse",
                    "settleWireOut",
                    "cancelWireOut",
                    "assignWireIn",
                    "returnWireIn",
                    "openRamp",
                    "closeRamp",
                    "recordExpense",
                ],
            ),
            (
                Target::SecurityRegistry,
                &["revalue", "recordExtensionConsent"],
            ),
            (Target::DealTokenFactory, &["registerDeal"]),
            (Target::LoanRegistry, &["updateMutable", "closeLoan"]),
        ],
    ),
    (
        "cash_reporter",
        &[(Target::Minter, &["recordWireIn", "repay"])],
    ),
    (
        "risk_council",
        &[
            (
                Target::LoanRegistry,
                &[
                    "drawLoan",
                    "rollover",
                    "setDefault",
                    "cure",
                    "writeDown",
                    "closeDefaulted",
                    "amendEconomics",
                    "adjustInterest",
                ],
            ),
            (
                Target::SecurityRegistry,
                &["setTerms", "resolveFlag", "releaseWithConsent"],
            ),
            (Target::RecordNft, &["setInspectors"]),
            (Target::Minter, &["reverseRepay"]),
        ],
    ),
    (
        "security_agent",
        &[
            (
                Target::SecurityRegistry,
                &[
                    "register",
                    "perfect",
                    "handover",
                    "attest",
                    "release",
                    "reportMandateBreach",
                    "startEnforcement",
                    "markEnforced",
                ],
            ),
            (Target::RecordNft, &["addDoc"]),
        ],
    ),
    (
        "inspection_operator",
        &[(Target::RecordNft, &["recordInspection"])],
    ),
];

/// `(warnings, infos)`: a warning per function guarded by another role, without a grant or
/// unreadable; one info line per fully granted role with the delays read from the contract.
pub async fn check_roles(
    roles: &RoleMap,
    chain_id: i64,
    checks: &[RoleCalls],
    targets: &Targets,
    source: &(impl CanCallSource + ?Sized),
) -> (Vec<String>, Vec<String>) {
    let (mut warns, mut infos) = (Vec::new(), Vec::new());
    for &(role, calls) in checks {
        let Some(vault) = roles.get(role).and_then(|r| r.vaults.get(&chain_id)) else {
            continue;
        };
        let address = &vault.vault_address;
        let (mut delays, mut ok) = (Vec::new(), true);
        // A target that is not configured on this chain is skipped.
        let mut guards = Vec::new();
        for &(t, fns) in calls {
            if let Some(target) = targets.get(t) {
                for &function in fns {
                    let guard = source.target_function_role(target, function).await;
                    guards.push((target, function, guard));
                }
            }
        }
        let found: Vec<String> = guards
            .iter()
            .filter_map(|(_, _, g)| g.as_ref().ok().cloned())
            .collect();
        let want = source.expected_role(role, &found);
        for (target, function, guard) in guards {
            let at = format!("{role} vault {address} (chain {chain_id}) on {function}");
            let problem = match guard {
                Err(e) => format!("could not read get_target_function_role: {e:#}"),
                Ok(found) if Some(&found) != want.as_ref() => match &want {
                    Some(want) => format!("guarded by role {found}, expected {want}"),
                    None => format!("guarded by role {found}, not a signing role"),
                },
                Ok(_) => match source.can_call(address, target, function).await {
                    Err(e) => format!("could not read can_call: {e:#}"),
                    Ok(c) if !c.immediate && c.delay == 0 => "holds no grant".to_owned(),
                    Ok(c) => {
                        delays.push(if c.immediate {
                            "immediate".to_owned()
                        } else {
                            format!("delay {} s", c.delay)
                        });
                        continue;
                    }
                },
            };
            warns.push(format!("{at}: {problem}"));
            ok = false;
        }
        if ok && !delays.is_empty() {
            delays.sort();
            delays.dedup();
            infos.push(format!(
                "{role} vault {address} (chain {chain_id}) holds {}: {}",
                want.unwrap_or_default(),
                delays.join(", ")
            ));
        }
    }
    (warns, infos)
}

pub struct StellarCanCall {
    rpc: StellarRpc,
    access_manager: String,
}

fn address(s: &str) -> anyhow::Result<ScVal> {
    if let Ok(c) = ContractStrkey::from_string(s) {
        return Ok(address_contract(&c));
    }
    Ok(address_account(&Ed25519Pub::from_string(s)?))
}

#[async_trait]
impl CanCallSource for StellarCanCall {
    async fn can_call(
        &self,
        caller: &str,
        target: &str,
        function: &str,
    ) -> anyhow::Result<CanCall> {
        let args = vec![address(caller)?, address(target)?, symbol(function)];
        let (value, _) = simulate_view(&self.rpc, &self.access_manager, "can_call", args).await?;
        decode_can_call(&value)
    }

    async fn target_function_role(&self, target: &str, function: &str) -> anyhow::Result<String> {
        let args = vec![address(target)?, symbol(function)];
        let (value, _) = simulate_view(
            &self.rpc,
            &self.access_manager,
            "get_target_function_role",
            args,
        )
        .await?;
        match value {
            ScVal::Symbol(s) => Ok(s.to_string()),
            other => anyhow::bail!("get_target_function_role returned {other:?}, not a role name"),
        }
    }
}

sol! {
    #[sol(rpc)]
    interface IAccessManager {
        function canCall(address caller, address target, bytes4 selector) external view returns (bool immediate, uint32 delay);
        function getTargetFunctionRole(address target, bytes4 selector) external view returns (uint64);
    }
}

type HttpProvider = RootProvider<Http<Client>>;

/// The EVM AccessManager (OpenZeppelin), read with `eth_call` only.
pub struct EvmCanCall {
    access_manager: IAccessManager::IAccessManagerInstance<Http<Client>, HttpProvider>,
    targets: Targets,
}

impl EvmCanCall {
    pub fn new(provider: HttpProvider, access_manager: Address, targets: Targets) -> Self {
        Self {
            access_manager: IAccessManager::new(access_manager, provider),
            targets,
        }
    }

    /// The selector of `function` on `target`, from the vendored ABI of the contract kind at that address.
    fn selector(&self, target: &str, function: &str) -> anyhow::Result<FixedBytes<4>> {
        let at: Address = target.parse()?;
        let kind = ALL_TARGETS
            .into_iter()
            .find(|&t| self.targets.get(t).and_then(|a| a.parse::<Address>().ok()) == Some(at))
            .ok_or_else(|| anyhow::anyhow!("{target} is not a configured target"))?;
        let abi = match kind {
            Target::Minter => MinterAbi::abi::contract(),
            Target::SecurityRegistry => SecurityRegistryAbi::abi::contract(),
            Target::LoanRegistry => LoanRegistryAbi::abi::contract(),
            Target::DealTokenFactory => DealTokenFactoryAbi::abi::contract(),
            Target::RecordNft => RecordNftAbi::abi::contract(),
        };
        let selector = selector_by_name(&abi, function)
            .ok_or_else(|| anyhow::anyhow!("{function} is not in the vendored ABI"))?;
        Ok(selector.into())
    }
}

/// OpenZeppelin `AccessManager.ADMIN_ROLE` and `PUBLIC_ROLE`: never a signing role.
const ADMIN_ROLE: &str = "0";
const PUBLIC_ROLE: u64 = u64::MAX;

#[async_trait]
impl CanCallSource for EvmCanCall {
    async fn can_call(
        &self,
        caller: &str,
        target: &str,
        function: &str,
    ) -> anyhow::Result<CanCall> {
        let selector = self.selector(target, function)?;
        let r = self
            .access_manager
            .canCall(caller.parse()?, target.parse()?, selector)
            .call()
            .await?;
        Ok(CanCall {
            immediate: r.immediate,
            delay: r.delay.into(),
        })
    }

    async fn target_function_role(&self, target: &str, function: &str) -> anyhow::Result<String> {
        let selector = self.selector(target, function)?;
        let r = self
            .access_manager
            .getTargetFunctionRole(target.parse()?, selector)
            .call()
            .await?;
        Ok(r._0.to_string())
    }

    /// shortcut: EVM role ids are not configured anywhere, so a role's id is the one guarding most
    /// of its functions (ADMIN_ROLE and PUBLIC_ROLE never count) and a function guarded by
    /// another id warns; configure role ids per chain when a deployment documents them.
    fn expected_role(&self, _role: &str, found: &[String]) -> Option<String> {
        let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
        let public = PUBLIC_ROLE.to_string();
        for id in found
            .iter()
            .filter(|id| *id != ADMIN_ROLE && **id != public)
        {
            *counts.entry(id).or_default() += 1;
        }
        counts
            .into_iter()
            .max_by_key(|&(_, n)| n)
            .map(|(id, _)| id.to_owned())
    }
}

/// One chain's role-vault check: its contracts, the functions to check and its AccessManager.
pub struct Chain {
    id: i64,
    checks: &'static [RoleCalls],
    targets: Targets,
    source: Box<dyn CanCallSource>,
}

impl Chain {
    pub async fn check(&self, roles: &RoleMap) {
        let (warns, infos) = check_roles(
            roles,
            self.id,
            self.checks,
            &self.targets,
            self.source.as_ref(),
        )
        .await;
        for m in warns {
            tracing::warn!("{m}");
        }
        for m in infos {
            tracing::info!("{m}");
        }
    }
}

fn stellar_chain(s: StellarIndexerSettings) -> Option<Chain> {
    Some(Chain {
        id: s.chain_id,
        checks: CHECKS,
        targets: Targets {
            minter: s.minter_id,
            security_registry: s.security_registry_id,
            loan_registry: s.loan_registry_id,
            deal_token_factory: s.deal_token_factory_id,
            record_nft: None,
        },
        source: Box::new(StellarCanCall {
            rpc: StellarRpc::new(&s.rpc_url),
            access_manager: s.access_manager_id?,
        }),
    })
}

fn evm_chain(s: IndexerJobSettings) -> Option<Chain> {
    let access_manager = s.access_manager_address?;
    let url = match s.eth_rpc_url.parse() {
        Ok(url) => url,
        Err(e) => {
            tracing::warn!(
                chain_id = s.chain_id,
                "role vault on-chain check disabled: invalid RPC URL: {e}"
            );
            return None;
        }
    };
    let security = s.security_registry.as_ref();
    let targets = Targets {
        minter: Some(s.minter_address),
        security_registry: security.map(|r| r.registry.to_checksum(None)),
        loan_registry: Some(s.loan_registry_address),
        deal_token_factory: s.deal_token_factory_address,
        record_nft: security.map(|r| r.record_nft.to_checksum(None)),
    };
    let provider = ProviderBuilder::new().on_client(evm_rpc_client(url));
    Some(Chain {
        id: s.chain_id,
        checks: EVM_CHECKS,
        source: Box::new(EvmCanCall::new(provider, access_manager, targets.clone())),
        targets,
    })
}

/// The chains with an AccessManager configured; others are not checked.
pub fn chains_from_env() -> Vec<Chain> {
    match IndexerSettings::all_from_env() {
        Ok(all) => all
            .into_iter()
            .filter_map(|s| match s {
                IndexerSettings::Stellar(s) => stellar_chain(s),
                IndexerSettings::Evm(s) => evm_chain(s),
            })
            .collect(),
        Err(e) => {
            tracing::warn!("role vault on-chain check disabled: {e:#}");
            Vec::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use shared::fordefi::roles::parse_roles;

    /// Mocked AccessManager: the vault address picks its grant, the function its guarding role.
    struct Stub;

    #[async_trait]
    impl CanCallSource for Stub {
        async fn can_call(&self, caller: &str, _: &str, _: &str) -> anyhow::Result<CanCall> {
            Ok(match caller {
                "immediate" => CanCall {
                    immediate: true,
                    delay: 0,
                },
                "day" => CanCall {
                    immediate: false,
                    delay: 86_400,
                },
                _ => CanCall {
                    immediate: false,
                    delay: 0,
                },
            })
        }

        async fn target_function_role(&self, _: &str, function: &str) -> anyhow::Result<String> {
            if function == "register" {
                return Ok("ADMIN".to_owned());
            }
            let role = CHECKS
                .iter()
                .find(|(_, calls)| calls.iter().any(|(_, fns)| fns.contains(&function)))
                .map(|(role, _)| role.to_uppercase());
            role.ok_or_else(|| anyhow::anyhow!("unknown function {function}"))
        }
    }

    /// The AccessManager's `CanCall` as the chain returns it: `delay` is a u64.
    fn can_call_value(delay: u64, immediate: bool) -> ScVal {
        use stellar_xdr::curr::{ScMap, ScMapEntry, ScSymbol};
        let key = |k: &str| ScVal::Symbol(ScSymbol(k.try_into().unwrap()));
        let entries = vec![
            ScMapEntry {
                key: key("delay"),
                val: ScVal::U64(delay),
            },
            ScMapEntry {
                key: key("immediate"),
                val: ScVal::Bool(immediate),
            },
        ];
        ScVal::Map(Some(ScMap(entries.try_into().unwrap())))
    }

    #[test]
    fn decodes_can_call_with_u64_delay() {
        assert_eq!(
            decode_can_call(&can_call_value(86_400, false)).unwrap(),
            CanCall {
                immediate: false,
                delay: 86_400
            }
        );
        assert_eq!(
            decode_can_call(&can_call_value(0, true)).unwrap(),
            CanCall {
                immediate: true,
                delay: 0
            }
        );
    }

    fn all_targets() -> Targets {
        Targets {
            minter: Some("m".into()),
            security_registry: Some("sr".into()),
            loan_registry: Some("lr".into()),
            deal_token_factory: Some("dtf".into()),
            record_nft: None,
        }
    }

    async fn run_with(vault: &str, role: &str, t: &Targets) -> (Vec<String>, Vec<String>) {
        let json = format!(
            r#"{{"{role}":{{"app_roles":[],"vaults":{{"1":{{"vault_id":"a","vault_address":"{vault}"}}}}}}}}"#
        );
        let roles = parse_roles(Some(&json)).unwrap().unwrap();
        check_roles(&roles, 1, CHECKS, t, &Stub).await
    }

    async fn run(vault: &str, role: &str) -> (Vec<String>, Vec<String>) {
        run_with(vault, role, &all_targets()).await
    }

    #[tokio::test]
    async fn checks_every_dashboard_function_of_the_role() {
        let (w, i) = run("nobody", "risk_council").await;
        assert!(i.is_empty(), "{i:?}");
        for f in [
            "draw_loan",
            "rollover",
            "set_default",
            "write_down",
            "set_terms",
            "set_inspectors",
            "reverse_repay",
        ] {
            assert!(
                w.iter().any(|m| m.contains(&format!("on {f}:"))),
                "{f} not checked: {w:?}"
            );
        }
        let (w, _) = run("nobody", "trustee").await;
        for f in [
            "disburse",
            "record_expense",
            "revalue",
            "register_deal",
            "update_mutable",
            "close_loan",
        ] {
            assert!(
                w.iter().any(|m| m.contains(&format!("on {f}:"))),
                "{f} not checked: {w:?}"
            );
        }
    }

    #[tokio::test]
    async fn skips_functions_on_an_unconfigured_target() {
        let t = Targets {
            loan_registry: None,
            ..all_targets()
        };
        let (w, _) = run_with("nobody", "risk_council", &t).await;
        assert!(!w.is_empty());
        assert!(!w.iter().any(|m| m.contains("on draw_loan:")), "{w:?}");
    }

    #[tokio::test]
    async fn any_delay_read_from_the_contract_is_fine() {
        for (vault, shown) in [("immediate", "immediate"), ("day", "delay 86400 s")] {
            let (w, i) = run(vault, "risk_council").await;
            assert!(w.is_empty(), "{w:?}");
            assert!(i.len() == 1 && i[0].contains(shown), "{i:?}");
        }
    }

    #[tokio::test]
    async fn warns_for_missing_grant() {
        let (w, i) = run("nobody", "risk_council").await;
        assert!(!w.is_empty(), "{w:?}");
        assert!(w.iter().all(|m| m.contains("holds no grant")), "{w:?}");
        assert!(i.is_empty());
    }

    /// Runs the EVM check for one role vault against a fake JSON-RPC node standing in for the
    /// AccessManager: every function is guarded by role 3 except `register` (ADMIN_ROLE 0), and
    /// `canCall` is immediate only for the vault `granted`.
    async fn run_evm(role: &str, vault: &str, granted: &str) -> (Vec<String>, Vec<String>) {
        use alloy::sol_types::SolCall;
        use serde_json::{json, Value};

        let register = selector_by_name(&SecurityRegistryAbi::abi::contract(), "register").unwrap();
        let granted: Address = granted.parse().unwrap();
        let mut server = mockito::Server::new_async().await;
        let _node = server
            .mock("POST", "/")
            .with_header("content-type", "application/json")
            .with_body_from_request(move |req| {
                let body: Value = serde_json::from_slice(req.body().unwrap()).unwrap();
                let tx = &body["params"][0];
                let input = tx.get("input").or_else(|| tx.get("data")).unwrap();
                let data = alloy::hex::decode(input.as_str().unwrap()).unwrap();
                let out = if let Ok(c) =
                    IAccessManager::getTargetFunctionRoleCall::abi_decode(&data, true)
                {
                    let role: u64 = if c.selector == register { 0 } else { 3 };
                    IAccessManager::getTargetFunctionRoleCall::abi_encode_returns(&(role,))
                } else {
                    let c = IAccessManager::canCallCall::abi_decode(&data, true).unwrap();
                    IAccessManager::canCallCall::abi_encode_returns(&(c.caller == granted, 0u32))
                };
                let reply = json!({ "jsonrpc": "2.0", "id": body["id"], "result": format!("0x{}", alloy::hex::encode(out)) });
                reply.to_string().into_bytes()
            })
            .create_async()
            .await;

        let addr = |n: u8| Address::repeat_byte(n).to_checksum(None);
        let targets = Targets {
            minter: Some(addr(1)),
            security_registry: Some(addr(2)),
            loan_registry: Some(addr(3)),
            deal_token_factory: Some(addr(4)),
            record_nft: Some(addr(5)),
        };
        let provider =
            ProviderBuilder::new().on_client(evm_rpc_client(server.url().parse().unwrap()));
        let source = EvmCanCall::new(provider, Address::repeat_byte(9), targets.clone());
        let json = format!(
            r#"{{"{role}":{{"app_roles":[],"vaults":{{"42161":{{"vault_id":"a","vault_address":"{vault}"}}}}}}}}"#
        );
        let roles = parse_roles(Some(&json)).unwrap().unwrap();
        check_roles(&roles, 42161, EVM_CHECKS, &targets, &source).await
    }

    #[tokio::test]
    async fn every_evm_role_vault_function_is_in_the_vendored_abi() {
        for role in [
            "trustee",
            "cash_reporter",
            "risk_council",
            "security_agent",
            "inspection_operator",
        ] {
            let (w, _) = run_evm(role, VAULT, VAULT).await;
            assert!(w.iter().all(|m| !m.contains("could not read")), "{w:?}");
        }
    }

    const VAULT: &str = "0x00000000000000000000000000000000000000aa";
    const OTHER: &str = "0x00000000000000000000000000000000000000bb";

    #[tokio::test]
    async fn evm_check_warns_on_a_missing_grant() {
        let (w, i) = run_evm("risk_council", VAULT, OTHER).await;
        assert!(i.is_empty(), "{i:?}");
        for f in ["drawLoan", "setTerms", "setInspectors", "reverseRepay"] {
            assert!(
                w.iter()
                    .any(|m| m.contains(&format!("on {f}: holds no grant"))),
                "{f} not warned: {w:?}"
            );
        }
        let (w, i) = run_evm("risk_council", VAULT, VAULT).await;
        assert!(w.is_empty(), "{w:?}");
        assert!(i.len() == 1 && i[0].contains("holds 3: immediate"), "{i:?}");
    }

    #[tokio::test]
    async fn evm_check_warns_on_a_function_guarded_by_another_role() {
        let (w, _) = run_evm("security_agent", VAULT, VAULT).await;
        assert!(
            w.len() == 1 && w[0].contains("on register: guarded by role 0, expected 3"),
            "{w:?}"
        );
    }

    #[tokio::test]
    async fn warns_naming_function_guarded_by_another_role() {
        let (w, _) = run("immediate", "security_agent").await;
        assert!(
            w.len() == 1
                && w[0].contains("register")
                && w[0].contains("ADMIN")
                && w[0].contains("SECURITY_AGENT"),
            "{w:?}"
        );
    }
}
