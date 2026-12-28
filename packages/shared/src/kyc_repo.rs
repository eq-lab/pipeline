use chrono::{DateTime, Utc};
use sqlx::PgPool;

use crate::chains::ChainKind;
use crate::deposit_routing::deposit_kyt_status_sql;
use crate::kyt::Verdict;
use crate::sumsub::models::{AmlStatus, KycReviewStatus, KycStatus};
use crate::withdrawal_rate::{convert_to_assets, rate_one};
use bigdecimal::BigDecimal;

pub struct KycRepo {
    pub pool: PgPool,
}

#[derive(sqlx::FromRow)]
pub struct LpProfile {
    pub wallet_address: String,
    pub sumsub_applicant_id: Option<String>,
    pub sumsub_kyc_status: i16,
    pub sumsub_review_status: i16,
    pub sumsub_aml_status: i16,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
pub struct WhitelistCandidate {
    pub wallet_address: String,
}

#[derive(sqlx::FromRow)]
pub struct KycOutboxRow {
    pub id: i64,
    pub chain_id: i64,
    pub wallet_address: String,
    pub review_status: i16,
    pub kyc_status: Option<i16>,
    pub created_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
pub struct UnverifiedTransfer {
    pub id: i64,
    pub event_name: String,
    pub sender: Option<String>,
    pub receiver: Option<String>,
    pub amount: Option<bigdecimal::BigDecimal>,
    pub tx_hash: String,
    pub chain_id: i64,
}

#[derive(sqlx::FromRow)]
pub struct RequestInfo {
    pub request_id: Option<bigdecimal::BigDecimal>,
    pub sender: Option<String>,
    pub amount: Option<bigdecimal::BigDecimal>,
    pub kyt_status: Option<i16>,
    pub block_timestamp: i64,
}

#[derive(sqlx::FromRow)]
pub struct RequestEventRow {
    pub chain_id: i64,
    pub event_name: String,
    pub request_id: Option<bigdecimal::BigDecimal>,
    pub amount: Option<bigdecimal::BigDecimal>,
    pub assets: Option<bigdecimal::BigDecimal>,
    pub shares: Option<bigdecimal::BigDecimal>,
    pub kyt_status: Option<i16>,
    pub block_timestamp: i64,
    pub is_claimed: bool,
    pub on_chain_allowed: bool,
    pub queued: Option<bigdecimal::BigDecimal>,
    pub claim_block_number: Option<i64>,
    pub claim_log_index: Option<i64>,
    pub rate_set_rate: Option<bigdecimal::BigDecimal>,
}

#[derive(serde::Serialize)]
pub struct GroupedRequest {
    pub chain_id: i64,
    #[serde(rename = "type")]
    pub request_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    pub amount: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assets: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shares: Option<String>,
    pub status: String,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queued_through: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usdc_paid: Option<String>,
}

/// Whether the KYT gate applies to a chain kind: always on EVM, Stellar follows its screening config.
pub fn kyt_gate_for_kind(kind: ChainKind, stellar_screened: bool) -> bool {
    match kind {
        ChainKind::Evm => true,
        ChainKind::Stellar => stellar_screened,
    }
}

pub const KYT_CLEAR: i16 = 1;
pub const KYT_FAILED: i16 = 2;
pub const KYT_MANUAL_REVIEW: i16 = 3;

/// Profile-level KYT transition: a failed profile stays failed until a manual reset.
pub fn next_kyt_status(current: Option<i16>, verdict: i16) -> i16 {
    if current == Some(KYT_FAILED) {
        KYT_FAILED
    } else {
        verdict
    }
}

/// Feed status of a request row. `PendingClaim` holds exactly when the voucher endpoint
/// would issue: gate off or `kyt_status == 1`, plus whitelisted on chain and unclaimed.
pub fn feed_status(
    event_name: &str,
    is_claimed: bool,
    on_chain_allowed: bool,
    kyt_status: Option<i16>,
    kyt_gate_enabled: bool,
) -> &'static str {
    if matches!(event_name, "StakingDeposit" | "StakingWithdrawal") || is_claimed {
        return "Completed";
    }
    if kyt_gate_enabled {
        match kyt_status {
            Some(1) => {}
            Some(_) => return "VerificationFailed",
            None => return "PendingVerification",
        }
    }
    if on_chain_allowed {
        "PendingClaim"
    } else {
        "PendingVerification"
    }
}

impl GroupedRequest {
    pub fn from_row(row: RequestEventRow, kyt_gate_enabled: bool, kind: Option<ChainKind>) -> Self {
        let request_type = match row.event_name.as_str() {
            "DepositRequested" => "Deposit",
            "WithdrawalRequested" => "Withdraw",
            "StakingDeposit" => "Stake",
            "StakingWithdrawal" => "Unstake",
            other => other,
        };

        let status = feed_status(
            &row.event_name,
            row.is_claimed,
            row.on_chain_allowed,
            row.kyt_status,
            kyt_gate_enabled,
        );

        let created_at = chrono::DateTime::from_timestamp(row.block_timestamp, 0)
            .map_or_else(Default::default, |dt| {
                dt.format("%Y-%m-%dT%H:%M:%SZ").to_string()
            });

        let stellar_withdraw =
            kind == Some(ChainKind::Stellar) && row.event_name == "WithdrawalRequested";
        let queued_through = stellar_withdraw
            .then(|| row.queued.as_ref().map(BigDecimal::to_plain_string))
            .flatten();
        let usdc_paid = if stellar_withdraw && row.claim_block_number.is_some() {
            row.amount.as_ref().map(|amount| {
                let rate = row.rate_set_rate.clone().unwrap_or_else(rate_one);
                convert_to_assets(amount, &rate).to_plain_string()
            })
        } else {
            None
        };

        Self {
            chain_id: row.chain_id,
            request_type: request_type.to_owned(),
            request_id: row.request_id.map(|r| r.to_string()),
            amount: row.amount.map_or_else(Default::default, |a| a.to_string()),
            assets: row.assets.map(|a| a.to_string()),
            shares: row.shares.map(|s| s.to_string()),
            status: status.to_owned(),
            created_at,
            queued_through,
            usdc_paid,
        }
    }
}

pub fn all_requests_sql(chain_scoped: bool, pending_only: bool) -> String {
    // Derive the "sender" from params depending on the event type.
    // DepositRequested / RequestClaimed  -> params->>'user'
    // WithdrawalRequested               -> params->>'withdrawer'
    // StakingDeposit / StakingWithdrawal -> params->>'owner'
    //
    // Legacy Stellar `StakingDeposit` rows (pre EVM-parity normalization in the
    // parser) lack `owner` and instead expose the share holder under `from`. The
    // CASE branch below keeps those rows queryable without a one-off backfill.
    // Scoped to `StakingDeposit` so withdrawals — where `from`/`receiver` would
    // be semantically wrong (receiver may differ from owner) — are unaffected.
    let sender_expr = "COALESCE(
        r.params->>'user',
        r.params->>'withdrawer',
        r.params->>'owner',
        CASE WHEN r.event_name = 'StakingDeposit' THEN r.params->>'from' END
    )";
    let kyt_status = deposit_kyt_status_sql("r");
    let chain_clause = if chain_scoped {
        " AND r.chain_id = $2"
    } else {
        ""
    };
    let base = format!(
        "SELECT r.chain_id,
                       r.event_name,
                       (r.params->>'request_id')::numeric AS request_id,
                       COALESCE(
                           (r.params->>'assets')::numeric,
                           (r.params->>'amount')::numeric
                       ) AS amount,
                       (r.params->>'assets')::numeric AS assets,
                       (r.params->>'shares')::numeric AS shares,
                       {kyt_status} AS kyt_status,
                       r.block_timestamp,
                       (claim.block_number IS NOT NULL) AS is_claimed,
                       COALESCE(p.on_chain_allowed, FALSE) AS on_chain_allowed,
                       (r.params->>'queued')::numeric AS queued,
                       claim.block_number AS claim_block_number,
                       claim.log_index AS claim_log_index,
                       rs.new_rate AS rate_set_rate
                FROM contract_logs r
                LEFT JOIN lp_profiles p ON p.chain_id = r.chain_id
                    AND LOWER(p.wallet_address) = LOWER({sender_expr})
                LEFT JOIN LATERAL (
                    SELECT c3.block_number, c3.log_index::bigint AS log_index
                    FROM contract_logs c3
                    WHERE c3.chain_id = r.chain_id
                      AND c3.contract_address = r.contract_address
                      AND c3.event_name = 'RequestClaimed'
                      AND c3.params->>'request_id' = r.params->>'request_id'
                    ORDER BY c3.block_number, c3.log_index
                    LIMIT 1
                ) claim ON TRUE
                LEFT JOIN LATERAL (
                    SELECT (s.params->>'new_rate')::numeric AS new_rate
                    FROM contract_logs s
                    WHERE r.event_name = 'WithdrawalRequested'
                      AND claim.block_number IS NOT NULL
                      AND s.chain_id = r.chain_id
                      AND s.contract_address = r.contract_address
                      AND s.event_name = 'WithdrawalRateSet'
                      AND s.params ? 'new_rate'
                      AND (s.block_number, s.log_index::bigint) < (claim.block_number, claim.log_index)
                    ORDER BY s.block_number DESC, s.log_index DESC
                    LIMIT 1
                ) rs ON TRUE
                WHERE LOWER({sender_expr}) = $1
                  AND r.event_name IN ('DepositRequested', 'WithdrawalRequested', 'StakingDeposit', 'StakingWithdrawal'){chain_clause}"
    );

    if pending_only {
        format!(
            "{base}
                  AND claim.block_number IS NULL
                  AND r.event_name NOT IN ('StakingDeposit', 'StakingWithdrawal')
                ORDER BY r.block_timestamp DESC, r.id DESC"
        )
    } else {
        format!("{base} ORDER BY r.block_timestamp DESC, r.id DESC")
    }
}

#[derive(Debug)]
pub struct KytTransferResult {
    pub kyt_status: i16,
    pub tx_risk: Option<f32>,
    pub tx_signals: Option<serde_json::Value>,
    pub sender_risk: Option<f32>,
    pub sender_signals: Option<serde_json::Value>,
    pub screened_at: DateTime<Utc>,
}

impl KytTransferResult {
    pub fn screened(deposit: bool, risky: bool, risk: f32, signals: serde_json::Value) -> Self {
        let (tx, sender) = if deposit {
            (Some((risk, signals)), None)
        } else {
            (None, Some((risk, signals)))
        };
        let (tx_risk, tx_signals) = tx.unzip();
        let (sender_risk, sender_signals) = sender.unzip();
        Self {
            kyt_status: if risky { KYT_FAILED } else { KYT_CLEAR },
            tx_risk,
            tx_signals,
            sender_risk,
            sender_signals,
            screened_at: Utc::now(),
        }
    }

    pub fn manual_review() -> Self {
        Self {
            kyt_status: KYT_MANUAL_REVIEW,
            tx_risk: None,
            tx_signals: None,
            sender_risk: None,
            sender_signals: None,
            screened_at: Utc::now(),
        }
    }
}

pub const UNSCREENED_PROFILES_SQL: &str = "SELECT wallet_address FROM lp_profiles
             WHERE chain_id = $1
               AND (kyt_screened_at IS NULL
                    OR (kyt_status <> 2 AND kyt_screened_at < NOW() - make_interval(secs => $3::bigint::float8)))
             ORDER BY kyt_screened_at NULLS FIRST, created_at
             LIMIT $2";

pub const KYT_ADDRESS_SCREENING_SQL: &str = "UPDATE lp_profiles
             SET kyt_address_risk = $3,
                 kyt_address_signals = $4,
                 kyt_screened_at = $5,
                 kyt_status = CASE WHEN $6 OR kyt_status = 2 THEN 2 ELSE 1 END,
                 updated_at = NOW()
             WHERE chain_id = $1 AND wallet_address = $2";

pub const PROFILE_KYT_FAILED_SQL: &str = "UPDATE lp_profiles SET kyt_status = 2, updated_at = NOW() WHERE chain_id = $1 AND wallet_address = $2";

pub const UNVERIFIED_TRANSFERS_FOR_CHAIN_SQL: &str = "SELECT id,
                    event_name,
                    COALESCE(params->>'user', params->>'withdrawer') AS sender,
                    params->>'receiver' AS receiver,
                    (params->>'amount')::numeric AS amount,
                    tx_hash,
                    chain_id
             FROM contract_logs
             WHERE chain_id = $1
               AND event_name IN ('DepositRequested', 'WithdrawalRequested')
               AND kyt_status IS NULL
             ORDER BY id
             LIMIT $2";

#[derive(sqlx::FromRow)]
pub struct KytBacklog {
    pub transfers: i64,
    pub oldest_transfer_ts: Option<i64>,
    pub profiles: i64,
    pub oldest_profile_ts: Option<i64>,
}

pub const KYT_BACKLOG_SQL: &str = "SELECT t.n AS transfers, t.oldest AS oldest_transfer_ts,
                    p.n AS profiles, p.oldest AS oldest_profile_ts
             FROM (SELECT COUNT(*) AS n, MIN(block_timestamp) AS oldest
                   FROM contract_logs
                   WHERE chain_id = $1
                     AND event_name IN ('DepositRequested', 'WithdrawalRequested')
                     AND kyt_status IS NULL) t,
                  (SELECT COUNT(*) AS n,
                          EXTRACT(EPOCH FROM MIN(COALESCE(kyt_screened_at + make_interval(secs => $2::bigint::float8), created_at)))::bigint AS oldest
                   FROM lp_profiles
                   WHERE chain_id = $1
                     AND (kyt_screened_at IS NULL
                          OR (kyt_status <> 2 AND kyt_screened_at < NOW() - make_interval(secs => $2::bigint::float8)))) p";

pub const TRANSFER_KYT_RESULT_SQL: &str = "UPDATE contract_logs
             SET kyt_status = $2,
                 kyt_tx_risk = $3,
                 kyt_tx_signals = $4,
                 kyt_sender_risk = $5,
                 kyt_sender_signals = $6,
                 kyt_screened_at = $7
             WHERE id = $1";

pub struct ScreeningRecord<'a> {
    pub check_kind: &'static str,
    pub provider: &'a str,
    pub chain_id: i64,
    pub subject: &'a str,
    pub error_class: Option<&'static str>,
}

pub const INSERT_SCREENING_SQL: &str = "INSERT INTO screenings
             (check_kind, provider, chain_id, subject, outcome, score, signals, raw_response, error_class)
             SELECT $1::text, $2::text, $3::bigint, $4::text, $5::text, $6::real, $7::jsonb, $8::text, $9::text
             WHERE $5 <> 'unavailable' OR NOT COALESCE((
                 SELECT outcome = 'unavailable'
                        AND (COALESCE(error_class, '') = 'permanent') = (COALESCE($9, '') = 'permanent')
                 FROM screenings
                 WHERE chain_id = $3 AND subject = $4 AND check_kind = $1 AND provider = $2
                 ORDER BY id DESC LIMIT 1), FALSE)";

pub const POPULATE_PROFILES_FROM_LINKED_EVM_SQL: &str =
    "INSERT INTO lp_profiles (chain_id, wallet_address)
     SELECT $1, l.evm_address FROM lps l
     WHERE l.kyb_status = 'Passed' AND l.evm_address IS NOT NULL
       AND l.evm_address_linked_at IS NOT NULL
     ON CONFLICT (chain_id, wallet_address) DO NOTHING";

pub const POPULATE_PROFILES_FROM_LINKED_STELLAR_SQL: &str =
    "INSERT INTO lp_profiles (chain_id, wallet_address)
     SELECT $1, l.stellar_address FROM lps l
     WHERE l.kyb_status = 'Passed' AND l.stellar_address IS NOT NULL
       AND l.address_linked_at IS NOT NULL
     ON CONFLICT (chain_id, wallet_address) DO NOTHING";

fn depositor_branch(kind: ChainKind, kyt_gate: bool) -> String {
    let depositor = match kind {
        ChainKind::Evm => "LOWER(c.params->>'user')",
        ChainKind::Stellar => "c.params->>'user'",
    };
    let deposit_kyt = if kyt_gate {
        " AND c.kyt_status = 1"
    } else {
        ""
    };
    format!(
        "(EXISTS (
                SELECT 1 FROM contract_logs c
                WHERE c.chain_id = $1
                  AND c.event_name = 'DepositRequested'
                  AND {depositor} = p.wallet_address{deposit_kyt}
              ) AND p.sumsub_kyc_status = 2 AND p.sumsub_review_status = 2 AND p.sumsub_aml_status = 2)"
    )
}

fn linked_lp(kind: ChainKind) -> String {
    let (address, linked_at) = match kind {
        ChainKind::Evm => ("evm_address", "evm_address_linked_at"),
        ChainKind::Stellar => ("stellar_address", "address_linked_at"),
    };
    format!(
        "SELECT 1 FROM lps l
                  WHERE l.{address} = p.wallet_address
                    AND l.kyb_status = 'Passed'
                    AND l.{linked_at} IS NOT NULL"
    )
}

pub fn disallow_candidates_sql(kind: ChainKind, kyt_gate: bool) -> String {
    let kyt_failed = if kyt_gate {
        "p.kyt_status = 2"
    } else {
        "FALSE"
    };
    // An EVM link admits the wallet on every EVM chain, so its history counts on every one too.
    let history = match kind {
        ChainKind::Evm => "h.chain_kind = 'evm'",
        ChainKind::Stellar => {
            "h.chain_kind = 'stellar' AND (h.chain_id IS NULL OR h.chain_id = $1)"
        }
    };
    let linked = linked_lp(kind);
    let depositor = depositor_branch(kind, kyt_gate);
    format!(
        "SELECT p.wallet_address FROM lp_profiles p
         WHERE p.chain_id = $1
           AND ({kyt_failed}
             OR (p.on_chain_allowed = TRUE
               AND EXISTS (
                  SELECT 1 FROM lp_settlement_address_history h
                  WHERE {history}
                    AND h.address = p.wallet_address
               )
               AND NOT EXISTS (
                  {linked}
               )
               AND NOT {depositor}))"
    )
}

pub fn allow_candidates_sql(kind: ChainKind, kyt_gate: bool) -> String {
    let profile_kyt = if kyt_gate {
        " AND p.kyt_status = 1"
    } else {
        ""
    };
    let linked = linked_lp(kind);
    let depositor = depositor_branch(kind, kyt_gate);
    format!(
        "SELECT p.wallet_address FROM lp_profiles p
         WHERE p.chain_id = $1
           AND p.on_chain_allowed = FALSE{profile_kyt}
           AND (
             {depositor}
             OR EXISTS (
                {linked}
             )
           )"
    )
}

impl KycRepo {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    /// Get an LP profile by (chain_id, wallet_address). Returns None if not found.
    pub async fn get_lp_profile(
        &self,
        chain_id: i64,
        wallet_address: &str,
    ) -> anyhow::Result<Option<LpProfile>> {
        let row = sqlx::query_as::<_, LpProfile>(
            "SELECT wallet_address, sumsub_applicant_id, sumsub_kyc_status, sumsub_review_status, sumsub_aml_status, created_at, updated_at
             FROM lp_profiles WHERE chain_id = $1 AND wallet_address = $2",
        )
        .bind(chain_id)
        .bind(wallet_address)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row)
    }

    /// Create or return existing LP profile for (chain_id, wallet_address).
    pub async fn create_lp_profile(
        &self,
        chain_id: i64,
        wallet_address: &str,
    ) -> anyhow::Result<LpProfile> {
        let row = sqlx::query_as::<_, LpProfile>(
            "INSERT INTO lp_profiles (chain_id, wallet_address)
             VALUES ($1, $2)
             ON CONFLICT (chain_id, wallet_address) DO NOTHING
             RETURNING wallet_address, sumsub_applicant_id, sumsub_kyc_status, sumsub_review_status, sumsub_aml_status, created_at, updated_at",
        )
        .bind(chain_id)
        .bind(wallet_address)
        .fetch_one(&self.pool)
        .await?;
        Ok(row)
    }

    pub async fn set_applicant_id(
        &self,
        chain_id: i64,
        wallet_address: &str,
        applicant_id: &str,
    ) -> anyhow::Result<()> {
        sqlx::query(
            "UPDATE lp_profiles SET sumsub_applicant_id = $3, updated_at = NOW() WHERE chain_id = $1 AND wallet_address = $2",
        )
        .bind(chain_id)
        .bind(wallet_address)
        .bind(applicant_id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn update_sumsub_status(
        &self,
        chain_id: i64,
        wallet_address: &str,
        kyc_status: Option<KycStatus>,
        review_status: KycReviewStatus,
        aml_status: Option<AmlStatus>,
    ) -> anyhow::Result<()> {
        sqlx::query(
            "UPDATE lp_profiles SET
                sumsub_kyc_status = COALESCE($3, sumsub_kyc_status),
                sumsub_review_status = $4,
                sumsub_aml_status = COALESCE($5, sumsub_aml_status),
                updated_at = NOW()
             WHERE chain_id = $1 AND wallet_address = $2",
        )
        .bind(chain_id)
        .bind(wallet_address)
        .bind(kyc_status.map(|s| s as i16))
        .bind(review_status as i16)
        .bind(aml_status.map(|s| s as i16))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Update Sumsub status for every chain row of a wallet in a single atomic
    /// statement. Returns the list of chain_ids that were updated.
    ///
    /// Used by the Sumsub webhook: Sumsub identity is wallet-scoped (not
    /// chain-scoped), so a single review verdict applies to every chain that
    /// already has a profile for this wallet. Doing the update in one
    /// statement avoids a SELECT-then-UPDATE race against concurrent profile
    /// inserts (e.g. a deposit on a new chain landing mid-webhook).
    pub async fn update_sumsub_status_all_chains(
        &self,
        wallet_address: &str,
        kyc_status: Option<KycStatus>,
        review_status: KycReviewStatus,
        aml_status: Option<AmlStatus>,
    ) -> anyhow::Result<Vec<i64>> {
        let rows: Vec<(i64,)> = sqlx::query_as(
            "UPDATE lp_profiles SET
                sumsub_kyc_status = COALESCE($2, sumsub_kyc_status),
                sumsub_review_status = $3,
                sumsub_aml_status = COALESCE($4, sumsub_aml_status),
                updated_at = NOW()
             WHERE wallet_address = $1
             RETURNING chain_id",
        )
        .bind(wallet_address)
        .bind(kyc_status.map(|s| s as i16))
        .bind(review_status as i16)
        .bind(aml_status.map(|s| s as i16))
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.into_iter().map(|(cid,)| cid).collect())
    }

    pub async fn insert_outbox(
        &self,
        chain_id: i64,
        wallet_address: &str,
        review_status: KycReviewStatus,
        kyc_status: Option<KycStatus>,
    ) -> anyhow::Result<()> {
        sqlx::query(
            "INSERT INTO kyc_outbox (chain_id, wallet_address, review_status, kyc_status) VALUES ($1, $2, $3, $4)",
        )
        .bind(chain_id)
        .bind(wallet_address)
        .bind(review_status as i16)
        .bind(kyc_status.map(|s| s as i16))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Fetch unprocessed outbox rows across all chains.
    ///
    /// Intentionally chain-agnostic: the Sumsub provider call is chain-agnostic
    /// (one identity per wallet, regardless of chain), and the single KYC outbox
    /// job in `worker/main.rs` drains the queue globally. Each returned row
    /// carries its own `chain_id` so downstream updates land on the correct
    /// (chain_id, wallet_address) `lp_profiles` row.
    pub async fn fetch_unprocessed_outbox(
        &self,
        batch_size: i64,
    ) -> anyhow::Result<Vec<KycOutboxRow>> {
        let rows = sqlx::query_as::<_, KycOutboxRow>(
            "SELECT id, chain_id, wallet_address, review_status, kyc_status, created_at
             FROM kyc_outbox WHERE processed_at IS NULL ORDER BY created_at LIMIT $1",
        )
        .bind(batch_size)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    pub async fn mark_outbox_processed(&self, id: i64) -> anyhow::Result<()> {
        sqlx::query("UPDATE kyc_outbox SET processed_at = NOW() WHERE id = $1")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn mark_outbox_error(&self, id: i64, error: &str) -> anyhow::Result<()> {
        sqlx::query("UPDATE kyc_outbox SET error = $2 WHERE id = $1")
            .bind(id)
            .bind(error)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn fetch_profiles_to_allow(
        &self,
        chain_id: i64,
    ) -> anyhow::Result<Vec<WhitelistCandidate>> {
        self.whitelist_candidates(&allow_candidates_sql(ChainKind::Evm, true), chain_id)
            .await
    }

    pub async fn fetch_profiles_to_allow_stellar(
        &self,
        chain_id: i64,
        kyt_gate: bool,
    ) -> anyhow::Result<Vec<WhitelistCandidate>> {
        let sql = allow_candidates_sql(ChainKind::Stellar, kyt_gate);
        self.whitelist_candidates(&sql, chain_id).await
    }

    pub async fn fetch_profiles_to_disallow(
        &self,
        chain_id: i64,
    ) -> anyhow::Result<Vec<WhitelistCandidate>> {
        self.whitelist_candidates(&disallow_candidates_sql(ChainKind::Evm, true), chain_id)
            .await
    }

    pub async fn fetch_profiles_to_disallow_stellar(
        &self,
        chain_id: i64,
        kyt_gate: bool,
    ) -> anyhow::Result<Vec<WhitelistCandidate>> {
        let sql = disallow_candidates_sql(ChainKind::Stellar, kyt_gate);
        self.whitelist_candidates(&sql, chain_id).await
    }

    async fn whitelist_candidates(
        &self,
        sql: &str,
        chain_id: i64,
    ) -> anyhow::Result<Vec<WhitelistCandidate>> {
        let rows = sqlx::query_as::<_, WhitelistCandidate>(sql)
            .bind(chain_id)
            .fetch_all(&self.pool)
            .await?;
        Ok(rows)
    }

    /// Legacy TTL-based whitelist. Currently unused — replaced by on_chain_allowed.
    #[allow(dead_code)]
    pub async fn set_whitelisted(
        &self,
        chain_id: i64,
        wallet_address: &str,
        whitelist_reset_at: DateTime<Utc>,
    ) -> anyhow::Result<()> {
        sqlx::query(
            "UPDATE lp_profiles
             SET is_whitelisted = true, whitelist_reset_at = $3, updated_at = NOW()
             WHERE chain_id = $1 AND wallet_address = $2",
        )
        .bind(chain_id)
        .bind(wallet_address)
        .bind(whitelist_reset_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn set_on_chain_allowed(
        &self,
        chain_id: i64,
        wallet_address: &str,
    ) -> anyhow::Result<()> {
        sqlx::query(
            "UPDATE lp_profiles SET on_chain_allowed = TRUE, updated_at = NOW() WHERE chain_id = $1 AND wallet_address = $2",
        )
        .bind(chain_id)
        .bind(wallet_address)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn set_disallowed(&self, chain_id: i64, wallet_address: &str) -> anyhow::Result<()> {
        sqlx::query(
            "UPDATE lp_profiles SET on_chain_allowed = FALSE, updated_at = NOW() WHERE chain_id = $1 AND wallet_address = $2 AND on_chain_allowed = TRUE",
        )
        .bind(chain_id)
        .bind(wallet_address)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Auto-create lp_profiles for the given chain from its DepositRequested events.
    ///
    /// Scoped to a single chain so per-chain relayer tasks don't all run a
    /// global INSERT every iteration (N tasks × full-scan = N× wasted work,
    /// even with ON CONFLICT DO NOTHING).
    pub async fn populate_profiles_from_deposits(&self, chain_id: i64) -> anyhow::Result<u64> {
        let result = sqlx::query(
            "INSERT INTO lp_profiles (chain_id, wallet_address)
             SELECT DISTINCT chain_id, LOWER(params->>'user') FROM contract_logs
             WHERE chain_id = $1
               AND event_name = 'DepositRequested'
               AND params->>'user' IS NOT NULL
             ON CONFLICT (chain_id, wallet_address) DO NOTHING",
        )
        .bind(chain_id)
        .execute(&self.pool)
        .await?;
        Ok(result.rows_affected())
    }

    /// Stellar variant of `populate_profiles_from_deposits` — preserves Strkey case.
    pub async fn populate_profiles_from_deposits_stellar(
        &self,
        chain_id: i64,
    ) -> anyhow::Result<u64> {
        let result = sqlx::query(
            "INSERT INTO lp_profiles (chain_id, wallet_address)
             SELECT DISTINCT chain_id, params->>'user' FROM contract_logs
             WHERE chain_id = $1
               AND event_name = 'DepositRequested'
               AND params->>'user' IS NOT NULL
             ON CONFLICT (chain_id, wallet_address) DO NOTHING",
        )
        .bind(chain_id)
        .execute(&self.pool)
        .await?;
        Ok(result.rows_affected())
    }

    pub async fn populate_profiles_from_linked_settlement_addresses_stellar(
        &self,
        chain_id: i64,
    ) -> anyhow::Result<u64> {
        let result = sqlx::query(POPULATE_PROFILES_FROM_LINKED_STELLAR_SQL)
            .bind(chain_id)
            .execute(&self.pool)
            .await?;
        Ok(result.rows_affected())
    }

    pub async fn populate_profiles_from_linked_settlement_addresses_evm(
        &self,
        chain_id: i64,
    ) -> anyhow::Result<u64> {
        let result = sqlx::query(POPULATE_PROFILES_FROM_LINKED_EVM_SQL)
            .bind(chain_id)
            .execute(&self.pool)
            .await?;
        Ok(result.rows_affected())
    }

    /// Unscreened requests of one chain only; the sender is returned as stored
    /// (Strkey case preserved).
    pub async fn fetch_unverified_transfers_for_chain(
        &self,
        chain_id: i64,
        batch_size: i64,
    ) -> anyhow::Result<Vec<UnverifiedTransfer>> {
        let rows = sqlx::query_as::<_, UnverifiedTransfer>(UNVERIFIED_TRANSFERS_FOR_CHAIN_SQL)
            .bind(chain_id)
            .bind(batch_size)
            .fetch_all(&self.pool)
            .await?;
        Ok(rows)
    }

    pub async fn set_profile_kyt_failed(
        &self,
        chain_id: i64,
        wallet_address: &str,
    ) -> anyhow::Result<()> {
        sqlx::query(PROFILE_KYT_FAILED_SQL)
            .bind(chain_id)
            .bind(wallet_address)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn fetch_unscreened_profiles(
        &self,
        chain_id: i64,
        batch_size: i64,
        rescreen_secs: i64,
    ) -> anyhow::Result<Vec<WhitelistCandidate>> {
        let rows = sqlx::query_as::<_, WhitelistCandidate>(UNSCREENED_PROFILES_SQL)
            .bind(chain_id)
            .bind(batch_size)
            .bind(rescreen_secs)
            .fetch_all(&self.pool)
            .await?;
        Ok(rows)
    }

    pub async fn kyt_backlog(
        &self,
        chain_id: i64,
        rescreen_secs: i64,
    ) -> anyhow::Result<KytBacklog> {
        Ok(sqlx::query_as::<_, KytBacklog>(KYT_BACKLOG_SQL)
            .bind(chain_id)
            .bind(rescreen_secs)
            .fetch_one(&self.pool)
            .await?)
    }

    pub async fn set_kyt_address_screening(
        &self,
        chain_id: i64,
        wallet_address: &str,
        risk: f32,
        signals: &serde_json::Value,
        screened_at: DateTime<Utc>,
        is_risky: bool,
    ) -> anyhow::Result<()> {
        sqlx::query(KYT_ADDRESS_SCREENING_SQL)
            .bind(chain_id)
            .bind(wallet_address)
            .bind(risk)
            .bind(signals)
            .bind(screened_at)
            .bind(is_risky)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn set_transfer_kyt_result(
        &self,
        log_id: i64,
        result: &KytTransferResult,
    ) -> anyhow::Result<()> {
        sqlx::query(TRANSFER_KYT_RESULT_SQL)
            .bind(log_id)
            .bind(result.kyt_status)
            .bind(result.tx_risk)
            .bind(result.tx_signals.as_ref())
            .bind(result.sender_risk)
            .bind(result.sender_signals.as_ref())
            .bind(result.screened_at)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn record_screening(
        &self,
        record: &ScreeningRecord<'_>,
        verdict: &Verdict,
    ) -> anyhow::Result<()> {
        let (outcome, screening, error_class) = match verdict {
            Verdict::Clear(s) => ("clear", Some(s), None),
            Verdict::Flagged(s) => ("flagged", Some(s), None),
            Verdict::Unavailable(_) => ("unavailable", None, record.error_class),
        };
        sqlx::query(INSERT_SCREENING_SQL)
            .bind(record.check_kind)
            .bind(record.provider)
            .bind(record.chain_id)
            .bind(record.subject)
            .bind(outcome)
            .bind(screening.map(|s| s.score))
            .bind(screening.map(|s| &s.signals))
            .bind(screening.and_then(|s| s.raw.as_deref()))
            .bind(error_class)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Check if a profile is on-chain allowed for a specific chain.
    pub async fn is_on_chain_allowed(
        &self,
        chain_id: i64,
        wallet_address: &str,
    ) -> anyhow::Result<bool> {
        let row: Option<(bool,)> = sqlx::query_as(
            "SELECT on_chain_allowed FROM lp_profiles WHERE chain_id = $1 AND wallet_address = $2",
        )
        .bind(chain_id)
        .bind(wallet_address)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.is_some_and(|(v,)| v))
    }

    /// Get a deposit request by chain_id, request_id and wallet.
    ///
    /// The wallet comparison is case-insensitive (EVM — addresses are lowercased
    /// both in the DB and in the bound parameter).
    pub async fn get_deposit_request(
        &self,
        chain_id: i64,
        request_id: &str,
        wallet: &str,
    ) -> anyhow::Result<Option<RequestInfo>> {
        let row = sqlx::query_as::<_, RequestInfo>(&format!(
            "SELECT (params->>'request_id')::numeric AS request_id,
                    params->>'user' AS sender,
                    (params->>'amount')::numeric AS amount,
                    {} AS kyt_status,
                    block_timestamp
             FROM contract_logs
             WHERE chain_id = $1
               AND event_name = 'DepositRequested'
               AND params->>'request_id' = $2
               AND LOWER(params->>'user') = $3
             LIMIT 1",
            deposit_kyt_status_sql("contract_logs")
        ))
        .bind(chain_id)
        .bind(request_id)
        .bind(wallet)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row)
    }

    /// Get a deposit request by chain_id, request_id and wallet — case-sensitive comparison.
    ///
    /// Used for Stellar chains where wallet addresses are Strkey `G…` strings
    /// stored verbatim (uppercase) by the indexer. Lowercasing would silently
    /// return zero rows.
    pub async fn get_deposit_request_case_sensitive(
        &self,
        chain_id: i64,
        request_id: &str,
        wallet: &str,
    ) -> anyhow::Result<Option<RequestInfo>> {
        let row = sqlx::query_as::<_, RequestInfo>(&format!(
            "SELECT (params->>'request_id')::numeric AS request_id,
                    params->>'user' AS sender,
                    (params->>'amount')::numeric AS amount,
                    {} AS kyt_status,
                    block_timestamp
             FROM contract_logs
             WHERE chain_id = $1
               AND event_name = 'DepositRequested'
               AND params->>'request_id' = $2
               AND params->>'user' = $3
             LIMIT 1",
            deposit_kyt_status_sql("contract_logs")
        ))
        .bind(chain_id)
        .bind(request_id)
        .bind(wallet)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row)
    }

    /// Get a withdrawal request by chain_id, request_id and wallet.
    ///
    /// The wallet comparison is case-insensitive (EVM — addresses are lowercased
    /// both in the DB and in the bound parameter).
    pub async fn get_withdrawal_request(
        &self,
        chain_id: i64,
        request_id: &str,
        wallet: &str,
    ) -> anyhow::Result<Option<RequestInfo>> {
        let row = sqlx::query_as::<_, RequestInfo>(
            "SELECT (params->>'request_id')::numeric AS request_id,
                    params->>'withdrawer' AS sender,
                    (params->>'amount')::numeric AS amount,
                    kyt_status,
                    block_timestamp
             FROM contract_logs
             WHERE chain_id = $1
               AND event_name = 'WithdrawalRequested'
               AND params->>'request_id' = $2
               AND LOWER(params->>'withdrawer') = $3
             LIMIT 1",
        )
        .bind(chain_id)
        .bind(request_id)
        .bind(wallet)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row)
    }

    /// Get a withdrawal request by chain_id, request_id and wallet — case-sensitive comparison.
    ///
    /// Used for Stellar chains where wallet addresses are Strkey `G…` strings
    /// stored verbatim (uppercase) by the indexer.
    pub async fn get_withdrawal_request_case_sensitive(
        &self,
        chain_id: i64,
        request_id: &str,
        wallet: &str,
    ) -> anyhow::Result<Option<RequestInfo>> {
        let row = sqlx::query_as::<_, RequestInfo>(
            "SELECT (params->>'request_id')::numeric AS request_id,
                    params->>'withdrawer' AS sender,
                    (params->>'amount')::numeric AS amount,
                    kyt_status,
                    block_timestamp
             FROM contract_logs
             WHERE chain_id = $1
               AND event_name = 'WithdrawalRequested'
               AND params->>'request_id' = $2
               AND params->>'withdrawer' = $3
             LIMIT 1",
        )
        .bind(chain_id)
        .bind(request_id)
        .bind(wallet)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row)
    }

    /// Check if a request has been claimed on a specific chain.
    /// `contract_address` scopes the check to a specific contract (request_id is not unique across contracts).
    pub async fn is_request_claimed(
        &self,
        chain_id: i64,
        claimed_event: &str,
        request_id: &str,
        contract_address: &str,
    ) -> anyhow::Result<bool> {
        // Note: `SELECT 1` in Postgres returns `INT4`, not `INT8` — column type must be `i32`,
        // not `i64`. We only care whether a row exists; the value is unused.
        let row: Option<(i32,)> = sqlx::query_as(
            "SELECT 1 FROM contract_logs
             WHERE chain_id = $1 AND event_name = $2 AND params->>'request_id' = $3 AND LOWER(contract_address) = LOWER($4)
             LIMIT 1",
        )
        .bind(chain_id)
        .bind(claimed_event)
        .bind(request_id)
        .bind(contract_address)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.is_some())
    }

    /// Get deposit/withdrawal/staking requests for a wallet.
    ///
    /// `chain_id = None` reads across all chains (the activity-feed default); `Some(id)`
    /// restricts to that chain's rows. `RequestClaimed` lookups always match on chain.
    /// See docs/design-docs/multi-chain-kyc-sharding.md for the rationale.
    pub async fn get_all_requests(
        &self,
        wallet: &str,
        pending_only: bool,
        chain_kind: impl Fn(i64) -> Option<ChainKind>,
        kyt_gate: impl Fn(i64, ChainKind) -> bool,
        chain_id: Option<i64>,
    ) -> anyhow::Result<Vec<GroupedRequest>> {
        let query = all_requests_sql(chain_id.is_some(), pending_only);

        let mut q = sqlx::query_as::<_, RequestEventRow>(&query).bind(wallet);
        if let Some(id) = chain_id {
            q = q.bind(id);
        }
        let rows = q.fetch_all(&self.pool).await?;
        Ok(rows
            .into_iter()
            .map(|row| {
                let kind = chain_kind(row.chain_id);
                let gate = kyt_gate(row.chain_id, kind.unwrap_or(ChainKind::Evm));
                GroupedRequest::from_row(row, gate, kind)
            })
            .collect())
    }

    pub fn update_lp_info(
        &self,
        chain_id: i64,
        wallet_address: &str,
        first_name: Option<&str>,
        last_name: Option<&str>,
        country: Option<&str>,
    ) -> anyhow::Result<()> {
        tracing::info!(
            chain_id,
            wallet = wallet_address,
            first_name = first_name,
            last_name = last_name,
            country = country,
            "applicant info received from Sumsub (not stored — columns not yet added)"
        );
        Ok(())
    }
}
