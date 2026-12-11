# Trustee actions: Risk Council and scheduled operations

Part of epic #2611, child #2617. Builds on
[trustee-actions.md](./trustee-actions.md) (submit, queue, build, track,
rebuild); the Risk Council screens are in
[trustee-flows.md](../frontend/trustee-flows.md).

## Action types

Role `risk_council`; the type is the LoanRegistry function, the call goes
through AccessManager from the Risk Council vault. `params` always carry
`mode`: `execute` (a function without delay, or a scheduled operation whose
delay has passed) or `schedule` (starts the AccessManager delay; the operation
then appears in the pending-operations read API with the vault as `caller`).
No other keys are accepted; a bad value answers `400`, a caller without the
`risk_council` role `403`.

| Type | Params besides `mode` | Encoded args |
|---|---|---|
| `set_default`, `cure` | `loan_id: u32` | `[loan_id]` |
| `amend_economics` | `loan_id`, `rate_bps: 1–10000`, `maturity: u64 > 0` (unix s) | `[loan_id, rate_bps × 100, maturity]` |
| `adjust_interest` | `loan_id`, `delta`: non-zero signed integer string (i128), `reason_hash`: 64 lowercase hex | `[loan_id, delta, bytes32]` |
| `write_down` | `loan_id`, `amount`: positive integer string in base units (u128) | `[loan_id, amount]` |
| `close_defaulted` | `loan_id`, `reason: Default \| OtherWriteDown` | `[loan_id, [reason]]` |

The worker builds `execute(loan_registry, type, args, vault)` or
`schedule(loan_registry, type, args, 0, vault)` and otherwise handles the
action like any other (simulation, margins, Fordefi, tracking, rebuild).

`reverse_repay` (#2659) is the same for the Minter
(`CHAIN_<id>_STELLAR_INDEXER_MINTER_ADDRESS`): params `mode`, `loan_id: u32`,
`repayment_id: u32`, `ref_hash` (64 lowercase hex, not zero); args
`[loan_id, repayment_id, bytes32]`; `execute(minter, …)` or
`schedule(minter, …, 0, vault)`. The worker refuses (`failed`) a `ref_hash`
other than `sha256("pipeline:reverse_repay:{minter}:{loan_id}:{repayment_id}")`
for the chain's Minter. It does not allocate a cash-book entry, so it is not in
the cash-book index. The flow is in
[loan-repayment-recovery.md](./loan-repayment-recovery.md#trustee-app).

## Scheduled operations

Executing a scheduled operation is the same type with `mode: execute` and the
same arguments: AccessManager matches the operation by caller, target, function
and arguments, so only the vault that scheduled it can execute it, and an
operation that is not ready or no longer scheduled fails at simulation
(`failed`). The keys a `schedule` writes are fixed by the call, so a `schedule`
that waits in the queue builds the same way later; an `execute` after the delay
waits in the same per-vault queue.

`GET /v1/trustee/actions/scheduled?chain_id=` (email session) serves every
member's `done` `mode: schedule` actions on the chain, of the roles the caller
holds there now, that no later `done` `mode: execute` action of the same role,
type and other params consumed, newest first, at most 100, in the in-flight
shape (no creator or idempotency key). The Risk Council pages list scheduled
operations from it and keep a call only while its AccessManager schedule reads
a ready time, so one member's schedule shows to every member of the role.

## Trustee app

On a Stellar chain, the Risk Council pages (Escalate,
Amend economics, Default resolution) read `can_call` and the schedule as the
Risk Council vault (`GET /v1/trustee/vaults`), not a wallet. Their action
button posts the call as an action with `mode` from that read (`schedule` while
the delay applies, else `execute`) and shows "Sent for approval in Fordefi"
with links to Fordefi and **My actions**. **Execute** on a LoanRegistry row of
"Scheduled operations" is enabled when the vault scheduled it and the row is
ready; it decodes the served `args_xdr` back to the call (a row whose args do
not re-encode to the same XDR shows the argument-mismatch copy) and posts it
with `mode: execute`. A Minter `reverse_repay` row executes the same way from
the loan page's Repayment recovery card, where the hub's row links. The session bridge of scheduled operations is not used on
this path: the operation is served by the pending-operations read API once
Fordefi has landed it. On an EVM chain the action fails with "Not supported
via backend"; there is no wallet path.

## Not on this path

- Cancelling a scheduled operation (`AccessManager.cancel`): the Guardian's,
  with no Guardian vault in `FORDEFI_ROLES` and no screen (TD-159).
- SecurityRegistry Risk Council calls (`set_terms`, `resolve_flag`,
  `release_with_consent`, `set_inspectors`) are trustee actions of #2618, not
  of this path; see [trustee-actions-security.md](./trustee-actions-security.md).
- Minter Risk Council calls `reverse_disburse` and `record_correction`: no
  screen in the trustee app after the wallet removal (#2620). They are already
  in the cash-book index, so they serialize as soon as they are accepted.

## Deployment

Grant the Risk Council vault's `vault_address` the AccessManager role
`RISK_COUNCIL` on every chain it serves, and fund it with XLM for fees.
