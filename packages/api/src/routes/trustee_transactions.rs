// spec: GitHub issue #2843 — record, decode and describe every Stellar transaction trustee signs.
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::{IntoParams, OpenApi, ToSchema};

use alloy::primitives::{Address, U256};
use shared::chains::ChainKind;
use shared::trustee_evm_tx_repo::{self as evm_repo, NewTrusteeEvmTx, TrusteeEvmTxRow};
use shared::trustee_tx_repo::{self as repo, NewTrusteeTx, TrusteeTxRow};
use uuid::Uuid;

use crate::auth::{AuthClaims, Claims, SecurityAddon};
use crate::error::ApiError;
use crate::formatting::iso_utc;
use crate::policy::{require, Action, SIGNING_ROLES, STAFF_ROLE};
use crate::trustee_evm_tx::{decode as decode_evm, EvmTxChain};
use crate::trustee_tx::decode;
use crate::AppState;

const STATUSES: [&str; 6] = [
    "not_on_chain",
    "executed",
    "failed",
    "expired",
    "unknown",
    "abandoned",
];
const DEFAULT_LIMIT: i64 = 50;
const MAX_LIMIT: i64 = 200;

#[derive(Debug, Deserialize, ToSchema)]
pub struct RecordRequest {
    pub chain_id: i64,
    /// Assembled, unsigned transaction envelope, base64 XDR.
    pub xdr: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct SignedHashRequest {
    pub signed_hash: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TargetCall {
    pub contract_address: String,
    pub function: String,
    #[schema(value_type = Object)]
    pub args: Value,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TrusteeTransaction {
    pub chain_id: i64,
    pub hash: String,
    pub unsigned_xdr: String,
    pub contract_address: String,
    pub function: String,
    #[schema(value_type = Object)]
    pub args: Value,
    pub target: Option<TargetCall>,
    pub description: String,
    pub known: bool,
    pub initiator_email: Option<String>,
    pub initiator_role: String,
    pub created_at: String,
    pub valid_until: Option<String>,
    pub status: String,
    pub ledger: Option<i64>,
    pub closed_at: Option<String>,
    pub signed_hash_mismatch: Option<String>,
    /// On-chain hash when the transaction landed re-sequenced under another hash.
    pub landed_hash: Option<String>,
    pub abandoned_by: Option<String>,
    pub abandoned_at: Option<String>,
}

impl From<TrusteeTxRow> for TrusteeTransaction {
    fn from(r: TrusteeTxRow) -> Self {
        let target = match (r.target_address, r.target_function, r.target_args) {
            (Some(contract_address), Some(function), Some(args)) => Some(TargetCall {
                contract_address,
                function,
                args,
            }),
            _ => None,
        };
        Self {
            chain_id: r.chain_id,
            hash: r.hash,
            unsigned_xdr: r.unsigned_xdr,
            contract_address: r.contract_address,
            function: r.function,
            args: r.args,
            target,
            description: r.description,
            known: r.known,
            initiator_email: r.initiator_email,
            initiator_role: r.initiator_role,
            created_at: iso_utc(&r.created_at),
            valid_until: r.valid_until.as_ref().map(iso_utc),
            status: r.status,
            ledger: r.ledger,
            closed_at: r.closed_at.as_ref().map(iso_utc),
            signed_hash_mismatch: r.signed_hash_mismatch,
            landed_hash: r.landed_hash,
            abandoned_by: r.abandoned_by,
            abandoned_at: r.abandoned_at.as_ref().map(iso_utc),
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RecordResponse {
    pub hash: String,
    pub record: TrusteeTransaction,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct RecordEvmRequest {
    pub chain_id: i64,
    /// The vault the wallet sends from.
    pub vault_address: String,
    /// The contract the wallet calls (the AccessManager for `execute` / `schedule`).
    pub target: String,
    /// 0x-prefixed calldata.
    pub calldata: String,
    /// Native value in wei, decimal; default `0`.
    pub value: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ReportedHashRequest {
    pub hash: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TrusteeEvmTransaction {
    pub record_id: String,
    pub chain_id: i64,
    pub vault_address: String,
    pub contract_address: String,
    pub calldata: String,
    pub value: String,
    pub function: String,
    #[schema(value_type = Object)]
    pub args: Value,
    pub target: Option<TargetCall>,
    pub description: String,
    pub known: bool,
    pub initiator_email: Option<String>,
    pub initiator_role: String,
    pub created_at: String,
    /// `not_on_chain`, `executed`, `failed`, `unknown` or `abandoned`.
    pub status: String,
    /// 0x-prefixed hash that landed, else the one the wallet reported.
    pub hash: Option<String>,
    /// 0x-prefixed hash the wallet reported, only when it differs from the landed `hash`.
    pub reported_hash: Option<String>,
    /// Block the transaction landed in.
    pub block: Option<i64>,
    pub closed_at: Option<String>,
    pub abandoned_by: Option<String>,
    pub abandoned_at: Option<String>,
}

impl From<TrusteeEvmTxRow> for TrusteeEvmTransaction {
    fn from(r: TrusteeEvmTxRow) -> Self {
        let target = match (r.target_address, r.target_function, r.target_args) {
            (Some(contract_address), Some(function), Some(args)) => Some(TargetCall {
                contract_address,
                function,
                args,
            }),
            _ => None,
        };
        Self {
            record_id: r.record_id.to_string(),
            chain_id: r.chain_id,
            vault_address: r.vault_address,
            contract_address: r.contract_address,
            calldata: r.calldata,
            value: r.value,
            function: r.function,
            args: r.args,
            target,
            description: r.description,
            known: r.known,
            initiator_email: r.initiator_email,
            initiator_role: r.initiator_role,
            created_at: iso_utc(&r.created_at),
            status: r.status,
            reported_hash: r
                .reported_hash
                .as_ref()
                .filter(|h| r.landed_hash.as_ref().is_some_and(|l| l != *h))
                .map(|h| format!("0x{h}")),
            hash: r.landed_hash.or(r.reported_hash).map(|h| format!("0x{h}")),
            block: r.block_number,
            closed_at: r.block_time.as_ref().map(iso_utc),
            abandoned_by: r.abandoned_by,
            abandoned_at: r.abandoned_at.as_ref().map(iso_utc),
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RecordEvmResponse {
    /// `true`: an identical call is already pending; this is that record and the caller must not send again.
    pub pending: bool,
    pub record: TrusteeEvmTransaction,
}

/// A Stellar record, or an EVM one (it has `record_id`).
#[derive(Debug, Serialize, ToSchema)]
#[serde(untagged)]
pub enum TransactionItem {
    Stellar(TrusteeTransaction),
    Evm(TrusteeEvmTransaction),
}

impl TransactionItem {
    fn created_at(&self) -> &str {
        match self {
            Self::Stellar(t) => &t.created_at,
            Self::Evm(t) => &t.created_at,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TrusteeTransactionsResponse {
    pub items: Vec<TransactionItem>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct ListQuery {
    /// `not_on_chain`, `executed`, `failed`, `expired`, `unknown` or `abandoned`.
    pub status: Option<String>,
    pub chain_id: Option<i64>,
    /// Transaction hash, Stellar or EVM (`0x` optional); surrounding spaces and case are ignored.
    pub hash: Option<String>,
    /// Page size, 1..=200 (default 50).
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(OpenApi)]
#[openapi(
    paths(record, list, detail, signed_hash, record_evm, detail_evm, reported_hash, abandon, abandon_stellar),
    components(schemas(
        RecordRequest,
        SignedHashRequest,
        TargetCall,
        TrusteeTransaction,
        RecordResponse,
        RecordEvmRequest,
        ReportedHashRequest,
        TrusteeEvmTransaction,
        RecordEvmResponse,
        TransactionItem,
        TrusteeTransactionsResponse
    )),
    modifiers(&SecurityAddon),
    tags((name = "TrusteeTransactions", description = "Stellar and EVM transactions trustee is about to sign, decoded and described"))
)]
pub struct TrusteeTransactionsDoc;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/trustee-transactions", get(list).post(record))
        .route("/trustee-transactions/{chain_id}/{hash}", get(detail))
        .route(
            "/trustee-transactions/{chain_id}/{hash}/signed-hash",
            post(signed_hash),
        )
        .route(
            "/trustee-transactions/{chain_id}/{hash}/abandon",
            post(abandon_stellar),
        )
        .route("/trustee-evm-transactions", post(record_evm))
        .route("/trustee-evm-transactions/{record_id}", get(detail_evm))
        .route(
            "/trustee-evm-transactions/{record_id}/hash",
            post(reported_hash),
        )
        .route(
            "/trustee-evm-transactions/{record_id}/abandon",
            post(abandon),
        )
}

pub fn normalize_hash(raw: &str) -> Result<String, ApiError> {
    let hash = raw.trim().to_ascii_lowercase();
    let hash = hash.strip_prefix("0x").unwrap_or(&hash).to_owned();
    if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ApiError::BadRequest(
            "a transaction hash is 64 hex characters".to_owned(),
        ));
    }
    Ok(hash)
}

#[utoipa::path(
    post,
    path = "/v1/trustee-transactions",
    request_body = RecordRequest,
    responses(
        (status = 201, description = "Recorded", body = RecordResponse),
        (status = 200, description = "Already recorded; the existing record", body = RecordResponse),
        (status = 400, description = "Not a single contract call, malformed XDR, or a chain without trustee transactions"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "role_required: staff only"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeTransactions"
)]
async fn record(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Json(req): Json<RecordRequest>,
) -> Result<(StatusCode, Json<RecordResponse>), ApiError> {
    require(&claims, Action::StaffRead)?;
    let chain = state.stellar_tx.get(&req.chain_id).ok_or_else(|| {
        ApiError::BadRequest(format!(
            "chain {} has no Stellar trustee-transaction config",
            req.chain_id
        ))
    })?;
    let decoded = decode(&req.xdr, chain).map_err(ApiError::BadRequest)?;
    if let Some(existing) = repo::find(&state.pool, req.chain_id, &decoded.hash).await? {
        return Ok((StatusCode::OK, Json(response(existing))));
    }
    let (initiator_email, initiator_role) = initiator(&state, &claims).await?;
    let target = decoded.target;
    let row = repo::insert_or_get(
        &state.pool,
        &NewTrusteeTx {
            chain_id: req.chain_id,
            hash: decoded.hash,
            unsigned_xdr: req.xdr.trim().to_owned(),
            contract_address: decoded.call.contract_address,
            function: decoded.call.function,
            args: decoded.call.args,
            target_address: target.as_ref().map(|t| t.contract_address.clone()),
            target_function: target.as_ref().map(|t| t.function.clone()),
            target_args: target.map(|t| t.args),
            description: decoded.description,
            known: decoded.known,
            initiator_email,
            initiator_role,
            valid_until: decoded
                .valid_until
                .and_then(|t| chrono::DateTime::from_timestamp(t, 0)),
        },
    )
    .await?;
    Ok((StatusCode::CREATED, Json(response(row))))
}

async fn initiator(
    state: &AppState,
    claims: &Claims,
) -> Result<(Option<String>, String), ApiError> {
    let email = state
        .account_repo
        .find(claims.account_id)
        .await?
        .and_then(|a| a.email);
    let roles: Vec<&str> = SIGNING_ROLES
        .into_iter()
        .filter(|r| claims.has_role(r))
        .collect();
    let role = if roles.is_empty() {
        STAFF_ROLE.to_owned()
    } else {
        roles.join(",")
    };
    Ok((email, role))
}

fn response(row: TrusteeTxRow) -> RecordResponse {
    RecordResponse {
        hash: row.hash.clone(),
        record: row.into(),
    }
}

#[utoipa::path(
    get,
    path = "/v1/trustee-transactions",
    params(ListQuery),
    responses(
        (status = 200, description = "Newest first", body = TrusteeTransactionsResponse),
        (status = 400, description = "Unknown status, malformed hash, or bad page bounds"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "role_required: staff only"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeTransactions"
)]
async fn list(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Query(q): Query<ListQuery>,
) -> Result<Json<TrusteeTransactionsResponse>, ApiError> {
    require(&claims, Action::StaffRead)?;
    if let Some(s) = q.status.as_deref() {
        if !STATUSES.contains(&s) {
            return Err(ApiError::BadRequest(format!("unknown status `{s}`")));
        }
    }
    let hash = q
        .hash
        .as_deref()
        .filter(|h| !h.trim().is_empty())
        .map(normalize_hash)
        .transpose()?;
    let limit = q.limit.unwrap_or(DEFAULT_LIMIT);
    let offset = q.offset.unwrap_or(0);
    if !(1..=MAX_LIMIT).contains(&limit) || offset < 0 {
        return Err(ApiError::BadRequest(format!(
            "`limit` must be 1..={MAX_LIMIT} and `offset` >= 0"
        )));
    }
    let window = limit + offset;
    let stellar = repo::list(
        &state.pool,
        q.chain_id,
        q.status.as_deref(),
        hash.as_deref(),
        window,
        0,
    )
    .await?;
    let evm = evm_repo::list(
        &state.pool,
        q.chain_id,
        q.status.as_deref(),
        hash.as_deref(),
        window,
    )
    .await?;
    let mut items: Vec<TransactionItem> = stellar
        .into_iter()
        .map(|r| TransactionItem::Stellar(r.into()))
        .chain(evm.into_iter().map(|r| TransactionItem::Evm(r.into())))
        .collect();
    items.sort_by(|a, b| b.created_at().cmp(a.created_at()));
    let items = items
        .into_iter()
        .skip(usize::try_from(offset).unwrap_or(0))
        .take(usize::try_from(limit).unwrap_or(0))
        .collect();
    Ok(Json(TrusteeTransactionsResponse { items }))
}

#[utoipa::path(
    get,
    path = "/v1/trustee-transactions/{chain_id}/{hash}",
    params(("chain_id" = i64, Path), ("hash" = String, Path)),
    responses(
        (status = 200, description = "The record; an EVM one is found by its reported hash", body = TransactionItem),
        (status = 400, description = "Malformed hash"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "role_required: staff only"),
        (status = 404, description = "Not recorded"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeTransactions"
)]
async fn detail(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Path((chain_id, hash)): Path<(i64, String)>,
) -> Result<Json<TransactionItem>, ApiError> {
    require(&claims, Action::StaffRead)?;
    let hash = normalize_hash(&hash)?;
    if let Some(row) = repo::find(&state.pool, chain_id, &hash).await? {
        return Ok(Json(TransactionItem::Stellar(row.into())));
    }
    evm_repo::find_by_hash(&state.pool, chain_id, &hash)
        .await?
        .map(|r| Json(TransactionItem::Evm(r.into())))
        .ok_or_else(|| ApiError::NotFound(format!("no trustee transaction {hash}")))
}

#[utoipa::path(
    post,
    path = "/v1/trustee-transactions/{chain_id}/{hash}/signed-hash",
    params(("chain_id" = i64, Path), ("hash" = String, Path)),
    request_body = SignedHashRequest,
    responses(
        (status = 200, description = "The record; `signed_hash_mismatch` is set when the signed hash differs", body = TrusteeTransaction),
        (status = 400, description = "Malformed hash"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "role_required: staff only"),
        (status = 404, description = "Not recorded"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeTransactions"
)]
async fn signed_hash(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Path((chain_id, hash)): Path<(i64, String)>,
    Json(req): Json<SignedHashRequest>,
) -> Result<Json<TrusteeTransaction>, ApiError> {
    require(&claims, Action::StaffRead)?;
    let hash = normalize_hash(&hash)?;
    let signed = normalize_hash(&req.signed_hash)?;
    let not_found = || ApiError::NotFound(format!("no trustee transaction {hash}"));
    let row = if signed == hash {
        repo::find(&state.pool, chain_id, &hash).await?
    } else {
        repo::set_signed_hash_mismatch(&state.pool, chain_id, &hash, &signed).await?
    };
    Ok(Json(row.ok_or_else(not_found)?.into()))
}

#[utoipa::path(
    post,
    path = "/v1/trustee-transactions/{chain_id}/{hash}/abandon",
    params(("chain_id" = i64, Path), ("hash" = String, Path)),
    responses(
        (status = 200, description = "Abandoned; no longer counts as pending", body = TrusteeTransaction),
        (status = 400, description = "Malformed hash"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "role_required: staff only"),
        (status = 404, description = "Not recorded"),
        (status = 409, description = "The record is not pending"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeTransactions"
)]
async fn abandon_stellar(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Path((chain_id, hash)): Path<(i64, String)>,
) -> Result<Json<TrusteeTransaction>, ApiError> {
    require(&claims, Action::StaffRead)?;
    let hash = normalize_hash(&hash)?;
    let (email, _) = initiator(&state, &claims).await?;
    let by = email.unwrap_or_else(|| claims.account_id.to_string());
    let Some(row) = repo::abandon(&state.pool, chain_id, &hash, &by).await? else {
        let row = repo::find(&state.pool, chain_id, &hash)
            .await?
            .ok_or_else(|| ApiError::NotFound(format!("no trustee transaction {hash}")))?;
        return Err(ApiError::Conflict(format!(
            "the record is {}, not pending",
            row.status
        )));
    };
    tracing::info!(target: "audit", %hash, chain_id, abandoned_by = %by, "trustee Stellar transaction abandoned");
    Ok(Json(row.into()))
}

fn parse_address(what: &str, raw: &str) -> Result<Address, ApiError> {
    raw.trim()
        .parse()
        .map_err(|_| ApiError::BadRequest(format!("`{what}` is not an EVM address")))
}

#[utoipa::path(
    post,
    path = "/v1/trustee-evm-transactions",
    request_body = RecordEvmRequest,
    responses(
        (status = 201, description = "Recorded, status `not_on_chain`; there is no hash until the wallet reports one", body = RecordEvmResponse),
        (status = 200, description = "An identical call is pending: `pending` is true and the caller must not send again", body = RecordEvmResponse),
        (status = 400, description = "Not an EVM chain, bad address, calldata or value"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "role_required: staff only"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeTransactions"
)]
async fn record_evm(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Json(req): Json<RecordEvmRequest>,
) -> Result<(StatusCode, Json<RecordEvmResponse>), ApiError> {
    require(&claims, Action::StaffRead)?;
    if !state
        .chains
        .iter()
        .any(|c| c.chain_id == req.chain_id && c.kind == ChainKind::Evm)
    {
        return Err(ApiError::BadRequest(format!(
            "chain {} is not a configured EVM chain",
            req.chain_id
        )));
    }
    let vault = parse_address("vault_address", &req.vault_address)?;
    let to = parse_address("target", &req.target)?;
    let raw = req.calldata.trim();
    let data = hex::decode(raw.strip_prefix("0x").unwrap_or(raw))
        .map_err(|_| ApiError::BadRequest("`calldata` is not 0x-prefixed hex".to_owned()))?;
    let value = req
        .value
        .as_deref()
        .map_or(Ok(U256::ZERO), |v| v.trim().parse::<U256>())
        .map_err(|_| ApiError::BadRequest("`value` is not a decimal wei amount".to_owned()))?;
    let decoded = decode_evm(&EvmTxChain::from_env(req.chain_id), to, &data);
    let (initiator_email, initiator_role) = initiator(&state, &claims).await?;
    let target = decoded.target;
    let (row, pending) = evm_repo::record_or_get_pending(
        &state.pool,
        &NewTrusteeEvmTx {
            chain_id: req.chain_id,
            vault_address: vault.to_checksum(None),
            contract_address: to.to_checksum(None),
            calldata: format!("0x{}", hex::encode(&data)),
            value: value.to_string(),
            function: decoded.call.function,
            args: decoded.call.args,
            target_address: target.as_ref().map(|t| t.contract_address.clone()),
            target_function: target.as_ref().map(|t| t.function.clone()),
            target_args: target.map(|t| t.args),
            description: decoded.description,
            known: decoded.known,
            initiator_email,
            initiator_role,
        },
    )
    .await?;
    let code = if pending {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((
        code,
        Json(RecordEvmResponse {
            pending,
            record: row.into(),
        }),
    ))
}

async fn find_evm(state: &AppState, record_id: Uuid) -> Result<TrusteeEvmTxRow, ApiError> {
    evm_repo::find(&state.pool, record_id)
        .await?
        .ok_or_else(|| ApiError::NotFound(format!("no trustee EVM transaction {record_id}")))
}

#[utoipa::path(
    get,
    path = "/v1/trustee-evm-transactions/{record_id}",
    params(("record_id" = String, Path)),
    responses(
        (status = 200, description = "The record", body = TrusteeEvmTransaction),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "role_required: staff only"),
        (status = 404, description = "Not recorded"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeTransactions"
)]
async fn detail_evm(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Path(record_id): Path<Uuid>,
) -> Result<Json<TrusteeEvmTransaction>, ApiError> {
    require(&claims, Action::StaffRead)?;
    Ok(Json(find_evm(&state, record_id).await?.into()))
}

#[utoipa::path(
    post,
    path = "/v1/trustee-evm-transactions/{record_id}/hash",
    params(("record_id" = String, Path)),
    request_body = ReportedHashRequest,
    responses(
        (status = 200, description = "The record with the hash attached", body = TrusteeEvmTransaction),
        (status = 400, description = "Malformed hash"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "role_required: staff only"),
        (status = 404, description = "Not recorded"),
        (status = 409, description = "The hash belongs to another record, or this record has another hash"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeTransactions"
)]
async fn reported_hash(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Path(record_id): Path<Uuid>,
    Json(req): Json<ReportedHashRequest>,
) -> Result<Json<TrusteeEvmTransaction>, ApiError> {
    require(&claims, Action::StaffRead)?;
    let hash = normalize_hash(&req.hash)?;
    let row = find_evm(&state, record_id).await?;
    if row.reported_hash.as_deref() == Some(hash.as_str()) {
        return Ok(Json(row.into()));
    }
    let taken = || ApiError::Conflict(format!("hash 0x{hash} is already attached to a record"));
    if row.reported_hash.is_some() {
        return Err(ApiError::Conflict(
            "this record already has another hash".to_owned(),
        ));
    }
    if evm_repo::find_by_hash(&state.pool, row.chain_id, &hash)
        .await?
        .is_some()
    {
        return Err(taken());
    }
    match evm_repo::set_reported_hash(&state.pool, record_id, &hash).await {
        Ok(Some(row)) => Ok(Json(row.into())),
        Ok(None) => Err(ApiError::Conflict(
            "this record already has another hash".to_owned(),
        )),
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => Err(taken()),
        Err(e) => Err(e.into()),
    }
}

#[utoipa::path(
    post,
    path = "/v1/trustee-evm-transactions/{record_id}/abandon",
    params(("record_id" = String, Path)),
    responses(
        (status = 200, description = "Abandoned; the pending lock is released", body = TrusteeEvmTransaction),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "role_required: staff only"),
        (status = 404, description = "Not recorded"),
        (status = 409, description = "The record is not pending"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeTransactions"
)]
async fn abandon(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Path(record_id): Path<Uuid>,
) -> Result<Json<TrusteeEvmTransaction>, ApiError> {
    require(&claims, Action::StaffRead)?;
    let (email, _) = initiator(&state, &claims).await?;
    let by = email.unwrap_or_else(|| claims.account_id.to_string());
    let Some(row) = evm_repo::abandon(&state.pool, record_id, &by).await? else {
        let row = find_evm(&state, record_id).await?;
        return Err(ApiError::Conflict(format!(
            "the record is {}, not pending",
            row.status
        )));
    };
    tracing::info!(target: "audit", %record_id, chain_id = row.chain_id, abandoned_by = %by, "trustee EVM transaction abandoned");
    Ok(Json(row.into()))
}
