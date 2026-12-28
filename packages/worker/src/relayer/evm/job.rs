//! EVM twin of `relayer::stellar::job`. See `docs/exec-plans/active/evm-relayer-v5.md`.

use std::sync::Arc;
use std::time::Duration;

use crate::evm_http::evm_rpc_client;
use alloy::network::EthereumWallet;
use alloy::providers::fillers::{ChainIdFiller, GasFiller, NonceFiller, SimpleNonceManager};
use alloy::providers::ProviderBuilder;
use alloy::signers::local::PrivateKeySigner;
use anyhow::{Context, Result};
use shared::kyc_repo::KycRepo;
use shared::lp_bank_deposit_repo::LpBankDepositRepo;

use crate::relayer::config::EvmRelayerSettings;
use crate::relayer::deposit_routing::DepositRouter;
use crate::relayer::evm::whitelist::{phase_sync_whitelist_evm, EvmWhitelister};
use crate::relayer::kyt_check::phase_check_kyt;
use crate::relayer::sumsub_check::phase_check_sumsub;
use crate::relayer::wire_in_match::phase_match_wire_ins;

pub(crate) async fn run_evm_relayer_inner(
    settings: EvmRelayerSettings,
    kyc_repo: Arc<KycRepo>,
    router: DepositRouter,
) -> Result<()> {
    let signer: PrivateKeySigner = settings
        .signer_key
        .parse()
        .context("failed to parse signer key")?;
    let signer_address = signer.address();

    let rpc_url = settings
        .eth_rpc_url
        .parse()
        .context("failed to parse ETH RPC URL")?;

    let provider = ProviderBuilder::new()
        .filler(GasFiller)
        .filler(NonceFiller::<SimpleNonceManager>::default())
        .filler(ChainIdFiller::new(Some(settings.chain_id as u64)))
        .wallet(EthereumWallet::from(signer))
        .on_client(evm_rpc_client(rpc_url));

    let whitelister = EvmWhitelister::new(
        settings.chain_id,
        settings.registry_address,
        &provider,
        signer_address,
    );

    let screening = settings
        .screening
        .providers(settings.chain_id, shared::chains::ChainKind::Evm)?;

    let wire_in_matching = if let Some(minter_id) = settings.minter_id() {
        tracing::info!(
            chain_id = settings.chain_id,
            minter = %minter_id,
            "evm wire-in matching phase enabled"
        );
        Some((LpBankDepositRepo::new(kyc_repo.pool.clone()), minter_id))
    } else {
        tracing::info!(
            chain_id = settings.chain_id,
            "evm wire-in matching phase disabled — set CHAIN_<id>_EVM_INDEXER_MINTER_ADDRESS (the INDEXER key)"
        );
        None
    };

    tracing::info!(
        chain_id = settings.chain_id,
        interval_secs = settings.interval_secs,
        signer = %whitelister.signer,
        registry = %whitelister.registry_address(),
        "evm relayer job running"
    );

    let chain_id = settings.chain_id;

    loop {
        match kyc_repo.populate_profiles_from_deposits(chain_id).await {
            Ok(n) if n > 0 => {
                tracing::info!(
                    chain_id,
                    count = n,
                    "created new profiles from DepositRequested events"
                );
            }
            Err(e) => {
                tracing::error!(error = %e, "phase 0: failed to populate profiles");
            }
            _ => {}
        }

        match kyc_repo
            .populate_profiles_from_linked_settlement_addresses_evm(chain_id)
            .await
        {
            Ok(n) if n > 0 => {
                tracing::info!(
                    chain_id,
                    count = n,
                    "created new profiles from linked EVM settlement addresses"
                );
            }
            Err(e) => {
                tracing::error!(error = %e, "phase 0b: failed to populate linked profiles");
            }
            _ => {}
        }

        phase_check_sumsub().await;

        if let Some((aml, kyt)) = screening.as_ref() {
            phase_check_kyt(
                aml.as_ref(),
                kyt.as_ref(),
                &kyc_repo,
                chain_id,
                settings.kyt_backlog_warn_secs,
                settings.kyt_rescreen_secs,
            )
            .await;
        }

        router.run().await;

        phase_sync_whitelist_evm(&whitelister, &kyc_repo, chain_id, settings.batch_size).await;

        if let Some((matcher, minter_id)) = wire_in_matching.as_ref() {
            if let Err(e) = phase_match_wire_ins(matcher, chain_id, minter_id).await {
                tracing::error!(error = %e,
                    "evm phase_match_wire_ins: cycle aborted (other phases unaffected)");
            }
        }

        tokio::time::sleep(Duration::from_secs(settings.interval_secs)).await;
    }
}
