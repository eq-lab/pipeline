// Fordefi MPC adapter for `CustodyTransfer`: ERC-20 (EVM) and classic-asset (Stellar) transfers, polled by id.
// spec: docs/references/backend.md#custody-transfers-fordefi
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{RequestBuilder, StatusCode};
use ring::rand::SystemRandom;
use ring::signature::{EcdsaKeyPair, ECDSA_P256_SHA256_ASN1_SIGNING};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::chains::{validate_evm_address, validate_stellar_account, ChainKind};
use crate::custody::{CustodyError, CustodyTransfer, Transfer, TransferStatus};

const TRANSACTIONS: &str = "/api/v1/transactions";

const PENDING: &[&str] = &[
    "waiting_for_approval",
    "waiting_for_signing_trigger",
    "approved",
    "finalized_for_signing",
    "signed",
    "pushed_to_blockchain",
    "mined",
    "queued",
    "accelerating",
    "accelerated",
    "canceling",
    "stuck",
];
const FAILED: &[&str] = &[
    "aborted",
    "cancelled",
    "dropped",
    "error_signing",
    "error_pushing_to_blockchain",
    "mined_reverted",
    "completed_reverted",
    "insufficient_funds",
];

#[derive(Debug, Clone)]
pub struct FordefiChain {
    pub kind: ChainKind,
    pub network: String,
    pub vault_id: String,
}

#[derive(Clone)]
pub struct FordefiSettings {
    pub base_url: String,
    pub api_user_token: String,
    pub signing_key: Arc<EcdsaKeyPair>,
    pub chains: HashMap<i64, FordefiChain>,
    pub timeout: Duration,
    pub retries: u32,
    pub backoff: Duration,
}

impl FordefiSettings {
    pub fn from_env(chains: &[(i64, ChainKind)]) -> Result<Option<Self>> {
        Self::parse(chains, |k| std::env::var(k).ok())
    }

    pub fn parse(
        chains: &[(i64, ChainKind)],
        env: impl Fn(&str) -> Option<String>,
    ) -> Result<Option<Self>> {
        let get = |key: &str| {
            env(key)
                .map(|v| v.trim().to_owned())
                .filter(|v| !v.is_empty())
        };
        let token = get("FORDEFI_API_USER_TOKEN");
        let key = get("FORDEFI_API_SIGNING_KEY");
        let mut vaults = HashMap::new();
        for &(id, kind) in chains {
            let (vault_key, network_key) = (
                format!("CHAIN_{id}_FORDEFI_VAULT_ID"),
                format!("CHAIN_{id}_FORDEFI_CHAIN"),
            );
            let chain = match (get(&vault_key), get(&network_key)) {
                (None, None) => continue,
                (Some(vault_id), Some(network)) => FordefiChain {
                    kind,
                    network,
                    vault_id,
                },
                _ => bail!("{vault_key} and {network_key} must be set together"),
            };
            Uuid::parse_str(&chain.vault_id)
                .with_context(|| format!("{vault_key} must be a Fordefi vault UUID"))?;
            let prefix = match kind {
                ChainKind::Evm => "evm_",
                ChainKind::Stellar => "stellar_",
            };
            if !chain.network.starts_with(prefix) {
                bail!(
                    "{network_key}={}: a {} chain needs a Fordefi chain id starting with {prefix}",
                    chain.network,
                    kind.label()
                );
            }
            vaults.insert(id, chain);
        }
        let (token, key) = match (token, key) {
            (None, None) if vaults.is_empty() => return Ok(None),
            (Some(t), Some(k)) if !vaults.is_empty() => (t, k),
            _ => bail!("Fordefi is partly configured: set FORDEFI_API_USER_TOKEN, FORDEFI_API_SIGNING_KEY and CHAIN_<id>_FORDEFI_VAULT_ID with CHAIN_<id>_FORDEFI_CHAIN for at least one chain, or none of them"),
        };
        Ok(Some(Self {
            base_url: get("FORDEFI_BASE_URL").unwrap_or_else(|| "https://api.fordefi.com".into()),
            api_user_token: token,
            signing_key: Arc::new(signing_key(&key)?),
            chains: vaults,
            timeout: crate::http_client::REQUEST_TIMEOUT,
            retries: 3,
            backoff: Duration::from_secs(2),
        }))
    }
}

fn signing_key(pem: &str) -> Result<EcdsaKeyPair> {
    let b64: String = pem
        .replace("\\n", "\n")
        .lines()
        .map(str::trim)
        .filter(|l| !l.starts_with("-----"))
        .collect();
    let der = STANDARD
        .decode(b64)
        .context("FORDEFI_API_SIGNING_KEY must be a PEM private key")?;
    EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &der, &SystemRandom::new()).map_err(|_| anyhow!("FORDEFI_API_SIGNING_KEY must be a PKCS#8 P-256 key (convert an `EC PRIVATE KEY` with `openssl pkcs8 -topk8 -nocrypt`)"))
}

#[derive(Clone)]
pub struct FordefiClient {
    http: reqwest::Client,
    settings: FordefiSettings,
}

#[derive(Deserialize)]
struct Transaction {
    id: String,
    state: String,
    hash: Option<String>,
    error: Option<String>,
}

fn status(tx: Transaction) -> Result<TransferStatus> {
    let s = tx.state.as_str();
    if s == "completed" {
        let tx_hash = tx.hash.with_context(|| {
            format!("Fordefi transaction {} is completed without a hash", tx.id)
        })?;
        return Ok(TransferStatus::Completed { tx_hash });
    }
    if PENDING.contains(&s) {
        return Ok(TransferStatus::Pending);
    }
    if FAILED.contains(&s) {
        let reason = tx.error.map_or(tx.state.clone(), |e| format!("{s}: {e}"));
        return Ok(TransferStatus::Failed { reason });
    }
    bail!("Fordefi transaction {} has an unknown state {s}", tx.id)
}

fn rejected(msg: impl std::fmt::Display) -> CustodyError {
    CustodyError::Rejected(msg.to_string())
}

impl FordefiClient {
    pub fn new(settings: FordefiSettings) -> Self {
        Self {
            http: crate::http_client::http_client_with(settings.timeout),
            settings,
        }
    }

    pub fn settings(&self) -> &FordefiSettings {
        &self.settings
    }

    fn body(&self, t: &Transfer) -> Result<Value, CustodyError> {
        let chain = self
            .settings
            .chains
            .get(&t.chain_id)
            .ok_or_else(|| rejected(format!("chain {} has no Fordefi vault", t.chain_id)))?;
        Uuid::parse_str(&t.from_vault)
            .map_err(|_| rejected("from_vault is not a Fordefi vault UUID"))?;
        if t.amount.is_empty()
            || !t.amount.bytes().all(|b| b.is_ascii_digit())
            || t.amount.bytes().all(|b| b == b'0')
        {
            return Err(rejected(format!(
                "amount {} is not a positive integer of base units",
                t.amount
            )));
        }
        let network = chain.network.as_str();
        let value = json!({ "type": "value", "value": t.amount });
        let (tx_type, details) = match chain.kind {
            ChainKind::Evm => {
                let to = validate_evm_address("to_address", &t.to_address).map_err(rejected)?;
                let token = validate_evm_address("asset", &t.asset).map_err(rejected)?;
                (
                    "evm_transaction",
                    json!({
                        "type": "evm_transfer",
                        "gas": { "type": "priority", "priority_level": "medium" },
                        "to": to,
                        "asset_identifier": {
                            "type": "evm",
                            "details": { "type": "erc20", "token": { "chain": network, "hex_repr": token } },
                        },
                        "value": value,
                    }),
                )
            }
            ChainKind::Stellar => {
                let to = validate_stellar_account("to_address", &t.to_address).map_err(rejected)?;
                let (code, issuer) = t
                    .asset
                    .split_once(':')
                    .filter(|(c, _)| {
                        (1..=12).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_alphanumeric())
                    })
                    .ok_or_else(|| {
                        rejected(format!("asset {} is not a Stellar CODE:ISSUER", t.asset))
                    })?;
                let issuer = validate_stellar_account("asset issuer", issuer).map_err(rejected)?;
                (
                    "stellar_transaction",
                    json!({
                        "type": "stellar_transfer",
                        "push_mode": "auto",
                        "to": { "type": "address", "address": to },
                        "asset_identifier": {
                            "type": "stellar",
                            "details": {
                                "type": "classic_asset",
                                "chain": network,
                                "code": code,
                                "issuer": { "chain": network, "base32_repr": issuer },
                            },
                        },
                        "value": value,
                    }),
                )
            }
        };
        Ok(json!({
            "vault_id": t.from_vault,
            "signer_type": "api_signer",
            "type": tx_type,
            "details": details,
        }))
    }

    fn signed_post(&self, body: &str, idempotency_key: Uuid) -> Result<RequestBuilder> {
        let ts = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
        let payload = format!("{TRANSACTIONS}|{ts}|{body}");
        let sig = self
            .settings
            .signing_key
            .sign(&SystemRandom::new(), payload.as_bytes())
            .map_err(|_| anyhow!("signing the Fordefi request failed"))?;
        Ok(self
            .http
            .post(format!("{}{TRANSACTIONS}", self.settings.base_url))
            .bearer_auth(&self.settings.api_user_token)
            .header("x-signature", STANDARD.encode(sig.as_ref()))
            .header("x-timestamp", ts.to_string())
            .header("x-idempotence-id", idempotency_key.to_string())
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body.to_owned()))
    }

    async fn call(
        &self,
        what: &str,
        request: impl Fn() -> Result<RequestBuilder>,
    ) -> Result<Transaction, CustodyError> {
        let s = &self.settings;
        let mut attempt = 0;
        loop {
            attempt += 1;
            let (err, retry_after) = match request()
                .map_err(CustodyError::Unavailable)?
                .send()
                .await
            {
                Err(e) => (
                    anyhow!(e).context(format!("Fordefi {what} request failed")),
                    None,
                ),
                Ok(resp) => {
                    let status = resp.status();
                    let retry_after = resp
                        .headers()
                        .get(reqwest::header::RETRY_AFTER)
                        .and_then(|v| v.to_str().ok()?.parse().ok())
                        .map(Duration::from_secs);
                    match resp.text().await {
                        Err(e) => (
                            anyhow!(e).context(format!("failed to read Fordefi {what} response")),
                            None,
                        ),
                        Ok(body) if status.is_success() => {
                            return serde_json::from_str(&body)
                                .with_context(|| {
                                    format!("failed to parse Fordefi {what} response: {body}")
                                })
                                .map_err(CustodyError::Unavailable);
                        }
                        Ok(body) if status == StatusCode::CONFLICT => {
                            return Err(CustodyError::Unavailable(anyhow!(
                                "Fordefi {what} returned {status} (idempotency clash, the transfer may exist; check Fordefi): {body}"
                            )));
                        }
                        Ok(body)
                            if status.is_client_error()
                                && status != StatusCode::TOO_MANY_REQUESTS =>
                        {
                            return Err(rejected(format!(
                                "Fordefi {what} returned {status}: {body}"
                            )));
                        }
                        Ok(body) => (
                            anyhow!("Fordefi {what} returned {status}: {body}"),
                            retry_after,
                        ),
                    }
                }
            };
            if attempt > s.retries {
                tracing::error!(provider = "Fordefi", what, attempts = attempt, error = %format!("{err:#}"), "custody provider error, retries exhausted");
                return Err(CustodyError::Unavailable(err));
            }
            tokio::time::sleep(retry_after.unwrap_or(s.backoff * 2u32.pow(attempt - 1))).await;
        }
    }
}

#[async_trait]
impl CustodyTransfer for FordefiClient {
    async fn send_transfer(&self, transfer: &Transfer) -> Result<String, CustodyError> {
        let body = self.body(transfer)?.to_string();
        let tx = self
            .call("create transaction", || {
                self.signed_post(&body, transfer.idempotency_key)
            })
            .await?;
        Ok(tx.id)
    }

    async fn get_transfer(&self, transfer_id: &str) -> Result<TransferStatus, CustodyError> {
        let id = Uuid::parse_str(transfer_id)
            .map_err(|_| rejected(format!("{transfer_id} is not a Fordefi transaction id")))?;
        let url = format!("{}{TRANSACTIONS}/{id}", self.settings.base_url);
        let tx = self
            .call("get transaction", || {
                Ok(self
                    .http
                    .get(&url)
                    .bearer_auth(&self.settings.api_user_token))
            })
            .await?;
        status(tx).map_err(CustodyError::Unavailable)
    }
}
