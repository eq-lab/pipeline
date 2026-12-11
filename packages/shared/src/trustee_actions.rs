// Trustee actions signed by a Fordefi role vault: rows, status moves and their append-only history.
// spec: docs/product-specs/trustee-actions.md
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool};
use stellar_xdr::curr::{Int128Parts, ScBytes, ScSymbol, ScVal, ScVec, UInt128Parts};
use uuid::Uuid;

pub const UPDATE_MUTABLE: &str = "update_mutable";
pub const DRAW_LOAN: &str = "draw_loan";
pub const ROLLOVER: &str = "rollover";
pub const CLOSE_LOAN: &str = "close_loan";
pub const REGISTER_DEAL: &str = "register_deal";
const UPDATE_MUTABLE_STATUSES: &[&str] = &["Approved", "Performing", "WatchList", "Default"];
const TRUSTEE_CLOSE_REASONS: &[&str] = &["ScheduledMaturity", "EarlyRepayment"];
const MAX_URI_BYTES: usize = 2048;
pub const RISK_COUNCIL_FNS: &[&str] = &[
    "set_default",
    "cure",
    "amend_economics",
    "adjust_interest",
    "write_down",
    "close_defaulted",
];
const MAX_RATE_BPS: u32 = 10_000;
const RATE_SCALE: u32 = 100;

/// The Fordefi signing roles (`FORDEFI_ROLES` keys) that may submit an action type.
pub fn allowed_roles(action_type: &str) -> Option<&'static [&'static str]> {
    match action_type {
        UPDATE_MUTABLE | CLOSE_LOAN | REGISTER_DEAL => Some(&["trustee"]),
        DRAW_LOAN | ROLLOVER => Some(&["risk_council"]),
        t if is_risk_council_call(t) => Some(&["risk_council"]),
        t => crate::cash_actions::spec(t)
            .or_else(|| crate::security_actions::spec(t))
            .map(|s| s.roles),
    }
}

/// Whether the action is a Risk Council LoanRegistry call encoded by [`call`].
pub fn is_risk_council_call(action_type: &str) -> bool {
    RISK_COUNCIL_FNS.contains(&action_type)
}

/// Validates the params of any action type (loan and deal-token calls, Risk Council calls, Minter
/// cash calls, or SecurityRegistry calls).
pub fn validate_params(action_type: &str, params: &serde_json::Value) -> Result<(), String> {
    match action_type {
        UPDATE_MUTABLE | DRAW_LOAN | ROLLOVER | CLOSE_LOAN | REGISTER_DEAL => {
            action_params(action_type, params).map(drop)
        }
        t if is_risk_council_call(t) => call(t, params).map(drop),
        t if crate::cash_actions::spec(t).is_some() => {
            crate::cash_actions::encode(t, params).map(drop)
        }
        t => crate::security_actions::encode(t, params).map(drop),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Execute,
    Schedule,
}

/// A LoanRegistry call relayed by AccessManager `execute` or `schedule`.
#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    pub mode: Mode,
    pub function: &'static str,
    pub args: Vec<ScVal>,
}

#[derive(Deserialize)]
#[serde(tag = "fn", rename_all = "snake_case", deny_unknown_fields)]
enum RiskCouncilArgs {
    SetDefault {
        loan_id: u32,
    },
    Cure {
        loan_id: u32,
    },
    AmendEconomics {
        loan_id: u32,
        rate_bps: u32,
        maturity: u64,
    },
    AdjustInterest {
        loan_id: u32,
        delta: String,
        reason_hash: String,
    },
    WriteDown {
        loan_id: u32,
        amount: String,
    },
    CloseDefaulted {
        loan_id: u32,
        reason: ClosureReason,
    },
}

#[derive(Deserialize)]
enum ClosureReason {
    Default,
    OtherWriteDown,
}

fn sym(s: &str) -> ScVal {
    ScVal::Symbol(ScSymbol(s.try_into().expect("short symbol")))
}

fn enum_val(tag: &str) -> ScVal {
    ScVal::Vec(Some(ScVec(vec![sym(tag)].try_into().expect("one"))))
}

fn digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

fn risk_council_args(action_type: &str, params: &serde_json::Value) -> Result<Call, String> {
    let mut obj = params
        .as_object()
        .cloned()
        .ok_or("params must be an object")?;
    let mode: Mode = serde_json::from_value(obj.remove("mode").ok_or("mode is required")?)
        .map_err(|_| "mode must be execute or schedule".to_string())?;
    obj.insert("fn".into(), action_type.into());
    let args: RiskCouncilArgs = serde_json::from_value(obj.into())
        .map_err(|e| format!("invalid {action_type} params: {e}"))?;
    let id = |loan_id: u32| ScVal::U32(loan_id);
    let args = match args {
        RiskCouncilArgs::SetDefault { loan_id } | RiskCouncilArgs::Cure { loan_id } => {
            vec![id(loan_id)]
        }
        RiskCouncilArgs::AmendEconomics {
            loan_id,
            rate_bps,
            maturity,
        } => {
            if !(1..=MAX_RATE_BPS).contains(&rate_bps) {
                return Err(format!("rate_bps must be 1 to {MAX_RATE_BPS}"));
            }
            if maturity == 0 {
                return Err("maturity must be a positive unix time".into());
            }
            vec![
                id(loan_id),
                ScVal::U32(rate_bps * RATE_SCALE),
                ScVal::U64(maturity),
            ]
        }
        RiskCouncilArgs::AdjustInterest {
            loan_id,
            delta,
            reason_hash,
        } => {
            let d: i128 = Some(delta.as_str())
                .filter(|s| digits(s.strip_prefix('-').unwrap_or(s)))
                .and_then(|s| s.parse().ok())
                .filter(|&d| d != 0)
                .ok_or("delta must be a non-zero integer")?;
            let hash: [u8; 32] = Some(reason_hash.as_str())
                .filter(|s| s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
                .and_then(|s| hex::decode(s).ok())
                .and_then(|b| b.try_into().ok())
                .ok_or("reason_hash must be 64 lowercase hex characters")?;
            vec![
                id(loan_id),
                ScVal::I128(Int128Parts {
                    hi: (d >> 64) as i64,
                    lo: d as u64,
                }),
                ScVal::Bytes(ScBytes(hash.to_vec().try_into().expect("32 bytes"))),
            ]
        }
        RiskCouncilArgs::WriteDown { loan_id, amount } => {
            let a: u128 = Some(amount.as_str())
                .filter(|s| digits(s))
                .and_then(|s| s.parse().ok())
                .filter(|&a| a != 0)
                .ok_or("amount must be a positive integer in base units")?;
            vec![
                id(loan_id),
                ScVal::U128(UInt128Parts {
                    hi: (a >> 64) as u64,
                    lo: a as u64,
                }),
            ]
        }
        RiskCouncilArgs::CloseDefaulted { loan_id, reason } => vec![
            id(loan_id),
            enum_val(match reason {
                ClosureReason::Default => "Default",
                ClosureReason::OtherWriteDown => "OtherWriteDown",
            }),
        ],
    };
    let function = RISK_COUNCIL_FNS
        .iter()
        .find(|f| **f == action_type)
        .copied()
        .ok_or_else(|| format!("unknown action type {action_type}"))?;
    Ok(Call {
        mode,
        function,
        args,
    })
}

/// Validates a Risk Council action's params and encodes its LoanRegistry call; the API and the
/// worker share it.
pub fn call(action_type: &str, params: &serde_json::Value) -> Result<Call, String> {
    if !is_risk_council_call(action_type) {
        return Err(format!("unknown action type {action_type}"));
    }
    risk_council_args(action_type, params)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateMutableParams {
    pub loan_id: u32,
    pub status: String,
    pub metadata_uri: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DrawLoanParams {
    pub mode: Mode,
    pub metadata_uri: String,
    pub economics: DrawLoanEconomics,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DrawLoanEconomics {
    pub borrower_ref: String,
    pub original_facility_size: String,
    pub original_senior_tranche: String,
    pub original_equity_tranche: String,
    pub original_offtaker_price: String,
    pub senior_interest_rate: u32,
    pub origination_date: u64,
    pub original_maturity_date: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RolloverParams {
    pub mode: Mode,
    pub loan_id: u32,
    pub new_rate_bps: u32,
    pub new_maturity: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CloseLoanParams {
    pub loan_id: u32,
    pub reason: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LoanIdParams {
    pub loan_id: u32,
}

#[derive(Debug, Clone)]
pub enum ActionParams {
    UpdateMutable(UpdateMutableParams),
    DrawLoan(DrawLoanParams),
    Rollover(RolloverParams),
    CloseLoan(CloseLoanParams),
    RegisterDeal(LoanIdParams),
}

fn parse<T: serde::de::DeserializeOwned>(t: &str, params: &serde_json::Value) -> Result<T, String> {
    serde_json::from_value(params.clone()).map_err(|e| format!("invalid {t} params: {e}"))
}

fn check_uri(uri: &str) -> Result<(), String> {
    if uri.trim().is_empty() || uri.len() > MAX_URI_BYTES {
        return Err(format!("metadata_uri must be 1 to {MAX_URI_BYTES} bytes"));
    }
    Ok(())
}

fn one_of(field: &str, v: &str, allowed: &[&str]) -> Result<(), String> {
    if !allowed.contains(&v) {
        return Err(format!("{field} must be one of {}", allowed.join(", ")));
    }
    Ok(())
}

fn parse_u128(field: &str, v: &str) -> Result<u128, String> {
    let err = || format!("economics.{field} must be a base-unit integer string up to u128");
    if !v.bytes().all(|b| b.is_ascii_digit()) {
        return Err(err());
    }
    v.parse().map_err(|_| err())
}

impl DrawLoanEconomics {
    pub fn borrower_ref_bytes(&self) -> Result<[u8; 32], String> {
        let err = || "economics.borrower_ref must be 32 bytes as 64 hex characters".to_string();
        let v = hex::decode(&self.borrower_ref).map_err(|_| err())?;
        v.try_into().map_err(|_| err())
    }

    pub fn amounts(&self) -> Result<[(&'static str, u128); 4], String> {
        let a = |k: &'static str, v: &str| Ok::<_, String>((k, parse_u128(k, v)?));
        Ok([
            a("original_equity_tranche", &self.original_equity_tranche)?,
            a("original_facility_size", &self.original_facility_size)?,
            a("original_offtaker_price", &self.original_offtaker_price)?,
            a("original_senior_tranche", &self.original_senior_tranche)?,
        ])
    }
}

/// Parses and validates the params of an action type; the API refuses with `400` on `Err`.
pub fn action_params(
    action_type: &str,
    params: &serde_json::Value,
) -> Result<ActionParams, String> {
    let t = action_type;
    match t {
        UPDATE_MUTABLE => {
            let p: UpdateMutableParams = parse(t, params)?;
            one_of("status", &p.status, UPDATE_MUTABLE_STATUSES)?;
            check_uri(&p.metadata_uri)?;
            Ok(ActionParams::UpdateMutable(p))
        }
        DRAW_LOAN => {
            let p: DrawLoanParams = parse(t, params)?;
            check_uri(&p.metadata_uri)?;
            p.economics.borrower_ref_bytes()?;
            p.economics.amounts()?;
            Ok(ActionParams::DrawLoan(p))
        }
        ROLLOVER => {
            let p: RolloverParams = parse(t, params)?;
            if p.new_rate_bps.checked_mul(100).is_none() {
                return Err("new_rate_bps is too large".into());
            }
            Ok(ActionParams::Rollover(p))
        }
        CLOSE_LOAN => {
            let p: CloseLoanParams = parse(t, params)?;
            one_of("reason", &p.reason, TRUSTEE_CLOSE_REASONS)?;
            Ok(ActionParams::CloseLoan(p))
        }
        REGISTER_DEAL => Ok(ActionParams::RegisterDeal(parse(t, params)?)),
        _ => Err(format!("unknown action type {t}")),
    }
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

/// An in-flight action as shown to every holder of its role: no creator or idempotency key.
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct InFlightAction {
    pub id: Uuid,
    pub chain_id: i64,
    #[sqlx(rename = "type")]
    #[serde(rename = "type")]
    pub action_type: String,
    pub params: serde_json::Value,
    pub role: String,
    pub status: String,
    pub created_at: DateTime<Utc>,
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

async fn submit_on(c: &mut PgConnection, a: &NewAction<'_>) -> Result<TrusteeAction, sqlx::Error> {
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
    .execute(&mut *c)
    .await?;
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM trustee_actions WHERE created_by = $1 AND idempotency_key = $2"
    ))
    .bind(a.created_by)
    .bind(a.idempotency_key)
    .fetch_one(c)
    .await
}

/// Another `draw_loan` of `metadata_uri` on the chain that is open or done: anything but
/// `failed`/`rejected`/`expired`, and a `rebuild_needed` one only until it has a rebuild
/// (the rebuild then counts). The caller's own action with `idempotency_key` is not "another".
/// A `done` schedule does not block a new schedule: its operation may have expired or been
/// cancelled on chain, and the AccessManager itself refuses a schedule while one is pending.
async fn other_open_draw(
    c: &mut PgConnection,
    chain_id: i64,
    metadata_uri: &str,
    created_by: Uuid,
    idempotency_key: &str,
    mode: &str,
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT t.id FROM trustee_actions t
         WHERE t.chain_id = $1 AND t.type = 'draw_loan' AND t.params->>'metadata_uri' = $2
           AND t.params->>'mode' = $5
           AND t.status NOT IN ('failed', 'rejected', 'expired')
           AND NOT (t.status = 'done' AND $5 = 'schedule')
           AND NOT (t.status = 'rebuild_needed'
                    AND EXISTS (SELECT 1 FROM trustee_actions r WHERE r.rebuild_of = t.id))
           AND NOT (t.created_by = $3 AND t.idempotency_key = $4)
         ORDER BY t.created_at LIMIT 1",
    )
    .bind(chain_id)
    .bind(metadata_uri)
    .bind(created_by)
    .bind(idempotency_key)
    .bind(mode)
    .fetch_optional(c)
    .await
}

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
        submit_on(&mut *self.pool.acquire().await?, a).await
    }

    /// `submit` of a `draw_loan`, atomic with the duplicate check: submissions of one
    /// `metadata_uri` on a chain are serialized by a transaction advisory lock.
    /// The inner `Err(id)` is the other open draw.
    pub async fn submit_draw(
        &self,
        a: &NewAction<'_>,
        metadata_uri: &str,
    ) -> Result<Result<TrusteeAction, Uuid>, sqlx::Error> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('draw_loan:' || $1::text || ':' || $2, 0))")
            .bind(a.chain_id)
            .bind(metadata_uri)
            .execute(&mut *tx)
            .await?;
        let other = other_open_draw(
            &mut tx,
            a.chain_id,
            metadata_uri,
            a.created_by,
            a.idempotency_key,
            a.params["mode"].as_str().unwrap_or_default(),
        )
        .await?;
        if let Some(id) = other {
            return Ok(Err(id));
        }
        let action = submit_on(&mut tx, a).await?;
        tx.commit().await?;
        Ok(Ok(action))
    }

    /// Queues a new action from a `rebuild_needed` one's stored params, linked by `rebuild_of`;
    /// returns the existing rebuild when there is one, `None` when `id` is not `rebuild_needed`.
    /// The rebuild goes to the given (currently configured) vault, not the stored one.
    pub async fn rebuild(
        &self,
        id: Uuid,
        vault_id: &str,
        vault_address: &str,
    ) -> Result<Option<TrusteeAction>, sqlx::Error> {
        sqlx::query(
            "WITH a AS (
                 INSERT INTO trustee_actions
                     (id, chain_id, type, params, role, vault_id, vault_address, created_by,
                      idempotency_key, rebuild_of)
                 SELECT $1, chain_id, type, params, role, $3, $4, created_by,
                        'rebuild:' || id, id
                 FROM trustee_actions WHERE id = $2 AND status = 'rebuild_needed'
                 ON CONFLICT DO NOTHING
                 RETURNING id, created_by)
             INSERT INTO trustee_action_status_history (action_id, from_status, to_status, actor)
             SELECT id, NULL, 'queued', created_by FROM a",
        )
        .bind(Uuid::new_v4())
        .bind(id)
        .bind(vault_id)
        .bind(vault_address)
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

    /// Every creator's `queued` or Fordefi-held actions of `roles` on the chain, oldest first.
    pub async fn in_flight(
        &self,
        chain_id: i64,
        roles: &[&str],
    ) -> Result<Vec<InFlightAction>, sqlx::Error> {
        sqlx::query_as(
            "SELECT id, chain_id, type, params, role, status, created_at FROM trustee_actions \
             WHERE chain_id = $1 AND role = ANY($2) \
               AND status IN ('queued', 'creating', 'waiting_approval', 'signed', 'submitted') \
             ORDER BY created_at",
        )
        .bind(chain_id)
        .bind(roles)
        .fetch_all(&self.pool)
        .await
    }

    /// Every creator's `done` `mode: schedule` actions of `roles` on the chain that no later
    /// `done` execute of the same type and params consumed, newest first.
    pub async fn scheduled(
        &self,
        chain_id: i64,
        roles: &[&str],
        limit: i64,
    ) -> Result<Vec<InFlightAction>, sqlx::Error> {
        sqlx::query_as(
            "SELECT s.id, s.chain_id, s.type, s.params, s.role, s.status, s.created_at \
             FROM trustee_actions s \
             WHERE s.chain_id = $1 AND s.role = ANY($2) AND s.status = 'done' \
               AND s.params->>'mode' = 'schedule' \
               AND NOT EXISTS (SELECT 1 FROM trustee_actions e \
                   WHERE e.chain_id = s.chain_id AND e.role = s.role AND e.type = s.type \
                     AND e.status = 'done' AND e.params->>'mode' = 'execute' \
                     AND e.params - 'mode' = s.params - 'mode' AND e.created_at > s.created_at) \
             ORDER BY s.created_at DESC LIMIT $3",
        )
        .bind(chain_id)
        .bind(roles)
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
