# API Authorization — Roles from Fordefi vault-group permissions

Issue #2709 (ported from epic #2611: #2612, #2622, #2648, #2654, #2662). Related:
[api-authorization.md](./api-authorization.md),
[api-authorization-email.md](./api-authorization-email.md).

## Overview

A trustee-dashboard user signs in with a Pipeline account (email + password,
verified by the signup OTP). The app roles of that email session come from
**what Fordefi permits the person**. Each signing role is
a Fordefi vault; Fordefi grants vault access through the vault's **vault
group**, which is limited to specific user groups and users. A person holds a
vault role while Fordefi permits them on a vault group of the role's vault,
directly or through a permitted user group. The name of their user group does
not count for a vault role. A role without a vault (`originator`) comes from
membership of its user group (chosen over an access-only vault: the originator
signs nothing, so a vault would be a Fordefi object that exists only to carry
access). Losing the permission revokes the role within one
sync interval, on the same session, without signing in again.

The trustee dashboard signs in by email only (#2710), and every on-chain action is
signed through Fordefi. There is no wallet login (#2828) and no `auth_users`: roles
come only from an email session plus Fordefi, on Stellar and EVM alike. The role vaults
per chain are the `vaults` of `FORDEFI_ROLES`, keyed by chain id.

**App roles (#2797).** `staff` is the dashboard pass: anyone holding any role
vault gets it. The signing roles are named as in AccessManager: `risk_council`,
`trustee`, `cash_reporter`, `security_agent`, `inspection_operator`. A person gets
the role of every vault they can access, and roles add up. An old email token that
still carries `trustee` changes nothing: the roles are replaced on every request.
`originator` comes by user group and also gets `staff` (#2821). LP signup and login, and deposit routing, are unchanged.
`GET /v1/auth/me` returns the claims with the roles in force at that request and,
as `role_vaults`, the vault addresses of each held role (#2901);
the dashboard reads its roles there and shows the role whose vault is the connected wallet.

## Behavior

1. **Sync (worker).** Every `FORDEFI_ROLE_SYNC_INTERVAL_SECS` (default 300) the
   worker reads, all pages each, with the Fordefi API credentials deposit
   routing already uses: `GET /api/v1/users` (each user lists its optional
   `user_groups`), `GET /api/v1/vault-groups` (each group's
   `permissions.access_permissions`; there is no by-id endpoint) and, once per
   listed vault group, `GET /api/v1/vaults?vault_group_ids=<id>` (each vault's
   `vault_groups[]`; a vault can be in several). Users are listed unfiltered and
   matched locally, so no account email is sent to Fordefi. The worker keeps
   Fordefi users that are `person`, `active` and have an email, lowercases and
   trims that email, and matches it to `accounts.email`. A user that **holds a
   role** of the worker's `FORDEFI_ROLES`, matched as the API does in 2 (access
   to one of a role's `vaults`, or for a role without `vaults` membership of its
   `group`), and has no account gets an **invited** account (no password, email
   not verified). Access to any other vault or membership of any other group
   invites no one, and without a valid `FORDEFI_ROLES` on the worker (logged
   each sync) nobody is invited while the rows below are still written. An
   existing account with the same email is
   reused, so the sync is idempotent. The worker logs each created account id. A user is permitted on a vault when a vault group
   of that vault has `access_type: "permitted"` and lists the user in `users` or
   one of the user's groups in `user_groups` (both lists optional). A vault in
   any group whose `access_type` is not `permitted` (`all`: everyone) is
   recorded as **unrestricted** and grants no one. Every vault in at least one
   listed vault group is recorded as **listed**. In one transaction the worker
   replaces every row of `fordefi_group_memberships`, `fordefi_vault_access`,
   `fordefi_unrestricted_vaults` and `fordefi_listed_vaults`, stamped
   `synced_at = now()`. A failed or partial read (any page missing, a shape that
   does not decode) writes nothing, so the previous rows age out.
2. **Resolve (API).** The `AuthClaims` extractor replaces the token's `roles` on every request with the
   app roles the account holds through rows younger than the staleness bound,
   mapped through `FORDEFI_ROLES`: a role with `vaults` is held when the account
   has access to one of them; a role without `vaults` when the account is in its
   `group`. A role vault listed as unrestricted grants nothing, and the API logs
   a warning naming the role, the vault and the vault group. A role vault with
   no fresh listed row (not in any listed vault group, a vault listing without
   `vault_groups[]`, a vault the API user cannot see, or no fresh sync) grants
   nothing either, and the API logs a warning naming the role and the vault.
3. **Fail closed.** No row younger than the bound (worker down, Fordefi
   unreachable, credentials missing) → no Fordefi-derived roles. The API keeps
   running; the endpoints answer `403` for the role they require.
4. **No grant without Fordefi.** Signup grants nothing, and an LP signup is not
   a trustee candidate on its own. An account without a Fordefi user has no
   roles. No endpoint says whether an email exists in Fordefi. There is no OTP
   bypass, in tests or on stage either.
5. **Trustee first sign-in and password reset.** Trustees are never sent to the
   LP app. In the trustee dashboard, `POST /v1/auth/trustee/code {email}` always
   answers `202` (rate-limited per client address); only for an active account
   that holds a role from fresh Fordefi rows does it email a one-time code (same
   code and cooldown as signup). `POST /v1/auth/trustee/password {email, code,
   password}` checks the code, applies the password policy, sets the password,
   marks the email verified and cuts older sessions (`204`); every refusal
   (unknown email, no current role, suspended, wrong or used code) is the same
   `401`, after the same password hashing. The same pair serves "forgot
   password". The user then signs in with email + password. A user removed from
   Fordefi loses the role at the next sync and both endpoints refuse; the account
   and its history stay. First password set and refusals are logged with the
   account id and no secrets. `POST /v1/auth/login` is shared with LPs and does
   not refuse or log a revoked trustee: the refusal and the account-id log are
   only on `POST /v1/auth/trustee/code` and `POST /v1/auth/trustee/password`.
   After such a login, access is blocked by the per-request role resolution
   (point 2): `/me` drops `staff` and the signing roles, staff endpoints answer `403`, and the
   dashboard shows `NoAccessCard`.

## Configuration

Missing or invalid config disables only this feature, with a log line; startup
never fails. Unknown keys and env vars are ignored.

| Where | Var | Meaning |
|---|---|---|
| worker | `FORDEFI_API_USER_TOKEN`, `FORDEFI_API_SIGNING_KEY`, `FORDEFI_BASE_URL` | The deposit-routing credentials. Absent → the sync does not run. |
| worker, api | `FORDEFI_ROLE_SYNC_INTERVAL_SECS` | Sync period, default `300`. The API reads it only for the default staleness bound. |
| api, worker | `FORDEFI_ROLES` | JSON: signing role → `{ group?, app_roles, vaults? }`. `vaults` maps a chain id to `{ vault_id, vault_address }`; access comes from the vault's vault groups. `group` (Fordefi user-group id or name) is read only for a role without `vaults`. Set the same value on both. API: absent → email sessions have no roles. Worker: invites only users that hold one of these roles; absent → nobody is invited (roles of existing accounts are unaffected). |
| api | `FORDEFI_ROLE_SYNC_MAX_AGE_SECS` | Staleness bound, default 3 × `FORDEFI_ROLE_SYNC_INTERVAL_SECS` (900). |

**Arbitrum One vaults (#2836).** A signing role may also list a vault for chain `42161` (Fordefi
`arbitrum_mainnet`), in its own vault group permitted to the same user group. Access to *either*
vault grants the role: roles are common to all networks, with no per-network roles in the API or
`/me` and no vault address sent to the dashboard. What a person can do on a network is decided by its
AccessManager (`canCall` for the connected address in the dashboard). A Stellar-only value keeps working.

Example (`99000001` is the Stellar chain id; the trustee also has an Arbitrum One vault):

```json
{
  "trustee":              { "app_roles": ["staff", "trustee"],             "vaults": { "99000001": { "vault_id": "<uuid>", "vault_address": "G…" }, "42161": { "vault_id": "<uuid>", "vault_address": "0x…" } } },
  "cash_reporter":        { "app_roles": ["staff", "cash_reporter"],       "vaults": { "99000001": { "vault_id": "<uuid>", "vault_address": "G…" } } },
  "risk_council":         { "app_roles": ["staff", "risk_council"],        "vaults": { "99000001": { "vault_id": "<uuid>", "vault_address": "G…" } } },
  "security_agent":       { "app_roles": ["staff", "security_agent"],      "vaults": { "99000001": { "vault_id": "<uuid>", "vault_address": "G…" } } },
  "inspection_operator":  { "app_roles": ["staff", "inspection_operator"], "vaults": { "99000001": { "vault_id": "<uuid>", "vault_address": "G…" } } },
  "originator":           { "group": "pipeline-originator", "app_roles": ["staff", "originator"] }
}
```

## Policy table

The allowed roles of every role-gated endpoint live in one const table in the API
(`packages/api/src/policy.rs`, `Action::roles`), any-of. A gated endpoint asks the
table; without a matching role it answers `403 {"error":"role_required","roles":[…]}`
with the roles it accepts. Narrowing an action is a one-line change there plus a
line here. On-chain calls still check `can_call` for the connected wallet:
AccessManager stays the last word on chain.

| Action | Endpoint / handler | Allowed |
|---|---|---|
| Loan submission Reject / Request changes | `POST /v1/loan-book/submissions/{id}/review` (`review_submission`) | `risk_council` |
| LP KYB decision | `lps/{id}/kyb` (`decide_kyb`) | `trustee` |
| LP document review | `lps/{id}/documents/{doc}/review` (`review_document`) | `trustee` |
| Record an LP bank deposit | `POST lps/{id}/bank-deposits` (`record_bank_deposit`) | `cash_reporter`, `trustee` |
| Ramp event review | `review_ramp_event` | `trustee` |
| Collateral assay / offtake | `submit_assay`, `submit_offtake` | `security_agent`, `inspection_operator`, `risk_council` |
| Loan transfers, disbursement complete | `upsert_loan_transfers`, `complete_disbursement` | `trustee` |
| Reads: LP lists and detail, bank deposits, cash book, LP ledger, attention counts, loan transfers | `GET` of each | `staff` |
| Loan submissions list | `GET /v1/loan-book/submissions` (`list_submissions`) | `risk_council`, `trustee`, `cash_reporter`, `security_agent`, `inspection_operator` (originators use `/submissions/mine`) |

## Open questions

Decided later, then narrowed in the policy table:

- Bank deposit recording: `cash_reporter` or `trustee`, or both (today both)?
- Collateral assay / offtake: which of `security_agent`, `inspection_operator`, `risk_council` (today all three)?
- Should reads be cut by role as well (today any `staff`)?

The worker also reads `get_target_function_role` and `can_call` for each role vault on every sync tick; see
[the on-chain role check](./api-authorization-fordefi-sync.md#on-chain-role-check).

## Deployment note

Create in Fordefi, per signing role: one vault, one user group, and **one vault
group holding that vault, with access restricted to that user group**
(`permitted`, not everyone). Take the role vaults out of the `Default` vault
group: a role vault in any vault group open to everyone grants that role to no
one, and the API logs a warning. The originator has no vault and keeps a
dedicated user group.

| Fordefi user group | Vault (in its own vault group, permitted to the user group) | App roles |
|---|---|---|
| `pipeline-trustee` | trustee vault | `staff`, `trustee` |
| `pipeline-cash-reporter` | cash-reporter vault | `staff`, `cash_reporter` |
| `pipeline-risk-council` | risk-council vault | `staff`, `risk_council` |
| `pipeline-security-agent` | security-agent vault | `staff`, `security_agent` |
| `pipeline-inspection-operator` | inspection-operator vault | `staff`, `inspection_operator` |
| `pipeline-originator` | none (`group` in `FORDEFI_ROLES`) | `staff`, `originator` |

Then set `FORDEFI_ROLES` on the API and the same value on the worker (it
invites only users that hold one of the roles), make sure the worker has the Fordefi API
credentials (the API user must be able to list users, vault groups and vaults),
and have each person use "First sign-in" in the trustee dashboard with the same
email as their Fordefi user (email delivery must work on the environment for the
OTP).

Before handing the roles over, grant each role vault its AccessManager role
(owner prerequisite). After the worker starts, check its log for
`vault … holds no grant`, `guarded by role …, expected …` or `could not read …`
warnings from the
[on-chain role check](./api-authorization-fordefi-sync.md#on-chain-role-check); none means every configured vault
address holds its role. The delay is not checked against a fixed value: the
`info` line per role shows the delay read from the contract (`immediate` or
`delay N s`).

The sync tables and the Fordefi response shapes are in
[api-authorization-fordefi-sync.md](./api-authorization-fordefi-sync.md).
