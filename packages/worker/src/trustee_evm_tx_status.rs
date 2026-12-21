// spec: GitHub issue #2914 (worker keeps the on-chain status of recorded trustee EVM transactions)
use std::collections::{HashMap, HashSet};
use std::hash::BuildHasher;
use std::time::Duration;

use alloy::consensus::Transaction as _;
use alloy::eips::BlockNumberOrTag;
use alloy::network::TransactionResponse as _;
use alloy::primitives::{Address, B256, U64};
use alloy::providers::{Provider, ProviderBuilder, RootProvider};
use alloy::transports::http::{Client, Http};
use chrono::{DateTime, TimeDelta, Utc};
use shared::trustee_evm_tx_repo::{
    list_unsettled, set_chain_status, taken_hashes, TrusteeEvmTxRow,
};
use sqlx::PgPool;

use crate::evm_http::evm_rpc_client;
use crate::indexer::config::IndexerSettings;

pub type HttpProvider = RootProvider<Http<Client>>;

pub const DEFAULT_INTERVAL_SECS: u64 = 30;
/// No time bounds on EVM: a record that never lands is `unknown` after this (never `expired`).
pub const DEFAULT_HORIZON_SECS: u64 = 7 * 24 * 3600;
/// Latest a transaction may land and still be linked to a record by content (#2946), so a dead
/// record is never linked to an identical call sent outside the console much later.
pub const CONTENT_WINDOW_DAYS: i64 = 30;
const NONCES_PER_TICK: u32 = 4;

/// What a landed transaction must match: lower-cased (from, to, calldata, decimal value).
pub type Call = (String, String, String, String);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Seen {
    pub ok: bool,
    pub block: i64,
    pub time: DateTime<Utc>,
}

pub fn status_of(seen: Seen) -> &'static str {
    if seen.ok {
        "executed"
    } else {
        "failed"
    }
}

/// A record without a landed transaction past the horizon becomes `unknown`.
pub fn past_horizon(now: DateTime<Utc>, created_at: DateTime<Utc>, horizon: TimeDelta) -> bool {
    now - created_at > horizon
}

pub struct Pending {
    pub id: i64,
    pub created_at: DateTime<Utc>,
    /// End of the content window (exclusive): the next record with the same call, at most `CONTENT_WINDOW_DAYS`.
    pub until: DateTime<Utc>,
    pub call: Call,
}

pub struct Landed {
    pub hash: String,
    pub call: Call,
    pub seen: Seen,
}

/// The #2890 rule: link a record to a transaction only when it is the only match on both sides.
pub fn link(pending: &[Pending], landed: &[Landed]) -> Vec<(i64, usize)> {
    let pairs: Vec<(usize, usize)> = (0..pending.len())
        .flat_map(|p| (0..landed.len()).map(move |l| (p, l)))
        .filter(|&(p, l)| {
            pending[p].call == landed[l].call
                && landed[l].seen.time >= pending[p].created_at
                && landed[l].seen.time < pending[p].until
        })
        .collect();
    pairs
        .iter()
        .filter(|(p, l)| {
            pairs.iter().filter(|(p2, _)| p2 == p).count() == 1
                && pairs.iter().filter(|(_, l2)| l2 == l).count() == 1
        })
        .map(|&(p, l)| (pending[p].id, l))
        .collect()
}

fn call_of(row: &TrusteeEvmTxRow) -> Call {
    (
        row.vault_address.to_lowercase(),
        row.contract_address.to_lowercase(),
        row.calldata.clone(),
        row.value.clone(),
    )
}

/// Receipt of `hash` (None while it is not mined) with its block time.
async fn seen(provider: &HttpProvider, hash: B256) -> anyhow::Result<Option<Seen>> {
    let Some(r) = provider.get_transaction_receipt(hash).await? else {
        return Ok(None);
    };
    let Some(block) = r.block_number else {
        return Ok(None);
    };
    let Some(b) = provider
        .get_block_by_number(BlockNumberOrTag::Number(block), false.into())
        .await?
    else {
        return Ok(None);
    };
    let Some(time) = DateTime::from_timestamp(i64::try_from(b.header.timestamp)?, 0) else {
        return Ok(None);
    };
    Ok(Some(Seen {
        ok: r.status(),
        block: i64::try_from(block)?,
        time,
    }))
}

/// Hashes of the vault's transactions mined since `since` whose call is wanted, found by nonce: a call without events (or a reverted one) is a candidate too.
// shortcut: binary search over historical eth_getTransactionCount (needs an RPC with historical state; on an error the vault is matched through contract_logs only for that tick, so without such an RPC a reverted or event-less replacement still turns `unknown`), at most NONCES_PER_TICK new nonces per vault per tick; checked nonces are remembered per process, upgrade to an indexed source of vault transactions.
async fn vault_hashes<S: BuildHasher>(
    provider: &HttpProvider,
    chain_id: i64,
    vault: Address,
    since: DateTime<Utc>,
    wanted: &HashSet<Call>,
    rejected: &mut HashSet<String, S>,
) -> anyhow::Result<Vec<String>> {
    let count = |b: u64| provider.get_transaction_count(vault).number(b);
    let mut hi = provider.get_block_number().await?;
    let mut nonce = count(hi).await?;
    let (mut searched, mut hashes) = (0, Vec::new());
    while nonce > 0 && searched < NONCES_PER_TICK {
        nonce -= 1;
        // `rejected` is shared by every chain and a vault has the same address on each: key by chain.
        let key = format!("{chain_id}:{vault:#x}");
        let (older, other) = (format!("{key}<{nonce}"), format!("{key}/{nonce}"));
        if rejected.contains(&older) {
            break;
        }
        if rejected.contains(&other) {
            continue;
        }
        searched += 1;
        let mut lo = 0;
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            if count(mid).await? > nonce {
                hi = mid;
            } else {
                lo = mid + 1;
            }
        }
        // Raw JSON: every Arbitrum block starts with an internal transaction (type 0x6a) that
        // alloy's Ethereum block type cannot parse, so only the vault's own one is parsed typed.
        let block: Option<RawBlock> = provider
            .raw_request(
                "eth_getBlockByNumber".into(),
                (BlockNumberOrTag::Number(hi), true),
            )
            .await?;
        let block = block.ok_or_else(|| anyhow::anyhow!("block {hi} not found"))?;
        if i64::try_from(block.timestamp.to::<u64>())? < since.timestamp() {
            rejected.insert(older);
            break;
        }
        let raw = block
            .transactions
            .into_iter()
            .find(|t| {
                serde_json::from_value::<RawTx>(t.clone())
                    .is_ok_and(|r| r.from == vault && r.nonce.to::<u64>() == nonce)
            })
            .ok_or_else(|| anyhow::anyhow!("nonce {nonce} of {vault:#x} not in block {hi}"))?;
        let tx: alloy::rpc::types::Transaction = serde_json::from_value(raw)?;
        if wanted.contains(&call_of_tx(&tx)) {
            hashes.push(format!("{:#x}", tx.tx_hash()));
        } else {
            rejected.insert(other);
        }
    }
    Ok(hashes)
}

#[derive(Debug, serde::Deserialize)]
struct RawBlock {
    timestamp: U64,
    transactions: Vec<serde_json::Value>,
}

#[derive(serde::Deserialize)]
struct RawTx {
    from: Address,
    nonce: U64,
}

fn call_of_tx(tx: &alloy::rpc::types::Transaction) -> Call {
    (
        format!("{:#x}", tx.from),
        tx.to().map_or_default(|t| format!("{t:#x}")),
        format!("{:#x}", tx.input()),
        tx.value().to_string(),
    )
}

// shortcut: candidates are the transactions behind indexed events of the record's contract or its target, plus the vault's transactions by nonce for pending (not `unknown`) records, fetched one RPC call each and sequentially for the public RPC limits; rejected hashes are remembered per process, upgrade to a persistent cache.
async fn relink<S: BuildHasher>(
    pool: &PgPool,
    chain_id: i64,
    provider: &HttpProvider,
    rows: &[&TrusteeEvmTxRow],
    rejected: &mut HashSet<String, S>,
) -> anyhow::Result<usize> {
    let mut hashes: Vec<String> = Vec::new();
    for row in rows {
        hashes.extend(
            sqlx::query_scalar::<_, String>(
                "SELECT DISTINCT tx_hash FROM contract_logs WHERE chain_id = $1 \
                 AND lower(contract_address) = ANY($2) AND block_timestamp >= $3 AND block_timestamp < $4",
            )
            .bind(chain_id)
            .bind(
                [Some(&row.contract_address), row.target_address.as_ref()]
                    .into_iter()
                    .flatten()
                    .map(|a| a.to_lowercase())
                    .collect::<Vec<_>>(),
            )
            .bind(row.created_at.timestamp())
            .bind((row.created_at + TimeDelta::days(CONTENT_WINDOW_DAYS)).timestamp())
            .fetch_all(pool)
            .await?,
        );
    }
    let wanted: HashSet<Call> = rows.iter().map(|r| call_of(r)).collect();
    let mut since: HashMap<String, DateTime<Utc>> = HashMap::new();
    for row in rows.iter().filter(|r| r.status == "not_on_chain") {
        let at = since
            .entry(row.vault_address.to_lowercase())
            .or_insert(row.created_at);
        *at = (*at).min(row.created_at);
    }
    for (vault, at) in since {
        // Public RPCs (arb1.arbitrum.io, publicnode) serve no historical state: a failed search
        // must not stop the contract_logs match or the horizon, as it did for every tick there.
        match vault_hashes(provider, chain_id, vault.parse()?, at, &wanted, rejected).await {
            Ok(found) => hashes.extend(found),
            Err(e) => {
                tracing::warn!(chain_id, vault, error = %format!("{e:#}"), "trustee evm vault nonce search failed");
            }
        }
    }
    hashes.sort();
    hashes.dedup();
    let bare: Vec<String> = hashes
        .iter()
        .map(|h| h.trim_start_matches("0x").to_owned())
        .collect();
    let taken = taken_hashes(pool, chain_id, &bare).await?;
    let mut landed = Vec::new();
    for (hash, bare) in hashes.iter().zip(bare) {
        if taken.contains(&bare) || rejected.contains(&bare) {
            continue;
        }
        let id: B256 = hash.parse()?;
        let Some(tx) = provider.get_transaction_by_hash(id).await? else {
            continue;
        };
        let call = call_of_tx(&tx);
        if !wanted.contains(&call) {
            rejected.insert(bare);
            continue;
        }
        if let Some(seen) = seen(provider, id).await? {
            landed.push(Landed {
                hash: bare,
                call,
                seen,
            });
        }
    }
    let mut pending = Vec::new();
    for r in rows {
        // A later unsettled record with the same call is the trustee's new attempt: it takes over.
        let next: Option<DateTime<Utc>> = sqlx::query_scalar(
            "SELECT min(created_at) FROM trustee_evm_transactions WHERE chain_id = $1 \
             AND lower(vault_address) = lower($2) AND lower(contract_address) = lower($3) \
             AND calldata = $4 AND value = $5 AND created_at > $6 \
             AND status IN ('not_on_chain', 'unknown')",
        )
        .bind(chain_id)
        .bind(&r.vault_address)
        .bind(&r.contract_address)
        .bind(&r.calldata)
        .bind(&r.value)
        .bind(r.created_at)
        .fetch_one(pool)
        .await?;
        let cap = r.created_at + TimeDelta::days(CONTENT_WINDOW_DAYS);
        pending.push(Pending {
            id: r.id,
            created_at: r.created_at,
            until: next.map_or(cap, |n| n.min(cap)),
            call: call_of(r),
        });
    }
    let mut changed = 0;
    for (id, l) in link(&pending, &landed) {
        let l = &landed[l];
        let landed_at = Some((l.hash.as_str(), l.seen.block, l.seen.time));
        if set_chain_status(pool, id, status_of(l.seen), landed_at).await? {
            changed += 1;
        }
    }
    Ok(changed)
}

pub async fn poll_chain<S: BuildHasher>(
    pool: &PgPool,
    chain_id: i64,
    provider: &HttpProvider,
    horizon: TimeDelta,
    rejected: &mut HashSet<String, S>,
) -> anyhow::Result<usize> {
    let mut changed = 0;
    let mut by_content = Vec::new();
    let all = list_unsettled(pool, chain_id).await?;
    // shortcut: an unknown record older than the content window is no longer rechecked, even by its reported hash; upgrade to a slow cadence if late landings matter.
    let window = TimeDelta::days(CONTENT_WINDOW_DAYS);
    for row in all
        .iter()
        .filter(|r| r.status != "unknown" || !past_horizon(Utc::now(), r.created_at, window))
    {
        let by_hash = match &row.reported_hash {
            Some(h) => seen(provider, h.parse()?).await?.map(|s| (h, s)),
            None => None,
        };
        match by_hash {
            Some((h, s)) => {
                if set_chain_status(pool, row.id, status_of(s), Some((h, s.block, s.time))).await? {
                    changed += 1;
                }
            }
            None => by_content.push(row),
        }
    }
    if !by_content.is_empty() {
        changed += relink(pool, chain_id, provider, &by_content, rejected).await?;
    }
    // Only reached when every RPC call above succeeded, so a flaky RPC never makes a record `unknown`.
    for row in &by_content {
        if row.status == "not_on_chain"
            && past_horizon(Utc::now(), row.created_at, horizon)
            && set_chain_status(pool, row.id, "unknown", None).await?
        {
            changed += 1;
        }
    }
    Ok(changed)
}

pub async fn run_trustee_evm_tx_status_job(pool: PgPool, chains: Vec<(i64, HttpProvider)>) {
    let secs = |key: &str, default: u64| {
        std::env::var(key)
            .ok()
            .and_then(|v| v.trim().parse().ok())
            .filter(|&s| s > 0)
            .unwrap_or(default)
    };
    let interval = secs("TRUSTEE_EVM_TX_STATUS_INTERVAL_SECS", DEFAULT_INTERVAL_SECS);
    let horizon = TimeDelta::seconds(
        i64::try_from(secs("TRUSTEE_EVM_TX_HORIZON_SECS", DEFAULT_HORIZON_SECS))
            .unwrap_or(i64::MAX / 1000),
    );
    let mut rejected = HashSet::new();
    let mut ticker = tokio::time::interval(Duration::from_secs(interval));
    loop {
        ticker.tick().await;
        for (chain_id, provider) in &chains {
            match poll_chain(&pool, *chain_id, provider, horizon, &mut rejected).await {
                Ok(n) if n > 0 => {
                    tracing::info!(chain_id, updated = n, "trustee evm tx status updated");
                }
                Ok(_) => {}
                Err(e) => {
                    tracing::error!(chain_id, error = %format!("{e:#}"), "trustee evm tx status poll failed");
                }
            }
        }
    }
}

pub fn evm_chains_from_env() -> Vec<(i64, HttpProvider)> {
    match IndexerSettings::all_from_env() {
        Ok(all) => all
            .into_iter()
            .filter_map(|s| match s {
                IndexerSettings::Evm(s) => {
                    let url = s.eth_rpc_url.parse().ok()?;
                    Some((
                        s.chain_id,
                        ProviderBuilder::new().on_client(evm_rpc_client(url)),
                    ))
                }
                IndexerSettings::Stellar(_) => None,
            })
            .collect(),
        Err(e) => {
            tracing::warn!("trustee evm tx status job disabled: {e:#}");
            Vec::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(h: i64) -> DateTime<Utc> {
        DateTime::from_timestamp(1_800_000_000 + h * 3600, 0).unwrap()
    }

    fn call(data: &str) -> Call {
        ("0xvault".into(), "0xtarget".into(), data.into(), "0".into())
    }

    fn pending(id: i64, data: &str) -> Pending {
        Pending {
            id,
            created_at: t(0),
            until: t(24 * 30),
            call: call(data),
        }
    }

    fn landed(hash: &str, data: &str, ok: bool) -> Landed {
        Landed {
            hash: hash.into(),
            call: call(data),
            seen: Seen {
                ok,
                block: 9,
                time: t(2),
            },
        }
    }

    #[test]
    fn receipt_success_is_executed_and_revert_is_failed() {
        assert_eq!(
            status_of(Seen {
                ok: true,
                block: 1,
                time: t(1)
            }),
            "executed"
        );
        assert_eq!(
            status_of(Seen {
                ok: false,
                block: 1,
                time: t(1)
            }),
            "failed"
        );
    }

    #[test]
    fn links_a_replaced_transaction_with_the_same_call() {
        assert_eq!(
            link(&[pending(7, "0xaa")], &[landed("h", "0xaa", true)]),
            vec![(7, 0)]
        );
    }

    #[test]
    fn does_not_link_a_different_call_from_the_same_vault_or_one_before_the_record() {
        assert!(link(&[pending(7, "0xaa")], &[landed("h", "0xbb", true)]).is_empty());
        let mut early = landed("h", "0xaa", true);
        early.seen.time = t(-1);
        assert!(link(&[pending(7, "0xaa")], &[early]).is_empty());
    }

    #[test]
    fn does_not_link_two_candidates_on_either_side() {
        let two_tx = [landed("h1", "0xaa", true), landed("h2", "0xaa", true)];
        assert!(link(&[pending(7, "0xaa")], &two_tx).is_empty());
        let two_records = [pending(7, "0xaa"), pending(8, "0xaa")];
        assert!(link(&two_records, &[landed("h1", "0xaa", true)]).is_empty());
    }

    // spec: GitHub issue #2946 (an old record's content window ends at a later identical record)
    #[test]
    fn links_only_transactions_inside_the_window() {
        let mut old = pending(7, "0xaa");
        old.until = t(1);
        let retry = Pending {
            created_at: t(1),
            ..pending(8, "0xaa")
        };
        assert_eq!(
            link(&[old, retry], &[landed("h", "0xaa", true)]),
            vec![(8, 0)]
        );
        let mut late = landed("h", "0xaa", true);
        late.seen.time = t(24 * 30);
        assert!(link(&[pending(7, "0xaa")], &[late]).is_empty());
    }

    #[test]
    fn unknown_only_after_the_horizon() {
        let h = TimeDelta::hours(48);
        assert!(!past_horizon(t(48), t(0), h));
        assert!(past_horizon(t(49), t(0), h));
    }
}
