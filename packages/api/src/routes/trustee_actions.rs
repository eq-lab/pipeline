// Trustee actions signed by a Fordefi role vault: submit, list own, read own.
// spec: docs/product-specs/trustee-actions.md
use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use shared::chains::{validate_stellar_account, ChainKind};
use shared::trustee_actions::{
    allowed_roles, update_mutable_params, NewAction, TrusteeAction, TrusteeActionRepo,
};
use utoipa::{OpenApi, ToSchema};
use uuid::Uuid;

use crate::auth::{AuthClaims, SecurityAddon};
use crate::error::{is_unique_violation, ApiError};
use crate::AppState;

const LIST_LIMIT: i64 = 100;
const MAX_KEY_LEN: usize = 128;

#[derive(Debug, Deserialize, ToSchema)]
pub struct SubmitAction {
    pub chain_id: i64,
    #[serde(rename = "type")]
    pub action_type: String,
    #[schema(value_type = Object)]
    pub params: serde_json::Value,
    pub idempotency_key: String,
}

#[derive(OpenApi)]
#[openapi(
    paths(submit, list, get_one),
    components(schemas(SubmitAction)),
    modifiers(&SecurityAddon),
    tags((name = "TrusteeActions", description = "On-chain trustee actions signed by a Fordefi role vault"))
)]
pub struct TrusteeActionsDoc;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/trustee/actions", get(list).post(submit))
        .route("/trustee/actions/{id}", get(get_one))
}

fn not_configured(what: &str) -> ApiError {
    ApiError::ServiceUnavailable(format!("trustee actions are not configured: {what}"))
}

#[utoipa::path(
    post,
    path = "/v1/trustee/actions",
    request_body = SubmitAction,
    responses(
        (status = 202, description = "Recorded (or the caller's earlier action with the same idempotency_key); the worker sends it to Fordefi", body = Object),
        (status = 400, description = "Unknown type, invalid params or chain"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "The caller's current Fordefi roles do not allow this action"),
        (status = 409, description = "Another action on the same role vault is still open"),
        (status = 503, description = "FORDEFI_ROLES or the role's vault for the chain is missing"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeActions"
)]
async fn submit(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Json(body): Json<SubmitAction>,
) -> Result<(StatusCode, Json<TrusteeAction>), ApiError> {
    let bad = ApiError::BadRequest;
    let allowed = allowed_roles(&body.action_type)
        .ok_or_else(|| bad(format!("unknown action type {}", body.action_type)))?;
    update_mutable_params(&body.params).map_err(bad)?;
    let key = body.idempotency_key.trim();
    if key.is_empty() || key.len() > MAX_KEY_LEN {
        return Err(bad(format!(
            "idempotency_key must be 1 to {MAX_KEY_LEN} characters"
        )));
    }
    if !state
        .chains
        .iter()
        .any(|c| c.chain_id == body.chain_id && c.kind == ChainKind::Stellar)
    {
        return Err(bad(format!(
            "chain {} is not a configured Stellar chain",
            body.chain_id
        )));
    }
    if claims.chain_id.is_some() {
        return Err(ApiError::Forbidden(
            "trustee actions need an email sign-in".into(),
        ));
    }
    let config = state
        .fordefi_roles
        .as_ref()
        .ok_or_else(|| not_configured("FORDEFI_ROLES is not set"))?;
    let groups = shared::fordefi::memberships::fresh_groups(
        &state.pool,
        claims.account_id,
        config.max_age_secs,
    )
    .await?;
    let role = allowed
        .iter()
        .find(|r| config.holds(r, &groups))
        .ok_or_else(|| {
            ApiError::Forbidden(format!(
                "your Fordefi roles do not allow {}",
                body.action_type
            ))
        })?;
    let vault = config.roles[*role]
        .vaults
        .get(&body.chain_id)
        .ok_or_else(|| {
            not_configured(&format!(
                "role {role} has no vault on chain {}",
                body.chain_id
            ))
        })?;
    if Uuid::parse_str(&vault.vault_id).is_err()
        || validate_stellar_account("vault_address", &vault.vault_address).is_err()
    {
        return Err(not_configured(&format!(
            "role {role} on chain {} needs a Fordefi vault UUID and a G… address",
            body.chain_id
        )));
    }
    let action = TrusteeActionRepo::new(state.pool.clone())
        .submit(&NewAction {
            chain_id: body.chain_id,
            action_type: &body.action_type,
            params: &body.params,
            role,
            vault_id: &vault.vault_id,
            vault_address: &vault.vault_address,
            created_by: claims.account_id,
            idempotency_key: key,
        })
        .await
        .map_err(|e| {
            if is_unique_violation(&e) {
                ApiError::Conflict(format!(
                    "the {role} vault has an open action; wait until it ends"
                ))
            } else {
                e.into()
            }
        })?;
    Ok((StatusCode::ACCEPTED, Json(action)))
}

#[utoipa::path(
    get,
    path = "/v1/trustee/actions",
    responses(
        (status = 200, description = "The caller's own actions, newest first (at most 100)", body = Object),
        (status = 401, description = "Missing, invalid, or expired token"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeActions"
)]
async fn list(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<TrusteeAction>>, ApiError> {
    Ok(Json(
        TrusteeActionRepo::new(state.pool.clone())
            .list_by_creator(claims.account_id, LIST_LIMIT)
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/v1/trustee/actions/{id}",
    params(("id" = String, Path, description = "Action id")),
    responses(
        (status = 200, description = "The caller's action", body = Object),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 404, description = "No such action of the caller"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeActions"
)]
async fn get_one(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Path(id): Path<Uuid>,
) -> Result<Json<TrusteeAction>, ApiError> {
    TrusteeActionRepo::new(state.pool.clone())
        .get(id)
        .await?
        .filter(|a| a.created_by == claims.account_id)
        .map(Json)
        .ok_or_else(|| ApiError::NotFound("action not found".into()))
}
