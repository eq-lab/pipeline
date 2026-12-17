use std::sync::Arc;

use anyhow::Result;
use shared::kyc_repo::KycRepo;

use crate::relayer::config::RelayerSettings;
use crate::relayer::deposit_routing::DepositRouter;
use crate::relayer::evm::job::run_evm_relayer_inner;
use crate::relayer::stellar::job::run_stellar_relayer_inner;

pub async fn run_relayer_job(
    settings: RelayerSettings,
    kyc_repo: Arc<KycRepo>,
    router: DepositRouter,
) -> Result<()> {
    match settings {
        RelayerSettings::Evm(s) => run_evm_relayer_inner(*s, kyc_repo, router).await,
        RelayerSettings::Stellar(s) => {
            Box::pin(run_stellar_relayer_inner(*s, kyc_repo, router)).await
        }
    }
}
