# Trustee actions signed by a Fordefi role vault

Part of epic #2611, children #2613, #2614 (queue, cash book, rebuild), #2616
(loans and deal tokens) and #2617 (Risk Council and scheduled operations). Related:
[api-authorization-fordefi-roles.md](./api-authorization-fordefi-roles.md),
[smart-contracts-registry.md](./smart-contracts-registry.md).

## Overview

The trustee app has no browser wallet (#2620): a trustee signs in by email only and every on-chain
action goes through this path. The app sends the action to
the API; the backend builds the Soroban transaction with the **role vault** (a Fordefi vault) as
source and caller, and Fordefi collects the quorum of the vault's user group, signs and broadcasts
it. Nobody keeps a tab open while it waits.

The LoanRegistry and DealTokenFactory writes (see [Calls](#calls)), the Risk Council's LoanRegistry
calls (through AccessManager `execute` or `schedule`,
[trustee-actions-risk-council.md](./trustee-actions-risk-council.md), #2617), the SecurityRegistry
calls ([trustee-actions-security.md](./trustee-actions-security.md), #2618) and the Minter cash and
wire calls ([trustee-actions-cash.md](./trustee-actions-cash.md), #2615) take this path. The path is
**Stellar only**: the app refuses an EVM-target action before any request with "Not supported via
backend: the trustee app sends Stellar actions only." There is no wallet fallback.

## Calls

`AccessManager.execute(target, fn, args, vault)`; `update_mutable`, `close_loan`, `register_deal` need
the immediate `TRUSTEE` role (`trustee` vault). `draw_loan` and `rollover` are `RISK_COUNCIL` calls
with `mode: schedule | execute` ([Risk Council](./trustee-actions-risk-council.md); `risk_council` vault, trustee-only `403`).

| `type` | Target | `params` | Encoded args |
|---|---|---|---|
| `update_mutable` | LoanRegistry | `{ loan_id: u32, status: Approved \| Performing \| WatchList \| Default, metadata_uri: 1–2048 bytes }` | `[u32, [Symbol(status)], String]` |
| `draw_loan` | LoanRegistry | `{ mode, metadata_uri: 1–2048 bytes, economics: { borrower_ref: 64 hex, original_facility_size, original_senior_tranche, original_equity_tranche, original_offtaker_price: u128 integer strings, senior_interest_rate: u32, origination_date: u64, original_maturity_date: u64 } }` (the submission's served `draw_loan` block) | `[String, ImmutableLoanData map]` |
| `rollover` | LoanRegistry | `{ mode, loan_id: u32, new_rate_bps: u32 (× 100 fits u32), new_maturity: u64 }` | `[u32, u32 new_rate_bps × 100, u64]` |
| `close_loan` | LoanRegistry | `{ loan_id: u32, reason: ScheduledMaturity \| EarlyRepayment }` | `[u32, [Symbol(reason)]]` |
| `register_deal` | DealTokenFactory | `{ loan_id: u32 }` | `[u32]` |

**Counters.** `draw_loan` allocates `NextLoanId` and `rollover` the loan's next economics epoch.
They are built only when claimed, from the vault's queue, so actions of one vault never race each
other. If another transaction (a wallet call) moves the counter between build and apply, the
footprint no longer covers the new key; the chain fails it with a footprint or
`Error(Storage, ExceededLimit)` error and the action ends `rebuild_needed`.

## Flow

1. **Submit (API).** `POST /v1/trustee/actions` with `{ chain_id, type, params, idempotency_key }`.
   The API checks, in order:
   - `type` is known, `params` valid ([Calls](#calls); Risk Council types: see
     [Risk Council](#risk-council)), `chain_id` a configured Stellar chain → else `400`;
   - an email sign-in (else `403`), `FORDEFI_ROLES` set (else `503`), and the caller's **current**
     Fordefi permissions (the fresh rows of the role resolve, #2648) reach this chain's vault of a
     signing role allowed for the type ([Calls](#calls)) → else `403`; that vault is a UUID + `G…`
     address → else `503`;
   - `draw_loan`: no other draw of its `metadata_uri` and `mode` on the chain is open or done (not
     `failed`/`rejected`/`expired`, a rebuilt `rebuild_needed`, or a `done` schedule: it may have
     expired on chain) → else `409`; a retry with the same `idempotency_key` returns its action.

   It records a `queued` row with the role, the vault and the caller, and answers `202` with it at
   once. The same `idempotency_key` from the same caller returns the existing action. A busy vault
   does not refuse: the action waits `queued` behind the vault's earlier ones.
2. **Dispatch, build and create (worker).** Per Stellar chain, every relayer tick, the tracker
   takes the oldest `queued` action of each vault, oldest first, and claims it (`queued` →
   `creating`) only if the database allows it: the vault has no action in Fordefi (`creating`,
   `waiting_approval`, `signed`, `submitted`) and, for a cash-book action, no other cash-book
   action on the chain is in Fordefi (see [Cash book](#cash-book)). A refused head stays first in
   its vault's queue; nothing behind it jumps it. The transaction is built only now, against the
   current state: the tracker builds `execute(target, type, args, vault)` ([Calls](#calls)) (or,
   for a Risk Council `mode: schedule`, `schedule(loan_registry, type, args, 0, vault)`) with the
   vault as source at its sequence + 1, simulates it, adds 20 % to instructions and read/write
   bytes and 50 % to the resource fee, sets `maxTime` to now + `TRUSTEE_ACTION_MAX_TIME_SECS`, and
   creates a Fordefi `stellar_raw_transaction` with `push_mode: auto` from the role vault. The
   Fordefi idempotence id is derived from the action id; the note names the action, the person's
   email, the role and the action id. An unreachable RPC or Fordefi returns it to `queued`, still
   first in line.
3. **Track (worker).** The tracker polls Fordefi and moves the status forward.

## Risk Council

Types, params, schedule/execute and the trustee-app path:
[trustee-actions-risk-council.md](./trustee-actions-risk-council.md).

## Cash book

Minter calls that allocate `NextEntryId` → `CashEntry(n)` are never in Fordefi at the same time on
a chain, whichever role vault sends them: `disburse`, `record_expense`, `close_ramp` (trustee),
`record_income` (cash reporter), `reverse_disburse`, `record_correction` (risk council). A partial
unique index on `chain_id` over these types in the Fordefi statuses enforces it; the worker only
reacts to its refusal. `close_ramp` counts whether or not it books a loss, since the loss depends
on the ramp on chain. The trustee and cash reporter types are actions since #2615 and the risk
council's since #2617.
`record_wire_in` (`NextWireInId`) and `open_ramp` (`NextRampId`) have their own per-chain indexes
([trustee-actions-cash.md](./trustee-actions-cash.md#counters)).

## Lifecycle

| Status | Meaning |
|---|---|
| `queued` | Recorded; waiting for its vault (and, for a cash-book action, the cash book), or for Fordefi or the RPC to come back. Not built yet. |
| `creating` | Claimed by the worker: being built and created in Fordefi. |
| `waiting_approval` | In Fordefi, waiting for the vault group's quorum. |
| `signed` | Signed by Fordefi, not yet on chain. |
| `submitted` | Pushed to the chain, not final. |
| `done` | On chain; `tx_hash` is set. |
| `rejected` | Aborted in Fordefi (an approver rejected it or policy blocked it); `error` holds the reason. |
| `failed` | A business precondition refused it: the simulation at build (e.g. missing AccessManager role, wrong current status, reference already used, paused) or the chain with a contract error; or Fordefi refused it, or its creation outcome is unknown. `error` holds the reason. |
| `rebuild_needed` | It failed because state moved while it waited: `txBAD_SEQ`, `txTOO_LATE`, a footprint or resource mismatch (`txSOROBAN_INVALID`, resource limits, `ExceededLimit`, archived entry), or `maxTime` (plus 5 minutes of clock grace) passed before it reached the chain. `error` holds the reason. |
| `expired` | Only on actions from before #2614; expiry is now `rebuild_needed`. |

Fordefi states map as: `waiting_for_approval`, `approved`, `waiting_for_signing_trigger`,
`finalized_for_signing`, `pending_signature` → `waiting_approval`; `signed` → `signed`;
`completed` → `done`; `aborted` → `rejected`; the deposit-routing failure states →
`rebuild_needed` when the reason names one of the moved-state codes above and no
`Error(Contract, …)`, or after `maxTime`, else `failed`; every other pending state → `submitted`.

Safe to repeat and across restarts: each move is conditional on the current status, so concurrent
workers move an action once, and the queue lives only in the database. A claim cut off by a restart
(`creating` for 15 minutes) or a create with an unknown outcome is not re-sent: it ends `failed`
with "outcome unknown", to be reconciled by its note in Fordefi. `creating`, `waiting_approval`,
`signed` and `submitted` hold the vault; a terminal status (`done`, `failed`, `rejected`,
`expired`, `rebuild_needed`) frees it.

## Rebuild

`POST /v1/trustee/actions/{id}/rebuild` on the caller's own `rebuild_needed` action, while the
caller still holds its role, queues a new action with the same chain, type, params, role and vault
and `rebuild_of` = the original id. It is built against the current state at dispatch and asks for
approval again as a new Fordefi request. Only `rebuild_needed` (a terminal status: its Fordefi
transaction failed, or its `maxTime` has passed so it cannot land) can be rebuilt, so the old
signed transaction never lands as well. An action is rebuilt at most once; repeating the call
returns the same rebuild. A rebuild that itself ends `rebuild_needed` can be rebuilt in turn.

Every status change appends a row to `trustee_action_status_history` (when,
from → to, reason; the submitting account for the `queued` row).

## API

| Endpoint | Who | Returns |
|---|---|---|
| `POST /v1/trustee/actions` | email session with an allowed role | `202` and the action |
| `GET /v1/trustee/actions` | any session | the caller's own actions, newest first, at most 100 |
| `GET /v1/trustee/actions/in-flight?chain_id=` | email session | every member's `queued`, `creating`, `waiting_approval`, `signed` and `submitted` actions on the chain, of the roles the caller holds there now, oldest first, as `{ id, chain_id, type, params, role, status, created_at }` (no creator or idempotency key); the app's in-flight guard reads it so a second member cannot queue a duplicate |
| `GET /v1/trustee/actions/{id}` | any session | the caller's own action, else `404` |
| `POST /v1/trustee/actions/{id}/rebuild` | email session still holding the action's role | `202` and the rebuild; `404` not the caller's; `403` role gone; `409` not `rebuild_needed` |
| `GET /v1/trustee/vaults` | email session | `[{ role, chain_id, vault_address }]` for the role vaults Fordefi permits the caller on now; the app reads AccessManager state as that vault |

An action is `{ id, chain_id, type, params, role, vault_id, vault_address, created_by,
idempotency_key, fordefi_tx_id, status, tx_hash, error, valid_until, rebuild_of, created_at, updated_at }`.

## Trustee app

Every trustee action in the app, **Update lifecycle**, **Rollover**, **Close loan**,
**Register debt token**, the origination **Approve** draw and the cash, security and Risk Council
actions, posts the action and shows "<action> sent for approval" with links to Fordefi and to **My
Actions**. There is no wallet, `can_call` read or connect prompt; the API checks roles. On an EVM
target the action fails with "Not supported via backend". A sent draw records no review: Approve stays
blocked on the page until the indexer links the drawn loan, then records the review only, as for a
loan already on-chain; after a reload, Approve gets the API's `409` instead.
**My Actions** (`/actions`) lists the caller's actions with status, reason, Fordefi link and
transaction hash, refreshed every 15 s. A `queued` action shows "Queued"; a `rebuild_needed` one
"Needs rebuild" with its reason and a **Rebuild and send for approval** button until rebuilt.

## Data model

`20261210000001_trustee_actions.sql`: `trustee_actions` (unique `(created_by, idempotency_key)`)
and the append-only `trustee_action_status_history`. `20261211000001_trustee_action_queue.sql`: the
`rebuild_needed` status, `rebuild_of` (unique, references the original), a partial unique index on
`vault_id` over the Fordefi statuses (`queued` no longer holds the vault) and the cash-book index on
`chain_id`. `20261212000001` and `20261213000001` add the same kind of index for
`record_inspection`, `record_wire_in` and `open_ramp`.

## Configuration

| Where | Var | Meaning |
|---|---|---|
| api | `FORDEFI_ROLES` | Role → `{ app_roles, vaults }`; the `vaults` entry of the action's chain is the source vault. |
| worker | Fordefi credentials, `CHAIN_<id>_FORDEFI_CHAIN` | As for deposit routing. |
| worker | `CHAIN_<id>_RELAYER_STELLAR_ACCESS_MANAGER_ID`, `CHAIN_<id>_STELLAR_INDEXER_LOAN_REGISTRY_ADDRESS`, the Stellar RPC | The `execute` target and the registry. Missing → the tracker does not start on that chain (a log line), the worker still starts. |
| worker | `CHAIN_<id>_STELLAR_INDEXER_DEAL_TOKEN_FACTORY_ADDRESS` | The `register_deal` target. Missing → `register_deal` actions end `failed`; the others run. |
| worker | `TRUSTEE_ACTION_MAX_TIME_SECS` | Validity window of the transaction, default `604800` (7 days). |

## Deployment

Code grants nothing on chain. For each role vault, grant its `vault_address` the AccessManager role
of the functions that role may call, on every chain the vault serves, with the same admin step that
grants a trustee wallet today: the trustee vault gets `TRUSTEE` (which every call in
[Calls](#calls) maps to), the Risk Council vault gets `RISK_COUNCIL`; the other roles' grants are
in [trustee-actions-security.md](./trustee-actions-security.md#configuration-and-grants) and
[trustee-actions-cash.md](./trustee-actions-cash.md#configuration-and-grants). Without it the
simulation fails and the action ends `failed` with `Error(Contract, #1)`.

Fund each role vault with XLM for fees (the resource fee bid includes the 50 % margin; unused
resource fee is refunded). In Fordefi, the role vault's policy must require the group's quorum for
`stellar_raw_transaction` and let the API User create transactions from the vault.

## Open points

- The Fordefi console link `https://app.fordefi.com/transactions/<id>` and the moved-state
  result-code words in Fordefi's error text are not checked against the live console.
- An expired action's Fordefi transaction is not cancelled; it cannot land after `maxTime`.
