# API Authorization — Roles from Fordefi vault-group permissions

Issue #2709 (ported from epic #2611: #2612, #2622, #2648, #2654, #2662). Related:
[api-authorization.md](./api-authorization.md),
[api-authorization-email.md](./api-authorization-email.md).

## Overview

A trustee-dashboard user signs in with a Pipeline account (email + password,
verified by the signup OTP). The app roles of that email session come from
**what Fordefi permits the person**, not from `auth_users`. Each signing role is
a Fordefi vault; Fordefi grants vault access through the vault's **vault
group**, which is limited to specific user groups and users. A person holds a
vault role while Fordefi permits them on a vault group of the role's vault,
directly or through a permitted user group. The name of their user group does
not count for a vault role. A role without a vault (`originator`) comes from
membership of its user group. Losing the permission revokes the role within one
sync interval, on the same session, without signing in again.

The trustee dashboard signs in by email only (#2710); a wallet there only signs
actions. A wallet login never carries `trustee` (#2650, ported in #2710):
`POST /v1/auth/verify` leaves it out of the token even when the `auth_users` row
lists it, and `AuthClaims` drops it from older wallet tokens, so `trustee` comes
only from an email session plus Fordefi. Other `auth_users` roles (`originator`)
still work by wallet. LP signup and login, and deposit routing, are unchanged.
`GET /v1/auth/me` returns the claims with the roles in force at that request;
the dashboard reads its roles there.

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
2. **Resolve (API).** For an **email-login token** (`chain_id` is `null`) the
   `AuthClaims` extractor replaces the token's `roles` on every request with the
   app roles the account holds through rows younger than the staleness bound,
   mapped through `FORDEFI_ROLES`: a role with `vaults` is held when the account
   has access to one of them; a role without `vaults` when the account is in its
   `group`. A role vault listed as unrestricted grants nothing, and the API logs
   a warning naming the role, the vault and the vault group. A role vault with
   no fresh listed row (not in any listed vault group, a vault listing without
   `vault_groups[]`, a vault the API user cannot see, or no fresh sync) grants
   nothing either, and the API logs a warning naming the role and the vault.
   Wallet tokens keep their `auth_users` roles except `trustee`, which the
   extractor drops.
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
   (point 2): `/me` drops `trustee`, trustee endpoints answer `403`, and the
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

Example (`99000001` is the Stellar chain id):

```json
{
  "trustee":              { "app_roles": ["trustee"],    "vaults": { "99000001": { "vault_id": "<uuid>", "vault_address": "G…" } } },
  "cash_reporter":        { "app_roles": ["trustee"],    "vaults": { "99000001": { "vault_id": "<uuid>", "vault_address": "G…" } } },
  "risk_council":         { "app_roles": ["trustee"],    "vaults": { "99000001": { "vault_id": "<uuid>", "vault_address": "G…" } } },
  "security_agent":       { "app_roles": ["trustee"],    "vaults": { "99000001": { "vault_id": "<uuid>", "vault_address": "G…" } } },
  "inspection_operator":  { "app_roles": ["trustee"],    "vaults": { "99000001": { "vault_id": "<uuid>", "vault_address": "G…" } } },
  "originator":           { "group": "pipeline-originator", "app_roles": ["originator"] }
}
```

## On-chain role check

On every sync tick the worker simulates `can_call(vault_address, target, function)`
for each role vault, on every Stellar chain with
`CHAIN_<id>_STELLAR_INDEXER_ACCESS_MANAGER_ADDRESS` set. Checked: `trustee`
`disburse` and `cash_reporter` `record_income` (Minter),
`security_agent` `register` and `inspection_operator` `record_inspection`
(SecurityRegistry), all immediate; `risk_council` `set_inspectors`
(SecurityRegistry), delay 86400 s. Not `draw_loan`: on Stellar it belongs to
`RISK_COUNCIL` ([trustee-flows](../frontend/trustee-flows.md#risk-council-draw-and-rollover-2713)). A vault with no grant, another delay or an
unreadable answer gets a `warn` log naming role, vault, chain and function; a
role whose target is not configured is skipped. Login is never blocked: the
chain stays the authority. No ops health signal; EVM chains are not checked.

## Data model

Each table is the result of the last successful sync.

- `fordefi_group_memberships` (`20261209000001_fordefi_group_memberships.sql`):
  `account_id` (FK `accounts`, cascade), `fordefi_user_id`, `group_id`,
  `group_name`, `synced_at`; primary key `(account_id, group_id)`.
- `fordefi_vault_access` (`20261209000002_fordefi_vault_access.sql`):
  `account_id` (FK `accounts`, cascade), `fordefi_user_id`, `vault_id`,
  `synced_at`; primary key `(account_id, vault_id)`. Never lists an
  unrestricted vault.
- `fordefi_unrestricted_vaults` (same migration): `vault_id`, `vault_group_id`,
  `vault_group_name`, `synced_at`; primary key `(vault_id, vault_group_id)`.
- `fordefi_listed_vaults` (`20261209000003_fordefi_listed_vaults.sql`):
  `vault_id` (primary key), `synced_at`; the vaults in at least one listed
  vault group.

## Deployment note

Create in Fordefi, per signing role: one vault, one user group, and **one vault
group holding that vault, with access restricted to that user group**
(`permitted`, not everyone). Take the role vaults out of the `Default` vault
group: a role vault in any vault group open to everyone grants that role to no
one, and the API logs a warning. The originator has no vault and keeps a
dedicated user group.

| Fordefi user group | Vault (in its own vault group, permitted to the user group) | App roles |
|---|---|---|
| `pipeline-trustee` | trustee vault | `trustee` |
| `pipeline-cash-reporter` | cash-reporter vault | `trustee` |
| `pipeline-risk-council` | risk-council vault | `trustee` |
| `pipeline-security-agent` | security-agent vault | `trustee` |
| `pipeline-inspection-operator` | inspection-operator vault | `trustee` |
| `pipeline-originator` | none (`group` in `FORDEFI_ROLES`) | `originator` |

Then set `FORDEFI_ROLES` on the API and the same value on the worker (it
invites only users that hold one of the roles), make sure the worker has the Fordefi API
credentials (the API user must be able to list users, vault groups and vaults),
and have each person use "First sign-in" in the trustee dashboard with the same
email as their Fordefi user (email delivery must work on the environment for the
OTP).

Before handing the roles over, grant each role vault its AccessManager role
(owner prerequisite). After the worker starts, check its log for
`vault … holds no grant` or `has execution delay` warnings from the
[on-chain role check](#on-chain-role-check); none means every configured vault
address holds its role.

## Response shapes

Checked against the live API (#2622, #2648): `GET /api/v1/users` returns
`{ total, page, size, users }` (1-based `page`, `size` ≤ 100) with `user_type`,
`state`, `email` and `user_groups: [{ id, name }]` (the key is absent for a user
in no group). `GET /api/v1/vault-groups` returns `{ total, page, size,
vault_groups }` with `permissions.access_permissions`: `access_type` `all`
without lists, or `permitted` with `user_groups[]` and `users[]`.
`GET /api/v1/vaults?vault_group_ids=<id>` returns `{ total, page, size, vaults }`,
each vault with `vault_groups[]`. The decoder requires only the fields used and
ignores unknown keys; a missing required field fails the sync loudly and grants
nothing.
