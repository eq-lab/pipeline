# API Authorization

## Overview

The Pipeline API authorizes callers with a short-lived **JWT**. A caller proves
who they are with one of two credentials: a **wallet signature** over a
server-issued challenge, from an address on the manually-curated `auth_users`
allow-list (this spec); or **email and password**, LP self-serve and open to
anyone (see [api-authorization-email.md](./api-authorization-email.md)). The
wallet flow supports **EVM** chains (EIP-191 `personal_sign`, secp256k1) and
**Stellar** chains (SEP-0053, ed25519), resolved from the required
`chain_id`, which must be one of the configured `CHAINS` (no default).

Both resolve to the same principal: a row in **`accounts`**. A wallet is a
credential *of* an account, not an identity in its own right, and one human may
hold both credentials on one account. Every issued token carries `account_id`,
and **authorization keys off that claim** — never off the wallet pair.

A wallet token's roles are manually assigned in `auth_users`, except `staff`, `originator` and the signing roles (`risk_council`, `trustee`, `cash_reporter`, `security_agent`, `inspection_operator`):
a wallet token never carries them, even when the row lists them (#2650, #2797, #2821). An email token's
roles come only from Fordefi group permissions, resolved on every request
(see [api-authorization-fordefi-roles.md](./api-authorization-fordefi-roles.md)).
Nothing self-serve can grant a role, so registering an account confers no privilege beyond starting KYB.

## Behavior

1. **Challenge.** The client requests a challenge for its `(chain_id, address)`.
   If the address is on the allow-list, the server generates a fresh random
   single-use nonce (UUID v4), stores it on the user's row (overwriting any
   previous nonce), and returns the exact welcome message to sign. Unknown
   addresses are rejected.
2. **Sign.** The wallet signs the returned `message` string verbatim:
   - EVM — EIP-191 `personal_sign` over the message string; signature sent as hex.
   - Stellar — SEP-0053 `signMessage` (e.g. Freighter): the wallet signs
     `SHA256("Stellar Signed Message:\n" || message)` with ed25519; signature sent
     as base64 (Stellar-native) or hex.
3. **Verify.** The client posts `{chain_id, address, signature}`. The server
   reconstructs the message from the nonce **currently stored** for that user,
   verifies the signature against the claimed address, and — on success — clears
   the nonce (single-use, so the challenge cannot be replayed) and issues a JWT.
4. **Authorize.** The client sends `Authorization: Bearer <jwt>`. The token is validated
   (signature, expiry, not older than the account's last password reset), the account must be
   `Active` (else `403 account_suspended`), and a required **role** it lacks is a `403`.

The challenge message is the single source of truth for the signed bytes. It is a pure
function of the stored `auth_users` row, so issuance and verification rebuild identical
bytes. It is SIWE-style multi-line text; clients must sign the decoded `message` string
(never its JSON-escaped form). The `domain` is the host (and port, if any) of the API's
`APP_BASE_URL`, which is required at startup (`EMAIL_DEV_LOG=true` falls back to
`localhost:5173`). `Issued At` is `Expiration Time` minus the TTL; timestamps are ISO-8601 UTC.

```
<domain> wants you to sign in with your wallet:
<address>

Sign this message to authenticate with Pipeline. This request will not trigger a blockchain transaction or cost any gas.

Chain ID: <chain_id>
Nonce: <nonce>
Issued At: <issued_at>
Expiration Time: <expires_at>
```

Challenge lifecycle (one record per account, on `auth_users`: `nonce`, `nonce_expires_at`):

- **TTL** is 5 minutes. `GET /v1/auth/challenge` decides reuse-or-issue in one SQL `UPDATE`
  on the database clock (`now()`, so app-server clock skew cannot matter): if the stored nonce
  has **more than 60 seconds** left it is returned unchanged (polling cannot invalidate a
  pending signature); otherwise (missing, expired, or 60 s or less left) a new nonce with a
  fresh 5-minute expiry is written. The statement returns `(nonce, nonce_expires_at)` and the
  message is built from that row, so concurrent requests converge on one nonce and a client
  never receives a nonce about to expire. No matching row (unknown address) is a `401`.
- **Consume** is atomic and single-use: after the signature checks out, `verify` runs
  `UPDATE auth_users SET nonce = NULL, nonce_expires_at = NULL WHERE chain_id = $1 AND
  address = $2 AND nonce = $3 AND nonce_expires_at > now() RETURNING …`; no row is a `401`.
  This closes concurrent replay and stale nonces.
- **Stellar:** the same text is signed with SEP-0053 (`SHA256("Stellar Signed Message:\n" ||
  message)`), which hashes the raw UTF-8 bytes, so newlines and length are not a concern.

### Settlement-address proof

A second challenge kind proves an LP controls the wallet it names as a settlement address (see [kyb-lp-verification.md](./kyb-lp-verification.md) § Settlement Address). It reuses the sign-in mechanics but is stored in its own table, `lp_address_challenges`, with one live row per `(lp_id, chain_id)`.

- **Binding.** The row holds `address` and `signer_address`, and the message embeds `lp_id`, `chain_id`, both addresses, the nonce and the expiry. A challenge cannot be used for another LP, chain, address or signer. Its text differs from the sign-in message, so a sign-in signature never verifies as a link proof.
- **TTL and reuse.** 1 hour (`LINK_CHALLENGE_TTL_SECS`; the sign-in challenge keeps its 5 minutes). One SQL upsert on the database clock reuses the stored nonce only when the stored `address` and `signer_address` equal the requested ones **and** more than 60 seconds remain. Otherwise a fresh nonce overwrites the row, so a challenge for a different address invalidates the previous one.
- **Message.** A single line, unlike the multi-line sign-in text. Clients sign the `message` string exactly as returned, never its JSON-escaped form. A challenge issued before the TTL change no longer rebuilds to the same bytes, so the LP requests a new one.
- **Consume.** After the signature verifies against the stored signer, `verify` runs `DELETE FROM lp_address_challenges WHERE lp_id = $1 AND chain_id = $2 AND nonce = $3 AND expires_at > now() RETURNING address, signer_address`. The link uses the returned row, never the request body. No row means a concurrent replay. A bad signature does not consume.
- **Errors.** Every proof failure is `422` with the one body `settlement address proof failed`: no live challenge, an address or signer different from the stored binding, a signature that does not verify, a lost consume race. `401` stays reserved for a missing or invalid token (`AuthClaims`).
- **Signers.** EVM signatures are EIP-191 `personal_sign` by an EOA, so ERC-1271 contract wallets cannot sign. Stellar signatures are SEP-0053, base64 or hex.

## API Contract

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET`  | `/v1/auth/challenge?chain_id&address` | none | Required `chain_id`: missing, malformed, or not in `CHAINS` → `400` (`chain_id is required` / `invalid chain_id: <v>` / `unknown chain_id: <id> (configured: …)`). Returns `{ message, nonce }` for an allow-listed address; reuses the stored nonce while more than 60 s remain, else issues a new 5-minute one. `401` if the address is not authorized. No per-IP limit. |
| `POST` | `/v1/auth/verify` | none | Body `{ chain_id, address, signature }` (`signature`: hex for EVM, base64 or hex for Stellar). `chain_id` is required: missing or not in `CHAINS` → `400` with the same messages as the challenge; the chain kind (EVM / Stellar) comes from the configured chain. Returns `{ token, expires_in }` on a valid signature. `401` (one shared body, `authentication failed`) for unknown address, no live or expired challenge, a replayed nonce, or bad signature. `403 account_suspended` if the account behind the address is suspended. |
| `GET`  | `/v1/lps/me/link-address/challenge?chain_id&address&signer_address` | bearer (LP owner) | Required `chain_id` (`400` as for the sign-in challenge); `signer_address` optional. Validates the address and signer (`400`), then LP eligibility (`404` no LP; `409` for a `Failed` LP or an address held by another LP). Returns `{ message, nonce }`, a single-line message valid for 1 hour. See [Settlement-address proof](#settlement-address-proof). |
| `POST` | `/v1/lps/me/link-address/verify` | bearer (LP owner) | Body `{ chain_id, address, signer_address?, signature }`. `200` with the refreshed LP record. `400` for validation, `404` no LP, `409` for ineligibility re-checked after the consume, `422 settlement address proof failed` for every proof failure. `401` only for a missing or invalid token. |
| `POST` | `/v1/auth/signup` | none | Body `{ email, password, captcha_token }`. **Always `202`** — see [api-authorization-email.md](./api-authorization-email.md). `400` on a malformed address or a password failing the policy, `403` if the captcha is rejected, `503` if the captcha provider is unreachable. |
| `POST` | `/v1/auth/verify-otp` | none | Body `{ email, code }`. Returns `{ token, expires_in }`. `401` for every failure mode, with one shared message. |
| `POST` | `/v1/auth/resend-otp` | none | Body `{ email, captcha_token }`. Always `202` — inside the 60-second cooldown the send is skipped silently. `403`/`503` per the captcha. |
| `POST` | `/v1/auth/login` | none | Body `{ email, password }`. Returns `{ token, expires_in }`. `401` for an unknown address or a wrong password (indistinguishable, in body and in timing), `403 email_not_verified` for an unverified account, `403 account_suspended` for a suspended one, `429` past the attempt limit. |
| `GET`  | `/v1/auth/me` | bearer | The session's claims with the roles in force now: a wallet token's `auth_users` roles minus `staff`, `originator` and the signing roles, or an email token's Fordefi-derived roles (`staff` plus the account's signing roles) resolved at this request. `401`/`403 account_suspended` as for any protected endpoint. |
| `POST` | `/v1/auth/forgot-password` | none | Body `{ email, captcha_token }`. Always `202`; a reset link is mailed only to a verified, active account, at most once per 60 seconds. `403`/`503` per the captcha, `429` past 10 requests per hour per client address. See [api-authorization-password-reset.md](./api-authorization-password-reset.md). |
| `POST` | `/v1/auth/reset-password` | none | Body `{ token, password }`. `204` on success, with no token issued; every token the account held before is rejected from then on. `400` for a password failing the policy, `401` for every link failure, with one shared message. |
| `POST` | `/v1/loan-book/loan?chain_id` | bearer + `originator` role | Submit a loan application (the `draw_loan` inputs, `data_room_id` optional for now; see [Loan submission](./api-authorization-loan-submission.md)). Required `chain_id` is the target chain (missing, malformed or not in `CHAINS` → `400`, checked before the token). Validated against the on-chain `draw_loan` invariants, then persisted as `InReview`. `201 { id, draw_loan }` on success (`draw_loan`: contract-ready args with `borrower_ref` and `missing_inputs`; `null` for an unconfigured target chain), `400` on validation failure, `401` without a valid token, `403` without the `originator` role. |
| `GET`  | `/v1/loan-book/submissions?status&chain_id` | none (public) | List submissions, newest first. Optional `status` filter (`InReview`/`Approved`/`Rejected`/`ChangesRequested`); omit for all. Optional `chain_id` filters by target chain; omitted returns all submissions, a configured id filters by target, a well-formed id not in `CHAINS` is `200` with an empty list. `400` on an unknown status value or a malformed/repeated `chain_id`. Each item carries `target_chain_id`, the nullable drawn `chain_id` / `loan_id`, and `draw_loan` (contract-ready `draw_loan` args with `borrower_ref` and `missing_inputs`; `null` for an unconfigured target chain). |
| `GET`  | `/v1/loan-book/submissions/mine` | bearer + `originator` role | The caller's own submissions (same owner rule as resubmit), newest first, same item shape as `GET /v1/loan-book/submissions`. `401` without a valid token, `403` without the `originator` role. |
| `POST` | `/v1/loan-book/submissions/{id}/review` | bearer + `risk_council` role | Apply a Risk Council decision (Approve is the on-chain draw, `RISK_COUNCIL`). Body `{ decision: "Approved"｜"Rejected"｜"ChangesRequested", reason? }`; a rejection or a changes-requested decision requires a non-empty `reason`, an approval must omit it. `200` on success, `400` on a malformed decision, `404` if the id is unknown, `403 role_required` without it, `409` if the submission is already `Approved`/`Rejected` (terminal). |
| `POST` | `/v1/loan-book/submissions/{id}/resubmit` | bearer + `originator` role | Resubmit a `ChangesRequested` submission with a corrected payload (same body as `/v1/loan-book/loan`), reopening it for review. Full replace: overwrites `loan_data` plus the valuation anchor and fee schedule, resets `status` to `InReview`, and clears `reason`; the target chain is kept. `200 { id, draw_loan }` on success (`draw_loan` is served for Stellar and EVM targets, money at 7 and 6 dp respectively; `null` only for an unconfigured chain, #1573), `400` on validation failure, `401` without a valid token, `403` without the `originator` role, `404` if the id is unknown, `409` if the submission is not in `ChangesRequested` or the new `metadata_uri` collides with another undrawn submission. |

Tokens are **ES256** (P-256) signed, expire **24 hours** after issuance
(`expires_in = 86400`), and carry `sub`, `chain_id`, `account_id`, `roles`,
`iat`, `exp`. A wallet token's `sub` is the normalized address and `chain_id`
the chain, exactly as before — `account_id` is purely additive, so existing
clients are unaffected. An email token's `sub` is the account id and its
`chain_id` is `null`.

Tokens cannot be revoked one by one (TD-80: no refresh token, session table or logout),
but `accounts.status` and `password_changed_at` are read every request, so suspension or
a password reset ends every session at once. Requiring `account_id` signed everyone out once.

Protect a new endpoint by taking `AuthClaims`: it rejects `401` for an invalid token and
`403 account_suspended` for a suspended account. Require `originator` via `claims.has_role("…")`
(see `routes::loan_book::submit_loan`). Staff endpoints ask the one policy table (`policy::require`),
`403 role_required` with the accepted roles when none matches
([table](./api-authorization-fordefi-roles.md#policy-table)).
Who may call: submission review `risk_council`; KYB, document and ramp review, loan
transfers, disbursement complete `trustee`; bank deposits `cash_reporter` or `trustee`;
assay and offtake `security_agent`, `inspection_operator` or `risk_council`; the staff
reads (LP lists and detail, cash book, LP ledger, attention counts, loan transfers) `staff`.

## Data Model

`accounts` — the principal, keyed by a uuid:

| Column | Type | Notes |
|--------|------|-------|
| `id` | `UUID` | primary key; the `account_id` JWT claim |
| `email` | `TEXT` | unique, lowercase (enforced by check constraint); `NULL` for a wallet-only account |
| `password_hash` | `TEXT` | Argon2id PHC string; `NULL` until a password is set |
| `email_verified_at` | `TIMESTAMPTZ` | `NULL` until the passcode is verified; login is refused while it is |
| `password_changed_at` | `TIMESTAMPTZ` | `NULL` until the first password reset; tokens issued before it are rejected |
| `status` | `TEXT` | `Active` \| `Suspended` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | bookkeeping |

`auth_users` — manually populated allow-list of wallet credentials, keyed by
`(chain_id, address)`, each pointing at an account via `account_id`:

| Column | Type | Notes |
|--------|------|-------|
| `chain_id` | `BIGINT` | part of the primary key |
| `address` | `TEXT` | part of the primary key; EVM lowercased `0x…`, Stellar `G…` Strkey verbatim |
| `roles` | `TEXT[]` | granted roles, copied into the JWT `roles` claim (never `staff`, `originator` or a signing role, #2650, #2797, #2821) |
| `nonce` | `TEXT` | current outstanding challenge GUID; `NULL` until first challenge and after each successful verify |
| `account_id` | `UUID` | the account this wallet credential belongs to |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | bookkeeping |

Rows are inserted manually (there is no admin endpoint). Address normalization
must follow the convention above so lookups match.

`lp_address_challenges` — one live settlement-address challenge per LP and chain:

| Column | Type | Notes |
|--------|------|-------|
| `lp_id` | `BIGINT` | part of the primary key; references `lps(id)` |
| `chain_id` | `BIGINT` | part of the primary key |
| `address` | `TEXT` | the settlement address the challenge is bound to, normalized |
| `signer_address` | `TEXT` | the wallet that must sign, normalized |
| `nonce` | `TEXT` | single-use GUID embedded in the message |
| `expires_at` | `TIMESTAMPTZ` | 1 hour after issue |
| `created_at` | `TIMESTAMPTZ` | bookkeeping |

`lps.owner_account_id` is the LP-ownership key and is **UNIQUE** — one account
owns at most one LP, which is why the LP-facing routes are keyed on the session:
`POST /v1/lps/me` upserts the caller's own record. `owner_chain_id`/`owner_address`
are history only, `NULL` for email registrations, and read by nothing (TD-82).

## Loan submission

Originators submit loan applications that trustees review before a loan is drawn
on-chain. Lifecycle, target chain, payload and the `submitted_loans` table are in
[api-authorization-loan-submission.md](./api-authorization-loan-submission.md).

## Security

- **Allow-list only.** No self-service registration; an address must be inserted
  manually to authenticate.
- **Single-use nonce.** The nonce is cleared on successful verify, so a captured
  signature cannot be replayed; a new challenge is required per login.
- **Asymmetric signing.** Tokens are signed with an ES256 private key held only
  by the API; the public key verifies them, allowing other services to validate
  tokens without the signing secret.
- **Optional at boot.** When the JWT keys (`JWT_ES256_PRIVATE_KEY_PEM` /
  `JWT_ES256_PUBLIC_KEY_PEM`) are unset, the auth endpoints are unavailable and
  every protected endpoint rejects with `401`; the rest of the API is unaffected.
- **Short lifetime.** Tokens expire 24h after issuance with no refresh or revocation
  list: a wallet *role* change waits for login; *suspension* and *reset* bite immediately
  (TD-80). An email session's roles follow Fordefi within one sync interval.
