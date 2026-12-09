// Provider-neutral custody seam: the relayer moves tokens out of an MPC vault and polls the transfer to a final state.
// spec: docs/references/backend.md#custody-transfers-fordefi
use async_trait::async_trait;
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct Transfer {
    pub chain_id: i64,
    pub from_vault: String,
    pub to_address: String,
    pub asset: String,
    pub amount: String,
    /// The caller's reconciliation key, e.g. `deposit:<chain>:<request_id>`. It goes into the
    /// provider's note; the provider idempotence id is `idempotence_id(&idempotency_key)`.
    pub idempotency_key: String,
}

/// Deterministic provider idempotence id for a caller key: a name-based UUID (RFC 9562 v8 layout)
/// over SHA-256 of `pipeline-custody:<key>`. The caller stores it with its record before the send.
pub fn idempotence_id(key: &str) -> Uuid {
    let digest = Sha256::digest(format!("pipeline-custody:{key}").as_bytes());
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    uuid::Builder::from_custom_bytes(bytes).into_uuid()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransferStatus {
    Pending,
    Completed { tx_hash: String },
    Failed { reason: String },
}

#[derive(Debug, thiserror::Error)]
pub enum CustodyError {
    #[error("the custody provider refused the request: {0}")]
    Rejected(String),
    #[error(transparent)]
    Unavailable(anyhow::Error),
    /// A create whose outcome is unknown (timeout, dropped connection, 5xx, 409, no id back).
    /// The transfer may exist. The caller marks it `unknown` and does not re-send until the
    /// provider's idempotence behaviour is verified (#2465).
    #[error("custody transfer {idempotence_id} has an unknown outcome: {error:#}")]
    Ambiguous {
        idempotence_id: Uuid,
        error: anyhow::Error,
    },
}

#[async_trait]
pub trait CustodyTransfer: Send + Sync {
    async fn send_transfer(&self, transfer: &Transfer) -> Result<String, CustodyError>;
    async fn get_transfer(&self, transfer_id: &str) -> Result<TransferStatus, CustodyError>;
}

/// An unsigned Stellar envelope the provider signs from `vault_id` (any configured vault) and pushes.
#[derive(Debug, Clone)]
pub struct RawStellarTx {
    pub vault_id: String,
    pub network: String,
    pub xdr: String,
    pub note: String,
    pub idempotence_id: Uuid,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RawTxStatus {
    WaitingApproval,
    Signed,
    Submitted,
    Done { tx_hash: String },
    Rejected { reason: String },
    Failed { reason: String },
}

#[async_trait]
pub trait CustodyRawTransaction: Send + Sync {
    async fn send_stellar_raw(&self, tx: &RawStellarTx) -> Result<String, CustodyError>;
    async fn get_raw(&self, id: &str) -> Result<RawTxStatus, CustodyError>;
}

/// Current sequence number of a Stellar account (the worker's Stellar RPC client implements it).
#[async_trait]
pub trait StellarSequence: Send + Sync {
    async fn account_sequence(&self, account: &[u8; 32]) -> anyhow::Result<Option<i64>>;
}
