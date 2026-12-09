# Trustee actions signed by a Fordefi role vault

Part of epic #2611, child #2613. Related:
[api-authorization-fordefi-roles.md](./api-authorization-fordefi-roles.md),
[smart-contracts-registry.md](./smart-contracts-registry.md).

## Overview

A trustee signed in by email does not sign on-chain calls in a wallet. The app
sends the action to the API; the backend builds the Soroban transaction with the
**role vault** (a Fordefi vault) as source and caller, and Fordefi collects the
quorum of the vault's user group, signs and broadcasts it. Nobody keeps a tab
open while it waits.

Only `update_mutable` (LoanRegistry, through AccessManager `execute`) takes this
path. Every other trustee action, and any wallet-signed-in user, stays on the
wallet path.

## Flow

1. **Submit (API).** `POST /v1/trustee/actions` with
   `{ chain_id, type, params, idempotency_key }`. The API checks, in order:
   - `type` is known and `params` are valid for it (`update_mutable`:
     `{ loan_id: u32, status: Approved | Performing | WatchList | Default,
     metadata_uri: 1–2048 bytes }`, no other keys) → else `400`;
   - `chain_id` is a configured Stellar chain → else `400`;
   - the session is an email sign-in, and the caller's **current** Fordefi
     groups (the same fresh membership rows as the role resolve) hold a signing
     role allowed for the type (`update_mutable` → `trustee`) → else `403`;
   - `FORDEFI_ROLES` is set and the role has a vault (UUID + `G…` address) on
     the chain → else `503` naming what is missing.

   It records a `queued` row with the role, the vault and the caller, and
   answers `202` with it at once. The same `idempotency_key` from the same
   caller returns the existing action. A second open action on the same vault
   is refused with `409`.
2. **Build and create (worker).** Per Stellar chain, every relayer tick, the
   tracker builds `execute(loan_registry, "update_mutable", [loan_id,
   [status], metadata_uri], vault)` with the vault as source at its sequence + 1,
   simulates it, adds 20 % to instructions and read/write bytes and 50 % to the
   resource fee, sets `maxTime` to now + `TRUSTEE_ACTION_MAX_TIME_SECS`, and
   creates a Fordefi `stellar_raw_transaction` with `push_mode: auto` from the
   role vault. The Fordefi idempotence id is derived from the action id; the
   note names the action, the person's email, the role and the action id.
3. **Track (worker).** The tracker polls Fordefi and moves the status forward.

## Lifecycle

| Status | Meaning |
|---|---|
| `queued` | Recorded; the worker has not created it in Fordefi yet (also after Fordefi was unreachable). |
| `creating` | The worker is creating it in Fordefi. |
| `waiting_approval` | In Fordefi, waiting for the vault group's quorum. |
| `signed` | Signed by Fordefi, not yet on chain. |
| `submitted` | Pushed to the chain, not final. |
| `done` | On chain; `tx_hash` is set. |
| `rejected` | Aborted in Fordefi (an approver rejected it or policy blocked it); `error` holds the reason. |
| `failed` | The simulation refused it (e.g. missing AccessManager role, wrong current status), Fordefi refused or failed it, or its creation outcome is unknown; `error` holds the reason. |
| `expired` | `maxTime` passed before it reached the chain. |

Fordefi states map as: `waiting_for_approval`, `approved`,
`waiting_for_signing_trigger`, `finalized_for_signing`, `pending_signature` →
`waiting_approval`; `signed` → `signed`; `completed` → `done`; `aborted` →
`rejected`; the deposit-routing failure states → `failed` (`expired` after
`maxTime`); every other pending state → `submitted`.

Safe to repeat and across restarts: each move is conditional on the current
status, so concurrent workers move an action once. A create cut off by a
restart (`creating` for 15 minutes) or with an unknown outcome is not re-sent:
it ends `failed` with "outcome unknown", to be reconciled by its note in
Fordefi. `queued`, `creating`, `waiting_approval`, `signed` and `submitted` hold
the vault; a terminal status frees it.

Every status change appends a row to `trustee_action_status_history` (when,
from → to, reason; the submitting account for the `queued` row).

## API

| Endpoint | Who | Returns |
|---|---|---|
| `POST /v1/trustee/actions` | email session with an allowed role | `202` and the action |
| `GET /v1/trustee/actions` | any session | the caller's own actions, newest first, at most 100 |
| `GET /v1/trustee/actions/{id}` | any session | the caller's own action, else `404` |

An action is `{ id, chain_id, type, params, role, vault_id, vault_address,
created_by, idempotency_key, fordefi_tx_id, status, tx_hash, error,
valid_until, created_at, updated_at }`.

## Trustee app

For an email session on a Stellar loan, **Update lifecycle** posts the action
instead of asking a wallet to sign, closes the dialog and shows "Lifecycle
update sent for approval" with links to Fordefi and to **My Actions**
(`/actions`), which lists the caller's actions with status, reason, Fordefi
link and transaction hash, refreshed every 15 s.

## Data model

`20261210000001_trustee_actions.sql`: `trustee_actions` (unique
`(created_by, idempotency_key)`; partial unique index on `vault_id` over the
open statuses) and the append-only `trustee_action_status_history`.

## Configuration

| Where | Var | Meaning |
|---|---|---|
| api | `FORDEFI_ROLES` | Role → `{ group, app_roles, vaults }`; the `vaults` entry of the action's chain is the source vault. |
| worker | Fordefi credentials, `CHAIN_<id>_FORDEFI_CHAIN` | As for deposit routing. |
| worker | `CHAIN_<id>_RELAYER_STELLAR_ACCESS_MANAGER_ID`, `CHAIN_<id>_STELLAR_INDEXER_LOAN_REGISTRY_ADDRESS`, the Stellar RPC | The `execute` target and the registry. Missing → the tracker does not start on that chain (a log line), the worker still starts. |
| worker | `TRUSTEE_ACTION_MAX_TIME_SECS` | Validity window of the transaction, default `604800` (7 days). |

## Deployment

Code grants nothing on chain. For each role vault, grant its `vault_address`
the AccessManager role of the functions that role may call, on every chain the
vault serves, with the same admin step that grants a trustee wallet today: the
trustee vault gets `TRUSTEE` (which `update_mutable` maps to). Without it the
simulation fails and the action ends `failed` with `Error(Contract, #1)`.

Fund each role vault with XLM for fees (the resource fee bid includes the 50 %
margin; unused resource fee is refunded). In Fordefi, the role vault's policy
must require the group's quorum for `stellar_raw_transaction` and let the API
User create transactions from the vault.

## Open points

- The Fordefi console link is `https://app.fordefi.com/transactions/<id>`, not
  checked against the live console.
- An expired action's Fordefi transaction is not cancelled in Fordefi.
