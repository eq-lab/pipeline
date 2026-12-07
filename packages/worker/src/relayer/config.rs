use std::env;

use alloy::primitives::Address;
use anyhow::{Context, Result};
use ed25519_dalek::SigningKey;
use shared::chains::ChainKind;
use shared::screening::ChainScreening;
use stellar_strkey::Contract;

use crate::indexer::config::{
    parse_chain_type, parse_chains_env, validate_chain_kind_keys, validate_contract_id, ChainType,
};

// ─── EVM relayer settings ────────────────────────────────────────────────────

pub struct EvmRelayerSettings {
    pub chain_id: i64,
    pub interval_secs: u64,
    pub eth_rpc_url: String,
    pub signer_key: String,
    pub registry_address: Address,
    pub minter_address: Option<Address>,
    pub kyt_backlog_warn_secs: i64,
    pub kyt_rescreen_secs: i64,
    pub batch_size: usize,
    pub screening: ChainScreening,
}

const KYT_BACKLOG_WARN_SECS: &str = "JOB_RELAYER_KYT_BACKLOG_WARN_SECS";
const KYT_BACKLOG_WARN_SECS_DEFAULT: i64 = 1800;
const KYT_RESCREEN_SECS: &str = "JOB_RELAYER_KYT_RESCREEN_INTERVAL_SECS";
const KYT_RESCREEN_SECS_DEFAULT: i64 = 30 * 24 * 3600;

impl EvmRelayerSettings {
    pub fn from_chain_env(chain_id: i64) -> Result<Self> {
        let p = format!("CHAIN_{chain_id}_RELAYER_");

        Ok(Self {
            chain_id,
            interval_secs: env_parse("JOB_RELAYER_INTERVAL_SECS", 60)?,
            eth_rpc_url: env_require(&format!("{p}ETH_RPC_URL"))
                .or_else(|_| env_require(&format!("CHAIN_{chain_id}_EVM_RPC_URL")))?,
            signer_key: env_require(&format!("{p}SIGNER_KEY"))?,
            registry_address: env_require_address(&format!("{p}REGISTRY_ADDRESS"))?,
            minter_address: env_optional_address(&format!(
                "CHAIN_{chain_id}_EVM_INDEXER_MINTER_ADDRESS"
            ))?,
            kyt_backlog_warn_secs: env_parse(KYT_BACKLOG_WARN_SECS, KYT_BACKLOG_WARN_SECS_DEFAULT)?,
            kyt_rescreen_secs: env_parse(KYT_RESCREEN_SECS, KYT_RESCREEN_SECS_DEFAULT)?,
            batch_size: env_parse("JOB_RELAYER_EVM_BATCH_SIZE", 50usize)?,
            screening: required_screening(
                chain_id,
                ChainScreening::from_env(chain_id, ChainKind::Evm)?,
            )?,
        })
    }

    pub fn minter_id(&self) -> Option<String> {
        self.minter_address.map(|a| a.to_checksum(None))
    }
}

// ─── Stellar relayer settings ────────────────────────────────────────────────

/// Settings for the Stellar/Soroban relayer — Phase 0 (profile population),
/// Phase 2 (AML/KYT screening), and Phase 3 (whitelist sync via
/// `access_manager.execute(set_authorized)`) run.
pub struct StellarRelayerSettings {
    pub chain_id: i64,
    pub interval_secs: u64,
    pub rpc_url: String,
    pub network_passphrase: String,
    pub access_manager_id: Contract,
    pub plusd_sac_id: Contract,
    /// Soroban minter contract id, as the plain Strkey the matching phase binds
    /// into SQL (#1416). `None` disables the wire-in matching phase. Read from
    /// the indexer's `CHAIN_<id>_STELLAR_INDEXER_MINTER_ADDRESS` — one id for one
    /// contract, and this phase interprets rows that indexer wrote, so the two must never be
    /// configured apart.
    pub minter_id: Option<String>,
    pub signing_key: SigningKey,
    pub screening: ChainScreening,
    pub kyt_backlog_warn_secs: i64,
    pub kyt_rescreen_secs: i64,
    /// Maximum addresses processed per Phase 3 cycle.
    pub batch_size: usize,
    pub legacy_env_keys: Vec<String>,
}

pub fn legacy_stellar_relayer_keys(prefix: &str, is_set: impl Fn(&str) -> bool) -> Vec<String> {
    ["YIELD_MINTER_ID", "LOAN_REGISTRY_ID"]
        .iter()
        .map(|suffix| format!("{prefix}{suffix}"))
        .filter(|key| is_set(key))
        .collect()
}

impl StellarRelayerSettings {
    pub fn from_chain_env(chain_id: i64) -> Result<Self> {
        let p = format!("CHAIN_{chain_id}_RELAYER_STELLAR_");
        let indexer_p = format!("CHAIN_{chain_id}_STELLAR_");

        // RPC URL falls back to the indexer's RPC URL (same Soroban endpoint).
        let rpc_url = env_require(&format!("{p}RPC_URL"))
            .or_else(|_| env_require(&format!("{indexer_p}RPC_URL")))?;

        // Network passphrase falls back to the indexer's passphrase, with a default
        // for the testnet sentinel chain id (mirrors `StellarIndexerSettings`).
        let default_passphrase = if chain_id == 99_000_001 {
            "Test SDF Network ; September 2015".to_owned()
        } else {
            String::new()
        };
        let network_passphrase = env::var(format!("{p}NETWORK_PASSPHRASE"))
            .or_else(|_| env::var(format!("{indexer_p}NETWORK_PASSPHRASE")))
            .unwrap_or(default_passphrase);
        if network_passphrase.is_empty() {
            anyhow::bail!(
                "{p}NETWORK_PASSPHRASE (or {indexer_p}NETWORK_PASSPHRASE) is required for non-testnet Stellar chains"
            );
        }

        let am_key = format!("{p}ACCESS_MANAGER_ID");
        let sac_key = format!("{p}PLUSD_SAC_ID");
        let am_str = validate_contract_id(&am_key, env_require(&am_key)?)?;
        let sac_str = validate_contract_id(&sac_key, env_require(&sac_key)?)?;
        let access_manager_id = Contract::from_string(&am_str)
            .map_err(|e| anyhow::anyhow!("{am_key} failed Strkey parse: {e}"))?;
        let plusd_sac_id = Contract::from_string(&sac_str)
            .map_err(|e| anyhow::anyhow!("{sac_key} failed Strkey parse: {e}"))?;

        let signer_key = format!("{p}SIGNER_SECRET");
        let signer_strkey = env_require(&signer_key)?;
        let priv_key = stellar_strkey::ed25519::PrivateKey::from_string(&signer_strkey)
            .map_err(|e| anyhow::anyhow!("{signer_key} must be a Stellar S… Strkey: {e}"))?;
        let signing_key = SigningKey::from_bytes(&priv_key.0);

        // Deliberately the INDEXER's key, with no relayer-scoped variant: the
        // matching phase never calls the minter, it reads rows the indexer
        // wrote. A second key could disagree with the one those rows came from,
        // and Rule A's `receiver <> minter` test would then mark escrowed wires
        // minted — the exact mistake that test exists to prevent. Bound as
        // text, so it stays a validated String, not a parsed `Contract`.
        let minter_key = format!("{indexer_p}INDEXER_MINTER_ADDRESS");
        let minter_id = match env::var(&minter_key) {
            Ok(raw) if !raw.trim().is_empty() => {
                let validated = validate_contract_id(&minter_key, raw)?;
                // `validate_contract_id` checks length and alphabet, not the
                // Strkey CRC16. Parse it too — discarding the result, since the
                // phase binds the id as text — so a transposed character fails
                // startup instead of matching nothing for ever.
                Contract::from_string(&validated)
                    .map_err(|e| anyhow::anyhow!("{minter_key} failed Strkey parse: {e}"))?;
                Some(validated)
            }
            _ => None,
        };

        let interval_secs = env_parse("JOB_RELAYER_INTERVAL_SECS", 60)?;
        let screening = required_screening(
            chain_id,
            ChainScreening::from_env(chain_id, ChainKind::Stellar)?,
        )?;
        let batch_size = env_parse("JOB_RELAYER_STELLAR_BATCH_SIZE", 50usize)?;
        let legacy_env_keys = legacy_stellar_relayer_keys(&p, |k| env::var_os(k).is_some());

        Ok(Self {
            chain_id,
            interval_secs,
            rpc_url,
            network_passphrase,
            access_manager_id,
            plusd_sac_id,
            minter_id,
            signing_key,
            screening,
            kyt_backlog_warn_secs: env_parse(KYT_BACKLOG_WARN_SECS, KYT_BACKLOG_WARN_SECS_DEFAULT)?,
            kyt_rescreen_secs: env_parse(KYT_RESCREEN_SECS, KYT_RESCREEN_SECS_DEFAULT)?,
            batch_size,
            legacy_env_keys,
        })
    }
}

// ─── Unified per-chain relayer settings ──────────────────────────────────────

pub enum RelayerSettings {
    Evm(Box<EvmRelayerSettings>),
    Stellar(Box<StellarRelayerSettings>),
}

impl RelayerSettings {
    /// Dispatch per-chain relayer settings for every chain in `CHAINS`.
    /// Dispatches per `CHAIN_<id>_TYPE`; EVM is the default when unset.
    pub fn all_from_env() -> Result<Vec<Self>> {
        let chain_ids = parse_chains_env()?;
        chain_ids
            .into_iter()
            .map(|id| {
                let kind = parse_chain_type(id)?;
                validate_chain_kind_keys(id, kind)?;
                match kind {
                    ChainType::Evm => Ok(RelayerSettings::Evm(Box::new(
                        EvmRelayerSettings::from_chain_env(id)?,
                    ))),
                    ChainType::Stellar => Ok(RelayerSettings::Stellar(Box::new(
                        StellarRelayerSettings::from_chain_env(id)?,
                    ))),
                }
            })
            .collect()
    }

    pub fn chain_id(&self) -> i64 {
        match self {
            RelayerSettings::Evm(s) => s.chain_id,
            RelayerSettings::Stellar(s) => s.chain_id,
        }
    }

    pub fn kind(&self) -> ChainKind {
        match self {
            RelayerSettings::Evm(_) => ChainKind::Evm,
            RelayerSettings::Stellar(_) => ChainKind::Stellar,
        }
    }
}

pub fn required_screening(chain_id: i64, s: ChainScreening) -> Result<ChainScreening> {
    if !s.is_on() {
        anyhow::bail!("chain {chain_id}: CHAIN_{chain_id}_AML_PROVIDER and CHAIN_{chain_id}_KYT_PROVIDER cannot be off: AML/KYT screening is required because deposit routing is required on every chain");
    }
    Ok(s)
}

fn env_require(key: &str) -> Result<String> {
    env::var(key).with_context(|| format!("required env var {key} is not set"))
}

fn env_parse<T: std::str::FromStr>(key: &str, default: T) -> Result<T>
where
    T::Err: std::error::Error + Send + Sync + 'static,
{
    match env::var(key) {
        Ok(v) => v
            .parse::<T>()
            .with_context(|| format!("{key} must be a valid number")),
        Err(_) => Ok(default),
    }
}

fn env_require_address(key: &str) -> Result<Address> {
    let v = env_require(key)?;
    v.parse()
        .with_context(|| format!("{key} must be a valid EVM address"))
}

fn env_optional_address(key: &str) -> Result<Option<Address>> {
    match env::var(key) {
        Ok(raw) if !raw.trim().is_empty() => raw
            .trim()
            .parse()
            .map(Some)
            .with_context(|| format!("{key} must be a valid EVM address")),
        _ => Ok(None),
    }
}
