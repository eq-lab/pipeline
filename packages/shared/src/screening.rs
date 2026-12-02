// AML/KYT provider registry: CHAIN_<id>_AML_PROVIDER / CHAIN_<id>_KYT_PROVIDER pick each chain's adapters.
// spec: docs/superpowers/specs/2026-12-02-aml-kyt-providers-design.md#provider-registry
use std::collections::HashMap;
use std::sync::OnceLock;

use anyhow::{bail, Context, Result};

use crate::chains::ChainKind;
use crate::crystal::{client::CrystalClient, config::CrystalSettings};
use crate::elliptic::{client::EllipticClient, config::EllipticSettings};
use crate::intercepta::{InterceptaClient, InterceptaKyt, InterceptaSettings};
use crate::kyt::{AmlProvider, KytProvider};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Provider {
    Crystal,
    Elliptic,
    Intercepta,
}

impl Provider {
    fn parse(key: &str, value: &str) -> Result<Option<Self>> {
        match value {
            "off" => Ok(None),
            "crystal" => Ok(Some(Self::Crystal)),
            "elliptic" => Ok(Some(Self::Elliptic)),
            "intercepta" => Ok(Some(Self::Intercepta)),
            other => bail!(
                "{key}={other}: unknown provider, expected crystal, elliptic, intercepta or off"
            ),
        }
    }

    fn screens(self, kind: ChainKind) -> bool {
        match self {
            Self::Crystal => kind == ChainKind::Evm,
            Self::Elliptic => kind == ChainKind::Stellar,
            Self::Intercepta => true,
        }
    }

    fn aml(self, kind: ChainKind) -> Result<Box<dyn AmlProvider>> {
        Ok(match self {
            Self::Crystal => bail!("Crystal screens transactions only, not AML"),
            Self::Elliptic => bail!("Elliptic screens transactions (KYT) only, not addresses"),
            Self::Intercepta => Box::new(intercepta()?.for_chain(kind)),
        })
    }

    fn kyt(self, chain_id: i64, kind: ChainKind) -> Result<Box<dyn KytProvider>> {
        Ok(match self {
            Self::Crystal => Box::new(crystal(chain_id)?),
            Self::Elliptic => Box::new(elliptic()?),
            Self::Intercepta => Box::new(InterceptaKyt::new(intercepta()?, chain_id, kind)),
        })
    }
}

fn intercepta() -> Result<InterceptaClient> {
    static SHARED: OnceLock<InterceptaClient> = OnceLock::new();
    if let Some(c) = SHARED.get() {
        return Ok(c.clone());
    }
    let settings = InterceptaSettings::from_env()
        .context("a chain screens with Intercepta but its settings are invalid")?;
    Ok(SHARED
        .get_or_init(|| InterceptaClient::new(settings))
        .clone())
}

fn crystal(chain_id: i64) -> Result<CrystalClient> {
    let settings = CrystalSettings::from_env_for_chain(chain_id).with_context(|| {
        format!("chain {chain_id} screens with Crystal but its settings are missing")
    })?;
    Ok(CrystalClient::new(settings))
}

fn elliptic() -> Result<EllipticClient> {
    let settings = EllipticSettings::from_env()
        .context("a chain screens with Elliptic but its settings are missing")?;
    Ok(EllipticClient::new(settings))
}

fn legacy_elliptic_on(raw: Option<&str>) -> bool {
    raw.is_some_and(|v| matches!(v.trim().to_lowercase().as_str(), "1" | "true" | "yes"))
}

pub type ChainProviders = (Box<dyn AmlProvider>, Box<dyn KytProvider>);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChainScreening {
    pub aml: Option<Provider>,
    pub kyt: Option<Provider>,
}

impl ChainScreening {
    pub fn from_env(chain_id: i64, kind: ChainKind) -> Result<Self> {
        if std::env::var_os("ELLIPTIC_ENABLED").is_some() {
            tracing::warn!(chain_id, "ELLIPTIC_ENABLED is removed (#2368); use CHAIN_<id>_AML_PROVIDER and CHAIN_<id>_KYT_PROVIDER (a truthy value on a Stellar chain that sets neither fails startup)");
        }
        if std::env::var_os("CRYSTAL_ENABLED").is_some() {
            tracing::warn!(chain_id, "CRYSTAL_ENABLED is ignored (removed in #2322); use CHAIN_<id>_AML_PROVIDER and CHAIN_<id>_KYT_PROVIDER");
        }
        Self::parse(chain_id, kind, |k| std::env::var(k).ok())
    }

    pub fn parse(
        chain_id: i64,
        kind: ChainKind,
        env: impl Fn(&str) -> Option<String>,
    ) -> Result<Self> {
        let (aml_default, kyt_default) = match kind {
            ChainKind::Evm => (Some(Provider::Intercepta), Some(Provider::Crystal)),
            ChainKind::Stellar => (None, None),
        };
        let read = |check: &str, default| {
            let key = format!("CHAIN_{chain_id}_{check}_PROVIDER");
            match env(&key).map(|v| v.trim().to_lowercase()) {
                Some(v) if !v.is_empty() => Provider::parse(&key, &v),
                _ => Ok(default),
            }
        };
        let unset = |check: &str| {
            env(&format!("CHAIN_{chain_id}_{check}_PROVIDER")).is_none_or(|v| v.trim().is_empty())
        };
        // A truthy ELLIPTIC_ENABLED used to switch Stellar screening on (elliptic/elliptic).
        // Elliptic no longer screens AML, so fail closed instead of silently turning it off.
        if kind == ChainKind::Stellar
            && legacy_elliptic_on(env("ELLIPTIC_ENABLED").as_deref())
            && unset("AML")
            && unset("KYT")
        {
            bail!("chain {chain_id}: ELLIPTIC_ENABLED is removed (#2368) and Elliptic no longer screens AML; set CHAIN_{chain_id}_AML_PROVIDER=intercepta and CHAIN_{chain_id}_KYT_PROVIDER=elliptic (or both off) and drop ELLIPTIC_ENABLED");
        }
        let s = Self {
            aml: read("AML", aml_default)?,
            kyt: read("KYT", kyt_default)?,
        };
        if s.aml == Some(Provider::Crystal) {
            bail!("CHAIN_{chain_id}_AML_PROVIDER=crystal: Crystal screens transactions (KYT) only");
        }
        for p in [s.aml, s.kyt].into_iter().flatten() {
            if !p.screens(kind) {
                bail!(
                    "chain {chain_id} is {} but {p:?} does not screen {} chains",
                    kind.label(),
                    kind.label()
                );
            }
        }
        if s.aml == Some(Provider::Elliptic) {
            bail!(
                "CHAIN_{chain_id}_AML_PROVIDER=elliptic: Elliptic screens transactions (KYT) only"
            );
        }
        if s.aml.is_some() != s.kyt.is_some() {
            bail!("chain {chain_id}: AML and KYT must be both on or both off, because the whitelist and voucher gates are per chain, not per check");
        }
        if kind == ChainKind::Evm && !s.is_on() {
            bail!("chain {chain_id}: screening cannot be off on EVM chains, because the EVM whitelist and voucher gates have no off variant");
        }
        Ok(s)
    }

    pub fn is_on(&self) -> bool {
        self.aml.is_some()
    }

    pub fn providers(&self, chain_id: i64, kind: ChainKind) -> Result<Option<ChainProviders>> {
        match (self.aml, self.kyt) {
            (Some(a), Some(k)) => Ok(Some((a.aml(kind)?, k.kyt(chain_id, kind)?))),
            _ => Ok(None),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct ScreeningConfig(HashMap<i64, ChainScreening>);

impl ScreeningConfig {
    pub fn from_env(chains: impl IntoIterator<Item = (i64, ChainKind)>) -> Result<Self> {
        chains
            .into_iter()
            .map(|(id, kind)| Ok((id, ChainScreening::from_env(id, kind)?)))
            .collect::<Result<_>>()
            .map(Self)
    }

    pub fn gate(&self, chain_id: i64, kind: ChainKind) -> bool {
        self.0
            .get(&chain_id)
            .map_or(kind == ChainKind::Evm, ChainScreening::is_on)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(kind: ChainKind, vars: &[(&str, &str)]) -> Result<ChainScreening> {
        ChainScreening::parse(7, kind, |k| {
            vars.iter()
                .find(|(n, _)| *n == k)
                .map(|(_, v)| v.to_string())
        })
    }

    fn both(p: Option<Provider>) -> ChainScreening {
        ChainScreening { aml: p, kyt: p }
    }

    #[test]
    fn defaults_reproduce_today() {
        let (evm, stellar) = (ChainKind::Evm, ChainKind::Stellar);
        let evm_default = ChainScreening {
            aml: Some(Provider::Intercepta),
            kyt: Some(Provider::Crystal),
        };
        assert_eq!(parse(evm, &[]).unwrap(), evm_default);
        assert_eq!(parse(stellar, &[]).unwrap(), both(None));
        let removed = [("ELLIPTIC_ENABLED", "false")];
        assert_eq!(parse(stellar, &removed).unwrap(), both(None));
        assert_eq!(parse(evm, &removed).unwrap(), evm_default);
    }

    #[test]
    fn truthy_elliptic_enabled_without_keys_fails_closed_on_stellar() {
        for v in ["1", "true", " TRUE ", "Yes"] {
            let err = parse(ChainKind::Stellar, &[("ELLIPTIC_ENABLED", v)]).unwrap_err();
            assert!(err.to_string().contains("ELLIPTIC_ENABLED"), "{v}: {err}");
            let blank = [("ELLIPTIC_ENABLED", v), ("CHAIN_7_AML_PROVIDER", " ")];
            assert!(parse(ChainKind::Stellar, &blank).is_err(), "{v}");
        }
        assert!(parse(ChainKind::Evm, &[("ELLIPTIC_ENABLED", "true")]).is_ok());
        let explicit = [
            ("ELLIPTIC_ENABLED", "true"),
            ("CHAIN_7_AML_PROVIDER", "intercepta"),
            ("CHAIN_7_KYT_PROVIDER", "elliptic"),
        ];
        assert_eq!(
            parse(ChainKind::Stellar, &explicit).unwrap(),
            ChainScreening {
                aml: Some(Provider::Intercepta),
                kyt: Some(Provider::Elliptic)
            }
        );
        let off = [
            ("ELLIPTIC_ENABLED", "true"),
            ("CHAIN_7_AML_PROVIDER", "off"),
            ("CHAIN_7_KYT_PROVIDER", "off"),
        ];
        assert_eq!(parse(ChainKind::Stellar, &off).unwrap(), both(None));
    }

    #[test]
    fn explicit_off_is_trimmed_and_case_insensitive() {
        let vars = [
            ("CHAIN_7_AML_PROVIDER", "off"),
            ("CHAIN_7_KYT_PROVIDER", " Off "),
        ];
        assert_eq!(parse(ChainKind::Stellar, &vars).unwrap(), both(None));
    }

    #[test]
    fn intercepta_screens_aml_and_kyt_on_both_chain_kinds() {
        let vars = [("CHAIN_7_AML_PROVIDER", "intercepta")];
        assert_eq!(
            parse(ChainKind::Evm, &vars).unwrap(),
            ChainScreening {
                aml: Some(Provider::Intercepta),
                kyt: Some(Provider::Crystal)
            }
        );
        let vars = [("CHAIN_7_KYT_PROVIDER", "intercepta")];
        assert_eq!(
            parse(ChainKind::Evm, &vars).unwrap(),
            both(Some(Provider::Intercepta))
        );
        let vars = [
            ("CHAIN_7_AML_PROVIDER", "intercepta"),
            ("CHAIN_7_KYT_PROVIDER", "elliptic"),
        ];
        assert_eq!(
            parse(ChainKind::Stellar, &vars).unwrap(),
            ChainScreening {
                aml: Some(Provider::Intercepta),
                kyt: Some(Provider::Elliptic)
            }
        );
        let vars = [
            ("CHAIN_7_AML_PROVIDER", "intercepta"),
            ("CHAIN_7_KYT_PROVIDER", "intercepta"),
        ];
        assert_eq!(
            parse(ChainKind::Stellar, &vars).unwrap(),
            both(Some(Provider::Intercepta))
        );
    }

    #[test]
    fn fails_closed() {
        let stellar = ChainKind::Stellar;
        for (kind, vars) in [
            (stellar, vec![("CHAIN_7_AML_PROVIDER", "chainalysis")]),
            (stellar, vec![("CHAIN_7_KYT_PROVIDER", "intercepta")]),
            (
                stellar,
                vec![
                    ("CHAIN_7_AML_PROVIDER", "crystal"),
                    ("CHAIN_7_KYT_PROVIDER", "crystal"),
                ],
            ),
            (ChainKind::Evm, vec![("CHAIN_7_AML_PROVIDER", "crystal")]),
            (ChainKind::Evm, vec![("CHAIN_7_KYT_PROVIDER", "elliptic")]),
            (stellar, vec![("CHAIN_7_AML_PROVIDER", "intercepta")]),
            (stellar, vec![("CHAIN_7_AML_PROVIDER", "elliptic")]),
            (
                stellar,
                vec![
                    ("CHAIN_7_AML_PROVIDER", "elliptic"),
                    ("CHAIN_7_KYT_PROVIDER", "intercepta"),
                ],
            ),
            (
                stellar,
                vec![
                    ("CHAIN_7_AML_PROVIDER", "elliptic"),
                    ("CHAIN_7_KYT_PROVIDER", "elliptic"),
                ],
            ),
            (
                ChainKind::Evm,
                vec![
                    ("CHAIN_7_AML_PROVIDER", "off"),
                    ("CHAIN_7_KYT_PROVIDER", "off"),
                ],
            ),
        ] {
            assert!(parse(kind, &vars).is_err(), "{kind:?} {vars:?}");
        }
    }

    #[test]
    fn gate_defaults_by_kind_for_unknown_chains() {
        let c = ScreeningConfig(HashMap::from([(1, both(None))]));
        assert!(!c.gate(1, ChainKind::Evm));
        assert!(c.gate(2, ChainKind::Evm));
        assert!(!c.gate(3, ChainKind::Stellar));
    }
}
