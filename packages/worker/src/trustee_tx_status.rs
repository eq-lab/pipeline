// spec: GitHub issue #2844 (worker keeps the on-chain status of recorded trustee Stellar transactions)
use std::time::Duration;

use chrono::{DateTime, TimeDelta, Utc};
use shared::trustee_tx_repo::{list_by_status, set_rpc_coverage, set_status};
use sqlx::PgPool;

use crate::indexer::config::IndexerSettings;
use crate::indexer::stellar::rpc::StellarRpc;

pub const DEFAULT_INTERVAL_SECS: u64 = 30;
pub const DEFAULT_HORIZON_SECS: u64 = 7 * 24 * 3600;
pub const DEFAULT_UNKNOWN_RECHECK_SECS: u64 = 3600;

fn secs_from_env(key: &str, default: u64) -> u64 {
    std::env::var(key)
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .filter(|&s| s > 0)
        .unwrap_or(default)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Seen {
    Found {
        ok: bool,
        ledger: i64,
        closed_at: DateTime<Utc>,
    },
    NotFound {
        coverage: Option<Coverage>,
    },
}

pub type Coverage = (DateTime<Utc>, DateTime<Utc>);

pub fn extend_coverage(prev: Option<Coverage>, window: Option<Coverage>) -> Option<Coverage> {
    match (prev, window) {
        (Some((from, to)), Some((oldest, latest))) if oldest <= to => {
            Some((from.min(oldest), to.max(latest)))
        }
        (_, Some(w)) => Some(w),
        (p, None) => p,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Outcome {
    pub status: &'static str,
    pub ledger: Option<i64>,
    pub closed_at: Option<DateTime<Utc>>,
}

fn outcome(status: &'static str) -> Outcome {
    Outcome {
        status,
        ledger: None,
        closed_at: None,
    }
}

/// `rpc` is `None` when RPC was not asked (a recheck of `unknown` records uses the indexer only).
pub fn decide(
    now: DateTime<Utc>,
    created_at: DateTime<Utc>,
    valid_until: Option<DateTime<Utc>>,
    rpc: Option<Seen>,
    indexed: Option<(i64, DateTime<Utc>)>,
    horizon: TimeDelta,
) -> Option<Outcome> {
    if let Some(Seen::Found {
        ok,
        ledger,
        closed_at,
    }) = rpc
    {
        return Some(Outcome {
            status: if ok { "executed" } else { "failed" },
            ledger: Some(ledger),
            closed_at: Some(closed_at),
        });
    }
    if let Some((ledger, closed_at)) = indexed {
        return Some(Outcome {
            status: "executed",
            ledger: Some(ledger),
            closed_at: Some(closed_at),
        });
    }
    let Some(Seen::NotFound { coverage }) = rpc else {
        return None;
    };
    match valid_until {
        Some(v) if now > v => match coverage {
            Some((from, to)) if from <= created_at && to > v => Some(outcome("expired")),
            Some((from, _)) if from <= created_at => None,
            _ => Some(outcome("unknown")),
        },
        None if now - created_at > horizon => Some(outcome("unknown")),
        _ => None,
    }
}

fn at(secs: u64) -> Option<DateTime<Utc>> {
    DateTime::from_timestamp(i64::try_from(secs).ok()?, 0)
}

async fn seen(
    rpc: &StellarRpc,
    hash: &str,
    prev: Option<Coverage>,
) -> anyhow::Result<Option<Seen>> {
    let r = rpc.get_transaction(hash).await?;
    Ok(match r.status.as_str() {
        "SUCCESS" | "FAILED" => {
            let (Some(ledger), Some(closed_at)) = (r.ledger, r.created_at.and_then(at)) else {
                return Ok(None);
            };
            Some(Seen::Found {
                ok: r.status == "SUCCESS",
                ledger: i64::try_from(ledger)?,
                closed_at,
            })
        }
        "NOT_FOUND" => {
            let window = r
                .oldest_ledger_close_time
                .and_then(at)
                .zip(r.latest_ledger_close_time.and_then(at));
            Some(Seen::NotFound {
                coverage: extend_coverage(prev, window),
            })
        }
        _ => None,
    })
}

async fn indexed(
    pool: &PgPool,
    chain_id: i64,
    hash: &str,
) -> Result<Option<(i64, DateTime<Utc>)>, sqlx::Error> {
    let row: Option<(i64, i64)> = sqlx::query_as(
        "SELECT block_number, block_timestamp FROM contract_logs \
         WHERE chain_id = $1 AND tx_hash = $2 ORDER BY block_number LIMIT 1",
    )
    .bind(chain_id)
    .bind(hash)
    .fetch_optional(pool)
    .await?;
    Ok(row.and_then(|(l, t)| Some((l, DateTime::from_timestamp(t, 0)?))))
}

pub async fn poll_chain(
    pool: &PgPool,
    chain_id: i64,
    rpc: &StellarRpc,
    recheck_unknown: bool,
    horizon: TimeDelta,
) -> anyhow::Result<usize> {
    let statuses: &[&str] = if recheck_unknown {
        &["not_on_chain", "unknown"]
    } else {
        &["not_on_chain"]
    };
    let mut changed = 0;
    for row in list_by_status(pool, chain_id, statuses).await? {
        let asked = if row.status == "unknown" {
            None
        } else {
            let prev = row.rpc_covered_from.zip(row.rpc_covered_to);
            match seen(rpc, &row.hash, prev).await {
                Ok(Some(s)) => {
                    if let Seen::NotFound {
                        coverage: Some((from, to)),
                    } = s
                    {
                        if prev != Some((from, to)) {
                            set_rpc_coverage(pool, row.id, from, to).await?;
                        }
                    }
                    Some(s)
                }
                Ok(None) => continue,
                Err(e) => {
                    tracing::warn!(hash = %row.hash, error = %format!("{e:#}"), "trustee tx status: RPC failed");
                    continue;
                }
            }
        };
        let found = if matches!(asked, Some(Seen::Found { .. })) {
            None
        } else {
            indexed(pool, chain_id, &row.hash).await?
        };
        let Some(o) = decide(
            Utc::now(),
            row.created_at,
            row.valid_until,
            asked,
            found,
            horizon,
        ) else {
            continue;
        };
        if o.status != row.status
            && set_status(pool, row.id, o.status, o.ledger, o.closed_at).await?
        {
            changed += 1;
        }
    }
    Ok(changed)
}

pub async fn run_trustee_tx_status_job(pool: PgPool, chains: Vec<(i64, StellarRpc)>) {
    let interval = secs_from_env("TRUSTEE_TX_STATUS_INTERVAL_SECS", DEFAULT_INTERVAL_SECS);
    let recheck = secs_from_env(
        "TRUSTEE_TX_UNKNOWN_RECHECK_SECS",
        DEFAULT_UNKNOWN_RECHECK_SECS,
    );
    let horizon = TimeDelta::seconds(
        i64::try_from(secs_from_env(
            "TRUSTEE_TX_NO_VALID_UNTIL_HORIZON_SECS",
            DEFAULT_HORIZON_SECS,
        ))
        .unwrap_or(i64::MAX / 1000),
    );
    let every = recheck.div_ceil(interval);
    let mut ticker = tokio::time::interval(Duration::from_secs(interval));
    let mut tick = 0u64;
    loop {
        ticker.tick().await;
        let recheck_unknown = tick.is_multiple_of(every);
        tick += 1;
        for (chain_id, rpc) in &chains {
            match poll_chain(&pool, *chain_id, rpc, recheck_unknown, horizon).await {
                Ok(n) if n > 0 => {
                    tracing::info!(chain_id, updated = n, "trustee tx status updated");
                }
                Ok(_) => {}
                Err(e) => {
                    tracing::error!(chain_id, error = %format!("{e:#}"), "trustee tx status poll failed");
                }
            }
        }
    }
}

pub fn stellar_chains_from_env() -> Vec<(i64, StellarRpc)> {
    match IndexerSettings::all_from_env() {
        Ok(all) => all
            .into_iter()
            .filter_map(|s| match s {
                IndexerSettings::Stellar(s) => Some((s.chain_id, StellarRpc::new(&s.rpc_url))),
                IndexerSettings::Evm(_) => None,
            })
            .collect(),
        Err(e) => {
            tracing::warn!("trustee tx status job disabled: {e:#}");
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

    fn found(ok: bool) -> Seen {
        Seen::Found {
            ok,
            ledger: 9,
            closed_at: t(1),
        }
    }

    fn missing(from_h: i64, to_h: i64) -> Seen {
        Seen::NotFound {
            coverage: Some((t(from_h), t(to_h))),
        }
    }

    fn covered_by(polls: &[(i64, i64)]) -> Seen {
        let coverage = polls
            .iter()
            .fold(None, |c, &(o, l)| extend_coverage(c, Some((t(o), t(l)))));
        Seen::NotFound { coverage }
    }

    fn run(
        now_h: i64,
        valid_h: Option<i64>,
        rpc: impl Into<Option<Seen>>,
        idx: bool,
    ) -> Option<(&'static str, Option<i64>)> {
        decide(
            t(now_h),
            t(0),
            valid_h.map(t),
            rpc.into(),
            idx.then(|| (7, t(2))),
            TimeDelta::hours(48),
        )
        .map(|o| (o.status, o.ledger))
    }

    #[test]
    fn rpc_success_and_failure_store_ledger_and_close_time() {
        assert_eq!(
            run(2, Some(5), found(true), false),
            Some(("executed", Some(9)))
        );
        assert_eq!(
            run(2, Some(5), found(false), false),
            Some(("failed", Some(9)))
        );
    }

    #[test]
    fn found_only_in_the_indexer_is_executed() {
        assert_eq!(
            run(30, Some(5), missing(10, 30), true),
            Some(("executed", Some(7)))
        );
    }

    #[test]
    fn expired_only_when_rpc_covered_the_whole_window_and_nothing_was_found() {
        assert_eq!(
            run(6, Some(5), missing(-24, 6), false),
            Some(("expired", None))
        );
        assert_eq!(run(4, Some(5), missing(-24, 4), false), None);
    }

    #[test]
    fn expired_after_a_validity_longer_than_rpc_retention_when_polls_overlap() {
        let polls: Vec<(i64, i64)> = (0..=73).map(|h| (h - 24, h)).collect();
        assert_eq!(
            run(73, Some(72), covered_by(&polls), false),
            Some(("expired", None))
        );
    }

    #[test]
    fn waits_while_rpc_has_not_ingested_past_valid_until() {
        assert_eq!(run(6, Some(5), missing(-24, 5), false), None);
    }

    #[test]
    fn unknown_when_rpc_retention_does_not_cover_the_window() {
        assert_eq!(
            run(30, Some(5), missing(6, 30), false),
            Some(("unknown", None))
        );
        assert_eq!(
            run(30, Some(5), Seen::NotFound { coverage: None }, false),
            Some(("unknown", None))
        );
    }

    #[test]
    fn unknown_after_a_worker_gap_longer_than_rpc_retention() {
        assert_eq!(
            run(
                80,
                Some(72),
                covered_by(&[(-24, 0), (-23, 1), (56, 80)]),
                false
            ),
            Some(("unknown", None))
        );
    }

    #[test]
    fn without_valid_until_waits_for_the_horizon_then_unknown() {
        assert_eq!(run(10, None, missing(-24, 10), false), None);
        assert_eq!(
            run(49, None, missing(25, 49), false),
            Some(("unknown", None))
        );
    }

    #[test]
    fn unknown_record_is_rechecked_against_the_indexer_only() {
        assert_eq!(run(99, Some(5), None, false), None);
        assert_eq!(run(99, Some(5), None, true), Some(("executed", Some(7))));
    }
}
