// Provider-neutral custody seam: the relayer moves tokens out of an MPC vault and polls the transfer to a final state.
// spec: docs/references/backend.md#custody-transfers-fordefi
use async_trait::async_trait;
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct Transfer {
    pub chain_id: i64,
    pub from_vault: String,
    pub to_address: String,
    pub asset: String,
    pub amount: String,
    pub idempotency_key: Uuid,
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
}

#[async_trait]
pub trait CustodyTransfer: Send + Sync {
    async fn send_transfer(&self, transfer: &Transfer) -> Result<String, CustodyError>;
    async fn get_transfer(&self, transfer_id: &str) -> Result<TransferStatus, CustodyError>;
}
