//! Authorization endpoints (`/v1/auth/*`).
//!
//! Email credentials only. See `docs/product-specs/api-authorization.md`.
//!
//! * [`password`] — `POST /auth/signup`, `/auth/verify-otp`, `/auth/resend-otp`,
//!   `POST /auth/login`: LP self-serve email registration.
//! * [`password_reset`] — `POST /auth/forgot-password`, `/auth/reset-password`:
//!   recovery by a single-use emailed link.
//!
//! Every path ends at an `accounts` row and issues the same 24h ES256 JWT, which
//! carries `account_id`. Protected endpoints gate on the `AuthClaims` extractor
//! and authorize against that claim.

pub mod password;
pub mod password_reset;
pub mod trustee;

use std::sync::Arc;

use axum::routing::get;
use axum::{Json, Router};
use utoipa::OpenApi;

use crate::auth::{AuthClaims, Claims, SecurityAddon};
use crate::AppState;

/// OpenAPI doc bundle for the auth routes.
#[derive(OpenApi)]
#[openapi(
    paths(
        password::signup,
        password::verify_otp,
        password::resend_otp,
        password::login,
        password_reset::forgot_password,
        password_reset::reset_password,
        trustee::request_code,
        trustee::set_password,
        me,
    ),
    components(schemas(
        password::SignupRequest,
        password::VerifyOtpRequest,
        password::ResendOtpRequest,
        password::LoginRequest,
        password::TokenResponse,
        password_reset::ForgotPasswordRequest,
        password_reset::ResetPasswordRequest,
        trustee::TrusteeCodeRequest,
        trustee::TrusteePasswordRequest,
        Claims,
    )),
    modifiers(&SecurityAddon),
    tags((name = "Auth", description = "Email/password authorization"))
)]
pub struct AuthDoc;

pub fn router() -> Router<Arc<AppState>> {
    password::router()
        .merge(password_reset::router())
        .merge(trustee::router())
        .route("/auth/me", get(me))
}

#[utoipa::path(
    get,
    path = "/v1/auth/me",
    responses(
        (status = 200, description = "The session's claims, with the roles in force now", body = Claims),
        (status = 401, description = "Missing, invalid or expired token"),
        (status = 403, description = "account_suspended"),
    ),
    security(("bearer_auth" = [])),
    tag = "Auth"
)]
pub async fn me(AuthClaims(claims): AuthClaims) -> Json<Claims> {
    Json(claims)
}
