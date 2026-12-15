//! LP (KYB) API group (`/v1/lps/*`).
//!
//! Backs the custom KYB workflow (Issue #1267) and its review lifecycle
//! (Issue #1274). The surface is split by audience rather than by resource:
//!
//! **Owner** — `lps.owner_account_id` is UNIQUE, so the caller's JWT already
//! names exactly one LP and no id ever crosses the wire. `GET /v1/lps/me`
//! returns the record with its documents inline (each carrying a presigned
//! download URL); `POST /v1/lps/me` upserts the profile as JSON;
//! `POST /v1/lps/me/documents` appends files as `multipart/form-data`;
//! `DELETE /v1/lps/me/documents/{doc}` removes one; `GET
//! /v1/lps/me/link-address/challenge` and `POST /v1/lps/me/link-address/verify`
//! (`routes::lp_settlement_address`) link a settlement address per chain kind
//! by signed proof; `POST /v1/lps/me/submit` asks for review.
//!
//! Profile and documents are separate endpoints on purpose. They were one
//! request at first, which read as the smaller surface — but the profile is a
//! full replace and files are additive, so every upload also rewrote the
//! profile from whatever the client was holding. A second tab uploading a file
//! would silently revert an email change made in the first. Splitting them also
//! keeps the 100MB body limit off the endpoint used to correct a typo.
//!
//! **Trustee** — `GET /v1/lps` lists, `GET /v1/lps/{id}` reads one (documents
//! inline, same as `/me`), `POST /v1/lps/{id}/documents/{doc}/review` records
//! a document decision, and `POST /v1/lps/{id}/kyb` records the verdict on
//! the LP itself. A verdict mails the LP when its `notify_on_review` is set
//! (Issue #1378): best-effort after the decision is committed, addressed to
//! the owning account's verified email and falling back to
//! `lps.contact_email` only when that account has none — the LP row carries a
//! contact address that nothing verifies, so it is the fallback and never the
//! preference, and a failed account read skips the send rather than
//! retargeting it. `POST /v1/lps/{id}/documents/{doc}/review` deliberately
//! does not notify.
//!
//! Two rules govern every owner write, and both exist so that a decision can
//! never be detached from what it was made about:
//!
//! 1. [`KybStatus::allows_owner_writes`] freezes the profile and the documents
//!    while `UnderReview`, `Passed` or `Failed`; only `ChangesRequested`
//!    reopens them. It reads `kyb_status`; [`submit_my_lp`] and [`decide_kyb`]
//!    are what write it. Two things sit outside this freeze, because neither
//!    is evidence a decision was made about: the settlement address follows
//!    its own rule ([`KybStatus::allows_address_write`]) — open at
//!    `UnderReview`, where the profile freeze bites — and `notify_on_review`
//!    is exempt outright (spec § Review Notifications, Issue #1377): an LP
//!    frozen mid-review must still be able to opt in to hearing that review's
//!    outcome. [`upsert_my_lp`] narrows for the preference, via
//!    [`decide_upsert`], to "the profile as submitted matches what is
//!    stored" rather than lifting the freeze outright — see that function.
//!    `Failed` now closes both the profile and the address, for independent
//!    reasons neither expressed in terms of the other: the profile because
//!    the verdict is final, the address because the column is UNIQUE across
//!    LPs.
//! 2. A `Verified` document cannot be deleted, even when the LP as a whole is
//!    writable. That matters in `ChangesRequested`, where the LP reopens with
//!    some documents approved and only the rejected ones needing replacement,
//!    and it is also what [`review_document`]'s `UnderReview` precondition
//!    exists to protect — verifying a document early would pin it into a
//!    record still being assembled.
//!
//! Documents are **untyped**: no `doc_type`, no `subject`, no slots, no
//! versioning. Replacing a document is delete-then-upload.
//!
//! Settlement addresses are separate identities from the login one. They are
//! linked through the signed challenge/verify pair in
//! `routes::lp_settlement_address`, not by this module.

use std::str::FromStr;
use std::sync::Arc;

use axum::extract::{DefaultBodyLimit, Multipart, Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, OpenApi, ToSchema};
use uuid::Uuid;

use shared::bank_account::{
    self, account_last4, SettlementBankAccount, SettlementBankAccountInput,
};
use shared::email::{
    render_kyb_changes_requested_email, render_kyb_failed_email, render_kyb_passed_email,
    OutboundEmail, RejectedDocument,
};
use shared::kyb_document_repo::{DocumentStatus, KybDocumentRepo, KybDocumentRow};
use shared::lp_repo::{KybStatus, LpRow};
use shared::object_store::{extension_for, object_key, sniff_content_type, ACCEPTED_CONTENT_TYPES};

use crate::auth::{AuthClaims, Claims, SecurityAddon};
use crate::config::KybLimits;
use crate::error::ApiError;
use crate::formatting::{iso_utc, pending_bank_deposits_field};
use crate::policy::{require, Action};
use crate::routes::lp_bank_deposits::lp_id_for_payment_details;
use crate::AppState;

// ── DTOs ─────────────────────────────────────────────────────────────────────

/// One LP, with its documents inline. The documents ride along because every
/// caller that reads an LP wants them: the owner renders its onboarding state
/// from them, the trustee reviews them. A separate listing route would be one
/// round trip for no benefit.
#[derive(Debug, Serialize, ToSchema)]
pub struct LpResponse {
    #[schema(example = 42)]
    pub id: i64,
    #[schema(example = "Acme Trading Ltd")]
    pub legal_name: String,
    #[schema(example = "NL")]
    pub country: Option<String>,
    #[schema(example = "ops@acme.example")]
    pub contact_email: String,
    /// Replaceable at any status except `Failed` (signed link).
    pub stellar_address: Option<String>,
    /// ISO-8601 UTC.
    pub address_linked_at: Option<String>,
    pub stellar_signer_address: Option<String>,
    pub evm_address: Option<String>,
    pub evm_signer_address: Option<String>,
    pub evm_address_linked_at: Option<String>,
    /// `NotStarted` | `InProgress` | `UnderReview` | `ChangesRequested` |
    /// `Passed` | `Failed`.
    #[schema(example = "InProgress")]
    pub kyb_status: String,
    /// Whether the owner may still edit the profile and documents — the
    /// rendered form of [`KybStatus::allows_owner_writes`], so a client need
    /// not re-derive the rule to know whether to disable its form.
    /// `notify_on_review` is not governed by this flag; it is editable at any
    /// `kyb_status` (spec § Review Notifications).
    pub writable: bool,
    /// Whether the owner is emailed each trustee decision. Opt-in, `false` by
    /// default, and editable at any `kyb_status` — not gated by `writable`.
    pub notify_on_review: bool,
    /// ISO-8601 UTC. When the owner last submitted for review.
    pub kyb_submitted_at: Option<String>,
    /// ISO-8601 UTC. When the latest verdict was recorded.
    pub kyb_decided_at: Option<String>,
    /// The latest verdict's free-text reason, if the trustee gave one. Not
    /// `kyb_decided_by` — that identifies the deciding operator and is never
    /// returned to the LP owner.
    pub kyb_decision_reason: Option<String>,
    /// The account that registered this LP — the authorization key.
    #[schema(value_type = String)]
    pub owner_account_id: Uuid,
    /// The registering caller's wallet identity, when it registered by wallet.
    /// Both are `null` for an email signup — see the module doc.
    pub owner_chain_id: Option<i64>,
    pub owner_address: Option<String>,
    /// ISO-8601 UTC.
    pub created_at: String,
    pub documents: Vec<DocumentResponse>,
    #[schema(example = "1500.00")]
    pub pending_bank_deposits: Option<String>,
    /// Masked view of the LP's settlement bank account, `null` when none is on file.
    pub settlement_bank_account: Option<SettlementBankAccountSummary>,
    /// Every field of the account. Trustee responses only: the key is omitted for the owner.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settlement_bank_account_details: Option<SettlementBankAccountDetails>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SettlementBankAccountSummary {
    #[schema(example = "Acme Trading Ltd")]
    pub account_holder_name: String,
    #[schema(example = "Example Bank N.A.")]
    pub bank_name: String,
    /// Last 4 characters of the IBAN (else the account number); `null` when that identifier has 4 or fewer.
    #[schema(example = "7654")]
    pub account_last4: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct SettlementBankAccountDetails {
    pub account_holder_name: String,
    pub bank_name: String,
    #[schema(required = true, nullable)]
    pub bank_address: Option<String>,
    #[schema(required = true, nullable)]
    pub account_number: Option<String>,
    #[schema(required = true, nullable)]
    pub iban: Option<String>,
    #[schema(required = true, nullable)]
    pub swift_bic_code: Option<String>,
    #[schema(required = true, nullable)]
    pub routing_number: Option<String>,
}

impl std::fmt::Debug for SettlementBankAccountDetails {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SettlementBankAccountDetails")
            .finish_non_exhaustive()
    }
}

impl From<&SettlementBankAccount> for SettlementBankAccountDetails {
    fn from(a: &SettlementBankAccount) -> Self {
        Self {
            account_holder_name: a.account_holder_name.clone(),
            bank_name: a.bank_name.clone(),
            bank_address: a.bank_address.clone(),
            account_number: a.account_number.clone(),
            iban: a.iban.clone(),
            swift_bic_code: a.swift_bic_code.clone(),
            routing_number: a.routing_number.clone(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LpAudience {
    Owner,
    Trustee,
}

pub fn bank_account_views(
    account: Option<&SettlementBankAccount>,
    audience: LpAudience,
) -> (
    Option<SettlementBankAccountSummary>,
    Option<SettlementBankAccountDetails>,
) {
    let Some(a) = account else {
        return (None, None);
    };
    let summary = SettlementBankAccountSummary {
        account_holder_name: a.account_holder_name.clone(),
        bank_name: a.bank_name.clone(),
        account_last4: account_last4(a),
    };
    let details = (audience == LpAudience::Trustee).then(|| a.into());
    (Some(summary), details)
}

impl LpResponse {
    fn new(
        row: LpRow,
        documents: Vec<DocumentResponse>,
        pending_bank_deposits: Option<String>,
        audience: LpAudience,
    ) -> Self {
        let (settlement_bank_account, settlement_bank_account_details) =
            bank_account_views(row.settlement_bank_account.as_ref().map(|j| &j.0), audience);
        let writable = KybStatus::from_str(&row.kyb_status).is_ok_and(|s| s.allows_owner_writes());
        Self {
            id: row.id,
            legal_name: row.legal_name,
            country: row.country,
            contact_email: row.contact_email,
            stellar_address: row.stellar_address,
            address_linked_at: row.address_linked_at.as_ref().map(iso_utc),
            stellar_signer_address: row.stellar_signer_address,
            evm_address: row.evm_address,
            evm_signer_address: row.evm_signer_address,
            evm_address_linked_at: row.evm_address_linked_at.as_ref().map(iso_utc),
            kyb_status: row.kyb_status,
            writable,
            notify_on_review: row.notify_on_review,
            kyb_submitted_at: row.kyb_submitted_at.as_ref().map(iso_utc),
            kyb_decided_at: row.kyb_decided_at.as_ref().map(iso_utc),
            kyb_decision_reason: row.kyb_decision_reason,
            owner_account_id: row.owner_account_id,
            owner_chain_id: row.owner_chain_id,
            owner_address: row.owner_address,
            created_at: iso_utc(&row.created_at),
            documents,
            pending_bank_deposits,
            settlement_bank_account,
            settlement_bank_account_details,
        }
    }
}

/// Response for `GET /v1/lps`. The listing carries no documents — it is a
/// staff overview, and presigning every document of every LP would be wasted
/// work.
#[derive(Debug, Serialize, ToSchema)]
pub struct LpsResponse {
    pub lps: Vec<LpSummary>,
}

/// One LP without its documents, for the staff listing.
#[derive(Debug, Serialize, ToSchema)]
pub struct LpSummary {
    pub id: i64,
    pub legal_name: String,
    pub country: Option<String>,
    pub contact_email: String,
    pub stellar_address: Option<String>,
    pub address_linked_at: Option<String>,
    pub stellar_signer_address: Option<String>,
    pub evm_address: Option<String>,
    pub evm_signer_address: Option<String>,
    pub evm_address_linked_at: Option<String>,
    pub kyb_status: String,
    /// ISO-8601 UTC. Also orders and filters the trustee review queue, which
    /// is `GET /v1/lps` filtered to `UnderReview` client-side.
    pub kyb_submitted_at: Option<String>,
    /// ISO-8601 UTC.
    pub kyb_decided_at: Option<String>,
    #[schema(value_type = String)]
    pub owner_account_id: Uuid,
    /// ISO-8601 UTC.
    pub created_at: String,
}

impl From<LpRow> for LpSummary {
    fn from(row: LpRow) -> Self {
        Self {
            id: row.id,
            legal_name: row.legal_name,
            country: row.country,
            contact_email: row.contact_email,
            stellar_address: row.stellar_address,
            address_linked_at: row.address_linked_at.as_ref().map(iso_utc),
            stellar_signer_address: row.stellar_signer_address,
            evm_address: row.evm_address,
            evm_signer_address: row.evm_signer_address,
            evm_address_linked_at: row.evm_address_linked_at.as_ref().map(iso_utc),
            kyb_status: row.kyb_status,
            kyb_submitted_at: row.kyb_submitted_at.as_ref().map(iso_utc),
            kyb_decided_at: row.kyb_decided_at.as_ref().map(iso_utc),
            owner_account_id: row.owner_account_id,
            created_at: iso_utc(&row.created_at),
        }
    }
}

/// One KYB document. Untyped — `original_filename` is what identifies it.
#[derive(Debug, Serialize, ToSchema)]
pub struct DocumentResponse {
    #[schema(example = 118)]
    pub id: i64,
    #[schema(example = 42)]
    pub lp_id: i64,
    #[schema(example = "certificate-of-incorporation.pdf")]
    pub original_filename: String,
    #[schema(example = 284_512)]
    pub size_bytes: i64,
    #[schema(example = "application/pdf")]
    pub content_type: String,
    /// `Provided` | `Verified` | `Rejected`.
    #[schema(example = "Provided")]
    pub status: String,
    pub reject_reason: Option<String>,
    pub reviewed_by: Option<String>,
    /// ISO-8601 UTC.
    pub reviewed_at: Option<String>,
    /// ISO-8601 UTC.
    pub created_at: String,
    /// Presigned GET, valid for `shared::object_store::DOWNLOAD_URL_TTL`.
    /// `None` only if presigning failed, which is logged — a broken link on one
    /// document must not fail the whole read.
    pub download_url: Option<String>,
}

impl DocumentResponse {
    fn new(row: KybDocumentRow, download_url: Option<String>) -> Self {
        Self {
            id: row.id,
            lp_id: row.lp_id,
            original_filename: row.original_filename,
            size_bytes: row.size_bytes,
            content_type: row.content_type,
            status: row.status,
            reject_reason: row.reject_reason,
            reviewed_by: row.reviewed_by,
            reviewed_at: row.reviewed_at.as_ref().map(iso_utc),
            created_at: iso_utc(&row.created_at),
            download_url,
        }
    }
}

/// The outcome of one file in a multi-file upload. A batch reports per file
/// rather than failing whole: the files that stored are stored, and re-sending
/// them would duplicate them.
///
/// `id` and `error` are mutually exclusive — a stored file carries an id and no
/// error, a refused one the reverse. The rendered example shows both populated
/// because the generator fills every field; no real response does.
#[derive(Debug, Serialize, ToSchema)]
pub struct FileResult {
    #[schema(example = "certificate-of-incorporation.pdf")]
    pub filename: String,
    /// `201` when stored, `400` when the file was rejected, `409` when the LP
    /// entered review before it landed, `500` when storage failed.
    #[schema(example = 201, minimum = 100, maximum = 599)]
    pub status: u16,
    /// The document's id, when it stored. `null` otherwise.
    #[schema(example = 118)]
    pub id: Option<i64>,
    /// Why it was rejected, when it was. `null` otherwise.
    #[schema(example = json!(null))]
    pub error: Option<String>,
}

/// Response for `POST /v1/lps/me/documents`. Carries the refreshed LP so a
/// client can render the new document set without a second round trip.
#[derive(Debug, Serialize, ToSchema)]
pub struct UploadDocumentsResponse {
    pub lp: LpResponse,
    /// One entry per file part in the request, in order.
    pub files: Vec<FileResult>,
}

/// The staff decision in `POST /v1/lps/{id}/documents/{doc}/review`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, ToSchema)]
pub enum DocumentReviewDecision {
    Verified,
    Rejected,
}

/// Request body for `POST /v1/lps/{id}/documents/{doc}/review`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct DocumentReviewRequest {
    /// `Verified` or `Rejected`.
    pub decision: DocumentReviewDecision,
    /// Required when `decision = Rejected`; must be omitted/empty otherwise.
    #[serde(default)]
    pub reason: Option<String>,
}

/// Request body for `POST /v1/lps/me`.
///
/// The profile (`legal_name`, `country`, `contact_email`) is a full replace:
/// every field is taken as sent, and an absent `country` is stored as `NULL`.
/// That is unambiguous only because this endpoint carries nothing but the
/// profile — when it also carried files, every upload became a profile write
/// from whatever the client was holding. `notify_on_review` rides along but
/// is not part of that replace: absent means *do not change* (spec § Review
/// Notifications).
#[derive(Debug, Default, Deserialize, ToSchema)]
pub struct UpsertLpRequest {
    #[schema(example = "Acme Trading Ltd")]
    pub legal_name: String,
    #[serde(default)]
    #[schema(example = "NL", nullable)]
    pub country: Option<String>,
    #[schema(example = "ops@acme.example")]
    pub contact_email: String,
    /// Absent means *do not change*. Editable at any `kyb_status`, even a
    /// frozen one — see the module doc.
    #[serde(default)]
    #[schema(example = true, nullable)]
    pub notify_on_review: Option<bool>,
    /// USD settlement bank account for wire-outs. Absent or `null` means *do not change*;
    /// frozen with the KYB record at `UnderReview` / `Passed` / `Failed`.
    #[serde(default)]
    #[schema(nullable)]
    pub settlement_bank_account: Option<SettlementBankAccountInput>,
}

/// The `multipart/form-data` body of `POST /v1/lps/me/documents`.
///
/// Documentation only — the handler takes an [`Multipart`] extractor and never
/// deserializes this type. It exists so the OpenAPI document describes the real
/// wire format: without it Swagger UI renders the body as a single text box,
/// with no field inputs and no file picker.
///
/// `files` is declared as an array of binary strings, which is what makes
/// Swagger UI show a multi-file selector. The handler identifies a file by the
/// part carrying a `filename`, not by its name, so any part name works on the
/// wire — `files` is simply what this schema tells clients to send. Profile
/// fields do not belong here; they go to `POST /v1/lps/me` as JSON.
#[derive(ToSchema)]
pub struct UploadDocumentsForm {
    /// Supporting documents, appended to the LP's existing set — never
    /// replacing it. PDF, JPEG or PNG, decided by content rather than by the
    /// declared type or the file extension.
    ///
    /// Not optional, and deliberately a plain `Vec`: an `Option` renders as
    /// OpenAPI 3.1's `type: ["array", "null"]`, and Swagger UI does not reliably
    /// recognise that union as an array of files — which is what decides whether
    /// it shows a file picker or an unusable text box.
    #[schema(value_type = Vec<String>, format = Binary)]
    pub files: Vec<Vec<u8>>,
}

/// OpenAPI doc bundle for the LP routes.
#[derive(OpenApi)]
#[openapi(
    paths(
        list_lps,
        get_lp,
        get_my_lp,
        upsert_my_lp,
        upload_my_documents,
        delete_my_document,
        review_document,
        submit_my_lp,
        decide_kyb
    ),
    components(schemas(
        LpResponse,
        LpSummary,
        LpsResponse,
        DocumentResponse,
        FileResult,
        UpsertLpRequest,
        SettlementBankAccountInput,
        SettlementBankAccountSummary,
        SettlementBankAccountDetails,
        UploadDocumentsResponse,
        UploadDocumentsForm,
        DocumentReviewDecision,
        DocumentReviewRequest,
        KybDecision,
        KybDecisionRequest,
    )),
    modifiers(&SecurityAddon),
    tags((name = "Lps", description = "KYB: LP registration, documents, and settlement address linking"))
)]
pub struct LpsDoc;

// ── Router ───────────────────────────────────────────────────────────────────

/// `max_request_bytes` raises the body limit for the upload route **only** —
/// not even for the profile route beside it. axum's default is 2MB, which
/// everything else keeps; a 100MB ceiling anywhere it is not needed is just a
/// memory sink with a door on it.
pub fn router(limits: KybLimits) -> Router<Arc<AppState>> {
    Router::new()
        .route("/lps", get(list_lps))
        .route("/lps/me", get(get_my_lp).post(upsert_my_lp))
        .route(
            "/lps/me/documents",
            post(upload_my_documents).layer(DefaultBodyLimit::max(limits.max_request_bytes())),
        )
        .route("/lps/me/documents/{doc}", delete(delete_my_document))
        .route("/lps/me/submit", post(submit_my_lp))
        .route("/lps/{id}", get(get_lp))
        .route("/lps/{id}/documents/{doc}/review", post(review_document))
        .route("/lps/{id}/kyb", post(decide_kyb))
}

// ── Handlers: trustee ────────────────────────────────────────────────────────

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct LpsQuery {
    /// Wire matching: return only the LP the issued `PL-…` reference belongs to
    /// (`lps: []` when it was never issued). Case, hyphens and whitespace are ignored; a blank
    /// value is treated as absent and returns every LP.
    pub payment_details: Option<String>,
}

#[utoipa::path(
    get,
    path = "/v1/lps",
    params(LpsQuery),
    responses(
        (status = 200, description = "All registered LPs, newest first; with a non-blank `payment_details`, only the LP that reference was issued to", body = LpsResponse),
        (status = 400, description = "Malformed `payment_details`"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "role_required: the caller holds none of the accepted roles"),
    ),
    security(("bearer_auth" = [])),
    tag = "Lps"
)]
async fn list_lps(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Query(query): Query<LpsQuery>,
) -> Result<Json<LpsResponse>, ApiError> {
    require(&claims, Action::StaffRead)?;
    let lps = match query
        .payment_details
        .as_deref()
        .filter(|raw| !raw.trim().is_empty())
    {
        None => state.lp_repo.list().await?,
        Some(raw) => {
            match lp_id_for_payment_details(&state.lp_requested_bank_details_repo, raw).await? {
                None => Vec::new(),
                Some(lp_id) => state.lp_repo.find(lp_id).await?.into_iter().collect(),
            }
        }
    };
    Ok(Json(LpsResponse {
        lps: lps.into_iter().map(LpSummary::from).collect(),
    }))
}

/// Read one LP by id, with its documents and their download URLs. Trustee-only
/// — an owner reads its own record through [`get_my_lp`], which needs no id.
#[utoipa::path(
    get,
    path = "/v1/lps/{id}",
    params(("id" = i64, Path, description = "LP id")),
    responses(
        (status = 200, description = "The LP and its documents", body = LpResponse),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "role_required: the caller holds none of the accepted roles"),
        (status = 404, description = "No LP with this id"),
    ),
    security(("bearer_auth" = [])),
    tag = "Lps"
)]
async fn get_lp(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<Json<LpResponse>, ApiError> {
    require(&claims, Action::StaffRead)?;
    let lp = state
        .lp_repo
        .find(id)
        .await?
        .ok_or_else(|| ApiError::NotFound(format!("no LP with id {id}")))?;
    Ok(Json(with_documents(&state, lp, LpAudience::Trustee).await?))
}

/// Approve or reject an LP's document. Trustee-only, and only while the LP
/// itself is `UnderReview` ([`KybStatus::allows_document_review`]) — a
/// `Verified` document can never be deleted, so verifying one before the LP
/// is submitted would permanently pin it into a record its owner is still
/// assembling. A rejection must carry a non-empty `reason`; a verification
/// must not. Only a document currently `Provided` can be reviewed — reviewing
/// an already-decided one, or one whose LP is no longer `UnderReview`,
/// returns `409 Conflict`. Mirrors `routes::ramp::review_ramp_event`.
#[utoipa::path(
    post,
    path = "/v1/lps/{id}/documents/{doc}/review",
    params(
        ("id" = i64, Path, description = "LP id"),
        ("doc" = i64, Path, description = "kyb_documents.id"),
    ),
    request_body = DocumentReviewRequest,
    responses(
        (status = 200, description = "Decision recorded"),
        (status = 400, description = "Reject without a reason, or verify with one"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "role_required: the caller holds none of the accepted roles"),
        (status = 404, description = "No such document for this LP"),
        (status = 409, description = "Document is not awaiting review, or the LP is not UnderReview"),
    ),
    security(("bearer_auth" = [])),
    tag = "Lps"
)]
async fn review_document(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Path((id, doc)): Path<(i64, i64)>,
    Json(req): Json<DocumentReviewRequest>,
) -> Result<StatusCode, ApiError> {
    require(&claims, Action::ReviewDocument)?;

    let (status, reason) = resolve_document_review(&req).map_err(ApiError::BadRequest)?;

    let belongs_to_lp = state
        .kyb_document_repo
        .find(doc)
        .await?
        .is_some_and(|d| d.lp_id == id);
    if !belongs_to_lp {
        return Err(ApiError::NotFound(format!("no document {doc} for LP {id}")));
    }

    let lp = state.lp_repo.find(id).await?.ok_or_else(|| {
        ApiError::Internal(anyhow::anyhow!(
            "document {doc} references LP {id}, which does not exist"
        ))
    })?;
    let lp_status =
        KybStatus::from_str(&lp.kyb_status).map_err(|e| ApiError::Internal(anyhow::anyhow!(e)))?;
    if !lp_status.allows_document_review() {
        return Err(ApiError::Conflict(format!(
            "LP {id} is {lp_status} and its documents are not under review"
        )));
    }

    let reviewed = state
        .kyb_document_repo
        .review(doc, status, reason, &claims.sub)
        .await?;
    if !reviewed {
        return Err(ApiError::Conflict(format!(
            "document {doc} is not awaiting review, or LP {id} is no longer under review"
        )));
    }

    Ok(StatusCode::OK)
}

/// Record the trustee's verdict on an LP sitting at `UnderReview`. `Passed` is
/// refused unless every document is `Verified`; `ChangesRequested` and
/// `Failed` carry no such requirement. `reason` is optional on all three.
/// `Failed` also suspends the owning account, in the same transaction as the
/// status write ([`shared::lp_repo::LpRepo::decide_kyb`]).
///
/// No audit record is written: the verdict lives only in `kyb_decided_by` /
/// `kyb_decided_at` / `kyb_decision_reason` on the `lps` row, and a later
/// decision on the same LP overwrites this one with no trace anywhere. That
/// is a deliberate product decision (spec § KYB Review Lifecycle), not a gap.
#[utoipa::path(
    post,
    path = "/v1/lps/{id}/kyb",
    params(("id" = i64, Path, description = "LP id")),
    request_body = KybDecisionRequest,
    responses(
        (status = 200, description = "Verdict recorded", body = LpResponse),
        (status = 400, description = "Malformed body, or reason exceeds the length limit"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 403, description = "role_required: the caller holds none of the accepted roles"),
        (status = 404, description = "No LP with this id"),
        (status = 409, description = "The LP is not UnderReview, or Passed was requested with an unverified document"),
    ),
    security(("bearer_auth" = [])),
    tag = "Lps"
)]
async fn decide_kyb(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(req): Json<KybDecisionRequest>,
) -> Result<Json<LpResponse>, ApiError> {
    require(&claims, Action::DecideKyb)?;

    let (decision, reason) = resolve_kyb_decision(&req).map_err(ApiError::BadRequest)?;

    let lp = state
        .lp_repo
        .find(id)
        .await?
        .ok_or_else(|| ApiError::NotFound(format!("no LP with id {id}")))?;
    let status =
        KybStatus::from_str(&lp.kyb_status).map_err(|e| ApiError::Internal(anyhow::anyhow!(e)))?;
    if !status.may_transition_to(decision) {
        return Err(ApiError::Conflict(format!(
            "an LP in {status} cannot be moved to {decision}"
        )));
    }

    if decision == KybStatus::Passed {
        let docs = documents_for_check(&state, id).await?;
        pass_blockers(&docs).map_err(ApiError::Conflict)?;
    }

    if !state
        .lp_repo
        .decide_kyb(id, decision, reason, &claims.sub)
        .await?
    {
        return Err(ApiError::Conflict(
            "this LP is no longer awaiting review".to_owned(),
        ));
    }

    let row = state.lp_repo.find(id).await?.ok_or_else(|| {
        ApiError::Internal(anyhow::anyhow!(
            "LP {id} vanished immediately after decide_kyb"
        ))
    })?;
    let docs = state.kyb_document_repo.list_for_lp(id).await?;

    if row.notify_on_review {
        match state.account_repo.find(row.owner_account_id).await {
            Ok(Some(account)) => {
                let account_email = account
                    .email
                    .as_deref()
                    .filter(|_| account.is_email_verified());
                let rejected = rejected_documents(&docs);
                let email = kyb_decision_email(
                    decision_recipient(account_email, &row.contact_email),
                    &row.legal_name,
                    req.decision,
                    row.kyb_decision_reason.as_deref(),
                    &rejected,
                );
                if let Err(e) = state.email_sender.send(&email).await {
                    tracing::warn!(lp = id, error = %e, "could not send the KYB decision email");
                }
            }
            Ok(None) => tracing::warn!(
                lp = id,
                "no account for this LP's owner — KYB decision email not sent"
            ),
            Err(e) => tracing::warn!(
                lp = id,
                error = %e,
                "could not read the owning account — KYB decision email not sent"
            ),
        }
    }

    Ok(Json(
        with_documents_rows(&state, row, docs, LpAudience::Trustee).await?,
    ))
}

// ── Handlers: owner ──────────────────────────────────────────────────────────

/// The caller's own LP, with its documents and their download URLs.
///
/// `404` is meaningful here rather than an error: it is how a freshly verified
/// account (no LP yet) is told apart from one mid-KYB, which is what lets the
/// frontend route between "register your entity" and "account in review".
#[utoipa::path(
    get,
    path = "/v1/lps/me",
    responses(
        (status = 200, description = "The caller's LP and its documents", body = LpResponse),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 404, description = "This account has not registered an LP yet"),
    ),
    security(("bearer_auth" = [])),
    tag = "Lps"
)]
async fn get_my_lp(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
) -> Result<Json<LpResponse>, ApiError> {
    let lp = my_lp(&claims, &state).await?;
    Ok(Json(with_documents(&state, lp, LpAudience::Owner).await?))
}

/// Register or update the caller's LP.
///
/// JSON, profile only — documents go to [`upload_my_documents`]. The profile
/// is a full replace: every field is taken as sent, and an absent `country`
/// clears the column. Deliberately separate from uploading, because combining
/// them made every upload also rewrite the profile from whatever the client
/// happened to be holding, which silently reverted edits made elsewhere.
///
/// `notify_on_review` is not part of that replace and is not frozen with the
/// rest of the record: a frozen LP whose submitted profile matches what is
/// stored still has its preference written (spec § Review Notifications). The
/// narrowing is stated once as [`decide_upsert`] and restated in
/// [`shared::lp_repo::LpRepo::upsert_by_owner_account_id`]'s SQL predicate,
/// which is what actually enforces it against a trustee freezing the record
/// between this handler's read and its write.
#[utoipa::path(
    post,
    path = "/v1/lps/me",
    request_body = UpsertLpRequest,
    responses(
        (status = 200, description = "LP updated, or only notify_on_review updated", body = LpResponse),
        (status = 201, description = "LP registered", body = LpResponse),
        (status = 400, description = "legal_name or contact_email empty, a field over its length limit, or an invalid settlement_bank_account (the message names the field, never the value)"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 409, description = "The LP is frozen and the submitted profile or settlement bank account differs from the stored one"),
    ),
    security(("bearer_auth" = [])),
    tag = "Lps"
)]
async fn upsert_my_lp(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Json(req): Json<UpsertLpRequest>,
) -> Result<Response, ApiError> {
    let profile = validate_profile(&req)?;

    // The early exit is for a clear refusal that can name the current status;
    // the DB predicate below is what actually enforces the narrowed freeze,
    // because a trustee may freeze the record between this read and that write.
    if let Some(lp) = state
        .lp_repo
        .find_by_owner_account_id(claims.account_id)
        .await?
    {
        let writable = KybStatus::from_str(&lp.kyb_status)
            .map_err(|e| ApiError::Internal(anyhow::anyhow!(e)))?
            .allows_owner_writes();
        if decide_upsert(Some(StoredProfile::from(&lp)), writable, &profile)
            == UpsertOutcome::Refuse
        {
            return Err(ApiError::Conflict(format!(
                "this LP is {} and its profile and settlement bank account can no longer be changed; \
                 notify_on_review may still be updated",
                lp.kyb_status
            )));
        }
    }

    let (lp_id, created) = state
        .lp_repo
        .upsert_by_owner_account_id(
            profile.legal_name,
            profile.country,
            profile.contact_email,
            claims.account_id,
            claims.chain_id,
            claims.chain_id.map(|_| claims.sub.as_str()),
            req.notify_on_review,
            profile.bank_account.as_ref(),
        )
        .await?
        .ok_or_else(|| {
            ApiError::Conflict(
                "this LP was frozen before the change was applied, and the submitted profile or \
                 settlement bank account differs from the stored one"
                    .to_owned(),
            )
        })?;

    let lp = state.lp_repo.find(lp_id).await?.ok_or_else(|| {
        ApiError::Internal(anyhow::anyhow!(
            "LP {lp_id} vanished immediately after upsert"
        ))
    })?;
    let status = if created {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok((
        status,
        Json(with_documents(&state, lp, LpAudience::Owner).await?),
    )
        .into_response())
}

/// Append documents to the caller's LP.
///
/// `multipart/form-data`, files only — every part carrying a filename is a
/// document. **Additive**: files append to the LP's set and never replace it,
/// so this can be called as many times as the per-LP cap allows. Removing one
/// is [`delete_my_document`]; there is no replace.
///
/// Files are stored one at a time, so a file that fails validation is reported
/// against itself in `files` and cannot roll back the ones already stored or
/// orphan an object.
#[utoipa::path(
    post,
    path = "/v1/lps/me/documents",
    request_body(content = UploadDocumentsForm, content_type = "multipart/form-data"),
    responses(
        (status = 201, description = "Every file stored", body = UploadDocumentsResponse),
        (status = 207, description = "At least one file was rejected — see `files`", body = UploadDocumentsResponse),
        (status = 400, description = "Malformed multipart, or every file was rejected"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 404, description = "This account has not registered an LP yet"),
        (status = 409, description = "KYB is UnderReview or Passed, or the request would exceed the per-LP document cap"),
        (status = 413, description = "A file exceeds KYB_MAX_DOCUMENT_BYTES, or the request carries too many files"),
    ),
    security(("bearer_auth" = [])),
    tag = "Lps"
)]
async fn upload_my_documents(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    multipart: Multipart,
) -> Result<Response, ApiError> {
    let limits = state.kyb_limits;

    // Refuse a frozen LP before reading the body, not after. Draining first
    // would buffer up to max_files × max_document_bytes only to discard it, so
    // a frozen record would be the cheapest way to tie up API memory.
    let lp = my_lp(&claims, &state).await?;
    guard_writable(&lp)?;

    let files = read_files(multipart, limits).await?;

    // Only files that would actually be stored count against the cap. Counting
    // the rejected ones too would let a single unsupported attachment turn a
    // request that fits into a 409 that stores nothing.
    let incoming = files.iter().filter(|f| f.verdict.is_ok()).count();
    let held = state.kyb_document_repo.count_for_lp(lp.id).await?;
    check_document_cap(held, incoming, limits.max_documents_per_lp)?;

    let mut results = Vec::with_capacity(files.len());
    for file in files {
        results.push(store_one(&state, lp.id, file).await);
    }

    let refreshed = state.lp_repo.find(lp.id).await?.ok_or_else(|| {
        ApiError::Internal(anyhow::anyhow!("LP {} vanished during upload", lp.id))
    })?;
    let body = UploadDocumentsResponse {
        lp: with_documents(&state, refreshed, LpAudience::Owner).await?,
        files: results,
    };

    Ok((upload_status(&body.files), Json(body)).into_response())
}

/// Remove one of the caller's documents — the object in Spaces and the row.
///
/// This is also how a document is replaced: with no types and no slots, there
/// is nothing to supersede, so a correction is delete-then-upload.
///
/// A `Verified` document is refused even while the LP is writable, so a passed
/// KYB always refers to the bytes that earned it.
#[utoipa::path(
    delete,
    path = "/v1/lps/me/documents/{doc}",
    params(("doc" = i64, Path, description = "kyb_documents.id")),
    responses(
        (status = 204, description = "Deleted"),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 404, description = "No such document for the caller's LP"),
        (status = 409, description = "KYB is UnderReview or Passed, or the document is Verified"),
    ),
    security(("bearer_auth" = [])),
    tag = "Lps"
)]
async fn delete_my_document(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
    Path(doc): Path<i64>,
) -> Result<StatusCode, ApiError> {
    let lp = my_lp(&claims, &state).await?;
    guard_writable(&lp)?;

    let row = state
        .kyb_document_repo
        .find(doc)
        .await?
        .filter(|d| d.lp_id == lp.id)
        .ok_or_else(|| ApiError::NotFound(format!("no document {doc} for this LP")))?;

    if row.is_verified() {
        return Err(ApiError::Conflict(format!(
            "document {doc} has been verified and can no longer be deleted"
        )));
    }

    // The row goes first: it is the source of truth, and its `status <>
    // 'Verified'` predicate is what closes the race against a concurrent
    // review. A failure to remove the object afterwards leaves an unreferenced
    // blob, which is wasted storage rather than a correctness problem.
    // The `Verified` case was already ruled out above, so a miss here means the
    // row went away concurrently — a double-click or a retried request. Saying
    // "it has been verified" would be wrong and would send a client down the
    // wrong branch.
    if !state.kyb_document_repo.delete(doc).await? {
        return Err(ApiError::NotFound(format!("no document {doc} for this LP")));
    }
    if let Err(e) = state.object_store.delete(&row.file_ref).await {
        tracing::warn!(
            document = doc,
            key = %row.file_ref,
            error = %e,
            "deleted kyb_documents row but could not remove its object"
        );
    }

    Ok(StatusCode::NO_CONTENT)
}

/// Submit the caller's LP for trustee review. Legal only from `NotStarted` or
/// `ChangesRequested` ([`KybStatus::SUBMITTABLE`]) — **not** `InProgress`,
/// which is writable but unreachable and therefore never submittable. Refused
/// unless the LP holds at least one document and none is `Rejected`; the
/// refusal names the offending ids.
#[utoipa::path(
    post,
    path = "/v1/lps/me/submit",
    responses(
        (status = 200, description = "Submitted for review", body = LpResponse),
        (status = 401, description = "Missing, invalid, or expired token"),
        (status = 404, description = "This account has not registered an LP yet"),
        (status = 409, description = "Not eligible for submission — wrong status, no documents, or a Rejected document is still present"),
    ),
    security(("bearer_auth" = [])),
    tag = "Lps"
)]
async fn submit_my_lp(
    AuthClaims(claims): AuthClaims,
    State(state): State<Arc<AppState>>,
) -> Result<Json<LpResponse>, ApiError> {
    let lp = my_lp(&claims, &state).await?;

    let status =
        KybStatus::from_str(&lp.kyb_status).map_err(|e| ApiError::Internal(anyhow::anyhow!(e)))?;
    if !status.may_transition_to(KybStatus::UnderReview) {
        return Err(ApiError::Conflict(format!(
            "this LP is {status} and cannot be submitted for review"
        )));
    }

    let docs = documents_for_check(&state, lp.id).await?;
    submit_blockers(&docs).map_err(ApiError::Conflict)?;

    if !state.lp_repo.submit_for_review(lp.id).await? {
        return Err(ApiError::Conflict(
            "this LP is no longer eligible for review".to_owned(),
        ));
    }

    let row = state.lp_repo.find(lp.id).await?.ok_or_else(|| {
        ApiError::Internal(anyhow::anyhow!(
            "LP {} vanished immediately after submitting",
            lp.id
        ))
    })?;
    Ok(Json(with_documents(&state, row, LpAudience::Owner).await?))
}

// ── Upload plumbing ──────────────────────────────────────────────────────────

/// One accepted file part, held in memory between parsing and storage.
struct UploadedFile {
    filename: String,
    bytes: Vec<u8>,
    /// `Err` carries why the file was rejected; the part is still reported so
    /// the caller learns which of its files failed and why.
    verdict: Result<&'static str, String>,
}

/// Map a multipart parsing failure to the right status.
///
/// axum reports "the body exceeded the configured limit" and "this body is not
/// valid multipart" through the same error type, and its own `status()` is what
/// tells them apart. Without this both answer `400`, so a caller whose upload is
/// simply too large is told its encoding is broken — and the `413` this
/// endpoint documents would never be returned.
fn multipart_error(context: &str, e: &axum::extract::multipart::MultipartError) -> ApiError {
    if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
        return ApiError::PayloadTooLarge(format!("{context} exceeds the upload size limit"));
    }
    ApiError::BadRequest(format!("{context}: {e}"))
}

/// Drain the multipart body into file parts.
///
/// Rejects the whole request only for things that make it unprocessable — a
/// malformed body, or more file parts than `max_files_per_request`. A single
/// unacceptable file (wrong type, too large) is recorded as a per-file verdict
/// instead, so one bad attachment cannot discard the files beside it.
async fn read_files(
    mut multipart: Multipart,
    limits: KybLimits,
) -> Result<Vec<UploadedFile>, ApiError> {
    let mut files: Vec<UploadedFile> = Vec::new();

    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| multipart_error("malformed multipart body", &e))?
    {
        let name = field.name().unwrap_or_default().to_owned();
        let filename = field.file_name().map(str::to_owned);

        // This endpoint carries no text fields — the profile lives on
        // `POST /v1/lps/me`. A stray text part is tolerated rather than
        // rejected, but still drained against a ceiling: `Field::text` buffers
        // the whole part, and this route's body limit is 100MB, so an unbounded
        // read of a part we then discard would let one request pin that much
        // heap.
        let Some(filename) = filename else {
            drop(read_text_field(&mut field, &name).await?);
            continue;
        };

        // An unfilled `<input type="file">` is still submitted, as a part with
        // an empty filename and no body. Treating it as a document would put a
        // bogus "file is empty" rejection in `files[]` and downgrade an
        // otherwise clean profile edit to 207.
        if filename.trim().is_empty() {
            let mut empty = true;
            while let Some(chunk) = field
                .chunk()
                .await
                .map_err(|e| multipart_error("unreadable file part", &e))?
            {
                if !chunk.is_empty() {
                    empty = false;
                }
            }
            if empty {
                continue;
            }
            return Err(ApiError::BadRequest(
                "a file part carries no filename".to_owned(),
            ));
        }

        if files.len() >= limits.max_files_per_request {
            return Err(ApiError::PayloadTooLarge(format!(
                "at most {} files may be uploaded per request",
                limits.max_files_per_request
            )));
        }

        files.push(read_file(&mut field, filename, limits).await?);
    }

    Ok(files)
}

/// Read a text part, refusing one larger than [`MAX_TEXT_FIELD_BYTES`].
///
/// Chunked for the same reason files are: `Field::text` would buffer the whole
/// part before its size could be judged, and the limit that admitted it is the
/// whole-request one.
async fn read_text_field(
    field: &mut axum::extract::multipart::Field<'_>,
    name: &str,
) -> Result<String, ApiError> {
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = field
        .chunk()
        .await
        .map_err(|e| multipart_error(&format!("unreadable `{name}` field"), &e))?
    {
        if buf.len().saturating_add(chunk.len()) > MAX_TEXT_FIELD_BYTES {
            return Err(ApiError::PayloadTooLarge(format!(
                "`{name}` exceeds {MAX_TEXT_FIELD_BYTES} bytes"
            )));
        }
        buf.extend_from_slice(&chunk);
    }
    String::from_utf8(buf).map_err(|_| ApiError::BadRequest(format!("`{name}` is not valid UTF-8")))
}

/// Trim a client-supplied filename to something storable.
///
/// Counts characters rather than bytes, like the profile bounds, so a non-Latin
/// name is not cut to a third of the advertised length. Truncating rather than
/// rejecting: an over-long filename is cosmetic, and refusing an otherwise valid
/// document over it would be a worse trade.
fn truncate_filename(filename: &str) -> String {
    let trimmed = filename.trim();
    if trimmed.chars().count() <= MAX_FILENAME_LEN {
        return trimmed.to_owned();
    }
    trimmed.chars().take(MAX_FILENAME_LEN).collect()
}

/// Drain one file part, refusing to hold more than the per-file limit.
///
/// Read in chunks rather than via `Field::bytes` because that would buffer the
/// whole part before the size could be checked — and the body limit that
/// admitted the request is the *batch* ceiling, so a single part is allowed to
/// arrive far larger than any one file may be. Once the limit is passed the
/// remainder is drained and discarded: the verdict is already decided, but the
/// connection still has to be read to reach the parts that follow.
async fn read_file(
    field: &mut axum::extract::multipart::Field<'_>,
    filename: String,
    limits: KybLimits,
) -> Result<UploadedFile, ApiError> {
    // `original_filename` is unbounded TEXT, is echoed back in every read of
    // the LP, and arrives in a multipart part header — which multer does not
    // bound — so it needs the same ceiling the profile fields got.
    let filename = truncate_filename(&filename);
    let mut bytes: Vec<u8> = Vec::new();
    let mut total: usize = 0;
    let mut oversized = false;

    while let Some(chunk) = field
        .chunk()
        .await
        .map_err(|e| multipart_error(&format!("unreadable file `{filename}`"), &e))?
    {
        total = total.saturating_add(chunk.len());
        if total > limits.max_document_bytes {
            oversized = true;
            bytes = Vec::new();
            continue;
        }
        bytes.extend_from_slice(&chunk);
    }

    if oversized {
        return Ok(UploadedFile {
            filename,
            bytes: Vec::new(),
            verdict: Err(format!(
                "file is {total} bytes; the limit is {}",
                limits.max_document_bytes
            )),
        });
    }

    Ok(inspect_file(filename, bytes))
}

/// Decide whether one uploaded part is acceptable.
///
/// The declared `Content-Type` is ignored entirely: it is attacker-controlled,
/// so the leading bytes are what decide. Size is checked here rather than in
/// the extractor because the per-file limit is smaller than the per-request
/// body limit that admitted it.
fn inspect_file(filename: String, bytes: Vec<u8>) -> UploadedFile {
    // Size is not re-checked here: `read_file` aborts past the limit while
    // draining and never reaches this, which is the only caller.
    let verdict = if bytes.is_empty() {
        Err("file is empty".to_owned())
    } else {
        sniff_content_type(&bytes).ok_or_else(|| {
            format!(
                "unsupported file type — accepted types are {}",
                ACCEPTED_CONTENT_TYPES.join(", ")
            )
        })
    };

    UploadedFile {
        filename,
        bytes,
        verdict,
    }
}

/// Store one accepted file and record it, or report why it was refused.
///
/// The object goes to Spaces before the row is written: a row pointing at an
/// object that does not exist would render as a broken download, whereas an
/// object with no row is invisible and merely wasted.
///
/// A storage or database failure is reported against *this file* rather than
/// raised, because by the time it happens earlier files in the batch are
/// already stored. Failing the request would answer `500` while silently having
/// committed half the upload; a `500` entry in `files` tells the caller exactly
/// which files to retry.
async fn store_one(state: &AppState, lp_id: i64, file: UploadedFile) -> FileResult {
    let refused = |status: StatusCode, error: String| FileResult {
        filename: file.filename.clone(),
        status: status.as_u16(),
        id: None,
        error: Some(error),
    };

    let content_type = match file.verdict {
        Ok(content_type) => content_type,
        Err(ref error) => return refused(StatusCode::BAD_REQUEST, error.clone()),
    };

    let extension = extension_for(content_type).unwrap_or("bin");
    let key = object_key(lp_id, Uuid::new_v4(), extension);
    let size_bytes = file.bytes.len() as i64;

    if let Err(e) = state.object_store.put(&key, content_type, file.bytes).await {
        tracing::error!(lp = lp_id, key = %key, error = %e, "could not store a KYB document");
        return refused(
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not be stored — try uploading it again".to_owned(),
        );
    }

    let insert = async {
        let mut conn = state.pool.acquire().await?;
        KybDocumentRepo::insert(
            &mut conn,
            lp_id,
            &key,
            &file.filename,
            size_bytes,
            content_type,
        )
        .await
    }
    .await;

    match insert {
        // The LP was frozen between the profile write and this file landing.
        // The object is already in the bucket with nothing pointing at it, so
        // clean it up as in the error arm below.
        Ok(None) => {
            if let Err(cleanup) = state.object_store.delete(&key).await {
                tracing::warn!(key = %key, error = %cleanup, "could not clean up an unreferenced object");
            }
            refused(
                StatusCode::CONFLICT,
                "this LP entered review before the file was recorded".to_owned(),
            )
        }
        Ok(Some(id)) => FileResult {
            filename: file.filename,
            status: StatusCode::CREATED.as_u16(),
            id: Some(id),
            error: None,
        },
        Err(e) => {
            // The object is already in the bucket with nothing pointing at it.
            // Unreferenced, so invisible to every reader — a storage leak, not a
            // correctness problem. Best-effort removal keeps it from accruing.
            tracing::error!(lp = lp_id, key = %key, error = %e, "could not record a stored KYB document");
            if let Err(cleanup) = state.object_store.delete(&key).await {
                tracing::warn!(key = %key, error = %cleanup, "could not clean up an unreferenced object");
            }
            refused(
                StatusCode::INTERNAL_SERVER_ERROR,
                "could not be recorded — try uploading it again".to_owned(),
            )
        }
    }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/// The caller's LP, or `404`. Replaces the old `lp_owner_guard`: with the owner
/// routes keyed on `/me`, ownership is not something to check after the fact —
/// the lookup is by `owner_account_id`, so a caller can only ever reach its own.
pub(crate) async fn my_lp(claims: &Claims, state: &AppState) -> Result<LpRow, ApiError> {
    state
        .lp_repo
        .find_by_owner_account_id(claims.account_id)
        .await?
        .ok_or_else(|| ApiError::NotFound("this account has not registered an LP yet".to_owned()))
}

fn guard_writable(lp: &LpRow) -> Result<(), ApiError> {
    let status =
        KybStatus::from_str(&lp.kyb_status).map_err(|e| ApiError::Internal(anyhow::anyhow!(e)))?;
    if status.allows_owner_writes() {
        return Ok(());
    }
    Err(ApiError::Conflict(format!(
        "this LP is {status} and can no longer be changed"
    )))
}

/// Load an LP's documents and attach a presigned download URL to each.
///
/// A presigning failure degrades that one document to `download_url: null`
/// rather than failing the read — the rest of the record is still useful, and
/// the client can retry.
pub(crate) async fn with_documents(
    state: &AppState,
    lp: LpRow,
    audience: LpAudience,
) -> Result<LpResponse, ApiError> {
    let rows = state.kyb_document_repo.list_for_lp(lp.id).await?;
    with_documents_rows(state, lp, rows, audience).await
}

async fn with_documents_rows(
    state: &AppState,
    lp: LpRow,
    rows: Vec<KybDocumentRow>,
    audience: LpAudience,
) -> Result<LpResponse, ApiError> {
    let mut documents = Vec::with_capacity(rows.len());
    for row in rows {
        let url = match state
            .object_store
            .presigned_get(&row.file_ref, &row.original_filename)
            .await
        {
            Ok(url) => Some(url),
            Err(e) => {
                tracing::warn!(
                    document = row.id,
                    key = %row.file_ref,
                    error = %e,
                    "could not presign a KYB document"
                );
                None
            }
        };
        documents.push(DocumentResponse::new(row, url));
    }
    let pending = pending_bank_deposits_field(
        lp.id,
        state
            .lp_bank_deposit_repo
            .pending_bank_deposits_for_lp(lp.id)
            .await,
    );
    Ok(LpResponse::new(lp, documents, pending, audience))
}

/// An LP's documents as `(id, status)` pairs, for [`submit_blockers`] and
/// [`pass_blockers`]. An unparseable stored status cannot occur — the column
/// carries a CHECK — so it maps to [`ApiError::Internal`] rather than a
/// silently dropped row.
async fn documents_for_check(
    state: &AppState,
    lp_id: i64,
) -> Result<Vec<(i64, DocumentStatus)>, ApiError> {
    let rows = state.kyb_document_repo.list_for_lp(lp_id).await?;
    rows.into_iter()
        .map(|row| {
            DocumentStatus::from_str(&row.status)
                .map(|status| (row.id, status))
                .map_err(|e| ApiError::Internal(anyhow::anyhow!(e)))
        })
        .collect()
}

// ── Compute (pure) ───────────────────────────────────────────────────────────

/// Ceilings on the profile's text fields.
///
/// `lps` stores them as unbounded `TEXT`, and this route's body limit is 100MB
/// — a hundred times axum's default — so without these a caller could push a
/// 100MB `legal_name` straight into the table. Generous enough that no real
/// entity name, address or country hits them.
pub const MAX_LEGAL_NAME_LEN: usize = 200;
pub const MAX_CONTACT_EMAIL_LEN: usize = 320;
pub const MAX_COUNTRY_LEN: usize = 100;
/// Ceiling on a stored `original_filename`. Over-long names are truncated
/// rather than refused — see [`truncate_filename`].
pub const MAX_FILENAME_LEN: usize = 255;

/// The most a single text part may carry before it is refused unread-in-full.
/// Bounds the unrecognised parts too, which are otherwise buffered whole only
/// to be discarded.
const MAX_TEXT_FIELD_BYTES: usize = 64 * 1024;

/// Validated, trimmed profile fields borrowed from the submitted form.
pub struct ValidatedProfile<'a> {
    pub legal_name: &'a str,
    pub country: Option<&'a str>,
    pub contact_email: &'a str,
    pub bank_account: Option<SettlementBankAccount>,
}

/// Check the profile half of an upsert. `country` collapses blank to `None`, so
/// a form that submits an empty select clears the column rather than storing
/// `""`.
///
/// Public so the unit tests in `packages/api/tests/lps.rs` can exercise it
/// without the HTTP/DB layers.
pub fn validate_profile(form: &UpsertLpRequest) -> Result<ValidatedProfile<'_>, ApiError> {
    // Characters, not bytes. `str::len` would make these limits shrink with
    // script: 200 bytes is only ~66 characters of Cyrillic or CJK, so a
    // legitimate non-Latin entity name would be refused by an error claiming a
    // 200-character limit.
    let bounded = |label: &str, value: &str, max: usize| -> Result<(), ApiError> {
        if value.chars().count() > max {
            return Err(ApiError::BadRequest(format!(
                "{label} must be at most {max} characters"
            )));
        }
        Ok(())
    };

    let legal_name = form.legal_name.trim();
    if legal_name.is_empty() {
        return Err(ApiError::BadRequest(
            "legal_name must not be empty".to_owned(),
        ));
    }
    bounded("legal_name", legal_name, MAX_LEGAL_NAME_LEN)?;

    let contact_email = form.contact_email.trim();
    if contact_email.is_empty() {
        return Err(ApiError::BadRequest(
            "contact_email must not be empty".to_owned(),
        ));
    }
    bounded("contact_email", contact_email, MAX_CONTACT_EMAIL_LEN)?;
    if let Some(country) = form.country.as_deref() {
        bounded("country", country.trim(), MAX_COUNTRY_LEN)?;
    }
    let bank_account = form
        .settlement_bank_account
        .as_ref()
        .map(bank_account::normalize)
        .transpose()
        .map_err(|e| ApiError::BadRequest(format!("settlement_bank_account.{e}")))?;
    Ok(ValidatedProfile {
        legal_name,
        country: form
            .country
            .as_deref()
            .map(str::trim)
            .filter(|c| !c.is_empty()),
        contact_email,
        bank_account,
    })
}

/// The three profile columns [`decide_upsert`] compares, borrowed from an
/// `LpRow` rather than the row itself so the tests in `packages/api/tests/lps.rs`
/// need no `Uuid`/`DateTime` fixtures.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StoredProfile<'a> {
    pub legal_name: &'a str,
    pub country: Option<&'a str>,
    pub contact_email: &'a str,
    pub bank_account: Option<&'a SettlementBankAccount>,
}

impl<'a> From<&'a LpRow> for StoredProfile<'a> {
    fn from(row: &'a LpRow) -> Self {
        Self {
            legal_name: &row.legal_name,
            country: row.country.as_deref(),
            contact_email: &row.contact_email,
            bank_account: row.settlement_bank_account.as_ref().map(|j| &j.0),
        }
    }
}

/// What `POST /v1/lps/me` may do with a submitted profile (spec § Review
/// Notifications).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpsertOutcome {
    /// No LP yet, or the LP is writable: full replace plus the preference.
    Write,
    /// Frozen, but the submitted profile is identical to what is stored: only
    /// `notify_on_review` is written.
    PreferenceOnly,
    /// Frozen and the profile differs: nothing is written.
    Refuse,
}

/// Whether `submitted` would leave `stored` unchanged.
///
/// Compares the *validated* fields, because those are what would be written —
/// a trimmed resubmission of the same values is not a change. `country`
/// compares `None == None` as equal, mirroring the SQL's
/// `IS NOT DISTINCT FROM`; `==` on a raw `Option<&str>` already does this in
/// Rust, but the point is documented here because the SQL twin needs the
/// non-obvious operator to get the same answer. Otherwise exact and
/// case-sensitive.
pub fn profile_is_unchanged(stored: StoredProfile<'_>, submitted: &ValidatedProfile<'_>) -> bool {
    stored.legal_name == submitted.legal_name
        && stored.country == submitted.country
        && stored.contact_email == submitted.contact_email
        && submitted
            .bank_account
            .as_ref()
            .is_none_or(|b| stored.bank_account == Some(b))
}

/// The narrowed freeze in one place (spec § Review Notifications). Restated,
/// not superseded, by `shared::lp_repo::LpRepo::upsert_by_owner_account_id`'s
/// `WHERE` — that is what actually enforces it against a race between this
/// function's read and the write.
pub fn decide_upsert(
    stored: Option<StoredProfile<'_>>,
    writable: bool,
    submitted: &ValidatedProfile<'_>,
) -> UpsertOutcome {
    let Some(stored) = stored else {
        return UpsertOutcome::Write;
    };
    if writable {
        return UpsertOutcome::Write;
    }
    if profile_is_unchanged(stored, submitted) {
        return UpsertOutcome::PreferenceOnly;
    }
    UpsertOutcome::Refuse
}

/// Refuse an upload that would carry an LP past the per-LP document cap.
///
/// Checked before anything is stored, and against the whole batch rather than
/// file by file, so a request either fits or is refused outright — an LP is
/// never left with a half-applied upload sitting against its quota.
pub fn check_document_cap(held: i64, incoming: usize, max: i64) -> Result<(), ApiError> {
    // `as i64` would wrap rather than saturate — usize::MAX becomes -1, which
    // compares below every cap and waves the request through.
    let total = held.saturating_add(i64::try_from(incoming).unwrap_or(i64::MAX));
    if total > max {
        return Err(ApiError::Conflict(format!(
            "this LP holds {held} documents and may hold at most {max}; \
             this request would add {incoming}"
        )));
    }
    Ok(())
}

/// The status a completed upload answers with.
///
/// `207` whenever any file was refused but at least one stored: neither a flat
/// success nor a flat failure would be honest. When every file was refused
/// nothing changed, so `400` is the truthful answer — unlike the combined
/// endpoint this replaced, where a profile write always survived.
pub fn upload_status(files: &[FileResult]) -> StatusCode {
    let stored = |f: &FileResult| f.status == StatusCode::CREATED.as_u16();
    if files.iter().all(stored) {
        return StatusCode::CREATED;
    }
    if files.iter().any(stored) {
        return StatusCode::MULTI_STATUS;
    }
    StatusCode::BAD_REQUEST
}

/// Validate a document review request and map it to the `(status, reason)` the
/// repo expects. Pure (no I/O) so it is unit-testable. Reject ⇒ a non-empty
/// `reason` is required; Verify ⇒ no reason may be supplied. Mirrors
/// `routes::ramp::resolve_ramp_review`.
pub fn resolve_document_review(
    req: &DocumentReviewRequest,
) -> Result<(DocumentStatus, Option<&str>), String> {
    match req.decision {
        DocumentReviewDecision::Rejected => {
            let reason = req
                .reason
                .as_deref()
                .map(str::trim)
                .filter(|r| !r.is_empty())
                .ok_or_else(|| {
                    "a non-empty `reason` is required to reject a document".to_owned()
                })?;
            Ok((DocumentStatus::Rejected, Some(reason)))
        }
        DocumentReviewDecision::Verified => {
            if req.reason.as_deref().is_some_and(|r| !r.trim().is_empty()) {
                return Err("`reason` must not be set when verifying a document".to_owned());
            }
            Ok((DocumentStatus::Verified, None))
        }
    }
}

/// The trustee verdict in `POST /v1/lps/{id}/kyb`. Deliberately excludes
/// `UnderReview` — a trustee cannot re-submit an LP, only decide it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, ToSchema)]
pub enum KybDecision {
    Passed,
    ChangesRequested,
    Failed,
}

/// Request body for `POST /v1/lps/{id}/kyb`. `reason` is optional on every
/// decision (spec) — a `ChangesRequested` with neither a reason nor a
/// rejected document is accepted, and the LP may resubmit the identical set.
#[derive(Debug, Deserialize, ToSchema)]
pub struct KybDecisionRequest {
    pub decision: KybDecision,
    #[serde(default)]
    pub reason: Option<String>,
}

/// Ceiling on `kyb_decision_reason`. `lps` stores it as unbounded `TEXT` and
/// this route carries no raised body limit, mirroring [`MAX_LEGAL_NAME_LEN`].
pub const MAX_DECISION_REASON_LEN: usize = 2_000;

/// Validate a trustee decision and map it to the `(KybStatus, reason)` the
/// repo expects. A blank `reason` collapses to `None`, so a form submitting an
/// empty textarea stores `NULL` rather than `""`. Length is counted in
/// characters, matching [`validate_profile`].
pub fn resolve_kyb_decision(req: &KybDecisionRequest) -> Result<(KybStatus, Option<&str>), String> {
    let reason = req
        .reason
        .as_deref()
        .map(str::trim)
        .filter(|r| !r.is_empty());
    if let Some(reason) = reason {
        if reason.chars().count() > MAX_DECISION_REASON_LEN {
            return Err(format!(
                "reason must be at most {MAX_DECISION_REASON_LEN} characters"
            ));
        }
    }
    let status = match req.decision {
        KybDecision::Passed => KybStatus::Passed,
        KybDecision::ChangesRequested => KybStatus::ChangesRequested,
        KybDecision::Failed => KybStatus::Failed,
    };
    Ok((status, reason))
}

// ── Decision email (pure) ───────────────────────────────────────────────────

pub fn rejected_documents(docs: &[KybDocumentRow]) -> Vec<RejectedDocument<'_>> {
    let mut rows: Vec<&KybDocumentRow> = docs
        .iter()
        .filter(|row| row.status == DocumentStatus::Rejected.as_str())
        .collect();
    rows.sort_by_key(|row| row.id);
    rows.into_iter()
        .map(|row| RejectedDocument {
            filename: &row.original_filename,
            reason: row.reject_reason.as_deref(),
        })
        .collect()
}

pub fn kyb_decision_email(
    to: &str,
    legal_name: &str,
    decision: KybDecision,
    reason: Option<&str>,
    rejected: &[RejectedDocument<'_>],
) -> OutboundEmail {
    match decision {
        KybDecision::Passed => render_kyb_passed_email(to, legal_name, reason),
        KybDecision::ChangesRequested => {
            render_kyb_changes_requested_email(to, legal_name, reason, rejected)
        }
        KybDecision::Failed => render_kyb_failed_email(to, legal_name, reason),
    }
}

pub fn decision_recipient<'a>(account_email: Option<&'a str>, contact_email: &'a str) -> &'a str {
    account_email
        .filter(|email| !email.trim().is_empty())
        .unwrap_or(contact_email)
}

/// List `ids` ascending, comma-separated, for a refusal message naming
/// offending documents deterministically — `list_for_lp` returns newest-first,
/// which a message must not depend on.
fn sorted_ids(mut ids: Vec<i64>) -> String {
    ids.sort_unstable();
    ids.iter()
        .map(i64::to_string)
        .collect::<Vec<_>>()
        .join(", ")
}

/// Why this LP may not be submitted for review, if it may not (spec: "the
/// refusal names the offending ids").
pub fn submit_blockers(docs: &[(i64, DocumentStatus)]) -> Result<(), String> {
    if docs.is_empty() {
        return Err("this LP has no documents to review".to_owned());
    }
    let rejected: Vec<i64> = docs
        .iter()
        .filter(|(_, status)| *status == DocumentStatus::Rejected)
        .map(|(id, _)| *id)
        .collect();
    if !rejected.is_empty() {
        return Err(format!(
            "this LP has rejected documents that must be replaced first: {}",
            sorted_ids(rejected)
        ));
    }
    Ok(())
}

/// Why this LP may not be passed, if it may not — the ids of every document
/// not yet `Verified`. An empty slice is `Ok`, which is unreachable in
/// practice: `submit_for_review` already required at least one document, and
/// this predicate is vacuously true on an empty set.
pub fn pass_blockers(docs: &[(i64, DocumentStatus)]) -> Result<(), String> {
    let unverified: Vec<i64> = docs
        .iter()
        .filter(|(_, status)| *status != DocumentStatus::Verified)
        .map(|(id, _)| *id)
        .collect();
    if !unverified.is_empty() {
        return Err(format!(
            "this LP has documents not yet verified: {}",
            sorted_ids(unverified)
        ));
    }
    Ok(())
}
