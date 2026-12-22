// `#[async_trait]` expands each method to a `Pin<Box<dyn Future>>` that already
// carries `#[must_use]`, which clippy 1.99 reads as a doubled one — a warning
// about macro output we do not write. See TD-115.
#![allow(clippy::double_must_use)]

pub mod asset_price_collector;
pub mod contract_reference_check;
pub mod evm_http;
pub mod fordefi_role_check;
pub mod fordefi_role_sync;
pub mod indexer;
pub mod kyc;
pub mod price_poller;
pub mod relayer;
pub mod stellar;
pub mod trustee_evm_tx_status;
pub mod trustee_tx_status;
