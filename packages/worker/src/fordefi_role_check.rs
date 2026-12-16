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
}

/// role → (target, the functions the trustee dashboard calls for it). The contract's role name
/// is the upper-case key (`risk_council` → `RISK_COUNCIL`). Delays are read from the contract.
const CHECKS: [(&str, &str, &[&str]); 5] = [
    // Not draw_loan: on Stellar it belongs to RISK_COUNCIL (contracts #47, trustee-flows.md#2713).
    ("trustee", "minter", &["disburse", "settle_wire_out"]),
    (
        "cash_reporter",
        "minter",
        &["record_income", "record_wire_in", "repay"],
    ),
    ("risk_council", "security_registry", &["set_inspectors"]),
    ("security_agent", "security_registry", &["register"]),
    (
        "inspection_operator",
        "security_registry",
        &["record_inspection"],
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
    for (role, target_key, functions) in CHECKS {
        let Some(vault) = roles.get(role).and_then(|r| r.vaults.get(&chain_id)) else {
            continue;
        };
        let target = match target_key {
            "minter" => &targets.minter,
            _ => &targets.security_registry,
        };
        let Some(target) = target else { continue };
        let address = &vault.vault_address;
        let want = role.to_uppercase();
        let (mut delays, mut ok) = (Vec::new(), true);
        for function in functions {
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
        if ok {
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
            Ok(match function {
                "set_inspectors" => "RISK_COUNCIL",
                "register" => "ADMIN",
                "disburse" | "settle_wire_out" => "TRUSTEE",
                _ => "CASH_REPORTER",
            }
            .to_owned())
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

    async fn run(vault: &str, role: &str) -> (Vec<String>, Vec<String>) {
        let json = format!(
            r#"{{"{role}":{{"app_roles":[],"vaults":{{"1":{{"vault_id":"a","vault_address":"{vault}"}}}}}}}}"#
        );
        let roles = parse_roles(Some(&json)).unwrap().unwrap();
        let t = Targets {
            minter: Some("m".into()),
            security_registry: Some("sr".into()),
        };
        check_roles(&roles, 1, &t, &Stub).await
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
        assert!(w.len() == 1 && w[0].contains("holds no grant"), "{w:?}");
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
