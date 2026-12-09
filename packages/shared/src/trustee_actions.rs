// Trustee actions signed by a Fordefi role vault: rows, status moves and their append-only history.
// spec: docs/product-specs/trustee-actions.md
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

pub const UPDATE_MUTABLE: &str = "update_mutable";
const UPDATE_MUTABLE_STATUSES: &[&str] = &["Approved", "Performing", "WatchList", "Default"];
const MAX_URI_BYTES: usize = 2048;

/// The Fordefi signing roles (`FORDEFI_ROLES` keys) that may submit an action type.
pub fn allowed_roles(action_type: &str) -> Option<&'static [&'static str]> {
    match action_type {
        UPDATE_MUTABLE => Some(&["trustee"]),
        t => crate::security_actions::spec(t).map(|s| s.roles),
    }
}

pub fn validate_params(action_type: &str, params: &serde_json::Value) -> Result<(), String> {
    match action_type {
        UPDATE_MUTABLE => update_mutable_params(params).map(drop),
        t => crate::security_actions::encode(t, params).map(drop),
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateMutableParams {
    pub loan_id: u32,
    pub status: String,
    pub metadata_uri: String,
}

pub fn update_mutable_params(params: &serde_json::Value) -> Result<UpdateMutableParams, String> {
    let p: UpdateMutableParams = serde_json::from_value(params.clone())
        .map_err(|e| format!("invalid update_mutable params: {e}"))?;
    if !UPDATE_MUTABLE_STATUSES.contains(&p.status.as_str()) {
        return Err(format!(
            "status must be one of {}",
            UPDATE_MUTABLE_STATUSES.join(", ")
        ));
    }
    if p.metadata_uri.trim().is_empty() || p.metadata_uri.len() > MAX_URI_BYTES {
        return Err(format!("metadata_uri must be 1 to {MAX_URI_BYTES} bytes"));
    }
    Ok(p)
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct TrusteeAction {
    pub id: Uuid,
    pub chain_id: i64,
    #[sqlx(rename = "type")]
    #[serde(rename = "type")]
    pub action_type: String,
    pub params: serde_json::Value,
    pub role: String,
    pub vault_id: String,
    pub vault_address: String,
    pub created_by: Uuid,
    pub idempotency_key: String,
    pub fordefi_tx_id: Option<String>,
    pub status: String,
    pub tx_hash: Option<String>,
    pub error: Option<String>,
    pub valid_until: Option<DateTime<Utc>>,
    pub rebuild_of: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

pub struct NewAction<'a> {
    pub chain_id: i64,
    pub action_type: &'a str,
    pub params: &'a serde_json::Value,
    pub role: &'a str,
    pub vault_id: &'a str,
    pub vault_address: &'a str,
    pub created_by: Uuid,
    pub idempotency_key: &'a str,
}

#[derive(Default)]
pub struct Move<'a> {
    pub reason: Option<&'a str>,
    pub fordefi_tx_id: Option<&'a str>,
    pub tx_hash: Option<&'a str>,
    pub valid_until: Option<DateTime<Utc>>,
}

const COLUMNS: &str = "id, chain_id, type, params, role, vault_id, vault_address, created_by, \
     idempotency_key, fordefi_tx_id, status, tx_hash, error, valid_until, rebuild_of, created_at, \
     updated_at";

#[derive(Clone)]
pub struct TrusteeActionRepo {
    pool: PgPool,
}

impl TrusteeActionRepo {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    /// Inserts a `queued` action, or returns the caller's existing one with the same key.
    pub async fn submit(&self, a: &NewAction<'_>) -> Result<TrusteeAction, sqlx::Error> {
        sqlx::query(
            "WITH a AS (
                 INSERT INTO trustee_actions
                     (id, chain_id, type, params, role, vault_id, vault_address, created_by, idempotency_key)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                 ON CONFLICT (created_by, idempotency_key) DO NOTHING
                 RETURNING id, created_by)
             INSERT INTO trustee_action_status_history (action_id, from_status, to_status, actor)
             SELECT id, NULL, 'queued', created_by FROM a",
        )
        .bind(Uuid::new_v4())
        .bind(a.chain_id)
        .bind(a.action_type)
        .bind(a.params)
        .bind(a.role)
        .bind(a.vault_id)
        .bind(a.vault_address)
        .bind(a.created_by)
        .bind(a.idempotency_key)
        .execute(&self.pool)
        .await?;
        sqlx::query_as(&format!(
            "SELECT {COLUMNS} FROM trustee_actions WHERE created_by = $1 AND idempotency_key = $2"
        ))
        .bind(a.created_by)
        .bind(a.idempotency_key)
        .fetch_one(&self.pool)
        .await
    }

    /// Queues a new action from a `rebuild_needed` one's stored params, linked by `rebuild_of`;
    /// returns the existing rebuild when there is one, `None` when `id` is not `rebuild_needed`.
    pub async fn rebuild(&self, id: Uuid) -> Result<Option<TrusteeAction>, sqlx::Error> {
        sqlx::query(
            "WITH a AS (
                 INSERT INTO trustee_actions
                     (id, chain_id, type, params, role, vault_id, vault_address, created_by,
                      idempotency_key, rebuild_of)
                 SELECT $1, chain_id, type, params, role, vault_id, vault_address, created_by,
                        'rebuild:' || id, id
                 FROM trustee_actions WHERE id = $2 AND status = 'rebuild_needed'
                 ON CONFLICT DO NOTHING
                 RETURNING id, created_by)
             INSERT INTO trustee_action_status_history (action_id, from_status, to_status, actor)
             SELECT id, NULL, 'queued', created_by FROM a",
        )
        .bind(Uuid::new_v4())
        .bind(id)
        .execute(&self.pool)
        .await?;
        sqlx::query_as(&format!(
            "SELECT {COLUMNS} FROM trustee_actions WHERE rebuild_of = $1"
        ))
        .bind(id)
        .fetch_optional(&self.pool)
        .await
    }

    /// The oldest `queued` action of each vault on the chain, oldest first.
    pub async fn queue_heads(&self, chain_id: i64) -> Result<Vec<TrusteeAction>, sqlx::Error> {
        sqlx::query_as(&format!(
            "SELECT * FROM (
                 SELECT DISTINCT ON (vault_id) {COLUMNS} FROM trustee_actions
                 WHERE chain_id = $1 AND status = 'queued'
                 ORDER BY vault_id, created_at, id) h
             ORDER BY created_at, id"
        ))
        .bind(chain_id)
        .fetch_all(&self.pool)
        .await
    }

    /// Moves a `queued` action to `creating`. False when it is no longer queued, or when the
    /// database refuses it: its vault, or the chain's cash book, already has one in Fordefi.
    pub async fn claim(&self, id: Uuid) -> Result<bool, sqlx::Error> {
        match self
            .transition(id, "queued", "creating", Move::default())
            .await
        {
            Err(sqlx::Error::Database(e)) if e.is_unique_violation() => Ok(false),
            r => r,
        }
    }

    pub async fn get(&self, id: Uuid) -> Result<Option<TrusteeAction>, sqlx::Error> {
        sqlx::query_as(&format!(
            "SELECT {COLUMNS} FROM trustee_actions WHERE id = $1"
        ))
        .bind(id)
        .fetch_optional(&self.pool)
        .await
    }

    pub async fn list_by_creator(
        &self,
        created_by: Uuid,
        limit: i64,
    ) -> Result<Vec<TrusteeAction>, sqlx::Error> {
        sqlx::query_as(&format!(
            "SELECT {COLUMNS} FROM trustee_actions WHERE created_by = $1 \
             ORDER BY created_at DESC LIMIT $2"
        ))
        .bind(created_by)
        .bind(limit)
        .fetch_all(&self.pool)
        .await
    }

    pub async fn list(
        &self,
        chain_id: i64,
        statuses: &[&str],
        limit: i64,
    ) -> Result<Vec<TrusteeAction>, sqlx::Error> {
        sqlx::query_as(&format!(
            "SELECT {COLUMNS} FROM trustee_actions WHERE chain_id = $1 AND status = ANY($2) \
             ORDER BY created_at LIMIT $3"
        ))
        .bind(chain_id)
        .bind(statuses)
        .bind(limit)
        .fetch_all(&self.pool)
        .await
    }

    pub async fn creator_email(&self, id: Uuid) -> Result<Option<String>, sqlx::Error> {
        sqlx::query_scalar(
            "SELECT a.email FROM trustee_actions t JOIN accounts a ON a.id = t.created_by WHERE t.id = $1",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .map(Option::flatten)
    }

    /// Moves `id` from `from` to `to` and records the history row in the same statement.
    /// Returns false (and records nothing) when the action is no longer in `from`.
    pub async fn transition(
        &self,
        id: Uuid,
        from: &str,
        to: &str,
        m: Move<'_>,
    ) -> Result<bool, sqlx::Error> {
        let r = sqlx::query(
            "WITH u AS (
                 UPDATE trustee_actions
                 SET status = $3,
                     error = CASE WHEN $3 IN ('failed', 'expired', 'rejected', 'rebuild_needed') THEN $4 END,
                     fordefi_tx_id = COALESCE($5, fordefi_tx_id),
                     tx_hash = COALESCE($6, tx_hash),
                     valid_until = COALESCE($7, valid_until),
                     updated_at = NOW()
                 WHERE id = $1 AND status = $2
                 RETURNING id)
             INSERT INTO trustee_action_status_history (action_id, from_status, to_status, reason)
             SELECT id, $2, $3, $4 FROM u",
        )
        .bind(id)
        .bind(from)
        .bind(to)
        .bind(m.reason)
        .bind(m.fordefi_tx_id)
        .bind(m.tx_hash)
        .bind(m.valid_until)
        .execute(&self.pool)
        .await?;
        Ok(r.rows_affected() == 1)
    }

    /// `creating` rows older than `stale_secs`: the worker stopped during the Fordefi create.
    pub async fn stale_creating(
        &self,
        chain_id: i64,
        stale_secs: i64,
    ) -> Result<Vec<Uuid>, sqlx::Error> {
        sqlx::query_scalar(
            "SELECT id FROM trustee_actions WHERE chain_id = $1 AND status = 'creating' \
             AND updated_at < NOW() - $2 * INTERVAL '1 second'",
        )
        .bind(chain_id)
        .bind(stale_secs)
        .fetch_all(&self.pool)
        .await
    }

    pub async fn history(
        &self,
        id: Uuid,
    ) -> Result<Vec<(Option<String>, String, Option<String>)>, sqlx::Error> {
        sqlx::query_as(
            "SELECT from_status, to_status, reason FROM trustee_action_status_history \
             WHERE action_id = $1 ORDER BY id",
        )
        .bind(id)
        .fetch_all(&self.pool)
        .await
    }
}
