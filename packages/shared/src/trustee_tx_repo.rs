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

pub async fn list(
    pool: &PgPool,
    status: Option<&str>,
    hash: Option<&str>,
    limit: i64,
    offset: i64,
) -> Result<Vec<TrusteeTxRow>, sqlx::Error> {
    sqlx::query_as(
        "SELECT * FROM trustee_transactions \
         WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR hash = $2) \
         ORDER BY created_at DESC, id DESC LIMIT $3 OFFSET $4",
    )
    .bind(status)
    .bind(hash)
    .bind(limit)
    .bind(offset)
    .fetch_all(pool)
    .await
}
