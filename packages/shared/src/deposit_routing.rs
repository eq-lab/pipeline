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
    pub fn from_env(chain_id: i64, kind: ChainKind) -> Result<Option<Self>> {
        Self::parse(chain_id, kind, |k| std::env::var(k).ok())
    }

    pub fn parse(
        chain_id: i64,
        kind: ChainKind,
        env: impl Fn(&str) -> Option<String>,
    ) -> Result<Option<Self>> {
        let p = format!("CHAIN_{chain_id}_DEPOSIT_ROUTING_");
        let enabled_key = format!("{p}ENABLED");
        match env(&enabled_key)
            .map(|v| v.trim().to_lowercase())
            .as_deref()
        {
            None | Some("" | "false" | "0" | "no") => return Ok(None),
            Some("true" | "1" | "yes") => {}
            Some(other) => bail!("{enabled_key}={other}: expected true or false"),
        }
        let get = |suffix: &str| {
            let key = format!("{p}{suffix}");
            let v = env(&key)
                .map(|v| v.trim().to_owned())
                .filter(|v| !v.is_empty())
                .with_context(|| format!("{key} is required when {enabled_key} is true"))?;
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
        Ok(Some(s))
    }
}

// A clear deposit reads as unscreened while its routing row exists and is not completed, or,
// with no row yet, while it was screened after the chain's cut-over. An existing row gates the
// voucher even after routing is disabled (cut-over deleted): its USDC is still off wallet 1.
pub fn deposit_kyt_status_sql(table: &str) -> String {
    format!(
        "CASE WHEN {table}.event_name = 'DepositRequested'
                   AND {table}.kyt_status = 1
                   AND COALESCE(
                       (SELECT d.status <> 'completed' FROM deposit_routings d WHERE d.log_id = {table}.id),
                       {table}.kyt_screened_at >= (SELECT k.routing_from FROM deposit_routing_cutovers k WHERE k.chain_id = {table}.chain_id),
                       FALSE)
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

    pub async fn set_enabled(&self, chain_id: i64, enabled: bool) -> Result<()> {
        let sql = if enabled {
            "INSERT INTO deposit_routing_cutovers (chain_id) VALUES ($1) ON CONFLICT DO NOTHING"
        } else {
            "DELETE FROM deposit_routing_cutovers WHERE chain_id = $1"
        };
        sqlx::query(sql).bind(chain_id).execute(&self.pool).await?;
        Ok(())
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
             JOIN deposit_routing_cutovers k ON k.chain_id = c.chain_id
             WHERE c.chain_id = $1
               AND c.event_name = 'DepositRequested'
               AND c.kyt_status IN (1, 2)
               AND c.kyt_screened_at >= k.routing_from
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

    fn parse(kind: ChainKind, vars: &[(&str, &str)]) -> Result<Option<RoutingSettings>> {
        RoutingSettings::parse(7, kind, |k| {
            vars.iter()
                .find(|(n, _)| *n == k)
                .map(|(_, v)| v.to_string())
        })
    }

    #[test]
    fn off_by_default_and_complete_when_on() {
        assert_eq!(parse(ChainKind::Evm, &[]).unwrap(), None);
        let on = [("CHAIN_7_DEPOSIT_ROUTING_ENABLED", "true")];
        assert!(parse(ChainKind::Evm, &on).is_err());
        let a = "0x00000000000000000000000000000000000000a1";
        let b = "0x00000000000000000000000000000000000000b2";
        let usdc = "0x00000000000000000000000000000000000000c3";
        let full = [
            on[0],
            ("CHAIN_7_DEPOSIT_ROUTING_ASSET", usdc),
            ("CHAIN_7_DEPOSIT_ROUTING_CLEAN_WALLET", a),
            ("CHAIN_7_DEPOSIT_ROUTING_FLAGGED_WALLET", b),
        ];
        let s = parse(ChainKind::Evm, &full).unwrap().unwrap();
        assert_eq!((s.clean_wallet.as_str(), s.flagged_wallet.as_str()), (a, b));
        let same = [
            full[0],
            full[1],
            full[2],
            ("CHAIN_7_DEPOSIT_ROUTING_FLAGGED_WALLET", a),
        ];
        assert!(parse(ChainKind::Evm, &same).is_err());
        assert!(parse(ChainKind::Stellar, &full).is_err());
    }
}
