# Minter cash and wire trustee actions

Part of epic #2611, child #2615. Extends [trustee-actions.md](./trustee-actions.md)
(submit, queue, Fordefi lifecycle, rebuild); only what is specific to the
Minter's cash and wire calls is here. The trustee app has no wallet path (#2620).

## Calls

Built against the current Minter. `params` hold exactly the listed keys (no
others, none missing) → else `400`. Amounts are raw `i128` integer strings in
the contract's 7 decimals, greater than zero (`received` may be `0`); hashes
are 64 lowercase hex and a `ref_hash` must not be the zero hash; `value_date`
is Unix seconds; addresses are `G…` or `C…`. The contract checks the rest at
simulation (reference already used, ramp or wire state, bank cash, paused), so a
refusal ends the action `failed` with its `Error(Contract, #n)`.

| Type | Role (`FORDEFI_ROLES` key) | Route | `params` |
|---|---|---|---|
| `record_wire_in` | `cash_reporter` | the Minter directly, vault as `caller` | `receiver`, `amount`, `value_date`, `ref_hash` |
| `repay` | `cash_reporter` | the Minter directly, vault as `caller` | `loan_id`, `repayment { equity_distributed, mgmt_fee, oet_alloc, offtaker_received, perf_fee, senior_interest, senior_principal_repaid }` (u128 integer strings), `value_date`, `ref_hash`, `sale_id` |
| `record_income` | `cash_reporter` | the Minter directly, vault as `caller` | `amount`, `value_date`, `ref_hash` |
| `disburse` | `trustee` | AccessManager `execute` | `loan_id`, `amount`, `value_date`, `ref_hash` |
| `open_ramp` | `trustee` | AccessManager `execute` | `direction` (`UsdcToBank`, `BankToUsdc`), `amount`, `ref_hash` |
| `close_ramp` | `trustee` | AccessManager `execute` | `id`, `received`, `ref_hash` |
| `record_expense` | `trustee` | AccessManager `execute` | `delta`, `value_date`, `ref_hash` |
| `assign_wire_in` | `trustee` | AccessManager `execute` | `id`, `receiver` |
| `return_wire_in` | `trustee` | AccessManager `execute` | `id`, `ref_hash` |
| `settle_wire_out` | `trustee` | AccessManager `execute` | `id`, `amount`, `value_date`, `ref_hash` |
| `cancel_wire_out` | `trustee` | AccessManager `execute` | `id` |

`reverse_repay` (Risk Council, `execute` or `schedule`) is in
[trustee-actions-risk-council.md](./trustee-actions-risk-council.md#action-types).

## Counters

- `NextEntryId` (cash book): `disburse`, `record_expense`, `close_ramp` and
  `record_income` were already serialized per chain by the
  [cash book](./trustee-actions.md#cash-book) index; they are now accepted as
  actions, so the lock holds.
- `NextWireInId` (`record_wire_in`) and `NextRampId` (`open_ramp`): at most one
  of each in Fordefi per chain, across all vaults (partial unique indexes on
  `chain_id`, migration `20261213000001`); the rest wait `queued`.
- `repay` derives its `ref_hash` in the app from the loan's
  `next_repayment_id` at submit. Two repays of one loan submitted before the
  first lands share the ref, so the second ends `failed` at simulation
  (`RefHashSeen`) and is entered again.

## Trustee app

The hooks behind Record wire-in, Record payment, Record income, Disburse,
Conversions (open and close ramp, bank charge), Escrowed wires (assign, return)
and Wire-outs (settle, cancel) post the action; there is no wallet and no
wallet `can_call` read, and an EVM target fails with "Not supported via
backend". Their read-only pre-checks (reference already used,
minter paused) still run first. The action then appears in **My Actions**.

## Configuration and grants

The worker reads `CHAIN_<id>_STELLAR_INDEXER_MINTER_ADDRESS` as the target.
Unset or invalid → these actions end `failed` ("not configured"); other actions
are unaffected. Grant on every chain the vault serves: `TRUSTEE` to the trustee
vault and `CASH_REPORTER` (execution delay 0) to the cash reporter vault.
