// spec: GitHub issue #2843 — record, decode and describe every Stellar transaction trustee signs.
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::{IntoParams, OpenApi, ToSchema};

use shared::trustee_tx_repo::{self as repo, NewTrusteeTx, TrusteeTxRow};

use crate::auth::{AuthClaims, SecurityAddon};
use crate::error::ApiError;
use crate::formatting::iso_utc;
use crate::policy::{require, Action, SIGNING_ROLES, STAFF_ROLE};
use crate::trustee_tx::decode;
use crate::AppState;

const STATUSES: [&str; 5] = ["not_on_chain", "executed", "failed", "expired", "unknown"];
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
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RecordResponse {
    pub hash: String,
    pub record: TrusteeTransaction,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TrusteeTransactionsResponse {
    pub items: Vec<TrusteeTransaction>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct ListQuery {
    /// `not_on_chain`, `executed`, `failed`, `expired` or `unknown`.
    pub status: Option<String>,
    /// Transaction hash; surrounding spaces and case are ignored.
    pub hash: Option<String>,
    /// Page size, 1..=200 (default 50).
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(OpenApi)]
#[openapi(
    paths(record, list, detail, signed_hash),
    components(schemas(
        RecordRequest,
        SignedHashRequest,
        TargetCall,
        TrusteeTransaction,
        RecordResponse,
        TrusteeTransactionsResponse
    )),
    modifiers(&SecurityAddon),
    tags((name = "TrusteeTransactions", description = "Stellar transactions trustee is about to sign, decoded and described"))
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
}

pub fn normalize_hash(raw: &str) -> Result<String, ApiError> {
    let hash = raw.trim().to_ascii_lowercase();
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
    let initiator_email = state
        .account_repo
        .find(claims.account_id)
        .await?
        .and_then(|a| a.email);
    let roles: Vec<&str> = SIGNING_ROLES
        .into_iter()
        .filter(|r| claims.has_role(r))
        .collect();
    let initiator_role = if roles.is_empty() {
        STAFF_ROLE.to_owned()
    } else {
        roles.join(",")
    };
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
    let rows = repo::list(
        &state.pool,
        q.status.as_deref(),
        hash.as_deref(),
        limit,
        offset,
    )
    .await?;
    Ok(Json(TrusteeTransactionsResponse {
        items: rows.into_iter().map(Into::into).collect(),
    }))
}

#[utoipa::path(
    get,
    path = "/v1/trustee-transactions/{chain_id}/{hash}",
    params(("chain_id" = i64, Path), ("hash" = String, Path)),
    responses(
        (status = 200, description = "The record", body = TrusteeTransaction),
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
) -> Result<Json<TrusteeTransaction>, ApiError> {
    require(&claims, Action::StaffRead)?;
    let hash = normalize_hash(&hash)?;
    let row = repo::find(&state.pool, chain_id, &hash)
        .await?
        .ok_or_else(|| ApiError::NotFound(format!("no trustee transaction {hash}")))?;
    Ok(Json(row.into()))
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
