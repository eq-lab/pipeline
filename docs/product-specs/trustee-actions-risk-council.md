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

## Scheduled operations

Executing a scheduled operation is the same type with `mode: execute` and the
same arguments: AccessManager matches the operation by caller, target, function
and arguments, so only the vault that scheduled it can execute it, and an
operation that is not ready or no longer scheduled fails at simulation
(`failed`). The keys a `schedule` writes are fixed by the call, so a `schedule`
that waits in the queue builds the same way later; an `execute` after the delay
waits in the same per-vault queue.

## Not on this path

- Cancelling a scheduled operation (`AccessManager.cancel`): the Guardian's,
  with no Guardian vault in `FORDEFI_ROLES` and no screen (TD-159).
- SecurityRegistry and Minter Risk Council calls (`set_terms`, `resolve_flag`,
  `release_with_consent`, `set_inspectors`, `reverse_repay`,
  `reverse_disburse`, `record_correction`): wallet path until their own
  children of #2611. `reverse_disburse` and `record_correction` are already in
  the cash-book index, so they serialize as soon as they are accepted.
- The wallet path stays for wallet sessions until the wallet-removal child.

## Deployment

Grant the Risk Council vault's `vault_address` the AccessManager role
`RISK_COUNCIL` on every chain it serves, and fund it with XLM for fees.
