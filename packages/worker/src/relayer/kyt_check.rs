// Relayer Phase 2: AML step (profiles, withdrawal senders) and KYT step (deposit source of funds).
// spec: docs/superpowers/specs/2026-12-02-aml-kyt-providers-design.md
use chrono::Utc;
use shared::kyc_repo::{
    KycRepo, KytTransferResult, ScreeningRecord, UnverifiedTransfer, KYT_FAILED,
};
use shared::kyt::{
    AmlProvider, KytProvider, NotIndexedYet, Permanent, RateLimited, ScreeningProvider, Verdict,
};
use std::collections::HashMap;

const BATCH_SIZE: i64 = 100;

type Fresh = HashMap<String, (f32, serde_json::Value, bool)>;

pub async fn phase_check_kyt<A: AmlProvider + ?Sized, K: KytProvider + ?Sized>(
    aml: &A,
    kyt: &K,
    kyc_repo: &KycRepo,
    chain_id: i64,
    backlog_warn_secs: i64,
) {
    let fresh = screen_addresses(aml, kyc_repo, chain_id).await;
    let transfers = fetch_transfers(kyt.name(), kyc_repo, chain_id).await;
    let (deposits, others): (Vec<_>, Vec<_>) = transfers.iter().partition(|t| is_deposit(t));
    for t in others {
        record_transfer(
            aml,
            kyc_repo,
            t,
            aml_transfer(aml, t, Some(kyc_repo), &fresh).await,
        )
        .await;
    }
    for t in deposits {
        record_transfer(
            kyt,
            kyc_repo,
            t,
            deposit_transfer(aml, kyt, kyc_repo, t, &fresh).await,
        )
        .await;
    }
    report_backlog(kyt.name(), kyc_repo, chain_id, backlog_warn_secs).await;
}

pub fn backlog_age_secs(oldest_ts: Option<i64>, now_ts: i64) -> i64 {
    oldest_ts.map_or(0, |ts| (now_ts - ts).max(0))
}

pub fn error_class(e: &anyhow::Error) -> &'static str {
    if e.is::<Permanent>() {
        return "permanent";
    }
    if e.downcast_ref::<sqlx::Error>().is_some() {
        return "db";
    }
    if e.downcast_ref::<serde_json::Error>().is_some() {
        return "decode";
    }
    if e.downcast_ref::<NotIndexedYet>().is_some() {
        return "not_indexed";
    }
    if e.downcast_ref::<RateLimited>().is_some() {
        return "rate_limited";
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

pub async fn screen_profile<A: AmlProvider + ?Sized>(
    aml: &A,
    wallet: &str,
) -> anyhow::Result<(f32, serde_json::Value, bool)> {
    aml.profile_verdict(wallet).await.into_result()
}

pub async fn screen_transfer<P: AmlProvider + KytProvider>(
    provider: &P,
    transfer: &UnverifiedTransfer,
) -> anyhow::Result<KytTransferResult> {
    if is_deposit(transfer) {
        kyt_transfer(provider, transfer, None).await
    } else {
        aml_transfer(provider, transfer, None, &Fresh::new()).await
    }
}

async fn recorded(
    kyc_repo: Option<&KycRepo>,
    check_kind: &'static str,
    provider: &str,
    chain_id: i64,
    subject: &str,
    verdict: Verdict,
) -> anyhow::Result<(f32, serde_json::Value, bool)> {
    if let Some(repo) = kyc_repo {
        let record = ScreeningRecord {
            check_kind,
            provider,
            chain_id,
            subject,
            error_class: match &verdict {
                Verdict::Unavailable(e) => Some(error_class(e)),
                _ => None,
            },
        };
        if let Err(e) = repo.record_screening(&record, &verdict).await {
            tracing::error!(provider, chain_id, check_kind, subject, error = %e, "failed to write screening record");
        }
    }
    verdict.into_result()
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

async fn aml_transfer<A: AmlProvider + ?Sized>(
    aml: &A,
    transfer: &UnverifiedTransfer,
    kyc_repo: Option<&KycRepo>,
    fresh: &Fresh,
) -> anyhow::Result<KytTransferResult> {
    let sender = sender(transfer)?;
    let (risk, signals, risky) = if let Some(v) = fresh.get(&aml.profile_address(sender)) {
        v.clone()
    } else {
        let verdict = aml.profile_verdict(sender).await;
        recorded(
            kyc_repo,
            "aml",
            aml.name(),
            transfer.chain_id,
            sender,
            verdict,
        )
        .await?
    };
    Ok(KytTransferResult::screened(false, risky, risk, signals))
}

async fn deposit_transfer<A: AmlProvider + ?Sized, K: KytProvider + ?Sized>(
    aml: &A,
    kyt: &K,
    kyc_repo: &KycRepo,
    transfer: &UnverifiedTransfer,
    fresh: &Fresh,
) -> anyhow::Result<KytTransferResult> {
    let sender = sender(transfer)?;
    let address = aml.profile_address(sender);
    let (risk, signals, risky) = if let Some(v) = fresh.get(&address) {
        v.clone()
    } else {
        let verdict = aml.profile_verdict(sender).await;
        let v = recorded(
            Some(kyc_repo),
            "aml",
            aml.name(),
            transfer.chain_id,
            sender,
            verdict,
        )
        .await?;
        if let Err(e) = kyc_repo
            .set_kyt_address_screening(transfer.chain_id, &address, v.0, &v.1, Utc::now(), v.2)
            .await
        {
            tracing::error!(sender, error = %e, "failed to store address screening");
        }
        v
    };
    if risky {
        return Ok(KytTransferResult::screened(false, true, risk, signals));
    }
    kyt_transfer(kyt, transfer, Some(kyc_repo)).await
}

pub async fn kyt_transfer<K: KytProvider + ?Sized>(
    kyt: &K,
    transfer: &UnverifiedTransfer,
    kyc_repo: Option<&KycRepo>,
) -> anyhow::Result<KytTransferResult> {
    let verdict = kyt
        .deposit_verdict(&transfer.tx_hash, sender(transfer)?)
        .await;
    match recorded(
        kyc_repo,
        "kyt",
        kyt.name(),
        transfer.chain_id,
        &transfer.tx_hash,
        verdict,
    )
    .await
    {
        Ok((risk, signals, risky)) => Ok(KytTransferResult::screened(true, risky, risk, signals)),
        Err(e) if e.is::<Permanent>() => {
            tracing::warn!(
                provider = kyt.name(),
                chain_id = transfer.chain_id,
                log_id = transfer.id,
                tx_hash = transfer.tx_hash,
                error = format!("{e:#}"),
                "kyt deposit left for manual review"
            );
            Ok(KytTransferResult::manual_review())
        }
        Err(e) => Err(e),
    }
}

async fn screen_addresses<A: AmlProvider + ?Sized>(
    aml: &A,
    kyc_repo: &KycRepo,
    chain_id: i64,
) -> Fresh {
    let mut fresh = Fresh::new();
    let name = aml.name();
    let profiles = match kyc_repo
        .fetch_unscreened_profiles(chain_id, BATCH_SIZE)
        .await
    {
        Ok(p) => p,
        Err(e) => {
            tracing::error!(provider = name, error = %e, "failed to fetch unscreened profiles");
            return fresh;
        }
    };

    if !profiles.is_empty() {
        tracing::info!(count = profiles.len(), "screening addresses via {name}");
    }

    for profile in &profiles {
        let wallet = profile.wallet_address.as_str();
        let verdict = aml.profile_verdict(wallet).await;
        let (risk, signals_json, is_risky) =
            match recorded(Some(kyc_repo), "aml", name, chain_id, wallet, verdict).await {
                Ok(v) => v,
                Err(e) if e.is::<RateLimited>() => {
                    tracing::info!(
                        provider = name,
                        chain_id,
                        kind = "profile",
                        wallet,
                        error = format!("{e:#}"),
                        "rate limited by the kyt provider, will retry next tick"
                    );
                    continue;
                }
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

        fresh.insert(
            aml.profile_address(wallet),
            (risk, signals_json.clone(), is_risky),
        );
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
    fresh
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

async fn record_transfer<P: ScreeningProvider + ?Sized>(
    provider: &P,
    kyc_repo: &KycRepo,
    transfer: &UnverifiedTransfer,
    screened: anyhow::Result<KytTransferResult>,
) {
    if let Err(e) = store_transfer(provider, kyc_repo, transfer, screened).await {
        let class = if transfer.sender.is_none() {
            "no_sender"
        } else {
            error_class(&e)
        };
        if class == "not_indexed" {
            tracing::info!(
                provider = provider.name(),
                chain_id = transfer.chain_id,
                log_id = transfer.id,
                tx_hash = transfer.tx_hash,
                error = format!("{e:#}"),
                "deposit not indexed by the kyt provider yet, will retry next tick"
            );
            return;
        }
        if class == "rate_limited" {
            tracing::info!(
                provider = provider.name(),
                chain_id = transfer.chain_id,
                log_id = transfer.id,
                tx_hash = transfer.tx_hash,
                error = format!("{e:#}"),
                "rate limited by the kyt provider, will retry next tick"
            );
            return;
        }
        tracing::error!(
            provider = provider.name(),
            chain_id = transfer.chain_id,
            kind = "transfer",
            error_class = class,
            log_id = transfer.id,
            tx_hash = transfer.tx_hash,
            error = format!("{e:#}"),
            "kyt provider error, will retry next tick"
        );
    }
}

async fn store_transfer<P: ScreeningProvider + ?Sized>(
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
