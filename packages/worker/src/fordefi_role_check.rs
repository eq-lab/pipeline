// Checks that each FORDEFI_ROLES role vault holds its role on the AccessManager, reading the
// guarding role (`get_target_function_role`) and the delay (`can_call`) from the contract.
// Warns only: the chain stays the authority and login is never blocked.
// spec: docs/product-specs/api-authorization-fordefi-sync.md#on-chain-role-check
use async_trait::async_trait;
use shared::fordefi::roles::RoleMap;
use stellar_strkey::{ed25519::PublicKey as Ed25519Pub, Contract as ContractStrkey};
use stellar_xdr::curr::ScVal;

use crate::indexer::config::{IndexerSettings, StellarIndexerSettings};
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
    /// The name of the role that guards `function` on `target`.
    async fn target_function_role(&self, target: &str, function: &str) -> anyhow::Result<String>;
}

/// Contracts a role function lives on (the chain's indexer addresses).
#[derive(Debug, Clone, Default)]
pub struct Targets {
    pub minter: Option<String>,
    pub security_registry: Option<String>,
    pub loan_registry: Option<String>,
    pub deal_token_factory: Option<String>,
}

#[derive(Clone, Copy)]
enum Target {
    Minter,
    SecurityRegistry,
    LoanRegistry,
    DealTokenFactory,
}

impl Targets {
    fn get(&self, t: Target) -> Option<&String> {
        match t {
            Target::Minter => self.minter.as_ref(),
            Target::SecurityRegistry => self.security_registry.as_ref(),
            Target::LoanRegistry => self.loan_registry.as_ref(),
            Target::DealTokenFactory => self.deal_token_factory.as_ref(),
        }
    }
}

type RoleCalls = (&'static str, &'static [(Target, &'static [&'static str])]);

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

/// `(warnings, infos)`: a warning per function guarded by another role, without a grant or
/// unreadable; one info line per fully granted role with the delays read from the contract.
pub async fn check_roles(
    roles: &RoleMap,
    chain_id: i64,
    targets: &Targets,
    source: &impl CanCallSource,
) -> (Vec<String>, Vec<String>) {
    let (mut warns, mut infos) = (Vec::new(), Vec::new());
    for &(role, calls) in CHECKS {
        let Some(vault) = roles.get(role).and_then(|r| r.vaults.get(&chain_id)) else {
            continue;
        };
        let address = &vault.vault_address;
        let want = role.to_uppercase();
        let (mut delays, mut ok) = (Vec::new(), true);
        // A target that is not configured on this chain is skipped.
        let mut pairs: Vec<(&String, &str)> = Vec::new();
        for &(t, fns) in calls {
            if let Some(target) = targets.get(t) {
                pairs.extend(fns.iter().map(|&f| (target, f)));
            }
        }
        for (target, function) in pairs {
            let at = format!("{role} vault {address} (chain {chain_id}) on {function}");
            let problem = match source.target_function_role(target, function).await {
                Err(e) => format!("could not read get_target_function_role: {e:#}"),
                Ok(found) if found != want => {
                    format!("guarded by role {found}, expected {want}")
                }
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
                "{role} vault {address} (chain {chain_id}) holds {want}: {}",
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

pub struct StellarChain {
    chain_id: i64,
    targets: Targets,
    source: StellarCanCall,
}

impl StellarChain {
    pub async fn check(&self, roles: &RoleMap) {
        let (warns, infos) = check_roles(roles, self.chain_id, &self.targets, &self.source).await;
        for m in warns {
            tracing::warn!("{m}");
        }
        for m in infos {
            tracing::info!("{m}");
        }
    }
}

fn stellar_chain(s: StellarIndexerSettings) -> Option<StellarChain> {
    Some(StellarChain {
        chain_id: s.chain_id,
        targets: Targets {
            minter: s.minter_id,
            security_registry: s.security_registry_id,
            loan_registry: s.loan_registry_id,
            deal_token_factory: s.deal_token_factory_id,
        },
        source: StellarCanCall {
            rpc: StellarRpc::new(&s.rpc_url),
            access_manager: s.access_manager_id?,
        },
    })
}

/// The Stellar chains with an AccessManager configured; others are not checked.
/// shortcut: EVM role vaults are not checked, add a `canCall` source when an EVM chain gets role vaults.
pub fn stellar_chains_from_env() -> Vec<StellarChain> {
    match IndexerSettings::all_from_env() {
        Ok(all) => all
            .into_iter()
            .filter_map(|s| match s {
                IndexerSettings::Stellar(s) => stellar_chain(s),
                IndexerSettings::Evm(_) => None,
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
        }
    }

    async fn run_with(vault: &str, role: &str, t: &Targets) -> (Vec<String>, Vec<String>) {
        let json = format!(
            r#"{{"{role}":{{"app_roles":[],"vaults":{{"1":{{"vault_id":"a","vault_address":"{vault}"}}}}}}}}"#
        );
        let roles = parse_roles(Some(&json)).unwrap().unwrap();
        check_roles(&roles, 1, t, &Stub).await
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
