use pipeline_worker::asset_price_collector::assert_live_loans_use_market_providers;
use pipeline_worker::asset_price_collector::run_asset_price_collector_job;
use pipeline_worker::asset_price_collector::AssetPriceCollectorSettings;
use pipeline_worker::fordefi_role_sync;
use pipeline_worker::indexer::config::{env_bool, IndexerSettings};
use pipeline_worker::indexer::run_indexer_job;
use pipeline_worker::indexer::stellar::run_stellar_indexer_job;
use pipeline_worker::kyc::config::KycOutboxJobSettings;
use pipeline_worker::kyc::kyc_outbox::run_kyc_outbox_job;
use pipeline_worker::price_poller::{
    run_evm_price_poller_job, run_stellar_price_poller_job, PricePollerSettings,
};
use pipeline_worker::relayer::config::RelayerSettings;
use pipeline_worker::relayer::deposit_routing::DepositRouter;
use pipeline_worker::relayer::relayer_job::run_relayer_job;
use pipeline_worker::trustee_actions;
use shared::collateral_valuation_repo::CollateralValuationRepo;
use shared::kyc_repo::KycRepo;
use shared::loan_asset_price_repo::LoanAssetPriceRepo;
use shared::position_repo::PositionRepo;
use shared::security_registry_repo::SecurityRegistryRepo;
use shared::sumsub::client::SumsubClient;
use shared::sumsub::config::SumsubSettings;
use std::sync::Arc;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .with_ansi(false)
        .init();

    let postgres_url = std::env::var("POSTGRES_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))
        .map_err(|_| anyhow::anyhow!("POSTGRES_URL is not set"))?;
    let pool = sqlx::PgPool::connect(&postgres_url).await?;

    let default_chain_id = shared::migrations::default_chain_id_from_env()?;
    shared::migrations::run(&pool, default_chain_id).await?;

    if env_bool("JOB_INDEXER_ENABLED") {
        let settings_per_chain = IndexerSettings::all_from_env()?;
        for s in settings_per_chain {
            let pool = pool.clone();
            match s {
                IndexerSettings::Evm(s) => {
                    tracing::info!(
                        chain_id = s.chain_id,
                        chain_type = "evm",
                        "indexer job started"
                    );
                    tokio::spawn(async move {
                        if let Err(e) = run_indexer_job(s, pool).await {
                            tracing::error!("evm indexer exited: {e:?}");
                        }
                    });
                }
                IndexerSettings::Stellar(s) => {
                    tracing::info!(
                        chain_id = s.chain_id,
                        chain_type = "stellar",
                        "indexer job started"
                    );
                    tokio::spawn(async move {
                        if let Err(e) = run_stellar_indexer_job(s, pool).await {
                            tracing::error!("stellar indexer exited: {e:?}");
                        }
                    });
                }
            }
        }
    }

    if env_bool("JOB_KYC_ENABLED") {
        let settings = KycOutboxJobSettings::from_env();
        let sumsub_settings = SumsubSettings::from_env()?;
        let sumsub_client = Arc::new(SumsubClient::new(sumsub_settings));
        let kyc_repo = Arc::new(KycRepo::new(pool.clone()));

        tracing::info!("kyc outbox job started");
        tokio::spawn(async move {
            if let Err(e) = run_kyc_outbox_job(settings, kyc_repo, sumsub_client).await {
                tracing::error!("kyc outbox job exited with error: {e:?}");
            }
        });
    }

    if env_bool("JOB_PRICE_POLLER_ENABLED") {
        let settings_per_chain = PricePollerSettings::all_from_env()?;
        let position_repo = Arc::new(PositionRepo::new(pool.clone()));

        for s in settings_per_chain {
            let chain_id = s.chain_id();
            let repo = position_repo.clone();
            tracing::info!(chain_id, "price poller job started");
            tokio::spawn(async move {
                let result = match s {
                    PricePollerSettings::Evm(s) => run_evm_price_poller_job(s, repo).await,
                    PricePollerSettings::Stellar(s) => run_stellar_price_poller_job(s, repo).await,
                };
                if let Err(e) = result {
                    tracing::error!(chain_id, "price poller exited with error: {e:?}");
                }
            });
        }
    }

    if env_bool("JOB_RELAYER_ENABLED") {
        let settings_per_chain = RelayerSettings::all_from_env()?;
        let chains: Vec<_> = settings_per_chain
            .iter()
            .map(|s| (s.chain_id(), s.kind()))
            .collect();
        let fordefi = shared::fordefi::FordefiSettings::from_env(&chains)?;

        for s in settings_per_chain {
            let kyc_repo = Arc::new(KycRepo::new(pool.clone()));
            let router = DepositRouter::from_env(&s, &fordefi, pool.clone())?;
            if let RelayerSettings::Stellar(st) = &s {
                let chain_id = st.chain_id;
                match trustee_actions::tracker_from_env(
                    chain_id,
                    &st.rpc_url,
                    st.access_manager_id,
                    &fordefi,
                    pool.clone(),
                ) {
                    Ok(tracker) => {
                        let period = std::time::Duration::from_secs(st.interval_secs.max(1));
                        tracing::info!(chain_id, "trustee action tracker started");
                        tokio::spawn(async move {
                            let mut ticker = tokio::time::interval(period);
                            loop {
                                ticker.tick().await;
                                tracker.run().await;
                            }
                        });
                    }
                    Err(e) => tracing::warn!(chain_id, "trustee actions disabled: {e:#}"),
                }
            }
            tracing::info!(chain_id = s.chain_id(), "relayer job started");
            tokio::spawn(async move {
                if let Err(e) = run_relayer_job(s, kyc_repo, router).await {
                    tracing::error!("relayer job exited with error: {e:?}");
                }
            });
        }
    }

    if env_bool("JOB_ASSET_PRICE_COLLECTOR_ENABLED") {
        let settings = AssetPriceCollectorSettings::from_env()?;
        let anchors_repo = Arc::new(CollateralValuationRepo::new(pool.clone()));
        let price_repo = Arc::new(LoanAssetPriceRepo::new(pool.clone()));

        // Fail fast at boot if a drawn loan already resolves to a non-market price
        // provider and the dev/test escape hatch is off — see #1023.
        assert_live_loans_use_market_providers(
            &anchors_repo,
            settings.allow_non_market,
            &settings.security_marks.providers(),
        )
        .await?;
        let security_repo = Arc::new(SecurityRegistryRepo::new(pool.clone()));

        tracing::info!("asset price collector job started");
        tokio::spawn(async move {
            if let Err(e) =
                run_asset_price_collector_job(settings, anchors_repo, price_repo, security_repo)
                    .await
            {
                tracing::error!("asset price collector job exited with error: {e:?}");
            }
        });
    }

    match shared::fordefi::FordefiSettings::from_env(&[]) {
        Ok(settings) => {
            let interval = fordefi_role_sync::interval_from_env();
            tracing::info!(?interval, "fordefi role sync job started");
            tokio::spawn(fordefi_role_sync::run_fordefi_role_sync_job(
                settings,
                pool.clone(),
                interval,
            ));
        }
        Err(e) => tracing::warn!("fordefi role sync disabled: {e:#}"),
    }

    tokio::signal::ctrl_c().await?;
    Ok(())
}
