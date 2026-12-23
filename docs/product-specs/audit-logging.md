# Audit Logging

## Overview

Every privileged action executed by the relayer service is recorded in an append-only audit log. The log is the authoritative operational record for the protocol and is retained for the lifetime of the protocol.

## Log Structure

Each log entry captures:

| Field | Description |
|---|---|
| `timestamp` | Wall-clock time of the action |
| `action_type` | Categorised action label (see categories below) |
| `trigger` | The triggering on-chain event or trustee signature that authorised the action |
| `tx_hash` | On-chain transaction hash of any resulting blockchain transaction (null for off-chain-only actions) |
| `invariant_before` | State of the relevant invariant before the action |
| `invariant_after` | State of the relevant invariant after the action |
| `input_parameters` | Full input parameters passed to the action |

## Action Categories

| Category | Description |
|---|---|
| `deposit_mint` | PLUSD minted in response to a USDC Transfer event from a whitelisted LP |
| `yield_mint` | PLUSD minted in response to a trustee-signed RepaymentSettled or TreasuryYieldDistributed event |
| `lp_payout` | USDC outflow from the Capital Wallet to an LP destination address, triggered by a WithdrawalQueue fill |
| `usdc_usyc_swap` | Automated USDC ↔ USYC conversion executed by the relayer under the band-keeping rules |
| `loan_disbursement_preparation` | Relayer preparation of the Capital Wallet outflow transaction in response to a LoanMinted event (prior to trustee + team co-signature) |
| `loan_registry_mutation` | Any call to LoanRegistry: mintLoan, updateMutable, setDefault, closeLoan |
| `notification_dispatch` | Emission of a notification event to one or more recipients (watchlist, margin call, payment delay, AIS blackout, CMA discrepancy, status transition) |

## Purposes

The audit log serves three distinct purposes:

1. **Incident investigation.** Every symptom observed on-chain or off-chain can be traced back to the causing relayer action, the triggering event, and the full input state at that moment.

2. **Compliance evidence.** Every PLUSD mint and every Capital Wallet outflow is traceable to a specific authorised trigger (an on-chain event or a trustee signature). This satisfies the traceability requirement for regulatory and counterparty compliance review.

3. **Audit substrate.** The Tier 1 auditor consumes the log to verify that operational behaviour matches the specified design — that auto-signing occurred only within the pre-authorised patterns and that invariants held across all state transitions.

## Third-Party Log Sink

The audit log is mirrored in near-real-time to an independent third-party log sink operating outside the relayer service's infrastructure. The sink is either:
- A separate cloud account managed by the Pipeline Trust Company (trustee-managed), or
- A dedicated SIEM service.

Properties of the sink:
- **Append-only write access.** The relayer service can only append to the sink; it cannot modify or delete historical entries.
- **No-delete guarantee.** The sink configuration enforces immutability. Even a full compromise of the relayer service infrastructure cannot retroactively alter the log record.
- **Real-time mirroring.** Entries are pushed to the sink as they are written — not in batches — so the gap between the relayer log and the sink is minimised.

## Retention

Retention period is the lifetime of the protocol. No entries are deleted or archived to a lower-fidelity store.

## Scope

The audit log covers relayer service actions only. Operator actions taken by team members, trustees, and originators inside the Operations Console are also logged to the same append-only store, with the actor's authenticated session identifier, the target resource, and the outcome recorded for each action.

## Trustee dashboard feed (`GET /v1/audit-log`)

The Trustee dashboard's Audit Log page (Surface 17, see [trustee-dashboard](./trustee-dashboard.md)) is backed by the read-only `GET /v1/audit-log` endpoint. This endpoint is **not** a mirror of the full protocol audit log described above — that store (with `action_type`, `trigger`, `invariant_before/after`, `input_parameters`) is append-only and mirrored to an external sink, and is not queryable from the API's Postgres.

Instead, the endpoint serves the **on-chain subset** of auditable activity, sourced from indexed `contract_logs` events — the same substrate as the other Trustee reads. It surfaces:

- **Loan lifecycle:** `LoanDrawn`, `PaymentRecorded`, `LoanStatusUpdated`, `LoanClosed`, `LoanDefaulted`, `LoanRolledOver`, `EconomicsAmended`, `Disbursed`, `Undisbursed`, `PaymentUnrecorded`, `LoanWrittenDown`, `InterestAdjusted` (#1433, #1434).
- **Minter cash events (#1478):** `CashDisbursed`, `CashDisbursementReversed`, `CashRepaid`, `CashRepaymentReversed`, `WireInReturned`, `WireOutRequested`, `WireOutSettled`, `WireOutCancelled`, `RampOpened`, `RampClosed`, `CashRecorded`, `MintCorrected`, `LossAbsorbed`, and `CashCorrected` (EVM only; Stellar writes a `Correction` as `CashRecorded`).
- **Yield booking (EVM only):** `YieldBooked` (`Minter.mintYield`; "Yield booked — $X", details `amount`, `epoch`, Protocol scope).
- **CollateralRegistry lot events (#1478, legacy):** `Pledged`, `HaircutSet`, `FloorSet`, `Revalued`, `StageUpdated`, `ControlUpdated`, `DocAdded`, `QuantityAdjusted`, `Released`, `Liquidated`, `MarginCall`. EVM rows render as before. Stellar rows of these names are history from the replaced registry: their `action` carries the suffix ` (legacy collateral registry)`, while `details` and `event_name` are unchanged. `LoanCCRUpdated` keeps rendering unchanged on both chains.
- **SecurityRegistry events (#1781, #1940):** 25 names (Stellar and EVM; the three `SecurityDefaultBreach*` are EVM only; `SecurityInspectionApproved` is history of older Stellar registries, no current contract emits it, #2885): `SecurityRecordRegistered`, `SecurityRecordPerfected`, `SecurityRecordHandedOver`, `SecurityRecordAttested`, `SecurityDocAdded`, `SecurityRecordReleased`, `SecurityMandateBreach`, `SecurityEnforcementStarted`, `SecurityRecordEnforced`, `SecurityTermsSet`, `SecurityRevalued`, `SecurityMarginCall`, `SecurityPriceStale`, `SecurityMarginCallCured`, `SecurityInspectionRecorded`, `SecurityInspectionApproved`, `SecurityRecordFlagged`, `SecurityFlagResolved`, `SecurityExtensionConsent`, `SecurityInspectorsSet`, `SecurityRegistryPaused`, `SecurityRegistryUnpaused`, `SecurityDefaultBreach`, `SecurityDefaultBreachPriceStale`, `SecurityDefaultBreachCleared`. Scope is `Loan #<id>`, except `SecurityInspectorsSet` and the two pause rows, which are `Protocol`. Conventions: bps become 2-dp percent strings under `_pct` keys (`8750` is `"87.50"`, `-5` is `"-0.05"`), and the action adds `%`; variances in the action carry an explicit `+` when positive; an `ltv_bps` of `4294967295` (no counted value, or overflow) is `ltv_pct: null` and the action says `LTV unbounded`; `default_rate` is converted from the loan-registry 1e6 scale; times (`cure_by`, `new_maturity`) and durations stay raw second strings in `details`, and the action shows times as ISO-8601 and `cure_period` as the largest exact unit (`14d`, `2h`, `90s`); hashes and addresses (including the attester of `SecurityRecordAttested`, the inspectors and the approver) appear in `details` only, never in `action`. `SecurityTermsSet` leaves out the contract-kept `margin_call_at` and `default_breach_at`. When the row carries `default_ratio_bps` the action appends `, default ratio X%` and `details.default_ratio_pct` is added; when it carries `originator_fee_rate`, `details.originator_fee_rate_pct` is added (1e6 scale, like `default_rate`). EVM rows and rows from a 15-field Stellar registry (chain 99000002) carry both; rows from a 12-field Stellar registry carry neither and render exactly as before. `SecurityDefaultBreach` reads `Default breach — LTV X% above Y% default ratio` (details `ltv_pct`, `default_ratio_pct`), `SecurityDefaultBreachPriceStale` reads `Price stale — LTV X% above Y% default ratio, no default breach until revalued` (same details) and `SecurityDefaultBreachCleared` reads `Default breach cleared — LTV X%` (details `ltv_pct`); the `4294967295` rule applies and a missing param falls back to the bare title. `SecurityMarginCall` uses neutral wording because a call opened by `resolve_flag(TopUpRequired)` can sit at or below the margin call ratio. `SecurityPriceStale` repeats while the loan stays above the ratio with a stale price; each on-chain row is rendered. **Enforcement proceeds:** `SecurityRecordEnforced` links the Minter `CashRepaid` rows that booked its proceeds (the contract repays with `sale_id` = the record id, `0` meaning no sale): same chain, same loan, `sale_id` equal to the record id, minus any repayment reversed by `CashRepaymentReversed`. `details.repayment_ids` lists them ascending (`[]` when none), `details.proceeds` is their summed cash in the chain's decimals (`null` when none), and the action reads `... enforced — proceeds $X repaid (repayment #2)`. The link does not depend on row order, and the `CashRepaid` items themselves are unchanged. Raw amounts are read as plain integers only; an exponent, decimal or oversized value renders as a missing amount (`null`), and a time outside the representable range drops its clause from the action while `details` keep the raw string. Not listed: the record NFT `mint` / `burn` (dropped by the indexer), the AccessManager, and the contract-administration row `SecurityLoanRegistrySet`. Spec of the stored rows: [security-registry-events.md](../references/security-registry-events.md).
- **WithdrawalQueue recovery rate (#1791):** `WithdrawalRateSet` ("Withdrawal recovery rate set — <ratio>", e.g. `0.850000`, Protocol scope; `details.new_rate` is the raw 6-dp integer).
- **DealTokenFactory events (#1478):** `DealRegistered` (`details.cargo` is `null` for Stellar deals registered after contracts #38 and EVM deals on factories from contracts #51, including Arbitrum One), `DebtSynced`, `CargoSynced` (legacy factories only; removed in contracts #38, historical rows still render). Per-transfer `DealTokenTransfer` rows are deliberately not surfaced — too noisy.
- **Pocket events (#1789):** `PocketOpened` (details `amount`, `snapshot_ledger`, `supply_at_snapshot`), `PocketReleased` (`principal`, `released`, `interest`), `PocketUnreleased` (`principal`, `interest`), `PocketBurned` (`amount`, `burned`), `PocketClaimed` (`holder`, `paid`, `paid_zero`; the action reads "nothing claimable" when `paid_zero`). Scope is `Loan #<id>`. `supply_at_snapshot` is an sPLUSD share count and is passed through unscaled; every other amount is rendered with the row's chain kind.
- **Historical rows:** `YieldMinted`, `LoanCCRUpdated` and `LoanLocationUpdated` are read-path-only on **both** arms post-#1434 — no new rows are produced on either chain, but historical rows written by the pre-rework parsers keep rendering.

Params keys are read exactly as the EVM and Stellar parsers write them. Events carrying a `loan_id` get `scope` = `Loan #<id>`; the rest (wire, ramp, cash-ledger, supply events) are `Protocol`. Minter, CollateralRegistry, SecurityRegistry, DealTokenFactory and Pocket rows carry no loan snapshot, so their `reference` is empty. `CashRepaid.fee_shares` is an sPLUSD share count and is passed through unscaled; every other amount is rendered with the row's chain kind (collateral values and quantities and deal-token amounts are 6 decimals on EVM and 7 on Stellar, TD-145).

`PaymentUnrecorded`'s projection is shape-tolerant (#1434): Stellar rows carry `senior_principal_repaid`/`senior_interest`, EVM rows carry only `outstanding` (the on-chain event itself carries no amounts), and each row renders only the keys it actually has. `LoanRolledOver` and `EconomicsAmended` read `new_rate` and `new_maturity_timestamp` from the nested `params.event` and render `details.new_rate_bps` (the contract's 1e6-scaled rate converted to bps) and `details.new_maturity_timestamp` (#1532).

**Chain scope (#1595).** `chain_id` is optional: omitted = every configured chain merged newest-first (`block_timestamp`, then block number, then log index); a configured id = that chain; a well-formed id outside `CHAINS` = `200 {"items":[]}` with no DB call; malformed or repeated = `400`. Each item carries its `chain_id`, and kind-dependent rendering uses the row's own chain kind. The Trustee frontend keeps sending its chain id, so it keeps a per-chain feed. The feed is chain-scoped, not LoanRegistry-scoped: as an audit trail it keeps every registry's events, so after a registry redeploy on the same chain old and new loans can share a `Loan #<id>` scope.

It returns the full feed, newest first (not paginated); each entry carries `chain_id`, a rendered `action` string, the raw `event_name`, a curated `details` object, the loan/protocol `scope` (`"Loan #<id>"` or `"Protocol"`), an ISO-8601 `timestamp`, `tx_hash` — the hash of the transaction that emitted the event, as indexed (EVM `0x`-prefixed, Stellar bare hex; #3016) — and `reference` — the friendly loan name (`"<originator> — <commodity>"`, sourced from the loan's on-chain snapshot; empty string for rows without a snapshot or a loan missing either field, #1094). `reference` previously held the on-chain transaction hash; the hash now has its own `tx_hash` field, which the Risk Council pages use for their [completed actions](../frontend/trustee-flows.md#risk-council-completed-actions). The Audit Log table does not show it.

Amounts are normalized to 6-decimal dollar units before rendering, chain-kind aware: Stellar's Soroban contracts store monetary fields at 7 decimals (#901), so Stellar rows are divided by 10 before the base-6 formatting EVM rows get for free. #1433 added that normalization together with the fix for #1096 — loan-registry rows nest their fields under `params.event`, so before #1433 every loan-event amount rendered as `null` rather than overstated; the overstatement was only ever reachable on the flat `YieldMinted` path.

Off-chain entries visible in the design prototype — fiat wire confirmations, MPC co-signatures, USDC↔USYC swaps, and Operations Console operator actions — are **not** included in v1, because they live only in the non-queryable audit store. Serving them (by persisting the protocol audit log to a queryable table) is tracked as a follow-up.
