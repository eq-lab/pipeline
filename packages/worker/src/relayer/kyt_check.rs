// Relayer Phase 2: AML step (profiles, withdrawal senders) and KYT step (deposit source of funds).
// spec: docs/superpowers/specs/2026-12-02-aml-kyt-providers-design.md
use chrono::Utc;
use shared::kyc_repo::{KycRepo, KytTransferResult, UnverifiedTransfer, KYT_FAILED};
use shared::kyt::{AmlProvider, KytProvider, ScreeningProvider};

const BATCH_SIZE: i64 = 100;

pub async fn phase_check_kyt<A: AmlProvider, K: KytProvider>(
    aml: &A,
    kyt: &K,
    kyc_repo: &KycRepo,
    chain_id: i64,
    backlog_warn_secs: i64,
) {
    screen_addresses(aml, kyc_repo, chain_id).await;
    let transfers = fetch_transfers(kyt.name(), kyc_repo, chain_id).await;
    let (deposits, others): (Vec<_>, Vec<_>) = transfers.iter().partition(|t| is_deposit(t));
    for t in others {
        record_transfer(aml, kyc_repo, t, aml_transfer(aml, t).await).await;
    }
    for t in deposits {
        record_transfer(kyt, kyc_repo, t, kyt_transfer(kyt, t).await).await;
    }
    report_backlog(kyt.name(), kyc_repo, chain_id, backlog_warn_secs).await;
}

pub fn backlog_age_secs(oldest_ts: Option<i64>, now_ts: i64) -> i64 {
    oldest_ts.map_or(0, |ts| (now_ts - ts).max(0))
}

pub fn error_class(e: &anyhow::Error) -> &'static str {
    if e.downcast_ref::<sqlx::Error>().is_some() {
        return "db";
    }
    match e.downcast_ref::<reqwest::Error>() {
        Some(r) if r.is_timeout() => "timeout",
        Some(r) if r.is_connect() => "connect",
        Some(r) if r.is_decode() => "decode",
        Some(_) => "request",
        None => "provider",
    }
}

async fn report_backlog(provider: &str, kyc_repo: &KycRepo, chain_id: i64, warn_secs: i64) {
    let b = match kyc_repo.kyt_backlog(chain_id).await {
        Ok(b) => b,
        Err(e) => {
            tracing::error!(provider, chain_id, error = %e, "failed to read kyt backlog");
            return;
        }
    };
    let now = Utc::now().timestamp();
    let transfer_age = backlog_age_secs(b.oldest_transfer_ts, now);
    let profile_age = backlog_age_secs(b.oldest_profile_ts, now);
    if transfer_age.max(profile_age) > warn_secs {
        tracing::warn!(
            provider,
            chain_id,
            unscreened_transfers = b.transfers,
            oldest_transfer_age_secs = transfer_age,
            unscreened_profiles = b.profiles,
            oldest_profile_age_secs = profile_age,
            threshold_secs = warn_secs,
            "kyt backlog over threshold"
        );
    } else {
        tracing::info!(
            provider,
            chain_id,
            unscreened_transfers = b.transfers,
            oldest_transfer_age_secs = transfer_age,
            unscreened_profiles = b.profiles,
            oldest_profile_age_secs = profile_age,
            "kyt backlog"
        );
    }
}

pub async fn screen_profile<A: AmlProvider>(
    aml: &A,
    wallet: &str,
) -> anyhow::Result<(f32, serde_json::Value, bool)> {
    aml.address_verdict(wallet).await.into_result()
}

pub async fn screen_transfer<P: AmlProvider + KytProvider>(
    provider: &P,
    transfer: &UnverifiedTransfer,
) -> anyhow::Result<KytTransferResult> {
    if is_deposit(transfer) {
        kyt_transfer(provider, transfer).await
    } else {
        aml_transfer(provider, transfer).await
    }
}

fn is_deposit(transfer: &UnverifiedTransfer) -> bool {
    transfer.event_name == "DepositRequested"
}

fn sender(transfer: &UnverifiedTransfer) -> anyhow::Result<&str> {
    transfer.sender.as_deref().ok_or_else(|| {
        anyhow::anyhow!(
            "{} {} has no sender address, so it has no address to screen",
            transfer.event_name,
            transfer.id
        )
    })
}

async fn aml_transfer<A: AmlProvider>(
    aml: &A,
    transfer: &UnverifiedTransfer,
) -> anyhow::Result<KytTransferResult> {
    let (risk, signals, risky) = aml.address_verdict(sender(transfer)?).await.into_result()?;
    Ok(KytTransferResult::screened(false, risky, risk, signals))
}

async fn kyt_transfer<K: KytProvider>(
    kyt: &K,
    transfer: &UnverifiedTransfer,
) -> anyhow::Result<KytTransferResult> {
    let (risk, signals, risky) = kyt
        .deposit_verdict(&transfer.tx_hash, sender(transfer)?)
        .await
        .into_result()?;
    Ok(KytTransferResult::screened(true, risky, risk, signals))
}

async fn screen_addresses<A: AmlProvider>(aml: &A, kyc_repo: &KycRepo, chain_id: i64) {
    let name = aml.name();
    let profiles = match kyc_repo
        .fetch_unscreened_profiles(chain_id, BATCH_SIZE)
        .await
    {
        Ok(p) => p,
        Err(e) => {
            tracing::error!(provider = name, error = %e, "failed to fetch unscreened profiles");
            return;
        }
    };

    if !profiles.is_empty() {
        tracing::info!(count = profiles.len(), "screening addresses via {name}");
    }

    for profile in &profiles {
        let wallet = profile.wallet_address.as_str();
        let (risk, signals_json, is_risky) = match screen_profile(aml, wallet).await {
            Ok(v) => v,
            Err(e) => {
                tracing::error!(
                    provider = name,
                    chain_id,
                    kind = "profile",
                    error_class = error_class(&e),
                    wallet,
                    error = format!("{e:#}"),
                    "kyt provider error, will retry next tick"
                );
                continue;
            }
        };

        if let Err(e) = kyc_repo
            .set_kyt_address_screening(chain_id, wallet, risk, &signals_json, Utc::now(), is_risky)
            .await
        {
            tracing::error!(wallet, error = %e, "failed to store {name} address screening");
        } else if is_risky {
            tracing::warn!(
                wallet,
                risk_score = risk,
                "{name} address screening failed — marked profile"
            );
        } else {
            tracing::info!(wallet, risk_score = risk, "{name} address screening passed");
        }
    }
}

async fn fetch_transfers(name: &str, kyc_repo: &KycRepo, chain_id: i64) -> Vec<UnverifiedTransfer> {
    let transfers = match kyc_repo
        .fetch_unverified_transfers_for_chain(chain_id, BATCH_SIZE)
        .await
    {
        Ok(t) => t,
        Err(e) => {
            tracing::error!(provider = name, error = %e, "failed to fetch unverified events");
            return Vec::new();
        }
    };

    if !transfers.is_empty() {
        tracing::info!(count = transfers.len(), "screening events via {name}");
    }
    transfers
}

async fn record_transfer<P: ScreeningProvider>(
    provider: &P,
    kyc_repo: &KycRepo,
    transfer: &UnverifiedTransfer,
    screened: anyhow::Result<KytTransferResult>,
) {
    if let Err(e) = store_transfer(provider, kyc_repo, transfer, screened).await {
        tracing::error!(
            provider = provider.name(),
            chain_id = transfer.chain_id,
            kind = "transfer",
            error_class = if transfer.sender.is_none() {
                "no_sender"
            } else {
                error_class(&e)
            },
            log_id = transfer.id,
            tx_hash = transfer.tx_hash,
            error = format!("{e:#}"),
            "kyt provider error, will retry next tick"
        );
    }
}

async fn store_transfer<P: ScreeningProvider>(
    provider: &P,
    kyc_repo: &KycRepo,
    transfer: &UnverifiedTransfer,
    screened: anyhow::Result<KytTransferResult>,
) -> anyhow::Result<()> {
    let result = screened?;
    kyc_repo
        .set_transfer_kyt_result(transfer.id, &result)
        .await?;

    if result.kyt_status == KYT_FAILED {
        let sender = transfer.sender.as_deref().unwrap_or_default();
        let address = provider.profile_address(sender);
        tracing::warn!(
            log_id = transfer.id,
            sender,
            address,
            tx_hash = transfer.tx_hash,
            event = transfer.event_name,
            "{} transfer screening failed — marking sender profile",
            provider.name()
        );
        if let Err(e) = kyc_repo
            .set_profile_kyt_failed(transfer.chain_id, &address)
            .await
        {
            tracing::error!(sender, address, error = %e, "failed to set profile kyt_status");
        }
    }

    Ok(())
}
