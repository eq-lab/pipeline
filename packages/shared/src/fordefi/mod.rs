// Fordefi MPC adapter for `CustodyTransfer`: ERC-20 (EVM) transfers and Stellar raw USDC payment XDR, polled by id.
// spec: docs/references/backend.md#custody-transfers-fordefi
pub mod memberships;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{RequestBuilder, StatusCode};
use ring::rand::SystemRandom;
use ring::signature::{EcdsaKeyPair, ECDSA_P256_SHA256_ASN1_SIGNING};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use stellar_xdr::curr::{
    AccountId, AlphaNum12, AlphaNum4, Asset, AssetCode12, AssetCode4, Limits, Memo, MuxedAccount,
    Operation, OperationBody, PaymentOp, Preconditions, PublicKey as XdrPublicKey, SequenceNumber,
    TimeBounds, TimePoint, Transaction as StellarTx, TransactionEnvelope, TransactionExt,
    TransactionV1Envelope, Uint256, VecM, WriteXdr,
};
use uuid::Uuid;

use crate::chains::{validate_evm_address, validate_stellar_account, ChainKind};
use crate::custody::{
    idempotence_id, CustodyError, CustodyRawTransaction, CustodyTransfer, RawStellarTx,
    RawTxStatus, StellarSequence, Transfer, TransferStatus,
};

const TRANSACTIONS: &str = "/api/v1/transactions";
const USERS: &str = "/api/v1/users";
const VAULT_GROUPS: &str = "/api/v1/vault-groups";
const VAULTS: &str = "/api/v1/vaults";
const PAGE_SIZE: usize = 100;
/// Stellar inclusion fee bid: 0.001 XLM (mainnet rejected the 100-stroop base fee, #2464).
pub const STELLAR_FEE_STROOPS: u32 = 10_000;
/// Stellar transaction validity window, as in Fordefi's raw-transaction example.
pub const STELLAR_TIMEOUT: Duration = Duration::from_secs(180);
/// Upper bound on a server-sent `Retry-After`.
const MAX_RETRY_AFTER: Duration = Duration::from_secs(60);

const PENDING: &[&str] = &[
    "waiting_for_approval",
    "waiting_for_signing_trigger",
    "approved",
    "finalized_for_signing",
    "pending_signature",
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
    "failed",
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
    pub vault_address: String,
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
    pub fn from_env(chains: &[(i64, ChainKind)]) -> Result<Self> {
        Self::parse(chains, |k| std::env::var(k).ok())
    }

    pub fn parse(
        chains: &[(i64, ChainKind)],
        env: impl Fn(&str) -> Option<String>,
    ) -> Result<Self> {
        let opt = |key: &str| {
            env(key)
                .map(|v| v.trim().to_owned())
                .filter(|v| !v.is_empty())
        };
        let get = |key: &str| {
            opt(key).with_context(|| {
                format!(
                    "{key} is required: deposit routing through Fordefi is required on every chain"
                )
            })
        };
        let token = get("FORDEFI_API_USER_TOKEN")?;
        let key = get("FORDEFI_API_SIGNING_KEY")?;
        let mut vaults = HashMap::new();
        for &(id, kind) in chains {
            let (vault_key, address_key, network_key) = (
                format!("CHAIN_{id}_FORDEFI_VAULT_ID"),
                format!("CHAIN_{id}_FORDEFI_VAULT_ADDRESS"),
                format!("CHAIN_{id}_FORDEFI_CHAIN"),
            );
            let (vault_id, vault_address, network) =
                (get(&vault_key)?, get(&address_key)?, get(&network_key)?);
            Uuid::parse_str(&vault_id)
                .with_context(|| format!("{vault_key} must be a Fordefi vault UUID"))?;
            let (prefix, vault_address) = match kind {
                ChainKind::Evm => ("evm_", validate_evm_address(&address_key, &vault_address)?),
                ChainKind::Stellar => (
                    "stellar_",
                    validate_stellar_account(&address_key, &vault_address)?,
                ),
            };
            if !network.starts_with(prefix) {
                bail!(
                    "{network_key}={network}: a {} chain needs a Fordefi chain id starting with {prefix}",
                    kind.label()
                );
            }
            vaults.insert(
                id,
                FordefiChain {
                    kind,
                    network,
                    vault_id,
                    vault_address,
                },
            );
        }
        Ok(Self {
            base_url: opt("FORDEFI_BASE_URL")
                .unwrap_or_else(|| "https://api.fordefi.com".into())
                .trim_end_matches('/')
                .to_owned(),
            api_user_token: token,
            signing_key: Arc::new(signing_key(&key)?),
            chains: vaults,
            timeout: crate::http_client::REQUEST_TIMEOUT,
            retries: 3,
            backoff: Duration::from_secs(2),
        })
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
    stellar: Option<Arc<dyn StellarSequence>>,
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

fn stellar_key(strkey: &str) -> [u8; 32] {
    stellar_strkey::ed25519::PublicKey::from_string(strkey)
        .expect("validated Stellar account")
        .0
}

/// Unsigned classic payment envelope: `amount` of `CODE:ISSUER` from `source` to `to`,
/// at sequence `seq`, valid until `max_time` (Unix seconds). Fordefi signs and broadcasts it.
pub fn stellar_payment_xdr(
    source: &str,
    to: &str,
    code: &str,
    issuer: &str,
    amount: i64,
    seq: i64,
    max_time: u64,
) -> Result<String> {
    let issuer = AccountId(XdrPublicKey::PublicKeyTypeEd25519(Uint256(stellar_key(
        issuer,
    ))));
    let mut code_bytes = code.as_bytes().to_vec();
    let asset = if code_bytes.len() <= 4 {
        code_bytes.resize(4, 0);
        Asset::CreditAlphanum4(AlphaNum4 {
            asset_code: AssetCode4(code_bytes.try_into().expect("4 bytes")),
            issuer,
        })
    } else {
        code_bytes.resize(12, 0);
        Asset::CreditAlphanum12(AlphaNum12 {
            asset_code: AssetCode12(code_bytes.try_into().expect("12 bytes")),
            issuer,
        })
    };
    let op = Operation {
        source_account: None,
        body: OperationBody::Payment(PaymentOp {
            destination: MuxedAccount::Ed25519(Uint256(stellar_key(to))),
            asset,
            amount,
        }),
    };
    let tx = StellarTx {
        source_account: MuxedAccount::Ed25519(Uint256(stellar_key(source))),
        fee: STELLAR_FEE_STROOPS,
        seq_num: SequenceNumber(seq),
        cond: Preconditions::Time(TimeBounds {
            min_time: TimePoint(0),
            max_time: TimePoint(max_time),
        }),
        memo: Memo::None,
        operations: vec![op].try_into().expect("one op fits in VecM"),
        ext: TransactionExt::V0,
    };
    let env = TransactionEnvelope::Tx(TransactionV1Envelope {
        tx,
        signatures: VecM::default(),
    });
    Ok(STANDARD.encode(
        env.to_xdr(Limits::none())
            .context("encode Stellar payment envelope")?,
    ))
}

impl FordefiClient {
    /// `stellar` supplies the vault's account sequence for Stellar sends; it is required when a
    /// Stellar chain is configured.
    pub fn new(settings: FordefiSettings, stellar: Option<Arc<dyn StellarSequence>>) -> Self {
        Self {
            http: crate::http_client::http_client_with(settings.timeout),
            settings,
            stellar,
        }
    }

    pub fn settings(&self) -> &FordefiSettings {
        &self.settings
    }

    async fn body(&self, t: &Transfer) -> Result<Value, CustodyError> {
        let chain = self
            .settings
            .chains
            .get(&t.chain_id)
            .ok_or_else(|| rejected(format!("chain {} has no Fordefi vault", t.chain_id)))?;
        if t.from_vault != chain.vault_id {
            return Err(rejected(format!(
                "from_vault {} is not the configured Fordefi vault of chain {}",
                t.from_vault, t.chain_id
            )));
        }
        if t.idempotency_key.trim().is_empty() {
            return Err(rejected("idempotency_key is empty"));
        }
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
                        "value": { "type": "value", "value": t.amount },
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
                let amount: i64 = t.amount.parse().map_err(|_| {
                    rejected(format!("amount {} exceeds a Stellar int64", t.amount))
                })?;
                let rpc = self.stellar.as_ref().ok_or_else(|| {
                    rejected("Fordefi client has no Stellar RPC for the vault sequence")
                })?;
                let seq = rpc
                    .account_sequence(&stellar_key(&chain.vault_address))
                    .await
                    .map_err(CustodyError::Unavailable)?
                    .ok_or_else(|| {
                        rejected(format!(
                            "Stellar vault account {} does not exist",
                            chain.vault_address
                        ))
                    })?;
                let max_time = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_err(|e| CustodyError::Unavailable(e.into()))?
                    .as_secs()
                    + STELLAR_TIMEOUT.as_secs();
                let xdr = stellar_payment_xdr(
                    &chain.vault_address,
                    &to,
                    code,
                    &issuer,
                    amount,
                    seq + 1,
                    max_time,
                )
                .map_err(CustodyError::Unavailable)?;
                (
                    "stellar_transaction",
                    json!({
                        "type": "stellar_raw_transaction",
                        "chain": network,
                        "push_mode": "auto",
                        "xdr_data": xdr,
                    }),
                )
            }
        };
        Ok(json!({
            "vault_id": t.from_vault,
            "signer_type": "api_signer",
            "type": tx_type,
            "details": details,
            "note": t.idempotency_key,
        }))
    }

    fn signed_post(&self, body: &str, idempotence: Uuid) -> Result<RequestBuilder> {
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
            .header("x-idempotence-id", idempotence.to_string())
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body.to_owned()))
    }

    /// Runs `request` with retries. With `create = Some(id)`, any result after which the
    /// transaction may exist (timeout, dropped connection, 5xx, 409, unreadable 2xx) is
    /// `Ambiguous` at once and is not re-sent; only refused connections and 429 are retried.
    async fn call<T: DeserializeOwned>(
        &self,
        what: &str,
        create: Option<Uuid>,
        request: impl Fn() -> Result<RequestBuilder>,
    ) -> Result<T, CustodyError> {
        let s = &self.settings;
        let ambiguous = |error: anyhow::Error| match create {
            Some(idempotence_id) => {
                tracing::error!(provider = "Fordefi", %idempotence_id, error = %format!("{error:#}"), "custody transfer outcome unknown, not re-sent");
                Err(CustodyError::Ambiguous {
                    idempotence_id,
                    error,
                })
            }
            None => Ok(error),
        };
        let mut attempt = 0;
        loop {
            attempt += 1;
            let (err, retry_after) = match request()
                .map_err(CustodyError::Unavailable)?
                .send()
                .await
            {
                Err(e) if e.is_connect() => (
                    anyhow!(e).context(format!("Fordefi {what} connection failed")),
                    None,
                ),
                Err(e) => (
                    ambiguous(anyhow!(e).context(format!("Fordefi {what} request failed")))?,
                    None,
                ),
                Ok(resp) => {
                    let status = resp.status();
                    let retry_after = resp
                        .headers()
                        .get(reqwest::header::RETRY_AFTER)
                        .and_then(|v| v.to_str().ok()?.parse().ok())
                        .map(|s| Duration::from_secs(s).min(MAX_RETRY_AFTER));
                    match resp.text().await {
                        Err(e) => (
                            ambiguous(
                                anyhow!(e)
                                    .context(format!("failed to read Fordefi {what} response")),
                            )?,
                            None,
                        ),
                        Ok(body) if status.is_success() => {
                            let parsed = serde_json::from_str(&body).with_context(|| {
                                format!("failed to parse Fordefi {what} response: {body}")
                            });
                            return match parsed {
                                Ok(tx) => Ok(tx),
                                Err(e) => Err(match create {
                                    Some(_) => ambiguous(e).unwrap_err(),
                                    None => CustodyError::Unavailable(e),
                                }),
                            };
                        }
                        Ok(body) if status == StatusCode::CONFLICT => {
                            let e = anyhow!("Fordefi {what} returned {status} (the transfer may exist; check Fordefi): {body}");
                            return Err(match create {
                                Some(_) => ambiguous(e).unwrap_err(),
                                None => CustodyError::Unavailable(e),
                            });
                        }
                        Ok(body) if status == StatusCode::TOO_MANY_REQUESTS => (
                            anyhow!("Fordefi {what} returned {status}: {body}"),
                            retry_after,
                        ),
                        Ok(body) if status.is_client_error() => {
                            return Err(rejected(format!(
                                "Fordefi {what} returned {status}: {body}"
                            )));
                        }
                        Ok(body) => (
                            ambiguous(anyhow!("Fordefi {what} returned {status}: {body}"))?,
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

    async fn create(&self, body: &Value, id: Uuid) -> Result<String, CustodyError> {
        let body = body.to_string();
        let tx: Transaction = self
            .call("create transaction", Some(id), || {
                self.signed_post(&body, id)
            })
            .await?;
        Ok(tx.id)
    }

    async fn get(&self, transfer_id: &str) -> Result<Transaction, CustodyError> {
        let id = Uuid::parse_str(transfer_id)
            .map_err(|_| rejected(format!("{transfer_id} is not a Fordefi transaction id")))?;
        let url = format!("{}{TRANSACTIONS}/{id}", self.settings.base_url);
        self.call("get transaction", None, || {
            Ok(self
                .http
                .get(&url)
                .bearer_auth(&self.settings.api_user_token))
        })
        .await
    }
}

#[async_trait]
impl CustodyTransfer for FordefiClient {
    async fn send_transfer(&self, transfer: &Transfer) -> Result<String, CustodyError> {
        let body = self.body(transfer).await?;
        self.create(&body, idempotence_id(&transfer.idempotency_key))
            .await
    }

    async fn get_transfer(&self, transfer_id: &str) -> Result<TransferStatus, CustodyError> {
        status(self.get(transfer_id).await?).map_err(CustodyError::Unavailable)
    }
}

fn raw_status(tx: Transaction) -> Result<RawTxStatus> {
    Ok(match tx.state.as_str() {
        "waiting_for_approval"
        | "approved"
        | "waiting_for_signing_trigger"
        | "finalized_for_signing"
        | "pending_signature" => RawTxStatus::WaitingApproval,
        "signed" => RawTxStatus::Signed,
        "aborted" => RawTxStatus::Rejected {
            reason: tx.error.unwrap_or(tx.state),
        },
        _ => match status(tx)? {
            TransferStatus::Pending => RawTxStatus::Submitted,
            TransferStatus::Completed { tx_hash } => RawTxStatus::Done { tx_hash },
            TransferStatus::Failed { reason } => RawTxStatus::Failed { reason },
        },
    })
}

#[async_trait]
impl CustodyRawTransaction for FordefiClient {
    async fn send_stellar_raw(&self, tx: &RawStellarTx) -> Result<String, CustodyError> {
        Uuid::parse_str(&tx.vault_id)
            .map_err(|_| rejected(format!("{} is not a Fordefi vault id", tx.vault_id)))?;
        if !tx.network.starts_with("stellar_") {
            return Err(rejected(format!(
                "{} is not a Fordefi Stellar chain",
                tx.network
            )));
        }
        let body = json!({
            "vault_id": tx.vault_id,
            "signer_type": "api_signer",
            "type": "stellar_transaction",
            "details": {
                "type": "stellar_raw_transaction",
                "chain": tx.network,
                "push_mode": "auto",
                "xdr_data": tx.xdr,
            },
            "note": tx.note,
        });
        self.create(&body, tx.idempotence_id).await
    }

    async fn get_raw(&self, id: &str) -> Result<RawTxStatus, CustodyError> {
        raw_status(self.get(id).await?).map_err(CustodyError::Unavailable)
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct FordefiUser {
    pub id: String,
    pub user_type: String,
    pub state: String,
    pub email: Option<String>,
    /// Membership lives on the user side: Fordefi's group items carry no member list.
    /// The live API omits the key for a user in no group.
    #[serde(default)]
    pub user_groups: Vec<FordefiUserGroup>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct FordefiUserGroup {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct FordefiRef {
    pub id: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct FordefiVaultGroup {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub permissions: VaultGroupPermissions,
}

#[derive(Debug, Clone, Deserialize)]
pub struct VaultGroupPermissions {
    pub access_permissions: AccessPermissions,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AccessPermissions {
    pub access_type: String,
    #[serde(default)]
    pub user_groups: Vec<FordefiRef>,
    #[serde(default)]
    pub users: Vec<FordefiRef>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct FordefiVault {
    pub id: String,
    #[serde(default)]
    pub vault_groups: Vec<FordefiRef>,
}

#[derive(Deserialize)]
struct Page {
    total: usize,
}

impl FordefiClient {
    pub async fn list_users(&self) -> Result<Vec<FordefiUser>> {
        self.list(USERS, "users").await
    }

    pub async fn list_vault_groups(&self) -> Result<Vec<FordefiVaultGroup>> {
        self.list(VAULT_GROUPS, "vault_groups").await
    }

    pub async fn list_vaults(&self) -> Result<Vec<FordefiVault>> {
        self.list(VAULTS, "vaults").await
    }

    async fn list<T: DeserializeOwned>(&self, path: &str, key: &str) -> Result<Vec<T>> {
        let mut all = Vec::new();
        let mut page = 1;
        loop {
            let url = format!(
                "{}{path}?page={page}&size={PAGE_SIZE}",
                self.settings.base_url
            );
            let body: Value = self
                .call(path, None, || {
                    Ok(self
                        .http
                        .get(&url)
                        .bearer_auth(&self.settings.api_user_token))
                })
                .await?;
            let shape = || format!("unexpected Fordefi {path} page {page} shape");
            let got: Page = serde_json::from_value(body.clone()).with_context(shape)?;
            let items: Vec<T> =
                serde_json::from_value(body.get(key).cloned().unwrap_or(Value::Null))
                    .with_context(shape)?;
            let empty = items.is_empty();
            all.extend(items);
            if all.len() >= got.total {
                return Ok(all);
            }
            if empty {
                bail!(
                    "Fordefi {path} ended at {} of {} items",
                    all.len(),
                    got.total
                );
            }
            page += 1;
        }
    }
}
