// Deposit routing (#2466): config, routing rows and the voucher gate's SQL.
// spec: docs/product-specs/deposit-routing.md
use anyhow::{bail, Context, Result};
use bigdecimal::BigDecimal;
use chrono::{DateTime, Utc};
use sqlx::PgPool;

use crate::chains::{validate_evm_address, validate_stellar_account, ChainKind};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoutingSettings {
    pub asset: String,
    pub clean_wallet: String,
    pub flagged_wallet: String,
}

impl RoutingSettings {
    pub fn from_env(chain_id: i64, kind: ChainKind) -> Result<Self> {
        Self::parse(chain_id, kind, |k| std::env::var(k).ok())
    }

    pub fn parse(
        chain_id: i64,
        kind: ChainKind,
        env: impl Fn(&str) -> Option<String>,
    ) -> Result<Self> {
        let p = format!("CHAIN_{chain_id}_DEPOSIT_ROUTING_");
        let enabled_key = format!("{p}ENABLED");
        if let Some(v) = env(&enabled_key).map(|v| v.trim().to_lowercase()) {
            if matches!(v.as_str(), "false" | "0" | "no") {
                bail!("{enabled_key}={v}: the switch is retired and deposit routing is required on every chain; configure routing and drop {enabled_key}");
            }
        }
        let get = |suffix: &str| {
            let key = format!("{p}{suffix}");
            let v = env(&key)
                .map(|v| v.trim().to_owned())
                .filter(|v| !v.is_empty())
                .with_context(|| {
                    format!("{key} is required: deposit routing is required on every chain")
                })?;
            Ok::<_, anyhow::Error>((key, v))
        };
        let wallet = |suffix: &str| {
            let (key, v) = get(suffix)?;
            match kind {
                ChainKind::Evm => validate_evm_address(&key, &v),
                ChainKind::Stellar => validate_stellar_account(&key, &v),
            }
        };
        let (asset_key, asset) = get("ASSET")?;
        let asset = match kind {
            ChainKind::Evm => validate_evm_address(&asset_key, &asset)?,
            ChainKind::Stellar => {
                let (code, issuer) = asset
                    .split_once(':')
                    .with_context(|| format!("{asset_key} must be a Stellar CODE:ISSUER asset"))?;
                format!("{code}:{}", validate_stellar_account(&asset_key, issuer)?)
            }
        };
        let s = Self {
            asset,
            clean_wallet: wallet("CLEAN_WALLET")?,
            flagged_wallet: wallet("FLAGGED_WALLET")?,
        };
        if s.clean_wallet == s.flagged_wallet {
            bail!("{p}CLEAN_WALLET and {p}FLAGGED_WALLET must differ");
        }
        Ok(s)
    }
}

// A clear deposit reads as unscreened until its routing row exists and is completed.
pub fn deposit_kyt_status_sql(table: &str) -> String {
    format!(
        "CASE WHEN {table}.event_name = 'DepositRequested'
                   AND {table}.kyt_status = 1
                   AND NOT EXISTS (SELECT 1 FROM deposit_routings d
                                   WHERE d.log_id = {table}.id AND d.status = 'completed')
              THEN NULL ELSE {table}.kyt_status END"
    )
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct Routing {
    pub id: i64,
    pub log_id: i64,
    pub chain_id: i64,
    pub request_id: BigDecimal,
    pub destination_address: String,
    pub amount: BigDecimal,
    pub transfer_id: Option<String>,
    pub sent_at: Option<DateTime<Utc>>,
}

const COLUMNS: &str =
    "id, log_id, chain_id, request_id, destination_address, amount, transfer_id, sent_at";

pub struct DepositRoutingRepo {
    pool: PgPool,
}

impl DepositRoutingRepo {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    pub async fn enqueue(&self, chain_id: i64, s: &RoutingSettings) -> Result<u64> {
        let r = sqlx::query(
            "INSERT INTO deposit_routings
                 (log_id, chain_id, request_id, verdict, destination_kind, destination_address, amount)
             SELECT c.id, c.chain_id, (c.params->>'request_id')::numeric, c.kyt_status,
                    CASE c.kyt_status WHEN 1 THEN 'clean' ELSE 'flagged' END,
                    CASE c.kyt_status WHEN 1 THEN $2 ELSE $3 END,
                    (c.params->>'amount')::numeric
             FROM contract_logs c
             WHERE c.chain_id = $1
               AND c.event_name = 'DepositRequested'
               AND c.kyt_status IN (1, 2)
               AND NOT EXISTS (SELECT 1 FROM deposit_routings d WHERE d.log_id = c.id)
             ON CONFLICT (log_id) DO NOTHING",
        )
        .bind(chain_id)
        .bind(&s.clean_wallet)
        .bind(&s.flagged_wallet)
        .execute(&self.pool)
        .await?;
        Ok(r.rows_affected())
    }

    pub async fn mark_stale_sending_unknown(
        &self,
        chain_id: i64,
        stale_secs: i64,
    ) -> Result<Vec<Routing>> {
        Ok(sqlx::query_as(&format!(
            "UPDATE deposit_routings
             SET status = 'unknown', last_error = 'worker stopped during the send', updated_at = NOW()
             WHERE chain_id = $1 AND status = 'sending'
               AND updated_at < NOW() - $2 * INTERVAL '1 second'
             RETURNING {COLUMNS}"
        ))
        .bind(chain_id)
        .bind(stale_secs)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn list(&self, chain_id: i64, status: &str, limit: i64) -> Result<Vec<Routing>> {
        Ok(sqlx::query_as(&format!(
            "SELECT {COLUMNS} FROM deposit_routings
             WHERE chain_id = $1 AND status = $2 AND next_attempt_at <= NOW()
             ORDER BY id LIMIT $3"
        ))
        .bind(chain_id)
        .bind(status)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn start_send(&self, id: i64, idempotence_id: &str) -> Result<bool> {
        let r = sqlx::query(
            "UPDATE deposit_routings
             SET status = 'sending', idempotence_id = $2, attempts = attempts + 1, updated_at = NOW()
             WHERE id = $1 AND status = 'new' AND next_attempt_at <= NOW()",
        )
        .bind(id)
        .bind(idempotence_id)
        .execute(&self.pool)
        .await?;
        Ok(r.rows_affected() == 1)
    }

    pub async fn sent(&self, id: i64, transfer_id: &str) -> Result<()> {
        sqlx::query(
            "UPDATE deposit_routings
             SET status = 'pending', transfer_id = $2, sent_at = NOW(), last_error = NULL, updated_at = NOW()
             WHERE id = $1 AND status = 'sending'",
        )
        .bind(id)
        .bind(transfer_id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn retry_later(&self, id: i64, error: &str) -> Result<()> {
        sqlx::query(
            "UPDATE deposit_routings
             SET status = 'new', last_error = $2, updated_at = NOW(),
                 next_attempt_at = NOW() + LEAST(INTERVAL '1 minute' * POWER(2, GREATEST(attempts - 1, 0)), INTERVAL '1 hour')
             WHERE id = $1 AND status = 'sending'",
        )
        .bind(id)
        .bind(error)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn finish(
        &self,
        id: i64,
        from: &str,
        status: &str,
        tx_hash: Option<&str>,
        error: Option<&str>,
    ) -> Result<()> {
        sqlx::query(
            "UPDATE deposit_routings
             SET status = $3, tx_hash = $4, last_error = $5, updated_at = NOW(),
                 completed_at = CASE WHEN $3 = 'completed' THEN NOW() END
             WHERE id = $1 AND status = $2",
        )
        .bind(id)
        .bind(from)
        .bind(status)
        .bind(tx_hash)
        .bind(error)
        .execute(&self.pool)
        .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(kind: ChainKind, vars: &[(&str, &str)]) -> Result<RoutingSettings> {
        RoutingSettings::parse(7, kind, |k| {
            vars.iter()
                .find(|(n, _)| *n == k)
                .map(|(_, v)| v.to_string())
        })
    }

    fn assert_err_names(kind: ChainKind, vars: &[(&str, &str)], key: &str) {
        let err = parse(kind, vars).unwrap_err().to_string();
        assert!(err.contains(key), "{key}: {err}");
    }

    fn required_and_complete(kind: ChainKind, usdc: &str, a: &str, b: &str) {
        let full = [
            ("CHAIN_7_DEPOSIT_ROUTING_ASSET", usdc),
            ("CHAIN_7_DEPOSIT_ROUTING_CLEAN_WALLET", a),
            ("CHAIN_7_DEPOSIT_ROUTING_FLAGGED_WALLET", b),
        ];
        let s = parse(kind, &full).unwrap();
        assert_eq!((s.clean_wallet.as_str(), s.flagged_wallet.as_str()), (a, b));
        for drop in 0..full.len() {
            let partial: Vec<_> = (0..full.len())
                .filter(|i| *i != drop)
                .map(|i| full[i])
                .collect();
            assert_err_names(kind, &partial, full[drop].0);
        }
        let same = [
            full[0],
            full[1],
            ("CHAIN_7_DEPOSIT_ROUTING_FLAGGED_WALLET", a),
        ];
        assert_err_names(kind, &same, "must differ");
        for v in ["false", " FALSE ", "0", "no"] {
            let retired = [
                full[0],
                full[1],
                full[2],
                ("CHAIN_7_DEPOSIT_ROUTING_ENABLED", v),
            ];
            assert_err_names(kind, &retired, "CHAIN_7_DEPOSIT_ROUTING_ENABLED");
        }
        let truthy = [
            full[0],
            full[1],
            full[2],
            ("CHAIN_7_DEPOSIT_ROUTING_ENABLED", "true"),
        ];
        assert!(parse(kind, &truthy).is_ok());
    }

    #[test]
    fn evm_routing_is_required_and_complete() {
        required_and_complete(
            ChainKind::Evm,
            "0x00000000000000000000000000000000000000c3",
            "0x00000000000000000000000000000000000000a1",
            "0x00000000000000000000000000000000000000b2",
        );
        let evm_on_stellar = [
            (
                "CHAIN_7_DEPOSIT_ROUTING_ASSET",
                "0x00000000000000000000000000000000000000c3",
            ),
            (
                "CHAIN_7_DEPOSIT_ROUTING_CLEAN_WALLET",
                "0x00000000000000000000000000000000000000a1",
            ),
            (
                "CHAIN_7_DEPOSIT_ROUTING_FLAGGED_WALLET",
                "0x00000000000000000000000000000000000000b2",
            ),
        ];
        assert!(parse(ChainKind::Stellar, &evm_on_stellar).is_err());
    }

    #[test]
    fn stellar_routing_is_required_and_complete() {
        let g = |n: u8| stellar_strkey::ed25519::PublicKey([n; 32]).to_string();
        let (issuer, a, b) = (g(3), g(1), g(2));
        required_and_complete(ChainKind::Stellar, &format!("USDC:{issuer}"), &a, &b);
    }
}
