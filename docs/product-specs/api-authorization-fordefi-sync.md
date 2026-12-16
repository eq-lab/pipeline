# API Authorization — Fordefi sync data, response shapes and on-chain role check

Split out of [api-authorization-fordefi-roles.md](./api-authorization-fordefi-roles.md)
(#2797, spec size limit); that spec owns the behavior, roles and configuration.

## On-chain role check

On every sync tick the worker reads the AccessManager for each role vault, on
every Stellar chain with `CHAIN_<id>_STELLAR_INDEXER_ACCESS_MANAGER_ADDRESS`
set. For each Stellar function the trustee dashboard calls for the role, it
reads `get_target_function_role(target, function)` and
`can_call(vault_address, target, function)`. The call set is in code (`CHECKS`):

- `trustee`: Minter `disburse`, `settle_wire_out`, `cancel_wire_out`,
  `assign_wire_in`, `return_wire_in`, `open_ramp`, `close_ramp`, `record_expense`;
  SecurityRegistry `revalue`, `record_extension_consent`; DealTokenFactory
  `register_deal`; LoanRegistry `update_mutable`, `close_loan`.
- `cash_reporter`: Minter `record_income`, `record_wire_in`, `repay`.
- `risk_council`: LoanRegistry `draw_loan`, `rollover`, `set_default`, `cure`,
  `write_down`, `close_defaulted`, `amend_economics`, `adjust_interest` (on Stellar
  `draw_loan` and `rollover` belong to `RISK_COUNCIL`,
  [trustee-flows](../frontend/trustee-flows.md#risk-council-draw-and-rollover-2713));
  SecurityRegistry `set_terms`, `resolve_flag`, `release_with_consent`,
  `set_inspectors`; Minter `reverse_repay`.
- `security_agent`: SecurityRegistry `register`, `perfect`, `handover`, `attest`,
  `add_doc`, `release`, `report_mandate_breach`, `start_enforcement`, `mark_enforced`.
- `inspection_operator`: SecurityRegistry `record_inspection`.

The expected on-chain role is the upper-cased key (`risk_council` →
`RISK_COUNCIL`). No delay is expected in code: the delay comes from the contract,
so a Risk Council delay of 0 or 86400 s both pass. A `warn` log naming role, vault, chain and function is written when another role
guards the function (the log names the role expected and the role found), when the vault
can call it neither immediately nor with a delay (no grant), or when an answer is
unreadable. A role with no problem gets one `info` line with the delays read
(`immediate` or `delay N s`). Functions on a target that is not configured for the
chain (`CHAIN_<id>_STELLAR_INDEXER_*` contract address unset) are skipped.
Login is never blocked: the chain stays the authority. No ops health signal; EVM
chains are not checked.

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
