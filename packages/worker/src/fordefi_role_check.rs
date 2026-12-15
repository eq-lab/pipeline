// Checks that each FORDEFI_ROLES role vault holds its role on the AccessManager (`can_call`).
// Warns only: the chain stays the authority and login is never blocked.
// spec: docs/product-specs/api-authorization-fordefi-roles.md#on-chain-role-check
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
}

/// Contracts a role function lives on (the chain's indexer addresses).
#[derive(Debug, Clone, Default)]
pub struct Targets {
    pub minter: Option<String>,
    pub security_registry: Option<String>,
}

/// role → (target, representative function, expected delay in seconds; 0 = immediate).
/// shortcut: one function per role and a fixed delay (Risk Council 24 h, others immediate);
/// upgrade to per-function delays when a role's functions differ.
const CHECKS: [(&str, &str, &str, u64); 5] = [
    // Not draw_loan: on Stellar it belongs to RISK_COUNCIL (contracts #47, trustee-flows.md#2713).
    ("trustee", "minter", "disburse", 0),
    ("cash_reporter", "minter", "record_income", 0),
    (
        "risk_council",
        "security_registry",
        "set_inspectors",
        86_400,
    ),
    ("security_agent", "security_registry", "register", 0),
    (
        "inspection_operator",
        "security_registry",
        "record_inspection",
        0,
    ),
];

/// One warning text per role vault with no grant, a different delay, or an unreadable answer.
pub async fn mismatches(
    roles: &RoleMap,
    chain_id: i64,
    targets: &Targets,
    source: &impl CanCallSource,
) -> Vec<String> {
    let mut out = Vec::new();
    for (role, target_key, function, want) in CHECKS {
        let Some(vault) = roles.get(role).and_then(|r| r.vaults.get(&chain_id)) else {
            continue;
        };
        let target = match target_key {
            "minter" => &targets.minter,
            _ => &targets.security_registry,
        };
        let Some(target) = target else { continue };
        let address = &vault.vault_address;
        let problem = match source.can_call(address, target, function).await {
            Err(e) => format!("could not read can_call: {e:#}"),
            Ok(c) if !c.immediate && c.delay == 0 => "holds no grant".to_owned(),
            Ok(c) => {
                let got = if c.immediate { 0 } else { c.delay };
                if got == want {
                    continue;
                }
                format!("has execution delay {got}s, expected {want}s")
            }
        };
        out.push(format!(
            "{role} vault {address} (chain {chain_id}) on {function}: {problem}"
        ));
    }
    out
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
}

pub struct StellarChain {
    chain_id: i64,
    targets: Targets,
    source: StellarCanCall,
}

impl StellarChain {
    pub async fn check(&self, roles: &RoleMap) {
        for m in mismatches(roles, self.chain_id, &self.targets, &self.source).await {
            tracing::warn!("{m}");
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

    struct Stub;

    #[async_trait]
    impl CanCallSource for Stub {
        async fn can_call(&self, caller: &str, _: &str, _: &str) -> anyhow::Result<CanCall> {
            Ok(match caller {
                "granted" => CanCall {
                    immediate: true,
                    delay: 0,
                },
                "slow" => CanCall {
                    immediate: false,
                    delay: 60,
                },
                _ => CanCall {
                    immediate: false,
                    delay: 0,
                },
            })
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

    #[tokio::test]
    async fn warns_for_missing_grant_and_wrong_delay_only() {
        let roles = parse_roles(Some(
            r#"{"cash_reporter":{"app_roles":[],"vaults":{"1":{"vault_id":"a","vault_address":"granted"}}},
                "security_agent":{"app_roles":[],"vaults":{"1":{"vault_id":"b","vault_address":"nobody"}}},
                "trustee":{"app_roles":[],"vaults":{"1":{"vault_id":"c","vault_address":"slow"}}}}"#,
        ))
        .unwrap()
        .unwrap();
        let t = Targets {
            minter: Some("m".into()),
            security_registry: Some("sr".into()),
        };
        let got = mismatches(&roles, 1, &t, &Stub).await;
        assert_eq!(got.len(), 2, "{got:?}");
        assert!(got
            .iter()
            .any(|m| m.contains("security_agent") && m.contains("holds no grant")));
        assert!(got
            .iter()
            .any(|m| m.contains("trustee") && m.contains("disburse") && m.contains("delay 60s")));
    }
}
