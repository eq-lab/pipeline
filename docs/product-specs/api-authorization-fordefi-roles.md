# API Authorization — Roles from Fordefi vault-group permissions

Part of epic #2611, children #2612 and #2648. Related: [api-authorization.md](./api-authorization.md),
[api-authorization-email.md](./api-authorization-email.md).

## Overview

A trustee-app user signs in with a Pipeline account (email + password, verified
by the signup OTP). The app roles of that session come from **what Fordefi
permits the person**, not from `auth_users`. Each signing role is a Fordefi
vault; Fordefi grants vault access through the vault's **vault group**, which
is limited to specific user groups and users. A person holds a vault role while
Fordefi permits them on a vault group of the role's vault, directly or through a
permitted user group (#2648). The name of their user group does not count for a
vault role. A role without a vault (`originator`) still comes from membership of
its user group. Losing the permission revokes the role here within one sync
interval, on the same session, without signing in again.

The trustee app no longer uses the API's wallet login (#2620): trustee sign-in is by email only.
A wallet login never carries `trustee` (#2650): `POST /v1/auth/verify` leaves it out of the
token even when the `auth_users` row lists it, and `AuthClaims` drops it from older wallet
tokens, so `trustee` comes only from an email session plus Fordefi groups. Other `auth_users`
roles (`originator`) still work by wallet. LP signup and login, and deposit routing, are
unchanged.

## Behavior

1. **Sync (worker).** Every `FORDEFI_ROLE_SYNC_INTERVAL_SECS` (default 300) the
   worker reads, all pages each, with the Fordefi API credentials deposit
   routing already uses: `GET /api/v1/users` (each user lists its
   `user_groups`), `GET /api/v1/vault-groups` (each group's
   `permissions.access_permissions`) and `GET /api/v1/vaults` (each vault's
   `vault_groups[]`; a vault can be in several). It keeps Fordefi users that are
   `person`, `active` and have an email, lowercases and trims that email, and
   matches it to `accounts.email` **only for accounts with `email_verified_at`
   set**. A user is permitted on a vault when a vault group of that vault has
   `access_type: "permitted"` and lists the user in `users` or one of the user's
   groups in `user_groups`. A vault in any group whose `access_type` is not
   `permitted` (`all`: everyone) is recorded as **unrestricted** and grants no
   one. Every vault in at least one listed vault group is recorded as
   **listed** (#2662). In one transaction the worker replaces every row of
   `fordefi_group_memberships`, `fordefi_vault_access`,
   `fordefi_unrestricted_vaults` and `fordefi_listed_vaults`, stamped
   `synced_at = now()`. A failed or
   partial read (any page missing, a shape that does not decode) writes
   nothing, so the previous rows age out.
2. **Resolve (API).** For an **email-login token** (`chain_id` is `null`) the
   `AuthClaims` extractor replaces the token's `roles` on every request with the
   app roles the account holds through rows younger than
   `FORDEFI_ROLE_SYNC_MAX_AGE_SECS` (default 900, i.e. 3 × the default interval),
   mapped through `FORDEFI_ROLES`: a role with `vaults` is held when the account
   has access to one of them; a role without `vaults` when the account is in its
   `group`. A role vault listed as unrestricted grants nothing, and the API logs
   a warning naming the role, the vault and the vault group. A role vault with
   no fresh listed row (not in any listed vault group, a vault listing without
   `vault_groups[]`, a vault the API user cannot see, or no fresh sync) grants
   nothing either, and the API logs a warning naming the role and the vault
   (#2662). A trustee action on
   a chain needs access to the role's vault **on that chain**, and
   `GET /v1/trustee/vaults` lists only those vaults. Wallet tokens keep their
   `auth_users` roles except `trustee`, which the extractor drops.
3. **Fail closed.** No row younger than the bound (worker down, Fordefi
   unreachable, credentials missing) → no Fordefi-derived roles. The API keeps
   running; the endpoints answer `403` for the role they require.
4. **No grant without Fordefi.** Signup grants nothing. A Fordefi user without a
   verified account, or an account without a Fordefi user, has no roles. No
   endpoint says whether an email exists in Fordefi: `GET /v1/auth/me` returns
   only the caller's own roles. There is no OTP bypass.
5. **Trustee app.** The sign-in card has an email + password form and no wallet
   button. After `POST /v1/auth/login` it reads `GET /v1/auth/me`; with no
   role it shows "Your account has no Pipeline role…" and keeps the user out.
   While signed in by email it re-reads `/v1/auth/me` every minute and signs
   out to that message when the roles become empty. Signup and OTP verification
   stay in the LP app; the card links to it when `VITE_SIGNUP_URL` is set.

## Configuration

Missing or invalid config disables only this feature, with a log line; startup
never fails. Unknown keys and env vars are ignored.

| Where | Var | Meaning |
|---|---|---|
| worker | `FORDEFI_API_USER_TOKEN`, `FORDEFI_API_SIGNING_KEY`, `FORDEFI_BASE_URL` | The deposit-routing credentials. Absent → the sync does not run. |
| worker | `FORDEFI_ROLE_SYNC_INTERVAL_SECS` | Sync period, default `300`. |
| api | `FORDEFI_ROLES` | JSON: signing role → `{ group?, app_roles, vaults? }`. `vaults` maps a chain id to `{ vault_id, vault_address }`; membership comes from the vault's vault groups, and trustee actions sign from it (#2613, `trustee-actions.md`). `group` (Fordefi user-group id or name) is read only for a role without `vaults`. Absent → email sessions have no roles. |
| api | `FORDEFI_ROLE_SYNC_MAX_AGE_SECS` | Staleness bound, default `900`. Keep it at least 2–3 × the worker interval. |
| trustee | `VITE_SIGNUP_URL` | Optional link to the LP app's signup page. |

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

## Data model

Each table is the result of the last successful sync.

- `fordefi_group_memberships` (`20261209000001_fordefi_group_memberships.sql`):
  `account_id` (FK `accounts`, cascade), `fordefi_user_id`, `group_id`,
  `group_name`, `synced_at`; primary key `(account_id, group_id)`.
- `fordefi_vault_access` (`20261214000001_fordefi_vault_access.sql`):
  `account_id` (FK `accounts`, cascade), `fordefi_user_id`, `vault_id`,
  `synced_at`; primary key `(account_id, vault_id)`. Never lists an
  unrestricted vault.
- `fordefi_unrestricted_vaults` (same migration): `vault_id`, `vault_group_id`,
  `vault_group_name`, `synced_at`; primary key `(vault_id, vault_group_id)`.
- `fordefi_listed_vaults` (`20261215000001_fordefi_listed_vaults.sql`):
  `vault_id` (primary key), `synced_at`; the vaults in at least one listed
  vault group.

## App role → pages and actions

The API checks two app roles. Confirmed against the routes on 2026-12-09:

| App role | API endpoints that require it | Trustee-app pages that need it |
|---|---|---|
| `trustee` | `GET /v1/attention-counts`, `GET /v1/cash-book`, `GET /v1/lp-ledger`, `POST /v1/ramp/events/{id}/review`, `GET /v1/lps`, `GET /v1/lps/{id}`, `POST /v1/lps/{id}/documents/{doc}/review`, `POST /v1/lps/{id}/kyb`, `GET`/`POST /v1/lps/{id}/bank-deposits`, `POST /v1/loan-book/submissions/{id}/review`, `POST /v1/loan-book/{loan_id}/disbursement/complete`, `GET`/`POST /v1/loan-book/{loan_id}/transfers`, `POST /v1/loan-book/{loan_id}/assay`, `POST /v1/loan-book/{loan_id}/offtake` | Sidebar badges; Origination review; Loans (disbursement, transfers, assay/offtake); Cash management; LP counterparties |
| `originator` | `POST /v1/loan-book/loan`, `POST /v1/loan-book/submissions/{id}/resubmit` | Origination → New, Edit/resubmit |
| — (public reads) | loan book, valuations, security, ramp events, audit log, submissions list, dashboards | Overview, Loans list/detail, Risk council, Audit log |

Changes to the epic's proposed table:

- Risk council, cash reporter, security agent and inspection operator actions
  are on-chain today (the wallet signs; the AccessManager role of the signing
  address decides). The API gates none of them by app role, so each of those
  groups maps to `trustee` only so its members can open the trustee app.
- `admin` and `bank_operator` are not app roles; nothing checks them.
- Pages are not hidden per role: a signed-in session with any role sees the
  app, and an endpoint whose role is missing answers `403`, as with wallet login.

## Deployment note

Create in Fordefi, per the table in #2611, per signing role: one vault, one
user group, and **one vault group holding that vault, with access restricted
to that user group** (`permitted`, not everyone). Take the role vaults out of
the `Default` vault group: a role vault in any vault group open to everyone
grants that role to no one, and the API logs a warning.

| Fordefi user group | Vault (in its own vault group, permitted to the user group) | App roles |
|---|---|---|
| `pipeline-trustee` | trustee vault | `trustee` |
| `pipeline-cash-reporter` | cash-reporter vault | `trustee` |
| `pipeline-risk-council` | risk-council vault | `trustee` |
| `pipeline-security-agent` | security-agent vault | `trustee` |
| `pipeline-inspection-operator` | inspection-operator vault | `trustee` |
| `pipeline-originator` | none (off-chain submissions; `group` in `FORDEFI_ROLES`) | `originator` |

Then set `FORDEFI_ROLES` on the API, make sure the worker has the Fordefi API
credentials (the API user must be able to list users, vault groups and vaults),
and have each person sign up with the same email as their Fordefi user (email
delivery must work on the environment for the OTP).

## Open points

- None. The Fordefi response shapes were checked against the live API with the
  deposit-routing API user (#2622): `GET /api/v1/users` returns `{ total, page,
  size, users }` (1-based `page`, `size` ≤ 100) with `user_type`, `state`,
  `email` and `user_groups: [{ id, name }]`. Group items carry no member list,
  so membership is read from the users alone. The vault-group shapes were
  checked on 2026-12-10 (#2648): `GET /api/v1/vault-groups` returns `{ total,
  page, size, vault_groups }` with the permissions in the list
  (`permissions.access_permissions`: `access_type` `all` without lists, or
  `permitted` with `user_groups[]` and `users[]`); there is no by-id endpoint
  (`405`). `GET /api/v1/vaults` returns `{ total, page, size, vaults }`, each
  vault with `vault_groups[]`. The decoder requires only the fields used and
  ignores unknown keys; a missing required field fails the sync loudly and
  grants nothing.
