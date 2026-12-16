// spec: docs/product-specs/api-authorization-fordefi-roles.md#behavior

use std::sync::Arc;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use axum::{Json, Router};
use serde::Deserialize;
use utoipa::ToSchema;

use shared::account_repo::Account;
use shared::email::render_verification_email;
use shared::login_attempt_repo::AttemptScope;
use shared::otp_repo::PURPOSE_EMAIL_VERIFICATION;

use super::password::{client_ip, normalize_email};
use crate::error::ApiError;
use crate::fordefi_roles::resolve_email_roles;
use crate::otp::{
    generate_code, hash_code, MAX_OTP_ATTEMPTS, OTP_RESEND_COOLDOWN_SECS, OTP_TTL_SECS,
};
use crate::password::{hash_password, validate_password_policy};
use crate::password_reset::{within_reset_request_limit, RESET_REQUEST_WINDOW_SECS};
use crate::AppState;

#[derive(Debug, Deserialize, ToSchema)]
pub struct TrusteeCodeRequest {
    pub email: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TrusteePasswordRequest {
    pub email: String,
    pub code: String,
    pub password: String,
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/auth/trustee/code", post(request_code))
        .route("/auth/trustee/password", post(set_password))
}

async fn eligible(state: &AppState, email: &str) -> Result<Option<Account>, sqlx::Error> {
    let Some(account) = state.account_repo.find_by_email(email).await? else {
        return Ok(None);
    };
    if !account.is_active() {
        tracing::warn!(account = %account.id, "trustee password setup refused: account suspended");
        return Ok(None);
    }
    let roles = resolve_email_roles(&state.pool, state.fordefi_roles.as_ref(), account.id).await?;
    if roles.is_empty() {
        tracing::warn!(account = %account.id, "trustee password setup refused: no current Fordefi role");
        return Ok(None);
    }
    Ok(Some(account))
}

#[utoipa::path(
    post,
    path = "/v1/auth/trustee/code",
    request_body = TrusteeCodeRequest,
    responses(
        (status = 202, description = "Accepted. Identical for every address; a code is emailed only to an active account with a current Fordefi role."),
        (status = 400, description = "Malformed email"),
        (status = 429, description = "Too many requests from this client address"),
    ),
    tag = "Auth"
)]
pub async fn request_code(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<TrusteeCodeRequest>,
) -> Result<StatusCode, ApiError> {
    let email = normalize_email(&req.email).map_err(ApiError::BadRequest)?;
    if let Some(ip) = client_ip(&headers) {
        let requests = state
            .login_attempt_repo
            .record(
                AttemptScope::PasswordResetIp,
                // Prefixed key: its own bucket, not shared with LP forgot-password (no new scope, so no migration).
                &format!("trustee:{ip}"),
                RESET_REQUEST_WINDOW_SECS,
            )
            .await?;
        if !within_reset_request_limit(requests) {
            return Err(ApiError::TooManyRequests(
                "too many requests — try again later".to_owned(),
            ));
        }
    }
    tokio::spawn(async move {
        if let Err(e) = send_code(&state, &email).await {
            tracing::error!(error = %e, "trustee passcode not sent");
        }
    });
    Ok(StatusCode::ACCEPTED)
}

async fn send_code(state: &AppState, email: &str) -> anyhow::Result<()> {
    let Some(account) = eligible(state, email).await? else {
        return Ok(());
    };
    let code = generate_code();
    let issued = state
        .otp_repo
        .issue_for(
            PURPOSE_EMAIL_VERIFICATION,
            account.id,
            &hash_code(account.id, &code),
            None,
            OTP_TTL_SECS,
            OTP_RESEND_COOLDOWN_SECS,
        )
        .await?;
    if issued {
        state
            .email_sender
            .send(&render_verification_email(email, &code))
            .await?;
    }
    Ok(())
}

#[utoipa::path(
    post,
    path = "/v1/auth/trustee/password",
    request_body = TrusteePasswordRequest,
    responses(
        (status = 204, description = "Password set and email verified; sessions issued before now are rejected"),
        (status = 400, description = "Password failing the policy"),
        (status = 401, description = "Wrong, expired or used code, or the address is not eligible"),
    ),
    tag = "Auth"
)]
pub async fn set_password(
    State(state): State<Arc<AppState>>,
    Json(req): Json<TrusteePasswordRequest>,
) -> Result<StatusCode, ApiError> {
    let email = normalize_email(&req.email).map_err(ApiError::BadRequest)?;
    validate_password_policy(&req.password).map_err(ApiError::BadRequest)?;
    let rejected = || ApiError::Unauthorized("invalid or expired code".to_owned());

    let password_hash = hash_password(&req.password).map_err(ApiError::Internal)?;
    let account = eligible(&state, &email).await?.ok_or_else(rejected)?;
    let stored = state
        .otp_repo
        .claim_attempt(account.id, MAX_OTP_ATTEMPTS)
        .await?
        .ok_or_else(rejected)?;
    if hash_code(account.id, req.code.trim()) != stored.code_hash {
        state.otp_repo.invalidate(stored.id).await?;
        return Err(rejected());
    }
    if !state
        .account_repo
        .set_password_consuming_code(account.id, stored.id, &password_hash)
        .await?
    {
        return Err(rejected());
    }
    tracing::info!(account = %account.id, "trustee password set");
    Ok(StatusCode::NO_CONTENT)
}
