// Trustee actions signed by a Fordefi role vault: submit, list own, list the role's in flight or scheduled, read own.
// spec: docs/product-specs/trustee-actions.md
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use shared::chains::{validate_stellar_account, ChainKind};
use shared::trustee_actions::{
    action_params, allowed_roles, validate_params, ActionParams, InFlightAction, NewAction,
    TrusteeAction, TrusteeActionRepo,
};
use utoipa::{IntoParams, OpenApi, ToSchema};
use uuid::Uuid;

use crate::auth::{AuthClaims, Claims, SecurityAddon};
use crate::error::ApiError;
use crate::fordefi_roles::{Access, FordefiRoles, RoleVault};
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
    paths(submit, list, in_flight, scheduled, get_one, rebuild, vaults),
    components(schemas(SubmitAction, HeldVault)),
    modifiers(&SecurityAddon),
    tags((name = "TrusteeActions", description = "On-chain trustee actions signed by a Fordefi role vault"))
)]
pub struct TrusteeActionsDoc;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/trustee/actions", get(list).post(submit))
        .route("/trustee/actions/in-flight", get(in_flight))
        .route("/trustee/actions/scheduled", get(scheduled))
        .route("/trustee/actions/{id}", get(get_one))
        .route("/trustee/actions/{id}/rebuild", post(rebuild))
        .route("/trustee/vaults", get(vaults))
}

fn not_configured(what: &str) -> ApiError {
    ApiError::ServiceUnavailable(format!("trustee actions are not configured: {what}"))
}

#[utoipa::path(
    post,
    path = "/v1/trustee/actions",
    request_body = SubmitAction,
    responses(
        (status = 202, description = "Recorded as queued (or the caller's earlier action with the same idempotency_key); the worker sends it to Fordefi when its vault is free", body = Object),
        (status = 400, description = "Unknown type, invalid params or chain"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "The caller's current Fordefi roles do not allow this action"),
        (status = 409, description = "draw_loan only: another draw_loan of the same metadata_uri and mode on the chain is open or done (a done schedule does not block a new schedule)"),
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
    validate_params(&body.action_type, &body.params).map_err(bad)?;
    let draw = match action_params(&body.action_type, &body.params) {
        Ok(ActionParams::DrawLoan(p)) => Some(p),
        _ => None,
    };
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
    let (config, role) =
        current_role(&state, &claims, allowed, &body.action_type, body.chain_id).await?;
    let vault = role_vault(config, role, body.chain_id)?;
    let repo = TrusteeActionRepo::new(state.pool.clone());
    let new = NewAction {
        chain_id: body.chain_id,
        action_type: &body.action_type,
        params: &body.params,
        role,
        vault_id: &vault.vault_id,
        vault_address: &vault.vault_address,
        created_by: claims.account_id,
        idempotency_key: key,
    };
    let action = match &draw {
        Some(p) => repo
            .submit_draw(&new, &p.metadata_uri)
            .await?
            .map_err(|id| {
                ApiError::Conflict(format!(
                    "a draw_loan of this metadata_uri is already open or done: action {id}"
                ))
            })?,
        None => repo.submit(&new).await?,
    };
    Ok((StatusCode::ACCEPTED, Json(action)))
}

/// The role's vault on the chain from the current config, checked to be usable.
fn role_vault<'a>(
    config: &'a FordefiRoles,
    role: &str,
    chain_id: i64,
) -> Result<&'a RoleVault, ApiError> {
    let vault = config.roles[role]
        .vaults
        .get(&chain_id)
        .ok_or_else(|| not_configured(&format!("role {role} has no vault on chain {chain_id}")))?;
    if Uuid::parse_str(&vault.vault_id).is_err()
        || validate_stellar_account("vault_address", &vault.vault_address).is_err()
    {
        return Err(not_configured(&format!(
            "role {role} on chain {chain_id} needs a Fordefi vault UUID and a G… address"
        )));
    }
    Ok(vault)
}

async fn fresh_access<'a>(
    state: &'a AppState,
    claims: &Claims,
) -> Result<(&'a FordefiRoles, Access), ApiError> {
    if claims.chain_id.is_some() {
        return Err(ApiError::Forbidden(
            "trustee actions need an email sign-in".into(),
        ));
    }
    let config = state
        .fordefi_roles
        .as_ref()
        .ok_or_else(|| not_configured("FORDEFI_ROLES is not set"))?;
    let access = crate::fordefi_roles::fresh_access(&state.pool, config, claims.account_id).await?;
    Ok((config, access))
}

async fn current_role<'a, 'r>(
    state: &'a AppState,
    claims: &Claims,
    allowed: &[&'r str],
    action_type: &str,
    chain_id: i64,
) -> Result<(&'a FordefiRoles, &'r str), ApiError> {
    let (config, access) = fresh_access(state, claims).await?;
    let role = allowed
        .iter()
        .find(|r| config.holds(r, &access, Some(chain_id)))
        .ok_or_else(|| {
            ApiError::Forbidden(format!("your Fordefi roles do not allow {action_type}"))
        })?;
    Ok((config, role))
}

#[utoipa::path(
    post,
    path = "/v1/trustee/actions/{id}/rebuild",
    params(("id" = String, Path, description = "Id of a rebuild_needed action")),
    responses(
        (status = 202, description = "A new queued action from the stored params, with rebuild_of set (or the existing rebuild)", body = Object),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "The caller's current Fordefi roles no longer allow this action"),
        (status = 404, description = "No such action of the caller"),
        (status = 409, description = "The action is not rebuild_needed"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeActions"
)]
async fn rebuild(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Path(id): Path<Uuid>,
) -> Result<(StatusCode, Json<TrusteeAction>), ApiError> {
    let repo = TrusteeActionRepo::new(state.pool.clone());
    let original = repo
        .get(id)
        .await?
        .filter(|a| a.created_by == claims.account_id)
        .ok_or_else(|| ApiError::NotFound("action not found".into()))?;
    let (config, role) = current_role(
        &state,
        &claims,
        &[original.role.as_str()],
        &original.action_type,
        original.chain_id,
    )
    .await?;
    let not_rebuildable = || {
        ApiError::Conflict(format!(
            "only a rebuild_needed action can be rebuilt; this one is {}",
            original.status
        ))
    };
    if original.status != "rebuild_needed" {
        return Err(not_rebuildable());
    }
    let vault = role_vault(config, role, original.chain_id)?;
    let action = repo
        .rebuild(id, &vault.vault_id, &vault.vault_address)
        .await?
        .ok_or_else(not_rebuildable)?;
    Ok((StatusCode::ACCEPTED, Json(action)))
}

#[derive(Debug, Serialize, ToSchema)]
pub struct HeldVault {
    pub role: String,
    pub chain_id: i64,
    pub vault_address: String,
}

#[utoipa::path(
    get,
    path = "/v1/trustee/vaults",
    responses(
        (status = 200, description = "The role vaults the caller's current Fordefi roles sign from", body = Vec<HeldVault>),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "Not an email sign-in"),
        (status = 503, description = "FORDEFI_ROLES is not set"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeActions"
)]
async fn vaults(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<HeldVault>>, ApiError> {
    let (config, access) = fresh_access(&state, &claims).await?;
    Ok(Json(
        config
            .roles
            .iter()
            .flat_map(|(role, r)| {
                r.vaults
                    .iter()
                    .filter(|(chain_id, _)| config.holds(role, &access, Some(**chain_id)))
                    .map(|(chain_id, v)| HeldVault {
                        role: role.clone(),
                        chain_id: *chain_id,
                        vault_address: v.vault_address.clone(),
                    })
            })
            .collect(),
    ))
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

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct InFlightQuery {
    pub chain_id: i64,
}

#[utoipa::path(
    get,
    path = "/v1/trustee/actions/in-flight",
    params(InFlightQuery),
    responses(
        (status = 200, description = "Every member's queued or Fordefi-held actions on the chain, of the roles the caller holds there, oldest first; without created_by and idempotency_key", body = Object),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "Not an email sign-in"),
        (status = 503, description = "FORDEFI_ROLES is not set"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeActions"
)]
async fn in_flight(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Query(q): Query<InFlightQuery>,
) -> Result<Json<Vec<InFlightAction>>, ApiError> {
    let roles = held_roles(&state, &claims, q.chain_id).await?;
    Ok(Json(
        TrusteeActionRepo::new(state.pool.clone())
            .in_flight(q.chain_id, &roles)
            .await?,
    ))
}

async fn held_roles<'a>(
    state: &'a AppState,
    claims: &Claims,
    chain_id: i64,
) -> Result<Vec<&'a str>, ApiError> {
    let (config, access) = fresh_access(state, claims).await?;
    Ok(config
        .roles
        .keys()
        .map(String::as_str)
        .filter(|r| config.holds(r, &access, Some(chain_id)))
        .collect())
}

#[utoipa::path(
    get,
    path = "/v1/trustee/actions/scheduled",
    params(InFlightQuery),
    responses(
        (status = 200, description = "Every member's done mode: schedule actions on the chain, of the roles the caller holds there, that no later done execute of the same call consumed, newest first (at most 100); shaped as in-flight", body = Object),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "Not an email sign-in"),
        (status = 503, description = "FORDEFI_ROLES is not set"),
    ),
    security(("bearer_auth" = [])),
    tag = "TrusteeActions"
)]
async fn scheduled(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Query(q): Query<InFlightQuery>,
) -> Result<Json<Vec<InFlightAction>>, ApiError> {
    let roles = held_roles(&state, &claims, q.chain_id).await?;
    // shortcut: at most 100 unconsumed schedules (cancelled or expired ones stay until then);
    // upgrade to the AccessManager schedule index of epic #1920 once it exists.
    Ok(Json(
        TrusteeActionRepo::new(state.pool.clone())
            .scheduled(q.chain_id, &roles, LIST_LIMIT)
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
