// spec: GitHub issue #2913 (trustee EVM transactions: record, decode, describe, pending lock)

use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

pub const PENDING_HORIZON_HOURS: i32 = 24;

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct TrusteeEvmTxRow {
    pub id: i64,
    pub record_id: Uuid,
    pub chain_id: i64,
    pub vault_address: String,
    pub contract_address: String,
    pub calldata: String,
    pub value: String,
    pub function: String,
    pub args: Value,
    pub target_address: Option<String>,
    pub target_function: Option<String>,
    pub target_args: Option<Value>,
    pub description: String,
    pub known: bool,
    pub initiator_email: Option<String>,
    pub initiator_role: String,
    pub created_at: DateTime<Utc>,
    pub status: String,
    pub reported_hash: Option<String>,
    pub abandoned_by: Option<String>,
    pub abandoned_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
pub struct NewTrusteeEvmTx {
    pub chain_id: i64,
    pub vault_address: String,
    pub contract_address: String,
    pub calldata: String,
    pub value: String,
    pub function: String,
    pub args: Value,
    pub target_address: Option<String>,
    pub target_function: Option<String>,
    pub target_args: Option<Value>,
    pub description: String,
    pub known: bool,
    pub initiator_email: Option<String>,
    pub initiator_role: String,
}

pub async fn record_or_get_pending(
    pool: &PgPool,
    tx: &NewTrusteeEvmTx,
) -> Result<(TrusteeEvmTxRow, bool), sqlx::Error> {
    let mut db = pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!(
            "{}|{}|{}|{}|{}",
            tx.chain_id, tx.vault_address, tx.contract_address, tx.calldata, tx.value
        ))
        .execute(&mut *db)
        .await?;
    let pending: Option<TrusteeEvmTxRow> = sqlx::query_as(
        "SELECT * FROM trustee_evm_transactions \
         WHERE chain_id = $1 AND vault_address = $2 AND contract_address = $3 AND calldata = $4 \
         AND value = $5 AND status = 'not_on_chain' \
         AND created_at > now() - make_interval(hours => $6) \
         ORDER BY id LIMIT 1",
    )
    .bind(tx.chain_id)
    .bind(&tx.vault_address)
    .bind(&tx.contract_address)
    .bind(&tx.calldata)
    .bind(&tx.value)
    .bind(PENDING_HORIZON_HOURS)
    .fetch_optional(&mut *db)
    .await?;
    if let Some(row) = pending {
        return Ok((row, true));
    }
    let row = sqlx::query_as(
        "INSERT INTO trustee_evm_transactions (chain_id, vault_address, contract_address, calldata, \
         value, function, args, target_address, target_function, target_args, description, known, \
         initiator_email, initiator_role) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *",
    )
    .bind(tx.chain_id)
    .bind(&tx.vault_address)
    .bind(&tx.contract_address)
    .bind(&tx.calldata)
    .bind(&tx.value)
    .bind(&tx.function)
    .bind(&tx.args)
    .bind(&tx.target_address)
    .bind(&tx.target_function)
    .bind(&tx.target_args)
    .bind(&tx.description)
    .bind(tx.known)
    .bind(&tx.initiator_email)
    .bind(&tx.initiator_role)
    .fetch_one(&mut *db)
    .await?;
    db.commit().await?;
    Ok((row, false))
}

pub async fn find(pool: &PgPool, record_id: Uuid) -> Result<Option<TrusteeEvmTxRow>, sqlx::Error> {
    sqlx::query_as("SELECT * FROM trustee_evm_transactions WHERE record_id = $1")
        .bind(record_id)
        .fetch_optional(pool)
        .await
}

pub async fn find_by_hash(
    pool: &PgPool,
    chain_id: i64,
    hash: &str,
) -> Result<Option<TrusteeEvmTxRow>, sqlx::Error> {
    sqlx::query_as(
        "SELECT * FROM trustee_evm_transactions WHERE chain_id = $1 AND reported_hash = $2",
    )
    .bind(chain_id)
    .bind(hash)
    .fetch_optional(pool)
    .await
}

pub async fn set_reported_hash(
    pool: &PgPool,
    record_id: Uuid,
    hash: &str,
) -> Result<Option<TrusteeEvmTxRow>, sqlx::Error> {
    sqlx::query_as(
        "UPDATE trustee_evm_transactions SET reported_hash = $2 \
         WHERE record_id = $1 AND reported_hash IS NULL RETURNING *",
    )
    .bind(record_id)
    .bind(hash)
    .fetch_optional(pool)
    .await
}

pub async fn abandon(
    pool: &PgPool,
    record_id: Uuid,
    by: &str,
) -> Result<Option<TrusteeEvmTxRow>, sqlx::Error> {
    sqlx::query_as(
        "UPDATE trustee_evm_transactions SET status = 'abandoned', abandoned_by = $2, abandoned_at = now() \
         WHERE record_id = $1 AND status = 'not_on_chain' RETURNING *",
    )
    .bind(record_id)
    .bind(by)
    .fetch_optional(pool)
    .await
}

pub async fn list(
    pool: &PgPool,
    chain_id: Option<i64>,
    status: Option<&str>,
    hash: Option<&str>,
    limit: i64,
) -> Result<Vec<TrusteeEvmTxRow>, sqlx::Error> {
    sqlx::query_as(
        "SELECT * FROM trustee_evm_transactions \
         WHERE ($1::bigint IS NULL OR chain_id = $1) AND ($2::text IS NULL OR status = $2) \
         AND ($3::text IS NULL OR reported_hash = $3) \
         ORDER BY created_at DESC, id DESC LIMIT $4",
    )
    .bind(chain_id)
    .bind(status)
    .bind(hash)
    .bind(limit)
    .fetch_all(pool)
    .await
}
