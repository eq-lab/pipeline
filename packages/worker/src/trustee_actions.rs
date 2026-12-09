// Trustee actions (#2613): build the Soroban call from the role vault, create it in Fordefi, track it to a final state.
// spec: docs/product-specs/trustee-actions.md
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use shared::custody::{
    idempotence_id, CustodyError, CustodyRawTransaction, RawStellarTx, RawTxStatus,
};
use shared::fordefi::STELLAR_FEE_STROOPS;
use shared::security_actions::{self, Route};
use shared::trustee_actions::{
    update_mutable_params, Move, TrusteeAction, TrusteeActionRepo, UPDATE_MUTABLE,
};
use stellar_strkey::{ed25519::PublicKey as Ed25519Pub, Contract};
use stellar_xdr::curr::{
    Preconditions, ScString, ScVal, ScVec, TimeBounds, TimePoint, TransactionEnvelope,
};

use crate::indexer::stellar::rpc::StellarRpc;
use crate::relayer::stellar::sim_decode::{decode_auth_entries, decode_soroban_data};
use crate::stellar::tx::{
    address_account, address_contract, build_invoke_envelope, envelope_to_base64, symbol,
};

const BATCH: i64 = 50;
// shortcut: fixed thresholds and margins, not env (TD-207); make them configurable when ops ask for other values.
const STALE_CREATING_SECS: i64 = 900;
const RESOURCE_MARGIN_PCT: u64 = 120;
const FEE_MARGIN_PCT: u64 = 150;
const EXPIRY_GRACE_SECS: i64 = 300;
pub const DEFAULT_MAX_TIME_SECS: u64 = 7 * 24 * 3600;

// shortcut: matches result-code words in Fordefi's free-text error; switch to the transaction result XDR if Fordefi words them differently.
pub fn state_moved(reason: &str) -> bool {
    let r = reason.to_ascii_lowercase().replace(['_', ' '], "");
    !r.contains("error(contract")
        && [
            "txbadseq",
            "txtoolate",
            "txsorobaninvalid",
            "footprint",
            "resource",
            "entryarchived",
        ]
        .iter()
        .any(|k| r.contains(k))
}

pub struct Built {
    pub xdr: String,
    pub valid_until: DateTime<Utc>,
}

pub enum BuildError {
    Refused(String),
    Unavailable(anyhow::Error),
}

#[async_trait]
pub trait ActionBuilder: Send + Sync {
    async fn build(&self, a: &TrusteeAction) -> Result<Built, BuildError>;
}

pub struct SorobanBuilder {
    pub rpc: StellarRpc,
    pub access_manager: Contract,
    pub loan_registry: Contract,
    pub security_registry: Option<Contract>,
    pub max_time: Duration,
}

fn pct(v: u64, p: u64) -> u64 {
    v * p / 100
}

impl SorobanBuilder {
    /// The contract, function and arguments the transaction invokes for `a`, called by `vault`.
    pub fn invocation(
        &self,
        a: &TrusteeAction,
        vault: &Ed25519Pub,
    ) -> Result<(&Contract, &'static str, Vec<ScVal>), String> {
        let (target, function, route, inner) = if a.action_type == UPDATE_MUTABLE {
            let p = update_mutable_params(&a.params)?;
            let uri: ScString = (p.metadata_uri.as_bytes().to_vec().try_into())
                .map_err(|_| "metadata_uri is too long")?;
            let status = ScVal::Vec(Some(ScVec(
                vec![symbol(&p.status)].try_into().expect("one"),
            )));
            let inner = vec![ScVal::U32(p.loan_id), status, ScVal::String(uri)];
            (&self.loan_registry, UPDATE_MUTABLE, Route::Execute, inner)
        } else {
            let e = security_actions::encode(&a.action_type, &a.params)?;
            let registry = (self.security_registry.as_ref())
                .ok_or("the SecurityRegistry address is not configured on this chain")?;
            (registry, e.function, e.route, e.args)
        };
        let caller = address_account(vault);
        let packed =
            |inner: Vec<ScVal>| ScVal::Vec(Some(ScVec(inner.try_into().expect("args fit"))));
        let (contract, function, args) = match route {
            Route::Direct => (target, function, [vec![caller], inner].concat()),
            Route::Execute => {
                let args = vec![
                    address_contract(target),
                    symbol(function),
                    packed(inner),
                    caller,
                ];
                (&self.access_manager, "execute", args)
            }
            Route::Schedule => {
                let args = vec![
                    address_contract(target),
                    symbol(function),
                    packed(inner),
                    ScVal::U64(0),
                    caller,
                ];
                (&self.access_manager, "schedule", args)
            }
        };
        Ok((contract, function, args))
    }
}

#[async_trait]
impl ActionBuilder for SorobanBuilder {
    async fn build(&self, a: &TrusteeAction) -> Result<Built, BuildError> {
        let vault = Ed25519Pub::from_string(&a.vault_address).map_err(|_| {
            BuildError::Refused("the vault address is not a Stellar account".into())
        })?;
        let (target, function, args) = self.invocation(a, &vault).map_err(BuildError::Refused)?;
        let unavailable = BuildError::Unavailable;
        let seq = self
            .rpc
            .get_account_sequence(&vault.0)
            .await
            .map_err(unavailable)?
            .ok_or_else(|| {
                BuildError::Refused(format!("vault account {} does not exist", a.vault_address))
            })?
            + 1;
        let probe = build_invoke_envelope(
            &vault,
            seq,
            STELLAR_FEE_STROOPS,
            target,
            function,
            args.clone(),
            vec![],
            None,
        );
        let sim = self
            .rpc
            .simulate_transaction(&envelope_to_base64(&probe).map_err(unavailable)?)
            .await
            .map_err(unavailable)?;
        if let Some(err) = sim.error {
            return Err(BuildError::Refused(format!("simulation failed: {err}")));
        }
        let assembled = (|| {
            let mut data = decode_soroban_data(
                sim.transaction_data_xdr_base64
                    .as_deref()
                    .context("simulate response missing transactionData")?,
            )?;
            let min_fee = sim
                .min_resource_fee
                .context("simulate response missing minResourceFee")?;
            let r = &mut data.resources;
            r.instructions = u32::try_from(pct(r.instructions.into(), RESOURCE_MARGIN_PCT))?;
            r.disk_read_bytes = u32::try_from(pct(r.disk_read_bytes.into(), RESOURCE_MARGIN_PCT))?;
            r.write_bytes = u32::try_from(pct(r.write_bytes.into(), RESOURCE_MARGIN_PCT))?;
            data.resource_fee = i64::try_from(pct(u64::try_from(min_fee)?, FEE_MARGIN_PCT))?;
            let fee = u32::try_from(data.resource_fee)?
                .checked_add(STELLAR_FEE_STROOPS)
                .context("fee overflow")?;
            Ok::<_, anyhow::Error>((data, fee, decode_auth_entries(&sim.results)?))
        })();
        let (data, fee, auth) = assembled.map_err(unavailable)?;
        let valid_until = Utc::now() + self.max_time;
        let mut env =
            build_invoke_envelope(&vault, seq, fee, target, function, args, auth, Some(data));
        let TransactionEnvelope::Tx(e) = &mut env else {
            unreachable!("build_invoke_envelope returns a v1 envelope")
        };
        e.tx.cond = Preconditions::Time(TimeBounds {
            min_time: TimePoint(0),
            max_time: TimePoint(valid_until.timestamp() as u64),
        });
        Ok(Built {
            xdr: envelope_to_base64(&env).map_err(unavailable)?,
            valid_until,
        })
    }
}

pub struct TrusteeActionTracker {
    pub chain_id: i64,
    pub network: String,
    pub builder: Arc<dyn ActionBuilder>,
    pub custody: Arc<dyn CustodyRawTransaction>,
    pub repo: TrusteeActionRepo,
}

pub fn fordefi_idempotence_id(a: &TrusteeAction) -> uuid::Uuid {
    idempotence_id(&format!("trustee-action:{}", a.id))
}

fn rank(status: &str) -> u8 {
    match status {
        "waiting_approval" => 1,
        "signed" => 2,
        "submitted" => 3,
        _ => 0,
    }
}

impl TrusteeActionTracker {
    pub async fn run(&self) {
        if let Err(e) = self.step().await {
            tracing::error!(
                chain_id = self.chain_id,
                error = format!("{e:#}"),
                "trustee action cycle aborted, will retry next tick"
            );
        }
    }

    async fn step(&self) -> Result<()> {
        for id in self
            .repo
            .stale_creating(self.chain_id, STALE_CREATING_SECS)
            .await?
        {
            let reason = "outcome unknown, not re-sent: the worker stopped during the build or the Fordefi create; find the transaction by its note in Fordefi";
            self.finish(id, "creating", "failed", reason).await?;
        }
        for a in self.repo.queue_heads(self.chain_id).await? {
            if self.repo.claim(a.id).await? {
                self.create(&a).await?;
            }
        }
        let open = ["waiting_approval", "signed", "submitted"];
        for a in self.repo.list(self.chain_id, &open, BATCH).await? {
            self.poll(&a).await?;
        }
        Ok(())
    }

    async fn finish(&self, id: uuid::Uuid, from: &str, to: &str, reason: &str) -> Result<()> {
        if self
            .repo
            .transition(
                id,
                from,
                to,
                Move {
                    reason: Some(reason),
                    ..Move::default()
                },
            )
            .await?
        {
            tracing::warn!(chain_id = self.chain_id, action_id = %id, status = to, reason, "trustee action ended without success");
        }
        Ok(())
    }

    async fn create(&self, a: &TrusteeAction) -> Result<()> {
        let built = match self.builder.build(a).await {
            Ok(b) => b,
            Err(BuildError::Refused(reason)) => {
                return self.finish(a.id, "creating", "failed", &reason).await
            }
            Err(BuildError::Unavailable(e)) => {
                let reason = format!("build unavailable, will retry: {e:#}");
                let m = Move {
                    reason: Some(&reason),
                    ..Move::default()
                };
                self.repo.transition(a.id, "creating", "queued", m).await?;
                return Ok(());
            }
        };
        let email = self.repo.creator_email(a.id).await?;
        let tx = RawStellarTx {
            vault_id: a.vault_id.clone(),
            network: self.network.clone(),
            xdr: built.xdr,
            note: note(a, email.as_deref().unwrap_or("unknown")),
            idempotence_id: fordefi_idempotence_id(a),
        };
        match self.custody.send_stellar_raw(&tx).await {
            Ok(id) => {
                let m = Move {
                    fordefi_tx_id: Some(&id),
                    valid_until: Some(built.valid_until),
                    ..Move::default()
                };
                self.repo
                    .transition(a.id, "creating", "waiting_approval", m)
                    .await?;
                tracing::info!(chain_id = self.chain_id, action_id = %a.id, fordefi_tx_id = id, "trustee action sent for approval");
            }
            Err(CustodyError::Unavailable(e)) => {
                let reason = format!("Fordefi unavailable, will retry: {e:#}");
                let m = Move {
                    reason: Some(&reason),
                    ..Move::default()
                };
                self.repo.transition(a.id, "creating", "queued", m).await?;
            }
            Err(e) => {
                self.finish(a.id, "creating", "failed", &e.to_string())
                    .await?;
            }
        }
        Ok(())
    }

    async fn poll(&self, a: &TrusteeAction) -> Result<()> {
        let Some(id) = a.fordefi_tx_id.as_deref() else {
            return Ok(());
        };
        let expired = a
            .valid_until
            .is_some_and(|t| Utc::now() > t + chrono::Duration::seconds(EXPIRY_GRACE_SECS));
        let status = match self.custody.get_raw(id).await {
            Ok(s) => s,
            Err(e) => {
                tracing::warn!(chain_id = self.chain_id, action_id = %a.id, fordefi_tx_id = id, error = format!("{e:#}"), "trustee action status unavailable, will retry next tick");
                return Ok(());
            }
        };
        let next = match status {
            RawTxStatus::Done { tx_hash } => {
                let m = Move {
                    tx_hash: Some(&tx_hash),
                    ..Move::default()
                };
                self.repo.transition(a.id, &a.status, "done", m).await?;
                tracing::info!(chain_id = self.chain_id, action_id = %a.id, tx_hash, "trustee action done");
                return Ok(());
            }
            RawTxStatus::Rejected { reason } => {
                return self.finish(a.id, &a.status, "rejected", &reason).await
            }
            RawTxStatus::Failed { reason } if expired || state_moved(&reason) => {
                return self
                    .finish(a.id, &a.status, "rebuild_needed", &reason)
                    .await
            }
            RawTxStatus::Failed { reason } => {
                return self.finish(a.id, &a.status, "failed", &reason).await
            }
            RawTxStatus::WaitingApproval | RawTxStatus::Signed if expired => {
                let reason = "the validity window ended before the transaction reached the chain";
                return self.finish(a.id, &a.status, "rebuild_needed", reason).await;
            }
            RawTxStatus::WaitingApproval => "waiting_approval",
            RawTxStatus::Signed => "signed",
            RawTxStatus::Submitted => "submitted",
        };
        if rank(next) > rank(&a.status) {
            self.repo
                .transition(a.id, &a.status, next, Move::default())
                .await?;
        }
        Ok(())
    }
}

fn note(a: &TrusteeAction, email: &str) -> String {
    let what = match update_mutable_params(&a.params) {
        Ok(p) => format!("update_mutable loan {} to {}", p.loan_id, p.status),
        Err(_) => format!(
            "{} {}",
            a.action_type,
            a.params.get("mode").and_then(|m| m.as_str()).unwrap_or("")
        )
        .trim()
        .to_string(),
    };
    format!(
        "Pipeline {what}, by {email} as {} (action {})",
        a.role, a.id
    )
}

pub fn tracker_from_env(
    chain_id: i64,
    rpc_url: &str,
    access_manager: Contract,
    fordefi: &shared::fordefi::FordefiSettings,
    pool: sqlx::PgPool,
) -> Result<TrusteeActionTracker> {
    let network = fordefi
        .chains
        .get(&chain_id)
        .map(|c| c.network.clone())
        .with_context(|| format!("CHAIN_{chain_id}_FORDEFI_CHAIN is not set"))?;
    let key = format!("CHAIN_{chain_id}_STELLAR_INDEXER_LOAN_REGISTRY_ADDRESS");
    let registry = std::env::var(&key).with_context(|| format!("{key} is not set"))?;
    let loan_registry = Contract::from_string(registry.trim())
        .map_err(|e| anyhow::anyhow!("{key} is not a Stellar contract id: {e}"))?;
    let security_registry = std::env::var(format!(
        "CHAIN_{chain_id}_STELLAR_INDEXER_SECURITY_REGISTRY_ADDRESS"
    ))
    .ok()
    .and_then(|v| Contract::from_string(v.trim()).ok());
    let max_time = std::env::var("TRUSTEE_ACTION_MAX_TIME_SECS")
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .filter(|&s| s > 0)
        .unwrap_or(DEFAULT_MAX_TIME_SECS);
    Ok(TrusteeActionTracker {
        chain_id,
        network,
        builder: Arc::new(SorobanBuilder {
            rpc: StellarRpc::new(rpc_url),
            access_manager,
            loan_registry,
            security_registry,
            max_time: Duration::from_secs(max_time),
        }),
        custody: Arc::new(shared::fordefi::FordefiClient::new(fordefi.clone(), None)),
        repo: TrusteeActionRepo::new(pool),
    })
}
