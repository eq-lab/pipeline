// spec: GitHub issue #2843 (trustee transactions: record, decode and describe)

use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::PgPool;

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct TrusteeTxRow {
    pub id: i64,
    pub chain_id: i64,
    pub hash: String,
    pub unsigned_xdr: String,
    pub contract_address: String,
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
    pub valid_until: Option<DateTime<Utc>>,
    pub status: String,
    pub ledger: Option<i64>,
    pub closed_at: Option<DateTime<Utc>>,
    pub signed_hash_mismatch: Option<String>,
    pub rpc_covered_from: Option<DateTime<Utc>>,
    pub rpc_covered_to: Option<DateTime<Utc>>,
    pub landed_hash: Option<String>,
    pub abandoned_by: Option<String>,
    pub abandoned_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
pub struct NewTrusteeTx {
    pub chain_id: i64,
    pub hash: String,
    pub unsigned_xdr: String,
    pub contract_address: String,
    pub function: String,
    pub args: Value,
    pub target_address: Option<String>,
    pub target_function: Option<String>,
    pub target_args: Option<Value>,
    pub description: String,
    pub known: bool,
    pub initiator_email: Option<String>,
    pub initiator_role: String,
    pub valid_until: Option<DateTime<Utc>>,
}

pub async fn insert_or_get(pool: &PgPool, tx: &NewTrusteeTx) -> Result<TrusteeTxRow, sqlx::Error> {
    sqlx::query(
        "INSERT INTO trustee_transactions (chain_id, hash, unsigned_xdr, contract_address, function, \
         args, target_address, target_function, target_args, description, known, initiator_email, \
         initiator_role, valid_until) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) \
         ON CONFLICT (chain_id, hash) DO NOTHING",
    )
    .bind(tx.chain_id)
    .bind(&tx.hash)
    .bind(&tx.unsigned_xdr)
    .bind(&tx.contract_address)
    .bind(&tx.function)
    .bind(&tx.args)
    .bind(&tx.target_address)
    .bind(&tx.target_function)
    .bind(&tx.target_args)
    .bind(&tx.description)
    .bind(tx.known)
    .bind(&tx.initiator_email)
    .bind(&tx.initiator_role)
    .bind(tx.valid_until)
    .execute(pool)
    .await?;
    find(pool, tx.chain_id, &tx.hash)
        .await?
        .ok_or(sqlx::Error::RowNotFound)
}

pub async fn find(
    pool: &PgPool,
    chain_id: i64,
    hash: &str,
) -> Result<Option<TrusteeTxRow>, sqlx::Error> {
    sqlx::query_as("SELECT * FROM trustee_transactions WHERE chain_id = $1 AND hash = $2")
        .bind(chain_id)
        .bind(hash)
        .fetch_optional(pool)
        .await
}

pub async fn set_signed_hash_mismatch(
    pool: &PgPool,
    chain_id: i64,
    hash: &str,
    signed_hash: &str,
) -> Result<Option<TrusteeTxRow>, sqlx::Error> {
    sqlx::query_as(
        "UPDATE trustee_transactions SET signed_hash_mismatch = $3 \
         WHERE chain_id = $1 AND hash = $2 RETURNING *",
    )
    .bind(chain_id)
    .bind(hash)
    .bind(signed_hash)
    .fetch_optional(pool)
    .await
}

pub async fn abandon(
    pool: &PgPool,
    chain_id: i64,
    hash: &str,
    by: &str,
) -> Result<Option<TrusteeTxRow>, sqlx::Error> {
    sqlx::query_as(
        "UPDATE trustee_transactions SET status = 'abandoned', abandoned_by = $3, abandoned_at = now() \
         WHERE chain_id = $1 AND hash = $2 AND status = 'not_on_chain' RETURNING *",
    )
    .bind(chain_id)
    .bind(hash)
    .bind(by)
    .fetch_optional(pool)
    .await
}

pub async fn list_by_status(
    pool: &PgPool,
    chain_id: i64,
    statuses: &[&str],
) -> Result<Vec<TrusteeTxRow>, sqlx::Error> {
    sqlx::query_as(
        "SELECT * FROM trustee_transactions WHERE chain_id = $1 AND status = ANY($2) ORDER BY id",
    )
    .bind(chain_id)
    .bind(statuses)
    .fetch_all(pool)
    .await
}

pub async fn set_status(
    pool: &PgPool,
    id: i64,
    status: &str,
    ledger: Option<i64>,
    closed_at: Option<DateTime<Utc>>,
) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "UPDATE trustee_transactions SET status = $2, ledger = $3, closed_at = $4 \
         WHERE id = $1 AND status IN ('not_on_chain', 'unknown')",
    )
    .bind(id)
    .bind(status)
    .bind(ledger)
    .bind(closed_at)
    .execute(pool)
    .await?;
    Ok(done.rows_affected() == 1)
}

pub async fn set_landed(
    pool: &PgPool,
    id: i64,
    landed_hash: &str,
    status: &str,
    ledger: i64,
    closed_at: DateTime<Utc>,
) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "UPDATE trustee_transactions SET landed_hash = $2, status = $3, ledger = $4, closed_at = $5 \
         WHERE id = $1 AND status IN ('not_on_chain', 'unknown') \
         AND NOT EXISTS (SELECT 1 FROM trustee_transactions o \
                         WHERE o.chain_id = trustee_transactions.chain_id AND o.hash = $2)",
    )
    .bind(id)
    .bind(landed_hash)
    .bind(status)
    .bind(ledger)
    .bind(closed_at)
    .execute(pool)
    .await?;
    Ok(done.rows_affected() == 1)
}

pub async fn taken_hashes(
    pool: &PgPool,
    chain_id: i64,
    hashes: &[String],
) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT hash FROM trustee_transactions WHERE chain_id = $1 AND hash = ANY($2) \
         UNION SELECT landed_hash FROM trustee_transactions WHERE chain_id = $1 AND landed_hash = ANY($2)",
    )
    .bind(chain_id)
    .bind(hashes)
    .fetch_all(pool)
    .await
}

pub async fn set_rpc_coverage(
    pool: &PgPool,
    id: i64,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE trustee_transactions SET rpc_covered_from = $2, rpc_covered_to = $3 \
         WHERE id = $1 AND status = 'not_on_chain'",
    )
    .bind(id)
    .bind(from)
    .bind(to)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn list(
    pool: &PgPool,
    chain_id: Option<i64>,
    status: Option<&str>,
    hash: Option<&str>,
    limit: i64,
    offset: i64,
) -> Result<Vec<TrusteeTxRow>, sqlx::Error> {
    sqlx::query_as(
        "SELECT * FROM trustee_transactions \
         WHERE ($5::bigint IS NULL OR chain_id = $5) AND ($1::text IS NULL OR status = $1) \
         AND ($2::text IS NULL OR hash = $2 OR landed_hash = $2) \
         ORDER BY created_at DESC, id DESC LIMIT $3 OFFSET $4",
    )
    .bind(status)
    .bind(hash)
    .bind(limit)
    .bind(offset)
    .bind(chain_id)
    .fetch_all(pool)
    .await
}
