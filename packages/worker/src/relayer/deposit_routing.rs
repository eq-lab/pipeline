// Relayer step "deposit routing" (#2466): screened deposit USDC leaves the temporary vault for wallet 1 (clean) or wallet 2 (flagged).
// spec: docs/product-specs/deposit-routing.md
use std::sync::Arc;

use anyhow::{bail, Result};
use chrono::Utc;
use shared::custody::{idempotence_id, CustodyError, CustodyTransfer, Transfer, TransferStatus};
use shared::deposit_routing::{DepositRoutingRepo, Routing, RoutingSettings};
use shared::fordefi::{FordefiClient, FordefiSettings};
use sqlx::PgPool;

use crate::indexer::stellar::rpc::StellarRpc;
use crate::relayer::config::RelayerSettings;

const BATCH: i64 = 50;
// shortcut: fixed thresholds, not env (TD-206); make them configurable when ops ask for other values.
const STALE_SENDING_SECS: i64 = 900;
const STUCK_PENDING_SECS: i64 = 1800;

pub struct DepositRouter {
    pub chain_id: i64,
    pub vault_id: String,
    pub settings: RoutingSettings,
    pub custody: Arc<dyn CustodyTransfer>,
    pub repo: DepositRoutingRepo,
}

pub fn idempotency_key(r: &Routing) -> String {
    format!("deposit:{}:{}:{}", r.chain_id, r.request_id, r.log_id)
}

impl DepositRouter {
    pub async fn from_env(
        relayer: &RelayerSettings,
        fordefi: Option<&FordefiSettings>,
        pool: PgPool,
    ) -> Result<Option<Self>> {
        let (chain_id, kind) = (relayer.chain_id(), relayer.kind());
        let repo = DepositRoutingRepo::new(pool);
        let Some(settings) = RoutingSettings::from_env(chain_id, kind)? else {
            repo.set_enabled(chain_id, false).await?;
            return Ok(None);
        };
        let (screening, stellar) = match relayer {
            RelayerSettings::Evm(s) => (s.screening, None),
            RelayerSettings::Stellar(s) => (
                s.screening,
                Some(Arc::new(StellarRpc::new(&s.rpc_url))
                    as Arc<dyn shared::custody::StellarSequence>),
            ),
        };
        if !screening.is_on() {
            bail!(
                "CHAIN_{chain_id}_DEPOSIT_ROUTING_ENABLED needs AML/KYT screening on for the chain"
            );
        }
        let Some((fordefi, vault)) = fordefi.and_then(|f| Some((f, f.chains.get(&chain_id)?)))
        else {
            bail!("CHAIN_{chain_id}_DEPOSIT_ROUTING_ENABLED needs the chain's Fordefi vault (CHAIN_{chain_id}_FORDEFI_VAULT_ID)");
        };
        repo.set_enabled(chain_id, true).await?;
        tracing::info!(chain_id, vault = %vault.vault_address, clean = %settings.clean_wallet, flagged = %settings.flagged_wallet, "deposit routing enabled");
        Ok(Some(Self {
            chain_id,
            vault_id: vault.vault_id.clone(),
            settings,
            custody: Arc::new(FordefiClient::new(fordefi.clone(), stellar)),
            repo,
        }))
    }

    pub async fn run(&self) {
        if let Err(e) = self.step().await {
            tracing::error!(
                chain_id = self.chain_id,
                error = format!("{e:#}"),
                "deposit routing cycle aborted, will retry next tick"
            );
        }
    }

    async fn step(&self) -> Result<()> {
        let chain_id = self.chain_id;
        let queued = self.repo.enqueue(chain_id, &self.settings).await?;
        if queued > 0 {
            tracing::info!(
                chain_id,
                count = queued,
                "deposit routing: new deposits queued"
            );
        }
        for r in self
            .repo
            .mark_stale_sending_unknown(chain_id, STALE_SENDING_SECS)
            .await?
        {
            alert(
                &r,
                "deposit routing outcome unknown, not re-sent",
                "worker stopped during the send",
            );
        }
        for r in self.repo.list(chain_id, "new", BATCH).await? {
            self.send(&r).await?;
        }
        for r in self.repo.list(chain_id, "pending", BATCH).await? {
            self.poll(&r).await?;
        }
        Ok(())
    }

    async fn send(&self, r: &Routing) -> Result<()> {
        let key = idempotency_key(r);
        if !self
            .repo
            .start_send(r.id, &idempotence_id(&key).to_string())
            .await?
        {
            return Ok(());
        }
        let transfer = Transfer {
            chain_id: self.chain_id,
            from_vault: self.vault_id.clone(),
            to_address: r.destination_address.clone(),
            asset: self.settings.asset.clone(),
            amount: r.amount.to_plain_string(),
            idempotency_key: key,
        };
        match self.custody.send_transfer(&transfer).await {
            Ok(id) => {
                self.repo.sent(r.id, &id).await?;
                tracing::info!(chain_id = self.chain_id, request_id = %r.request_id, transfer_id = id, to = r.destination_address, "deposit routing transfer sent");
            }
            Err(CustodyError::Unavailable(e)) => {
                let e = format!("{e:#}");
                tracing::warn!(chain_id = self.chain_id, request_id = %r.request_id, error = e, "deposit routing send unavailable, will retry with backoff");
                self.repo.retry_later(r.id, &e).await?;
            }
            Err(e) => {
                let (status, msg) = match e {
                    CustodyError::Rejected(_) => ("failed", "deposit routing failed"),
                    _ => ("unknown", "deposit routing outcome unknown, not re-sent"),
                };
                let e = e.to_string();
                self.repo
                    .finish(r.id, "sending", status, None, Some(&e))
                    .await?;
                alert(r, msg, &e);
            }
        }
        Ok(())
    }

    async fn poll(&self, r: &Routing) -> Result<()> {
        let Some(id) = r.transfer_id.as_deref() else {
            return Ok(());
        };
        match self.custody.get_transfer(id).await {
            Ok(TransferStatus::Completed { tx_hash }) => {
                self.repo
                    .finish(r.id, "pending", "completed", Some(&tx_hash), None)
                    .await?;
                tracing::info!(chain_id = self.chain_id, request_id = %r.request_id, tx_hash, to = r.destination_address, "deposit routing completed");
            }
            Ok(TransferStatus::Failed { reason }) => {
                self.repo
                    .finish(r.id, "pending", "failed", None, Some(&reason))
                    .await?;
                alert(r, "deposit routing failed", &reason);
            }
            Ok(TransferStatus::Pending) => {
                if r.sent_at
                    .is_some_and(|t| (Utc::now() - t).num_seconds() > STUCK_PENDING_SECS)
                {
                    alert(r, "deposit routing transfer stuck in pending", id);
                }
            }
            Err(e) => {
                tracing::warn!(chain_id = self.chain_id, request_id = %r.request_id, transfer_id = id, error = format!("{e:#}"), "deposit routing status unavailable, will retry next tick");
            }
        }
        Ok(())
    }
}

fn alert(r: &Routing, msg: &str, error: &str) {
    tracing::error!(
        chain_id = r.chain_id,
        request_id = %r.request_id,
        log_id = r.log_id,
        to = r.destination_address,
        transfer_id = r.transfer_id.as_deref(),
        error,
        "{msg}"
    );
}
