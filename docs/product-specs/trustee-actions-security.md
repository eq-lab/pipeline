# SecurityRegistry trustee actions

Part of epic #2611, child #2618. Extends [trustee-actions.md](./trustee-actions.md)
(submit, queue, Fordefi lifecycle, rebuild); only what is specific to the
SecurityRegistry is here. The trustee app side is in
[trustee-flows.md](../frontend/trustee-flows.md#security-inspections-1857).

## Calls

Built against the current `pipeline-stellar-contracts` SecurityRegistry. `params` hold
exactly the listed keys (no others, none missing) → else `400`; the contract
checks the values (ratios, record state) at simulation, so a refusal ends the
action `failed` with its `Error(Contract, #n)`. Hashes are 64 lowercase hex,
decimals (`quantity`, `grade`, `value_per_unit`) are strings with at most 7
places, addresses are `G…` or `C…`.

| Type | Role (`FORDEFI_ROLES` key) | Route | `params` |
|---|---|---|---|
| `record_inspection` | `inspection_operator` | the registry directly, vault as `caller` (the contract checks `can_call` itself) | `record_id`, `inspection { inspector, kind, inspected_at, region, site_hash, quantity, grade, certificate_hash, certificate_no }` |
| `set_terms` | `risk_council` | AccessManager `schedule` or `execute` by `mode` | `mode`, `loan_id`, `terms`: either the 11 caller fields of the 12-field `Terms` (testnet registry) or those plus `default_ratio_bps` and `originator_fee_rate`, the 13 caller fields of the 15-field `Terms` (chain 99000002 registry, #2670); any other key set is refused. The contract's own `margin_call_at` (and `default_breach_at` in the 15-field shape) is sent as 0. The keys pick the shape; a shape the deployed registry does not have fails at simulation |
| `resolve_flag` | `risk_council` | as `set_terms` | `mode`, `record_id`, `inspection_id` (the flagging inspection), `outcome` (`Accepted`, `TopUpRequired`, `Escalated`), `reason_hash` |
| `release_with_consent` | `risk_council` | as `set_terms` | `mode`, `record_id`, `consent_hash` |
| `set_inspectors` | `risk_council` | as `set_terms` | `mode`, `inspectors` (no duplicates) |
| `revalue` | `trustee` | AccessManager `execute` | `record_id`, `value_per_unit`, `benchmark` (symbol), `report_hash` |
| `record_extension_consent` | `trustee` | AccessManager `execute` | `loan_id`, `new_maturity`, `consent_hash` |
| `check_coverage` | `trustee` | the registry directly, no `caller` (permissionless; the vault is only the source account) | `loan_id` |
| `register` | `security_agent` | the registry directly, vault as `caller` | `loan_id`, `lot_id`, `record { commodity, control { kind, reference }, docs [{ kind, sha256 }], perfection, protection, reference_grade, reference_quantity, region, release_condition, site_hash, unit }` |
| `perfect` | `security_agent` | as `register` | `record_id`, `evidence_hash` |
| `handover` | `security_agent` | as `register` | `from_record_id`, `to_record_id`, `evidence_hash` |
| `attest`, `start_enforcement` | `security_agent` | as `register` | `record_id` |
| `add_doc` | `security_agent` | as `register` | `record_id`, `kind` (`DocKind`), `sha256` |
| `release` | `security_agent` | as `register` | `record_id`, `reason_hash` |
| `pay_down` | `security_agent` | as `register` | `record_id`, `new_quantity` (decimal), `evidence_hash` |
| `mark_enforced` | `security_agent` | as `register` | `record_id`, `proceeds_hash` |
| `report_mandate_breach` | `security_agent` | as `register` | `loan_id`, `evidence_hash` |

A Risk Council call is two actions: `mode: schedule` sends AccessManager
`schedule(registry, fn, args, 0, vault)`; after the delay, `mode: execute` with
the same params sends `execute(registry, fn, args, vault)`. The operation id
covers the caller, so the same role vault must send both.

`approve_inspection` is not an action: the contracts removed it (contracts #71),
and `record_inspection` applies the inspection at entry. `resolve_flag` takes 4
arguments (`inspection_id` after `record_id`). The ten `security_agent` rows are
every SecurityRegistry method the AccessManager maps to `SECURITY_AGENT`
(`get_target_function_role`, #2666), on testnet and on chain 99000002; `pay_down`
exists only on the chain 99000002 registry (on testnet it is an unknown
function, so the action fails at simulation); `register` takes `docs` with the listed
entries and `mode` is refused. Enum names are the contract's (`Unit`, `Protection`,
`Perfection`, `ControlKind`, `DocKind`).

## Inspection count

`record_inspection` allocates the registry's `InspectionCount`, so like the
[cash book](./trustee-actions.md#cash-book) at most one is in Fordefi per chain,
across all vaults (a partial unique index on `chain_id`, migration
`20261212000001`); the rest wait `queued` behind their vault's queue.

## Configuration and grants

The worker reads `CHAIN_<id>_STELLAR_INDEXER_SECURITY_REGISTRY_ADDRESS` as the
target. Unset or invalid → these actions end `failed` ("not configured");
`update_mutable` is unaffected. Grant each role vault's `vault_address` on every
chain it serves: `TRUSTEE` (also `update_mutable`) to the trustee vault,
`RISK_COUNCIL` (delay 86400, so `schedule` then `execute`) to the risk council
vault, `INSPECTION_OPERATOR` (immediate) to the inspection operator vault,
`SECURITY_AGENT` (immediate, the registry enforces `can_call` itself) to the
security agent vault. A user without that vault gets `403` "your Fordefi roles do not allow <type>".
