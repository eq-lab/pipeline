//! `lp_ledger` — append-only record of every movement of an LP's claim (see
//! `packages/shared/migrations/20260917000001_bank_transactions_lp_ledger.sql`;
//! its `Wire` counterpart table was replaced in #1413).
//! Rows are never updated or deleted.
//!
//! Two writers: `routes::lp_bank_deposits::record_bank_deposit` appends a
//! `Deposit`/`Wire` row alongside its matching `lp_bank_deposits` insert, in
//! the same transaction, with `dealing_date` set to the wire's `occurred_at` —
//! that endpoint takes no separate dealing date; `void_bank_deposit` (#2814)
//! appends the reversing `Correction`/`Wire` row in the void's transaction.
//! `summaries` backs
//! `GET /v1/lp-ledger`: `committed` is the sum of `Deposit` deltas, `repaid` is
//! the sum of the magnitude of `Redemption` deltas, and `balance` is the net
//! running total across every reason.

use bigdecimal::BigDecimal;
use chrono::{DateTime, Utc};
use sqlx::{PgConnection, PgPool};

/// One row of `lp_ledger`.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct LpLedgerRow {
    pub id: i64,
    pub lp_id: i64,
    /// Signed. Positive = credited, negative = paid out or written down.
    pub delta: BigDecimal,
    /// `Deposit` | `InterestDistribution` | `Redemption` | `WriteDown` | `Correction`.
    pub reason: String,
    /// `Wire` | `USDC`.
    pub source: String,
    /// FK to `lp_bank_deposits.id` (Wire) or a loan repayment id (USDC) — not
    /// a real FK constraint since it crosses tables depending on `source`.
    pub source_ref: Option<i64>,
    pub dealing_date: DateTime<Utc>,
    pub recorded_by: String,
    pub reconciled_at: Option<DateTime<Utc>>,
    /// Set by the mint (#11) once the on-chain leg lands; `None` until then.
    pub stellar_tx_hash: Option<String>,
    pub created_at: DateTime<Utc>,
}

/// Committed/repaid/balance for one LP. See the module doc for the exact sums.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct LpLedgerSummaryRow {
    pub lp_id: i64,
    pub committed: BigDecimal,
    pub repaid: BigDecimal,
    pub balance: BigDecimal,
}

/// The voided deposit's amount, negated: `$2` is the positive deposit amount.
pub const INSERT_VOID_CORRECTION_SQL: &str =
    "INSERT INTO lp_ledger (lp_id, delta, reason, source, source_ref, dealing_date, recorded_by) \
     VALUES ($1, -$2, 'Correction', 'Wire', $3, now(), $4)";

pub struct LpLedgerRepo {
    pool: PgPool,
}

impl LpLedgerRepo {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    /// Append a `Deposit`/`Wire` row. Runs on the caller's transaction so it
    /// stays atomic with the paired `bank_transactions` insert.
    pub async fn insert_deposit(
        conn: &mut PgConnection,
        lp_id: i64,
        delta: &BigDecimal,
        source_ref: i64,
        dealing_date: DateTime<Utc>,
        recorded_by: &str,
    ) -> Result<LpLedgerRow, sqlx::Error> {
        sqlx::query_as::<_, LpLedgerRow>(
            "INSERT INTO lp_ledger (lp_id, delta, reason, source, source_ref, dealing_date, recorded_by) \
             VALUES ($1, $2, 'Deposit', 'Wire', $3, $4, $5) \
             RETURNING id, lp_id, delta, reason, source, source_ref, dealing_date, recorded_by, \
                       reconciled_at, stellar_tx_hash, created_at",
        )
        .bind(lp_id)
        .bind(delta)
        .bind(source_ref)
        .bind(dealing_date)
        .bind(recorded_by)
        .fetch_one(&mut *conn)
        .await
    }

    /// Append the `Correction`/`Wire` row that reverses a voided deposit's
    /// `Deposit` credit (#2814). Runs on the void's transaction.
    pub async fn insert_void_correction(
        conn: &mut PgConnection,
        lp_id: i64,
        amount: &BigDecimal,
        source_ref: i64,
        recorded_by: &str,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(INSERT_VOID_CORRECTION_SQL)
            .bind(lp_id)
            .bind(amount)
            .bind(source_ref)
            .bind(recorded_by)
            .execute(&mut *conn)
            .await?;
        Ok(())
    }

    /// Committed/repaid/balance summaries. `lp_id = Some(_)` restricts to one
    /// LP (at most one row back, none if it has no ledger activity); `None`
    /// returns every LP with at least one ledger row.
    pub async fn summaries(
        &self,
        lp_id: Option<i64>,
    ) -> Result<Vec<LpLedgerSummaryRow>, sqlx::Error> {
        sqlx::query_as::<_, LpLedgerSummaryRow>(
            "SELECT lp_id, \
                 COALESCE(SUM(delta) FILTER (WHERE reason = 'Deposit'), 0) AS committed, \
                 COALESCE(SUM(-delta) FILTER (WHERE reason = 'Redemption'), 0) AS repaid, \
                 COALESCE(SUM(delta), 0) AS balance \
             FROM lp_ledger \
             WHERE $1::bigint IS NULL OR lp_id = $1 \
             GROUP BY lp_id \
             ORDER BY lp_id",
        )
        .bind(lp_id)
        .fetch_all(&self.pool)
        .await
    }
}
