# Bridge Backend

**Scope:** Bridge service only — off-chain backend, indexer, yield co-signer, on-chain caller. Frontend and Trustee tooling are separate deliverables; Bridge exposes APIs they consume.
**Reference docs:** [`smart-contracts.md`](./smart-contracts.md) (contract spec v2.3), [`overview.html`](./overview.html) (architecture diagrams), [`security.md`](./security.md) (mint trust model + threat analysis)

---

## Identity

Bridge is the **off-chain backend** for the Pipeline protocol. It watches on-chain events, reconciles state, co-signs yield attestations, and submits operational transactions. It **never custodies USDC** — every dollar moves via the Capital Wallet (MPC) or directly from LP wallets.

**Deposits do not involve Bridge.** LPs deposit by calling the on-chain `DepositManager.deposit(amount)` directly. The contract atomically pulls their USDC to Capital Wallet and mints PLUSD 1:1. Bridge observes the events for reconciliation but is not in the critical path.

On-chain roles held by Bridge's hot key:

| Role | Target contract | What it gates |
|---|---|---|
| FUNDER | WithdrawalQueue | `fundRequest(queueId)`, `skipSanctionedHead()` |
| WHITELIST_ADMIN | WhitelistRegistry | `setAccess(lp, approvedAt)`, `refreshScreening(lp, ts)` |
| YIELD_MINTER | PLUSD | `yieldMint(att, bridgeSig, custodianSig)` — additionally requires two EIP-712 signatures verified on-chain |

Bridge also operates a **separate yield-signing key** whose address is registered on PLUSD as `bridgeYieldAttestor`. This key signs EIP-712 `YieldAttestation` structs that PLUSD verifies on-chain alongside the custodian's EIP-1271 signature. Neither Bridge alone nor the custodian alone can mint yield — both signatures are required.

Bridge has **no role on LoanRegistry**. All loan NFT writes (mint, amend, close) are done by the Trustee key directly.

Bridge has **no role in the deposit flow**. `MINT_ATTESTOR` is retired (spec v2.3) — deposits are atomic on-chain via DepositManager, which pulls USDC from LP wallets straight to Capital Wallet and mints PLUSD 1:1.

## Scope deviations vs. originator source spec

The v2.3 design deliberately diverges from Pipeline_MVP_Technical_Spec_v0_3_8.docx on a few points, all confirmed with the originator:

| Source-spec item | v2.3 decision | Rationale |
|---|---|---|
| Partial fills on WithdrawalQueue | **Dropped.** WQ uses full-amount `fundRequest` only. | Simplification per v2.0 S2. |
| `cancelWithdrawal(queue_id)` by LP | **Not in MVP.** Queue is one-way once submitted. | Product scope for MVP. |
| Backend FIFO queue for over-rate-limit deposits | **Dropped.** Over-cap deposit reverts at the contract; LP retries later. | No Bridge-side queue; rate limits enforced on-chain. |
| Weekly USYC yield cron with Trustee signature | **Replaced with lazy mint on stake/unstake.** | Same two-party attestation model as repayment yield. |
| Bridge cosigns loan disbursement | **Out of Bridge scope.** Disbursements are Trustee + Team cosigned directly on Capital Wallet (custodian MPC), no Bridge flow. | Separation of duty — Bridge is never in the disbursement signing path. |
| Bridge manages USDC↔USYC rebalancing | **Out of Bridge scope.** Custodian MPC policy engine + Trustee manage the band. | Custodian abstraction (see 2026-04-16 decisions). |

---

## Part 1 — Service Business Logic

Five core flows, one monitoring concern. Each flow: trigger → validation → action → on-chain effect.

### Flow 1: Deposit Observation (no Bridge action required)

```
LP calls                       DepositManager pulls USDC        PLUSD.mintForDeposit
DepositManager.deposit  ─────► LP → Capital Wallet     ──────►  mints 1:1 to LP
(one atomic tx)                                                  cumulativeLPDeposits++
                                                                       │
                                                                       ▼
                                                       Bridge indexes events
                                                       (reconciliation only)
```

Deposits are entirely on-chain and user-driven. Bridge is not a signer, not a gate, not in the critical path. The DepositManager contract enforces whitelist, reserve invariant, hard supply cap, and all rate limits. Any revert rolls the whole tx back atomically.

**Bridge's job on deposits:**

1. Index the events below and persist to the `deposit` table.
2. Reconcile: the sum of `DepositManager.Deposited.amount` events must equal `PLUSD.cumulativeLPDeposits()`. Any drift is a bug or indexer lag — alert ops.
3. Maintain per-LP deposit address history for the custodian's withdrawal-destination-matching policy (R2 in the spec).
4. Expose deposit history + status via the LP-facing API.

**Events to index (deposit-relevant):**

| Contract | Event | Why |
|---|---|---|
| DepositManager | `Deposited(lp, amount)` | Primary source of truth for deposits |
| USDC | `Transfer(lp, capitalWallet, amount)` | Cross-check — custodian reconciliation |
| PLUSD | `Transfer(0x0, lp, amount)` (mint path) | Cross-check — contract mint confirmation |

**Inflow classification (for Capital Wallet USDC receipts).** Bridge still classifies incoming USDC to Capital Wallet, because not every transfer is a deposit. Used for reconciliation and yield-flow triggers:

| Sender | Classification | Action |
|---|---|---|
| DepositManager | Deposit settlement | Already handled by `Deposited` event |
| On-ramp settlement address | Repayment inflow | Trigger yield flow (Flow 3) |
| USYC redemption sink | Rebalance inflow | Update balance tracking only |
| Unknown | Quarantine | Alert ops, do not auto-process |

**Rate-limit surfaces for the frontend.** The deposit UI needs live rate-limit state to show deposit caps before the LP submits. Bridge exposes the on-chain PLUSD state (`maxPerWindow`, `maxPerLPPerWindow`, current window usage, per-LP current usage) via read-only API — it does not gate deposits itself.

**No mint queue, no attestation signing, no reissuance.** Everything that was Bridge's responsibility on deposits in v2.2 is gone in v2.3.

### Flow 2: Withdrawal Queue Funding

```
WithdrawalRequested event          Bridge checks queue head      Bridge calls on-chain
(from WQ contract)    ──────────►  whitelist, balance    ──────► WQ.fundRequest(queueId)
                                                                      │
                                   LP de-whitelisted?                 ▼
                                   ──► skipSanctionedHead()    USDC: Capital Wallet → WQ
                                                               via pre-approved allowance
```

**Trigger.** `WithdrawalRequested(queueId, requester, amount)` event from WithdrawalQueue contract.

**Decision logic at queue head (`nextToFund`):**

```
read nextToFund from WQ
  │
  ├─ isAllowed(requester)?         ← on-chain check, no freshness
  │    ├─ YES
  │    │    ├─ screening fresh?    ← Bridge-side check via Chainalysis
  │    │    │    ├─ YES → check Capital Wallet USDC balance
  │    │    │    │          ├─ sufficient → fundRequest(queueId)
  │    │    │    │          └─ insufficient → request USYC redeem, retry after
  │    │    │    │
  │    │    │    └─ STALE → refreshScreening(lp, newTs) first, then fund
  │    │    │               if Chainalysis returns flagged → revokeAccess, then skip
  │    │    │
  │    │    └─ (screening stale AND Chainalysis unreachable)
  │    │         → alert ops, do NOT fund, do NOT skip
  │    │           this is a stuck-head state requiring manual intervention
  │    │
  │    └─ NO → skipSanctionedHead()
  │
  └─ loop: after funding/skip, re-check nextToFund
```

**Stale-screening-at-head problem.** On-chain `isAllowed` does not check freshness — only `isAllowedForMint` does. `skipSanctionedHead` requires `!isAllowed`, so it reverts on a stale-but-not-revoked LP. Bridge's resolution path: call `refreshScreening(lp, newApprovedAt)` to update the timestamp, then proceed with `fundRequest`. If re-screening returns a sanction flag, Bridge calls `revokeAccess` first, then `skipSanctionedHead`. If Chainalysis is unreachable, the head is stuck — alert ops for manual `adminRelease(Pending)` via the ADMIN Safe.

**USYC liquidity management.** Per spec §15, USYC auto-allocation of idle capital is managed by the **custodian's MPC policy engine**, not by Bridge. Bridge's responsibility is limited to: when funding a withdrawal and Capital Wallet USDC balance is insufficient, Bridge **requests** a USYC → USDC redemption through the MPC custody API. The custodian executes. Bridge does not autonomously manage the USDC/USYC ratio — it only reacts to insufficient balance at funding time.

**Funding mechanics.** Bridge calls `WQ.fundRequest(queueId)`. The WQ contract pulls USDC from Capital Wallet via `usdc.transferFrom(capitalWallet, WQ, amount)` — a pre-existing allowance. Bridge doesn't move USDC itself; it triggers the pull.

### Flow 3: Repayment Yield Distribution

```
Repayment USDC inflow       Bridge proposes         Custodian co-signs      Bridge submits
detected on Capital Wallet  YieldAttestation  ────► (EIP-1271)       ────►  yieldMint(att, bSig, cSig)
(classified from Flow 1)    (EIP-712 sig)                                   PLUSD verifies both
```

**On-chain reality (v2.3).** `PLUSD.yieldMint(att, bridgeSig, custodianSig)` is `restricted(YIELD_MINTER)` **and** verifies two EIP-712 signatures on-chain: Bridge's ECDSA signature over the `YieldAttestation` struct, and the custodian's EIP-1271 `isValidSignature` return. All three must pass — the role gate on the caller, the Bridge signature, and the custodian signature. The destination is also constrained to `sPLUSD vault` or `Treasury`. Three independent controls mean compromising any single party mints zero PLUSD.

**Attestation struct:**

```
YieldAttestation {
  bytes32 repaymentRef;   // keccak256(abi.encode(chainId, repaymentTxHash, destinationTag))
                          // destinationTag = "vault" or "treasury" (bytes32)
                          // — deterministic, one PER DESTINATION per repayment
  address destination;    // vault OR treasury
  uint256 amount;         // minted amount in PLUSD's 6 decimals
  uint64  deadline;       // Unix timestamp, attestation expiry
  uint256 salt;           // random entropy — allows reissuance if sig lost in transit
}
```

The encoding must match smart-contracts.md byte-for-byte (`abi.encode` is load-bearing — Bridge signing code must use the same encoding the contract verifies). The EIP-1271 magic value the contract checks from the custodian signer is `0x1626ba7e` — custodian stubs must return exactly this on valid sigs.

**Replay protection.** PLUSD maintains `usedRepaymentRefs` mapping. Each attestation is valid exactly once (first `yieldMint` call consumes the ref). Vault and treasury legs are built with **distinct refs** per destination: `keccak256(chainId, repaymentTxHash, "vault")` and `keccak256(chainId, repaymentTxHash, "treasury")`. Both legs can be submitted independently and retry cleanly.

**Reissuance after a failed submission.** The attestation's `repaymentRef` stays the same (the contract hasn't consumed it yet — the tx reverted). Bridge requests a fresh Bridge sig + custodian co-sig on the same struct with a new `salt` and `deadline`, and resubmits. If the contract already consumed the ref (e.g. Bridge's view of the world was wrong), the whole distribution is over for that destination.

**Workflow:**

1. **Detect.** Bridge indexes USDC inflow to Capital Wallet; classifier (Flow 1 table) identifies it as a repayment.
2. **Reconcile.** Bridge matches the inflow to a loan via the on-ramp metadata (out-of-band mapping — not on-chain).
3. **Propose.** Trustee provides final split amounts for vault and treasury via `POST /v1/trustee/repayments/{id}/approve`. (Waterfall computation is not in MVP scope — Trustee computes off-chain; Bridge executes.)
4. **Bridge signs.** Signer service constructs the two `YieldAttestation` structs (one for vault, one for treasury) and signs each with `bridgeYieldAttestor` key.
5. **Custodian co-signs.** Bridge posts the structs + Bridge sigs to the custodian's Co-Signer / Policy Engine. Custodian independently verifies:
   - USDC inflow actually arrived at Capital Wallet (custodian's own ledger)
   - Amount matches the attestation
   - Destination is an approved system address (vault / treasury)
   The custodian's EIP-1271 contract returns a second signature.
6. **Submit.** Bridge calls `PLUSD.yieldMint(att, bridgeSig, custodianSig)` via the tx outbox. PLUSD verifies both sigs, checks reserve invariant, checks hard supply cap, mints to destination.
7. **Confirm.** On confirmed receipt, mark the `yield_attestation` record as `confirmed` and advance any dependent state.

**Partial-failure recovery.** Vault and treasury are two separate `yieldMint` calls. If the first succeeds and the second reverts, Bridge retries the failed leg with the same attestation (still valid — not yet replayed). If the attestation's `deadline` has passed, Bridge requests a fresh custodian co-sig with a new `salt` and resubmits.

**Custodian integration surface (implementation detail):**

- API endpoint for co-sign request (Fireblocks Co-Signer Callback Handler, BitGo webhook, or equivalent).
- Timeout handling: if custodian does not respond within N minutes, alert ops; Bridge cannot submit without both sigs.
- Retry semantics: idempotent on `repaymentRef`.

**Waterfall data source.** Implemented as a read-only baseline calculator, `GET /v1/loan-book/{loan_id}/waterfall` (`packages/api/src/routes/waterfall.rs`). Fee rates are stored per loan in `loan_fee_schedule.{mgmt,perf,oet}_*_rate_bps` (keyed `(chain_id, loan_id)`); the Trustee may still override any component before broadcasting `recordPayment`. The fee cap uses `max_fee_bps` from `loan_registry_settings` (see "LoanRegistry settings sync"); a missing row is a `503`. See `docs/product-specs/trustee-dashboard.md` flow note A.

### Flow 4: USYC Yield Distribution (lazy, stake/unstake-triggered)

```
Stake or unstake        Bridge reads USYC NAV    Bridge + custodian     Bridge submits
action detected   ────► from Hashnote API  ────► co-sign YieldAttest ──► yieldMint × 2
                        computes delta           (same as Flow 3)         advance baseline
```

USYC grows in price; sPLUSD share price only moves when `yieldMint` runs. To keep the share price current without a cron, yield is minted **lazily** on every stake/unstake action. Same two-party attestation model as Flow 3.

**Trigger.** `sPLUSD.Deposit` or `sPLUSD.Withdraw` event indexed. Before processing the user action downstream, Bridge checks whether a yield mint is due.

**Steps:**

1. Read current USYC NAV from Hashnote API (`https://usyc.hashnote.com/api/price`; historical: `/api/price-reports`).
2. Compute `yield_delta = current_NAV - last_minted_NAV` (USDC terms, applied to Capital Wallet USYC holdings).
3. If `delta <= 0`: skip. No mint needed.
4. If `delta > 0`: apply split ratio (governance-controlled parameter, read from chain or config store). Build two `YieldAttestation` structs (vault + treasury). Refs are `keccak256("usyc-yield", chainId, navTimestamp, "vault")` and `keccak256("usyc-yield", chainId, navTimestamp, "treasury")` — same per-destination scoping pattern as Flow 3.
5. Get Bridge sig + custodian co-sig (same integration path as Flow 3).
6. Submit both `yieldMint` calls via tx outbox.
7. **Only after both txs confirmed:** advance `last_minted_NAV` baseline in the `nav_snapshot` table.

**Partial-failure recovery.** Same as Flow 3. If one leg fails, retry with fresh custodian co-sig. Until both legs confirm, baseline does not advance. Next stake/unstake trigger tries again against the unchanged baseline — idempotent.

**Continuous tracking for UI.** Between mints, Bridge polls USYC NAV (e.g. every minute) and exposes accrued-but-undistributed yield via read API for the dashboard. This is display-only — not an on-chain signal.

### Flow 5: Whitelist Management

**Trigger.** Sumsub webhook (KYC approval) or admin action.

Bridge verifies Chainalysis address screening is clean and current, then calls `WhitelistRegistry.setAccess(lp, approvedAt)` on-chain. LP record stored locally with KYC metadata (approval date, screening expiry, provider ref).

**Ongoing.** Bridge periodically re-checks Chainalysis screening freshness for all whitelisted LPs (batch job, configurable interval). Expired screening (> 90 days) triggers `refreshScreening(lp, newTs)` on-chain if re-screening passes, or `revokeAccess(lp)` if flagged.

### Reserve Reconciliation (the full backing invariant)

PLUSD's on-chain `reserveHealth()` view checks internal consistency — `totalSupply ≤ cumulativeLPDeposits + cumulativeYieldMinted − cumulativeLPBurns`. That is necessary but not sufficient for an LP: it proves the contract's own ledger is balanced, not that custodian reserves actually back the supply.

Bridge publishes a **fuller backing invariant** off-chain, per source spec §5.6:

```
PLUSD totalSupply  ==  USDC in Capital Wallet
                    +  USYC NAV in Capital Wallet
                    +  USDC out on loans (deployed senior principal, not yet repaid)
                    +  USDC in transit (on-ramp leg, either direction)
```

**Inputs Bridge assembles:**

| Term | Source |
|---|---|
| `USDC in Capital Wallet` | Custodian API (current balance) |
| `USYC NAV in Capital Wallet` | Hashnote NAV API × Capital Wallet USYC holdings (custodian API) |
| `USDC out on loans` | Sum of active `loan_mirror` entries where `status ∈ {Active, Watchlist, Default-pending}` at `principal` |
| `USDC in transit` | On-ramp / off-ramp queue state (off-chain) |
| `PLUSD totalSupply` | PLUSD `totalSupply()` on-chain |

**Evaluation cadence.** After every: deposit event, withdrawal claim, yield mint, loan disbursement, repayment inflow.

**Publishing.** Result exposed via `GET /v1/protocol/reserve-reconciliation` and on the protocol dashboard with a status indicator:

| Drift | Status | Action |
|---|---|---|
| `< 0.01%` | **Green** | Normal — no action |
| `0.01% – 1%` | **Amber** | Alert on-call channel + Trustee. Investigate before next sensitive operation. |
| `> 1%` | **Red** | Page on-call + Trustee. Consider pausing `DepositManager` pending investigation. Trip Guardian if sustained. |

The watchdog (security.md Layer 3) consumes this feed. Divergence that cannot be explained within minutes is a Guardian-trip recommendation.

**Intentional gap.** The contract-level invariant (`reserveHealth()`) and this full backing invariant are **different invariants**. Both must hold. The former is self-consistency; the latter is real backing. A contract bug or counter desync shows up in the former; a custodian discrepancy or missing loan tracking shows up in the latter.

### Monitoring (cross-cutting)

| What | Source | Action |
|---|---|---|
| All contract events | QuickNode indexer | Persist, reconcile, alert on anomalies |
| Reserve-invariant headroom | PLUSD `reserveHealth()` view | Alert when headroom < threshold — hard cap approach |
| Capital Wallet balance | On-chain USDC + USYC | Dashboard data, funding-time balance check |
| Rate-limit window state | PLUSD on-chain view (`maxPerWindow`, `windowMinted`, `maxPerLPPerWindow`, `lpWindowMinted`) | Read-only surface for deposit UI |
| Commodity prices | Platts/Argus API | Alert Trustee on CCR threshold crossing |
| Payout > $1M | Self (pre-fundRequest) | Alert to ops channel |
| On-chain invariants | WQ `invariantCheck()`, PLUSD `isFullyOperational()`, `reserveHealth()` | Alert on drift |
| Gas price | Network | Defer non-urgent txs above gas cap (see §Gas Strategy) |
| DepositManager events vs. PLUSD counters | Reconciliation job | Alert on drift between `Deposited` event sum and `cumulativeLPDeposits()` |

---

## Part 2 — Database & Data Storage Pipeline

### Event Indexer

**Stack.** QuickNode Ethereum node, custom indexer service.

**Finality model.** Use the `finalized` block tag (Ethereum PoS), not a block-depth heuristic. State-changing actions (yield mints, withdrawal funding, whitelist updates) operate on finalized events only. Unfinalized events populate dashboards with a "pending confirmation" label.

**Indexed events (minimum set):**

| Contract | Event | Why |
|---|---|---|
| DepositManager | `Deposited(lp, amount)` | Deposit detection (primary source) |
| USDC | `Transfer(*, capitalWallet, amount)` | Repayment detection, deposit cross-check, inflow classification |
| USDC | `Transfer(capitalWallet, *, amount)` | Outflow tracking, reconciliation |
| PLUSD | `Transfer(0x0, lp, amount)` | Mint confirmation (cross-check vs Deposited) |
| WithdrawalQueue | `WithdrawalRequested` | Flow 2 trigger |
| WithdrawalQueue | `WithdrawalFunded / WithdrawalClaimed / WithdrawalSanctionedSkip / WithdrawalAdminReleased` | Status tracking |
| PLUSD | `RateLimitsChanged / MaxTotalSupplyChanged` | Update local cache |
| PLUSD | `YieldAttestorsChanged` | Audit trail for key rotation |
| WhitelistRegistry | `LPApproved / ScreeningRefreshed / LPRevoked` | Whitelist sync |
| LoanRegistry | `LoanMinted / LoanUpdated / LoanClosed` | Local loan book mirror |
| sPLUSD | `Deposit / Withdraw` | Trigger lazy USYC yield (Flow 4) |
| ShutdownController | `ShutdownEntered` | Halt all normal flows |
| All pausable | `Paused() / Unpaused()` | Halt/resume flows |

**Stellar (Soroban) events** are routed by contract id in
`worker/src/indexer/stellar/parsers.rs`, each contract's id supplied by a
`CHAIN_<id>_STELLAR_INDEXER_*_ADDRESS` variable (key map: [Stellar contract ids and signer roles](#stellar-contract-ids-and-signer-roles)); a contract whose id is unset has no branch at
all, so an un-deployed contract ships dark rather than warning every cycle. The
minter contributes 16 of its 22 events (#1416, #1480, #1790):

| Contract | Event (topic) | Stored as | Why |
|---|---|---|---|
| Minter | `wire_in` | `WireIn` | Carries `ref_hash` = `sha256(payment_reference)`, the key that ties an on-chain mint back to a recorded bank deposit |
| Minter | `wire_in_assigned` | `WireInAssigned` | An escrowed wire reaching its LP; carries no reference of its own, so it is joined to its `WireIn` by wire id |
| Minter | `wire_in_returned` | `WireInReturned` | An escrowed wire sent back to the bank; the terminal state TD-116 needs |
| Minter | `cash_disbursed` / `cash_disbursement_reversed` | `CashDisbursed` / `CashDisbursementReversed` | Bank cash booked out to a loan, and its reversal |
| Minter | `cash_repaid` / `cash_repayment_reversed` | `CashRepaid` / `CashRepaymentReversed` | A loan repayment (`sale_id = "0"` means not a sale) and its reversal. The current contract emits `fees` (the PLUSD fee amount, staked later by `stake_fee`), stored as `fees` like the EVM 0bbec7b row (#2964); legacy rows carry `fee_shares`, an sPLUSD share count. Neither is summed; `/financials` `minted_yield` consumes both events (see "Minted yield" below) |
| Minter | `wire_out_requested` / `wire_out_settled` / `wire_out_cancelled` | `WireOutRequested` / `WireOutSettled` / `WireOutCancelled` | The LP wire-out lifecycle |
| Minter | `ramp_opened` / `ramp_closed` | `RampOpened` / `RampClosed` | USDC/bank ramp lifecycle; `direction` is `UsdcToBank` or `BankToUsdc` |
| Minter | `cash_recorded` | `CashRecorded` | A cash-ledger entry; topic field `kind` is stored as `reason` (`Disbursed`, `DisbursementReversed`, `Income`, `Expense`, `Correction`), `delta` is signed. A Stellar `Correction` is stored as `CashRecorded` with `reason = "Correction"`, where EVM emits `CashCorrected` |
| Minter | `mint_corrected` / `loss_absorbed` | `MintCorrected` / `LossAbsorbed` | Supply correction and loss absorption |
| Minter | `snapshot` | `MinterSnapshot` | The permissionless pool-state checkpoint the cash-book fold starts from; stores `ledger`, `bank_cash`, `in_flight`, `outstanding_total`, `unabsorbed_total`, `total_assets` (decimal strings, raw 7-dp) and `read_failed` (JSON bool); `custody` is not stored |

The WithdrawalQueue contributes 3 of its events (#1791); the others (`custodian_set`, `verifier_set`, `request_enqueued`, `paused` / `unpaused`, ownership and upgrade events) are not collected:

| Contract | Event (topic) | Stored as | Why |
|---|---|---|---|
| WithdrawalQueue | `withdrawal_requested` | `WithdrawalRequested` | A queued request; `queued` is the cumulative PLUSD offset including it |
| WithdrawalQueue | `request_claimed` | `RequestClaimed` | A claim; `amount` is the PLUSD burned, not the USDC paid (shared with the DepositManager) |
| WithdrawalQueue | `rate_set` | `WithdrawalRateSet` | The one-time recovery rate; `new_rate` is the raw 6-dp integer string (`1000000` = 1:1). Served by `/v1/withdrawal-queue` and `/v1/requests` (see [withdrawals.md](../product-specs/withdrawals.md#stellar-queue-read-model-1791)) |

The new events store `event_name` as the EVM PascalCase name and `params` keys as the EVM snake_case
field names, so both arms are queried alike. All ids (`id`, `loan_id`, `entry_id`, `original_id`,
`repayment_id`, `sale_id`), amounts and dates are decimal strings (signed amounts keep their sign);
`ref_hash` is 64-char lowercase hex; enums are their variant name; amounts are raw on-chain values
(7 decimals). Known drift: Stellar `WireIn` / `WireInAssigned` keep `params.id` as a JSON number;
on `close_ramp` with a loss Stellar books the `Expense` entry silently, so the loss is visible only
as `RampClosed.loss`.

They are enabled by `CHAIN_<id>_STELLAR_INDEXER_MINTER_ADDRESS`. `pipeline-stellar-contracts`
#33 rewrote the minter, deleting `mint_yield` and `YieldMinted`; the id serves the minter's
business events (the wire-in pair and the cash events). `YieldMinted` is no longer parsed
(#1433). The config/role setters are not collected.

#### Minter cash book

`GET /v1/cash-book` folds the minter rows in `contract_logs` into `bank_cash` and `in_flight`
(no RPC call). Rules, units and response shape live in
[minter-cash-book.md](../product-specs/minter-cash-book.md). The two API keys are
`CHAIN_<id>_STELLAR_API_MINTER_ADDRESS` (equal to the indexer's minter key) and
`CHAIN_<id>_STELLAR_API_CAPITAL_ALLOCATION_FROM_MINTER` (`true`/`false`, default `false`; needs
the address).

Ops step: after the worker image that indexes `MinterSnapshot` is live on a network, call the
permissionless `snapshot()` on that network's minter once. Until a `MinterSnapshot` row exists the
fold reports `complete = false` and the Capital Allocation switch does not engage. A snapshot
emitted under an older worker is lost and must be emitted again.

The CollateralRegistry's 11 business events are collected when
`CHAIN_<id>_STELLAR_INDEXER_COLLATERAL_REGISTRY_ADDRESS` is set. They are routed by contract id in
the poller and stored with the EVM event names; see
[collateral-registry-events.md](./collateral-registry-events.md).

#### Minted yield

On EVM (`0bbec7b`) `repay` mints no interest: yield is booked by `Minter.mintYield`, indexed as
`YieldBooked` (`epoch`, `amount`). The dashboard cumulative yield sums `YieldBooked.amount` (plus
legacy `YieldMinted`) and ignores EVM `CashRepaid`; `/financials.minted_yield` is the loan's
recorded `senior_interest + mgmt_fee + perf_fee + oet_alloc`, so `not_minted_yield` is 0
(`yield-apy-semantics.md`). The rest of this section is the Stellar rule.

On Stellar, `GET /v1/loan-book/{loan_id}/financials` serves `minted_yield` as the sum of three parts,
summed raw and then normalised once to 6 decimals per chain kind (Stellar 7-dp amounts divide
by 10, rounding down):

- the legacy `YieldMinted` `s_plusd_amount + treasury_amount` (missing key = 0) joined through
  `yield_mint_outbox` (history; neither indexer parses `YieldMinted` any more);
- for every Minter `CashRepaid` row of the loan, `interest_minted` (counted for carved-out
  loans too, even when it is minted to the Pocket); and
- the fee leg, `mgmt_fee + perf_fee + oet_alloc` from `params->'event'` of the
  `PaymentRecorded` row of the same repayment on the configured LoanRegistry (matched on
  `chain_id`, `contract_address`, `tx_hash`, `loan_id`, `repayment_id`; decimal strings on both
  chain arms). USDC and PLUSD share one scale per chain
  (6 dp EVM, 7 dp Stellar), so the legs sum raw. `CashRepaid.fees` (and the legacy `fee_shares`, an sPLUSD
  share count) is never summed.

A repayment with a `CashRepaymentReversed` row (same Minter address, same
`(loan_id, repayment_id)`) is excluded entirely, interest and fees. A `CashRepaid` row with no
matching `PaymentRecorded` on the configured LoanRegistry is excluded entirely too (the match is
required), so a registry redeployed on the same chain with restarted loan ids does not pick up
the old registry's yield. The legacy `YieldMinted` total counts a confirmed `yield_mint_outbox`
row only when the same `(chain_id, loan_id, repayment_id)` has a `PaymentRecorded` row on the
configured LoanRegistry (the outbox stores no registry). Minter rows are otherwise chain-scoped
(no configured Minter address filter). `not_minted_yield` =
`(senior_interest + mgmt_fee + perf_fee + oet_alloc) − minted_yield` clamped at 0, so the OET
leg counts on both sides; for minter-era repayments it is structurally about 0. The `interest` and
`fees` fields are unchanged (they exclude `oet_alloc`). The query and arithmetic live in
`shared::contract_logs_repo::list_repayment_mints` and `shared::minted_yield` for reuse by the
dashboard cumulative yield (#1533), which counts interest of non-carved-out loans only and no fees (#1634, `yield-apy-semantics.md`); a Stellar chain with `CHAIN_<id>_STELLAR_API_POCKET_ADDRESS` also counts carved-out interest at release, net of reversal (#1789).

#### Stellar indexer cursor and RPC retention

**Cursor rule (#1739).** `ChainEventPoller::poll` returns the mappers and `covered_to`, the highest ledger the source has actually ingested. `index_once` commits `min(requested end, covered_to) + 1` and drops mappers above that ledger; when `covered_to` is below the cursor nothing is committed and the next poll retries. The Stellar poller sets `covered_to = min(to, every getEvents latestLedger)` over every 25-id request chunk, every page and both phases (core contracts, then deal tokens), so a load-balanced RPC whose `getEvents` node is one ledger behind its `getLatestLedger` node can no longer make the cursor step over the missing ledger. A `getEvents` response without `latestLedger` is an error. EVM still reports `covered_to = to` (TD-195). The `indexed block range` log line carries `to` (committed) and `requested_to`.

**Retention gap.** When `getEvents` fails, the Stellar poller calls `getHealth`. If the cursor is below `oldestLedger`, it logs one `error!` per poll with `chain_id`, `cursor`, `oldest_ledger` and `missing_ledgers` (message `stellar indexer cursor is below RPC retention; indexing halted until an operator resets the cursor`) and returns `CursorBelowRetention`. A `CHAIN_<id>_STELLAR_START_BLOCK` that is already past retention takes the same path. The indexer never moves the cursor by itself, and every other `getEvents` failure stays a plain retry.

**Operator runbook.**

1. Stop the worker.
2. Either point `CHAIN_<id>_STELLAR_RPC_URL` at an RPC whose retention covers the cursor (an archival RPC) and restart, or accept the gap: call `getHealth` right before the change and read a fresh `oldestLedger` (the `oldest_ledger` in the error log is already pruned by restart time, since retention moves forward about one ledger every 5 s), then run `UPDATE log_collector_state SET last_indexed_block = <fresh oldestLedger + 1000> WHERE chain_id = <id>` (a margin of 1000 ledgers, about 83 minutes) and restart.
3. Record the chain, the lost ledger range `[cursor, new_cursor - 1]`, the date and the reason in the ops log. There is no table for accepted gaps.
4. Downstream effects: the PLUSD balance seed and the Pocket seed cover balances at the seed ledger, so balances stay right; per-event history inside the gap (loan, deposit, transfer and AccessManager events) is lost and is not backfilled.

#### HTTP client timeouts

`shared::http_client::http_client()` is the one outbound reqwest client: 30 s per request, 5 s to connect. It backs the Stellar RPC client (indexer, price poller, relayer whitelist), the IPFS `MetadataFetcher` clients (worker and API), the Sumsub and MetalpriceAPI clients, and, through `worker::evm_http::evm_rpc_client`, every worker alloy HTTP provider (indexer poller, LoanRegistry reader, SecurityRegistry views, EVM price poller, EVM relayer). SendGrid (10 s) and the captcha client (5 s) keep their own. BitGo is the deliberate exception: `POST /txrequests` has no idempotency key, so a timeout after acceptance could trigger a duplicate payout on retry (TD-194).

A timed-out relayer send is safe to retry: the EVM relayer takes its nonce from `eth_getTransactionCount(pending)` and the Stellar relayer reads a fresh account sequence each attempt, both check the on-chain allow state before submitting, and a rejected resubmit is logged and retried on the next cycle. A hung IPFS gateway costs the mapper's three-retry backoff (about 156 s) instead of blocking the indexer forever.

#### Stellar deal-token-factory indexing

Enabled by `CHAIN_<id>_STELLAR_INDEXER_DEAL_TOKEN_FACTORY_ADDRESS` (#1482); unset ships dark — no factory polling, no seed query, no token polling. Rows land in `contract_logs` only; amounts and ids are decimal strings, and the shapes match the EVM arm; `DealRegistered.cargo` is `null` for a DEBT-only deal on either chain.

| Source | Event (topic) | Stored as | `params` |
|---|---|---|---|
| Factory | `deal_registered` | `DealRegistered` | `loan_id`, `debt`, `cargo` (JSON `null` for deals registered after contracts #38, whose event carries `debt` only) |
| Factory | `debt_synced` | `DebtSynced` | `loan_id`, `target`, `previous`, `minted`, `clawed` |
| Factory | `cargo_synced` | `CargoSynced` | `loan_id`, `target`, `previous`, `minted`, `burned` (legacy factories only; removed in #38, parser kept for history) |
| Per-deal DEBT / CARGO token (CARGO only for pre-#38 deals) | `mint`, `clawback`, `burn`, `transfer` | `DealTokenTransfer` | `loan_id`, `token_kind` (`"debt"` / `"cargo"`), `token`, `from`, `to`, `amount` |

In `DealTokenTransfer` the absent side is JSON `null`, never a zero address: `mint` has `from: null`, `clawback` / `burn` have `to: null`, `transfer` has both. `amount` is stored raw at the token's scale (7 decimals for a Stellar SAC). `debt_synced` / `cargo_synced` are stored as emitted, including no-ops (`minted`, `clawed`, `burned` all `"0"`); consumers filter on that.

The token set is discovered at runtime. It is seeded once at startup from every `DealRegistered` row already in `contract_logs` for the chain (`ContractLogsRepo::list_deal_registrations`, any factory address, no on-chain sweep) and grows from each newly indexed `DealRegistered`. A poll is two-phase: the configured contracts plus the factory first, then the token set including tokens just discovered in that range, split into `getEvents` requests of at most 25 contract ids. Rows without `cargo` seed the DEBT token only. A seed-query failure aborts the Stellar indexer task.

Both `deal_registered` shapes (legacy `{debt, cargo}` and HEAD `{debt}`) are accepted per event from the same factory address, so an in-place upgrade or a redeploy needs no mode switch; a `cargo` key that is present but not an address rejects the event. Factory admin events (`loan_registry_set`, `debt_issuer_set`, legacy `registries_set`, `issuers_set`) are not collected.

Limitations: a deal registered before the indexer saw its `DealRegistered` is not tracked (remedy: rewind the cursor to before the registration, within RPC retention); history older than Soroban RPC retention is not backfilled (the next `DebtSynced` / `CargoSynced` carries the absolute `target`).

#### Stellar Pocket indexing

Enabled by `CHAIN_<id>_STELLAR_INDEXER_POCKET_ADDRESS` (#1789); unset ships dark — no pocket polling, no seed loop. The API side is a separate optional key, `CHAIN_<id>_STELLAR_API_POCKET_ADDRESS`; unset means `pocket: null` in `GET /v1/loan-book`, `pocket_claims: []` in `GET /v1/requests`, `pocket_recovered: null` in `GET /v1/pnl`, and the dashboard yield unchanged. Both keys are validated as Strkey `C…` contract ids; the indexer key joins the distinct-role check as `POCKET_ADDRESS`. The Pocket stores no SecurityRegistry events.

Every Pocket event is a `#[contractevent]` with the default map format: `topics[0]` is the snake_case symbol, `#[topic]` fields follow, `value` is a map of the rest. Rows land in `contract_logs` only; amounts are decimal strings in the token's own 7-decimal scale.

| On-chain topic | Topics | Value map | Stored `event_name` | Stored `params` |
|---|---|---|---|---|
| `pocket_opened` | `loan_id` | `amount`, `snapshot_ledger`, `supply_at_snapshot` | `PocketOpened` | `loan_id`, `amount`, `snapshot_ledger`, `supply_at_snapshot` |
| `released` | `loan_id` | `principal`, `released`, `interest` | `PocketReleased` | `loan_id`, `principal`, `released`, `interest` |
| `unreleased` | `loan_id` | `principal`, `interest` | `PocketUnreleased` | `loan_id`, `principal`, `interest` |
| `burned` | `loan_id` | `amount`, `burned` | `PocketBurned` | `loan_id`, `amount`, `burned` |
| `claimed` | `loan_id`, `holder` | `paid` | `PocketClaimed` | `loan_id`, `holder` (exact Strkey, `G…` or `C…`), `paid`, `paid_zero` (JSON bool) |

`reporters_set` and the OpenZeppelin `paused` / `unpaused` / ownership / upgrade events are not stored. Every stored name carries the `Pocket` prefix because `Released` is already the CollateralRegistry name; the generic topics `released`, `burned` and `claimed` are decoded only when the event's `contract_id` equals the configured pocket id. The poller routes by contract id before `dispatch_parser`, right after the CollateralRegistry branch, and the pocket id is added to the `getEvents` filter. A recognised topic that fails to decode is dropped with a warning.

**Fold.** `shared::pocket::fold_pocket` folds one loan's events, ordered by `(block_number, log_index)`:

- `held = amount − Σ released.released + Σ unreleased.principal − Σ burned.burned`;
- `released_total = Σ (released.released + released.interest) − Σ (unreleased.principal + unreleased.interest)`;
- `burned_total = Σ burned.burned` (the burned amount, not the requested `amount`);
- `claimed_total = Σ claimed.paid` (a zero claim adds 0).

With an indexed `PocketOpened` the fold starts from zero, ignores any seed, and is `complete = true` with `opened = PocketOpened.amount`. Without one but with a seed, it starts from the seed totals and applies only events with `block_number > as_of_ledger`; it is `complete = false` and `opened` is `null`. With neither there is no pocket to serve. A row with a missing or unparsable amount is skipped with a warning.

**View seed.** A defaulted loan whose `PocketOpened` was never indexed (the key was set after the default) is seeded by a separate loop in the worker, started from `run_stellar_indexer_job` when both the pocket and the loan-registry keys are set (without the registry key the seed is disabled with a warning). Every 60 seconds it takes the loans with a `LoanDefaulted` row on the configured registry that have no `PocketOpened` on the pocket and no `pocket_seeds` row, simulates `pocket(loan_id)`, and inserts the result with `as_of_ledger = simulateTransaction.latestLedger` (`ON CONFLICT DO NOTHING`). `NoPocket` (`Error(Contract, #2)`) is logged at debug level; any other failure is warned once per loan per process; errors never propagate, and the loop runs outside `index_once`, so it cannot stall Stellar indexing. Events at or below `as_of_ledger` are inside the seed; later ones are folded on top. A ledger closing during the simulate call is a residual best-effort race.

`pocket_seeds` (migration `20261103000001_pocket_seeds.sql`) holds one row per `(chain_id, pocket_address, loan_id)`: `as_of_ledger`, `snapshot_ledger`, `supply_at_snapshot`, `held`, `released_total`, `burned_total`, `claimed_total`.

**API.**

- `GET /v1/loan-book`: each entry has `pocket` (`null` without the API key or without a fold). Fields: `snapshot_ledger`; `supply_at_snapshot` (raw sPLUSD share count, unscaled decimal string); `opened` (`null` when `complete` is `false`); `held`, `released_total`, `burned_total`, `claimed_total` as 6-decimal USDC strings via `normalize_usdc_amount`; `complete`.
- `GET /v1/loan-book`: each entry also has `ltv_bps`, `margin_call_open` and `price_stale` (#1786), read from `security_terms` and `security_loan_valuations` in one statement per chain; `null` without the chain's API SecurityRegistry key (`CHAIN_<id>_STELLAR_API_SECURITY_REGISTRY_ADDRESS`, or both `CHAIN_<id>_EVM_API_SECURITY_REGISTRY_ADDRESS` and `CHAIN_<id>_EVM_API_SECURITY_RECORD_NFT_ADDRESS`) or without the row. See `loan-security-state.md#loan-book-fields`.
- `GET /v1/loan-book` and `GET /v1/loan-book/{loan_id}/security`: each entry also has `pending_operations` (#1922, EVM #1941), always an array, read from `access_manager_operations` (`args_xdr` on Stellar, `calldata` on EVM, exactly one non-null); see `loan-security-state.md#pending-operations`.
- `GET /v1/requests`: sibling list `pocket_claims` (always present, empty when none), items `{chain_id, loan_id, amount, tx_hash, created_at}` with `amount` raw PLUSD like `RequestItem.amount`. Built from `PocketClaimed` rows whose `holder` equals the `wallet` query value byte for byte, on Stellar chains in scope that have the API key; zero claims (`paid_zero`) are excluded, and `status=pending` returns it empty. `requests[]` gets no new `type`.
- `GET /v1/pnl`: `pocket_recovered` is the sum of the wallet's `PocketClaimed.paid` on the chain, raw PLUSD like `total_realized_pnl`; `null` on EVM or without the key; the endpoint accepts only `G…` wallets, so a `C…` holder's claims appear in `pocket_claims` only. When non-null, `total_realized_pnl = Σ positions.realized_pnl + pocket_recovered` and `total_pnl = total_unrealized_pnl + total_realized_pnl`. `positions[]` and `avg_apy` are unchanged; unclaimed claimable is excluded.
- Dashboard cumulative yield and the audit log are described in `yield-apy-semantics.md`, `dashboards.md` and `audit-logging.md`.

**Cursor and retention.** Setting the key indexes from the current cursor. When the contract already emitted events, rewind the cursor within Soroban RPC retention (replays dedupe on `(chain_id, contract_address, block_number, log_index)`); beyond retention the view seed carries the totals. Claims emitted before the key was set are absent from `pocket_claims` and `pocket_recovered`, although `claimed_total` is right through the seed; there is no per-holder seed.

**`complete` limitation.** Any indexed `PocketOpened` makes the fold `complete = true`; the code cannot tell whether later pocket events were missed. `complete` therefore assumes the pocket key stayed configured since the `PocketOpened` ledger. If the key was unset for a while, rewind the Stellar cursor within RPC retention so the gap is re-indexed (replays dedupe); past retention the folded totals can be short of the contract's `pocket(loan_id)` (TD-170).

The CollateralRegistry is not indexed on EVM: the 0bbec7b contracts have none (#2862); see
[collateral-registry-events.md](./collateral-registry-events.md#evm-arm).

**EVM Minter.** The EVM poller routes every `PipelineMinter` log (address from
`CHAIN_<id>_EVM_INDEXER_MINTER_ADDRESS`) through `parse_minter_event`, which stores sixteen
events under their Solidity names: `WireIn` (from `WireInRecorded`), `WireInAssigned`,
`WireInReturned`, `CashDisbursed`, `CashDisbursementReversed`, `CashRepaid`,
`CashRepaymentReversed`, `WireOutRequested`, `WireOutSettled`, `WireOutCancelled`,
`RampOpened`, `RampClosed`, `CashRecorded`, `CashCorrected`, `MintCorrected` and
`LossAbsorbed` (#1483). Params use snake_case keys, decimal strings for amounts, ids, signed
deltas and `value_date`, lowercase hex hashes with no `0x`, and enum names (`direction`,
`reason`, `"Unknown"` for an unmapped ordinal). The shapes align with the Stellar minter
(#1480), except that EVM stores corrections as `CashCorrected` where Stellar stores
`CashRecorded` with `reason = "Correction"`; consumers read both.

**Reorg handling.** Indexer tracks `finalized` vs `latest` separately. Handlers only process finalized events for state-changing actions (signing, funding). `latest` events used for real-time dashboard data with a "pending confirmation" label.

#### Stellar SecurityRegistry indexing

Enabled by `CHAIN_<id>_STELLAR_INDEXER_SECURITY_REGISTRY_ADDRESS` (#1779); unset ships dark: no polling, no sync task, empty tables. The key joins the distinct-role check as `SECURITY_REGISTRY_ADDRESS` and must not equal the legacy `COLLATERAL_REGISTRY_ADDRESS`. The worker stores 23 events under `Security…` names in `contract_logs`, keeps a view-snapshot table for what events do not carry, and projects records, terms, inspections, lots, docs, margin-call history, extension consents and a per-loan valuation (`coverage_detail` plus `loan_money`) into ten additive tables (migration `20261106000001_security_registry.sql`). Nothing runs inside `index_once` except the usual log write; a separate sync task (30 s) does the view reads, the fold and the valuation, and cannot stall indexing. The API serves one read of that state per loan, `GET /v1/loan-book/{loan_id}/security`, behind the optional `CHAIN_<id>_STELLAR_API_SECURITY_REGISTRY_ADDRESS` key (unset: `404 security_registry_not_configured`); spec: [loan-security-state.md](../product-specs/loan-security-state.md). Mark suggestions (#1783) are optional and ship dark: `SECURITY_MARK_COMMODITIES` (the same JSON map on API and worker; malformed fails boot, so set the API first), `SECURITY_MARK_MAX_AGE_SECS` (default 86400) and `SECURITY_MARK_MOVE_BPS` (default 200). With the map set the asset price collector also collects the mapped open goods commodities and their concentrate metals; unset, its list is unchanged. Spec: [loan-security-state.md](../product-specs/loan-security-state.md#mark-suggestions). Full indexing spec: [security-registry-events.md](./security-registry-events.md).

#### EVM SecurityRegistry indexing

Enabled by three keys set together, `CHAIN_<id>_EVM_INDEXER_SECURITY_REGISTRY_ADDRESS`, `…_SECURITY_RECORD_NFT_ADDRESS` and `…_SECURITY_REGISTRY_READER_ADDRESS` (#1938, epic #1937); all unset ships dark: no handler, no sync task, empty tables, and a partial set fails boot naming the missing key. The addresses join the distinct-role check as `SECURITY_REGISTRY_ADDRESS`, `SECURITY_RECORD_NFT_ADDRESS` and `SECURITY_REGISTRY_READER_ADDRESS` (a duplicate fails boot). The worker stores 26 event names (26 decoders) under the same `Security…` names as Stellar (22 from the registry, 4 from the RecordNft under its own address; the three `SecurityDefaultBreach*` and `SecurityRecordPaidDown` are EVM only); Arbitrum One runs `pipeline-contracts@0bbec7b` (15-field `Terms`); the worker projects into the same ten tables, with nullable EVM columns (migration `20261118000001_security_registry_evm.sql`). Nothing runs inside `index_once` except the usual log write; the shared `security-registry-sync` task (30 s) does the view reads (`Reader.record`, `Reader.coverageDetail`, RecordNft `inspection` / `inspectors`, registry `terms` and `extensionConsents`, `LoanRegistry.loanMoney`) at `latest − LOG_CONFIRMATIONS_DELAY`, the fold and the valuation, and cannot stall indexing. Amounts are raw at 6 dp. The API serves it (#1940) behind two optional keys set together, `CHAIN_<id>_EVM_API_SECURITY_REGISTRY_ADDRESS` and `CHAIN_<id>_EVM_API_SECURITY_RECORD_NFT_ADDRESS`, equal to the worker's registry and RecordNft keys: `GET /v1/loan-book/{loan_id}/security` (6 dp strings, facility debt for `agent_release`, `default_breach`), the loan-book `ltv_bps` / `margin_call_open` / `price_stale` and the attention-count `margin_call_open`; unset: `404 security_registry_not_configured` and `null` fields. `pending_operations` is served on EVM like on Stellar (#1941). Spec: [loan-security-state.md](../product-specs/loan-security-state-evm.md). Rewinding the EVM cursor to the SecurityRegistry deploy block backfills the full history. Full indexing spec: [security-registry-events.md](./security-registry-events.md).

#### Stellar AccessManager indexing

Enabled by `CHAIN_<id>_STELLAR_INDEXER_ACCESS_MANAGER_ADDRESS` (#1921, epic #1920); unset ships dark: the AccessManager is not polled, no sync task runs, the worker boots as before. The key is a Strkey `C…` id and joins the distinct-role check as `ACCESS_MANAGER_ADDRESS`; it equals `CHAIN_<id>_RELAYER_STELLAR_ACCESS_MANAGER_ID`. The worker stores `OperationScheduled`, `OperationCanceled` and `OperationExecuted` as `contract_logs` rows (`AccessManagerOperation…`) and projects them into `access_manager_operations` with the call's arguments (migrations `20261116000001_access_manager_operations.sql` and `20261117000001_access_manager_operations_schedule_key.sql`). Role and target events are dropped silently. Nothing runs inside `index_once` except the usual log write; the separate `access-manager-sync` task (15 s) fetches transactions with `getTransaction`, recovers and verifies the arguments against the operation id, and cannot stall indexing. `loan_id` is extracted for the known Risk Council functions by comparing the target with `LOAN_REGISTRY_ADDRESS`, `MINTER_ADDRESS` and `SECURITY_REGISTRY_ADDRESS`. The API serves the pending, loan-scoped rows inline on `GET /v1/loan-book` and `GET /v1/loan-book/{loan_id}/security` as `pending_operations` ([loan-security-state.md](../product-specs/loan-security-state.md#pending-operations), #1922). Full spec: [access-manager-events.md](./access-manager-events.md).

#### EVM AccessManager indexing

Enabled by `CHAIN_<id>_EVM_INDEXER_ACCESS_MANAGER_ADDRESS` (#1939, epic #1937); unset ships dark: no log handler, no sync task, the worker boots as before. A blank value is unset, an invalid address fails startup naming the key, and the address must differ from every other indexer contract key (`reject_access_manager_collision` in `run_indexer_job`). The worker stores the OpenZeppelin `OperationScheduled`, `OperationCanceled` and `OperationExecuted` events as `contract_logs` rows (`AccessManagerOperation…`) and the shared `access-manager-sync` task projects them into `access_manager_operations` (migration `20261118000002_access_manager_operations_calldata.sql` adds `calldata`). The schedule event carries the full calldata, so the task makes no RPC call: it verifies `keccak256(abi.encode(caller, target, data))` against the operation id, decodes `function` and `args_json` with the target's ABI and extracts `loan_id` for the known Risk Council functions by comparing the target with `LOAN_REGISTRY_ADDRESS`, `MINTER_ADDRESS` and the SecurityRegistry key. Nothing but the usual log write runs inside `index_once`. The API serves the pending, loan-scoped rows inline on `GET /v1/loan-book` and `GET /v1/loan-book/{loan_id}/security` as `pending_operations` with `calldata` set and `args_xdr` `null` ([loan-security-state.md](../product-specs/loan-security-state.md#pending-operations), #1941). The EVM Minter target is the optional `CHAIN_<id>_EVM_API_MINTER_ADDRESS` (must equal the indexer key); it lands in the shared `minter_addresses` map, but every Stellar-shaped Minter reader (cash book, analytics Minter series, attention-count Minter reads and ramp count, Capital Allocation Minter fold, PnL wire-out) reads the map through `routes::common::stellar_minter`, which returns nothing for an EVM chain, so it does not enable them. Full spec: [access-manager-events.md](./access-manager-events.md#evm).

#### PLUSD transfer indexing

Enabled per chain by `CHAIN_<id>_EVM_INDEXER_PLUSD_ADDRESS` / `CHAIN_<id>_STELLAR_INDEXER_PLUSD_ADDRESS` (#1865); unset ships dark and the existing outputs are unchanged. Every PLUSD balance movement is one `contract_logs` row with `event_name = 'PlusdTransfer'`, `contract_address` the PLUSD contract (EIP-55 on EVM, `C…` on Stellar) and `params = { kind, from, to, amount }`. `kind` is `transfer`, `mint`, `burn` or `clawback`; the absent side is JSON `null` (`mint` has `from: null`, `burn` and `clawback` have `to: null`); `amount` is the raw integer as a decimal string (6 decimals on EVM, 7 on the Stellar SAC). Rows carry no running balance: the API folds them when it reads, so a cursor rewind or replay is harmless. The API serves the result as `plusd_balance` (see [lp-total-balance.md](../product-specs/lp-total-balance.md)).

**EVM.** The ERC-20 `Transfer` event of the PLUSD proxy, fetched with `add_filtered_event_handler` on address + topic0 (never an address-only `eth_getLogs`); the decoder re-checks the emitting address because handlers are first-match-wins. `kind` is `mint` when `from` is `0x0`, `burn` when `to` is `0x0`, else `transfer`. The key must differ from every core role, the deal-token factory and the tracked USDC asset (startup error naming the clash).

**Stellar.** The PLUSD SAC's `transfer`, `mint`, `burn` and `clawback` events. Topic names are generic, so routing is by contract id only: the id joins the distinct-role check as `PLUSD_ADDRESS`, is added to the poll's `contractIds`, and is routed before `dispatch_parser` (like the pocket and security-registry contracts); it is dropped from the deal-token `getEvents` list. `decode_sac_movement` reads both CAP-67 layouts (`[mint, to, asset]`, `[clawback, from, asset]`) and the legacy ones (`[mint, admin, to, asset]`) by taking the last address topic, accepts a plain `i128` or the muxed map `{amount, to_muxed_id}` as value, and rejects a negative amount. Holders that `sc_address_to_strkey` does not cover are encoded as strkeys so the LP side is never lost: `B…` for a claimable balance, `L…` for a liquidity pool, the base `G…` for a muxed account. Deal tokens share the decoder. A recognised topic that does not decode logs a `warn`; `approve`, `set_authorized` and `set_admin` are ignored silently.

| Flow | PLUSD movement | Effect on the LP's `plusd_balance` |
|---|---|---|
| Minter `record_wire_in` / `assign_wire_in` | `mint` to the minter, `transfer` minter to vault | none (shows up as sPLUSD shares) |
| DepositManager `claim_request` | `mint` to `request.user` (the SAC emits it) | +amount |
| sPLUSD deposit / mint | `transfer` LP to vault | −amount |
| sPLUSD withdraw / redeem | `transfer` vault to receiver | +amount |
| WithdrawalQueue `request_withdrawal` | `transfer` LP to queue | −amount (queue PLUSD is not in the total) |
| Minter `request_wire_out` / `cancel_wire_out` / `settle_wire_out` | `transfer` LP to minter / minter to LP / `burn` from the minter | −amount / +amount / none; `wire_out_escrow` moves the other way |
| Pocket `claim` | `transfer` pocket to holder | +paid |
| Peer-to-peer or classic payments (CAP-67) | `transfer` / `mint` / `burn` / `clawback` | ± |

**Coverage and rewind rule.** The fold is only as right as the rows. Set the API key only after the indexer covers the PLUSD contract from its deploy block or ledger. EVM: set the indexer key, rewind the shared per-chain cursor to the PLUSD deploy block (`UPDATE log_collector_state SET last_indexed_block = <block> WHERE chain_id = <id>`, worker stopped; every handler re-reads the range and stored rows are skipped by the unique key), wait for catch-up, then set the API key. Stellar 99000001 and 99000002: their PLUSD SACs predate the indexer key and Soroban RPC retention (about 7 days), so the Stellar fold starts from the on-chain balance seed (see "PLUSD balance seed"). Set the indexer key first so rows and seeds accumulate, and the API key only after the seed acceptance (#1878). Classic PLUSD payments reach `getEvents` only when the RPC emits unified classic events (CAP-67, protocol 23+); contract-driven flows always do. The migration `20261109000001_plusd_transfer_params_index.sql` adds a partial GIN index (`jsonb_path_ops`, `WHERE event_name = 'PlusdTransfer'`) for the `@>` holder lookup.

#### PLUSD balance seed

Runs on a Stellar chain whenever `CHAIN_<id>_STELLAR_INDEXER_PLUSD_ADDRESS` is set (#1878); no new key. `stellar/plusd_seed.rs` is a `spawn_supervised` task started from `run_stellar_indexer_job` (never inside `index_once`, no RPC in the indexing path). It is one loop with a one-minute cycle and a per-holder `KeyedBackoff` gating every read.

**Table.** `plusd_balance_seeds` (`20261110000001_plusd_balance_seeds.sql`), insert-only, keyed `(chain_id, token_address, holder, as_of_ledger)`. Each row is one `balance(holder)` simulate of the PLUSD SAC at the simulation's `latestLedger`, with the worker's wall clock as `as_of_timestamp`. `kind` is `initial` (the first row of a holder) or `reanchor` (written by a drift check). Rollback is `DROP TABLE plusd_balance_seeds`; `DELETE FROM plusd_balance_seeds WHERE chain_id = <id>` while the worker runs re-seeds LP, settlement-address and `position_events` holders within minutes and transfer-only holders within the hourly full scan.

**Candidates.** The union of the `from` / `to` of the chain's `PlusdTransfer` rows for the token, `lp_profiles.wallet_address` for the chain, `lps.stellar_address`, `lp_settlement_address_history.address` (`chain_kind = 'stellar'`, this chain or a NULL chain), and `UPPER(holder)` of `position_events`; only `^G[A-Z2-7]{55}$`, and not those with a seed. `C…`, `B…`, `L…` holders are never seeded. A holder missing from the set only loses the term, it never gets a wrong value. The query fetches up to 500 candidates and the cycle reads at most 50 due ones. The `PlusdTransfer` and `position_events` arms only look at rows after an in-memory ledger watermark (the cursor at the start of the last cycle that handled every candidate); a full scan runs on start and every 60 cycles. Holders that can never be seeded (a malformed strkey, or the issuer reading `i64::MAX`) are kept in an in-memory set for 24 h and passed to the query as an exclusion list. After a cycle with no candidates the sleep doubles from 1 to at most 5 minutes.

**Seed phase.** Per candidate: simulate `balance(holder)` and insert an `initial` seed. A missing trustline (`Error(Contract, #13)`, also an unfunded account) is a fact and is stored as a zero seed at the failed simulate's `latestLedger`. The issuer reads `i64::MAX`; it is skipped with a debug log and backed off, never stored. Other errors back off and warn once per holder.

**Verify phase.** Up to 10 seeded holders per cycle, one check per holder every 6 h (the seeded set and the schedule are in memory, loaded once at start, so an idle cycle runs no query; a restart re-verifies each once). Read failures use their own warn-once channel, reset by the next success. The read `(B, L')` is held until the Stellar cursor passes `L'`; then the DB value at `L'` (latest seed plus the credit and debit sums of the indexed rows in `(as_of_ledger, L']`, one bounded SQL aggregate, `PLUSD_WINDOW_SUMS_SQL`) is compared. A match logs at debug. A mismatch logs a `warn` with the holder, ledger, expected, actual and difference, and inserts a `reanchor` seed `(B, L')`. The check also catches classic PLUSD payments that `getEvents` did not report and any indexer coverage gap.

**Fold rule.** The API serves a seed only once the Stellar indexer cursor has passed its ledger (`cursor − 1 >= as_of_ledger`); a seed ahead of the indexer omits the term quietly, like no seed. It reads the holder's latest seed only, so a re-anchor makes the series complete from the re-anchor on and earlier buckets lose their value; the seed's timestamp is clamped to the first later row to keep steps in order. A malformed `PlusdTransfer` row before the seed only disables the back-compute; one after it omits the term until a re-anchor moves the seed past it. For an `initial` seed the API back-computes below the seed down to the coverage bound `C`, the earliest `PlusdTransfer` row of the chain and contract (`PLUSD_COVERAGE_START_SQL`). Rows exist only while the indexer key is set, so `C` is at or after the true activation ledger, and nothing moved in between; every delta after `C` is indexed. A cursor rewind only extends coverage backwards. Spec: `docs/product-specs/lp-total-balance.md#behavior`.

**Ops rule.** Never unset the Stellar indexer PLUSD key once it is set: a gap between an unset and a later re-enable is invisible to `C`. If it was unset, rewind the cursor over the gap (within RPC retention) or delete the `PlusdTransfer` rows before the re-enable ledger so that `C` moves past the gap.

**Acceptance (before setting `CHAIN_<id>_STELLAR_API_PLUSD_ADDRESS`).** Deploy with the indexer key and wait about 15 minutes; `SELECT kind, count(*) FROM plusd_balance_seeds WHERE chain_id = <id> GROUP BY 1` must cover the candidate count; wait one verify round with no "PLUSD balance drift" warning; for at least 5 LP wallets with a non-zero balance, simulate `balance(W)` at `(B, L')`, wait for the cursor to pass `L'`, and check that the seed plus rows in `(as_of_ledger, L']` equals `B`; run a local API against the DB with the key set and check the last bucket (`B / 10^7` rounded down to 6 places) and one bucket between `C` and the seed. Then set the key (99000002 follows the same procedure). The per-wallet "no seed, no term" rule keeps the flip safe while seeding is still running.

#### LoanRegistry settings sync

Runs on every EVM and Stellar chain with a LoanRegistry configured (#1547); no new key. `loan_registry_settings.rs` is a `spawn_supervised` task (`loan-registry-settings`) started from `run_indexer_job` (EVM) and `run_stellar_indexer_job` (Stellar, only when the registry id is set), never inside `index_once`. It calls the registry view once on start and then every 60 s: EVM `maxFeeBps() returns (uint32)` through `eth_call` (selector `0xbf769a3f`), Stellar `max_fee_bps() -> u32` through `simulateTransaction`. Both use whole bps against `10_000`.

**Table.** `loan_registry_settings` (`20261119000002_loan_registry_settings.sql`), keyed `(chain_id, contract_address)`, one upserted row with `max_fee_bps` (0 to `u32::MAX`; Stellar's setter has no range check) and `updated_at`. The address is normalized the way the API looks it up: EIP-55 on EVM, canonical `C…` Strkey on Stellar. If the indexer and API registry addresses differ no row matches and the waterfall answers `503`.

**Logging.** `info` the first time a value is stored and whenever it changes. A read or store failure logs `warn` on the first failure and every 10th consecutive one (about every 10 minutes), `debug` otherwise; the next success resets this. A failure keeps the last stored value. A registry without the view (the pre-rework Stellar registry) never stores a row.

**Why not the event.** `MaxFeeBpsSet` is not indexed as the source: the first call happens at deploy time, before the indexer's start block, and Stellar RPC keeps events for about 7 days. The view is authoritative on both chains.

**Consumer.** `GET /v1/loan-book/{loan_id}/waterfall` reads the row for the chain's API-scoped LoanRegistry and passes it to the fee-cap math; a missing row is a `503` (fail closed, no fallback to 5000) except for a loan in `Default`, whose split uses no fee cap. After an admin `setMaxFeeBps` the suggestion can use the old value for up to one sync interval.

**Rollback.** `DROP TABLE loan_registry_settings` and `DELETE FROM _sqlx_migrations WHERE version = 20261119000002`.

#### LoanRegistry rate ppm backfill

Issue #2126. The readers keep the contract's raw ppm rate (`ONE = 1_000_000`) in `ImmutableLoanDataView.senior_interest_rate_ppm` and `MutableLoanDataView.current_rate_ppm` (the EVM `ppm_to_bps` and the Stellar `/ 100` are gone). The `contract_logs.params.snapshot` JSON gains two optional keys, `senior_interest_rate_ppm` and `current_rate_ppm`; the legacy `senior_interest_rate_bps` and `current_rate` stay as floored mirrors (`ppm / 100`) so a rolled-back API binary still deserializes rows. The API reads `LoanSnapshot::genesis_rate_ppm()` / `current_rate_ppm()`, which fall back to `bps × 100` for rows without the keys.

**Backfill.** `indexer/rate_ppm_backfill.rs` runs once at worker start per chain, before the poller starts (EVM `run_indexer_job`, Stellar inside the `loan_registry_id` branch of `run_stellar_indexer_job`), for the configured LoanRegistry only. It lists the loans that have lifecycle snapshot rows without `senior_interest_rate_ppm`, reads `immutableLoanData` / `immutable_loan_data` for each (immutable, so a current-state read is correct on both chains), and writes both keys onto the loan's rows in one transaction. `current_rate_ppm` of a row is the rate in force at that row: the genesis rate, replaced by the stored raw `new_rate` of every `EconomicsAmended` / `LoanRolledOver` row up to and including it.

**Guard.** A loan is backfilled only if every row's stored `senior_interest_rate_bps` equals `genesis_ppm / 100`; a mismatch, an RPC error or a decode error logs `warn`, skips the loan and retries on the next start. The pass is idempotent: rows that already carry the keys are not rewritten, and a restart finds nothing to do. Rows of pre-rework LoanRegistry addresses are not touched and keep the `bps × 100` fallback. The pass logs `info` with `loans_done`, `rows_done` and `loans_skipped` per chain.

**Verify.** `SELECT count(*) FROM contract_logs WHERE params ? 'snapshot' AND params->'snapshot'->>'senior_interest_rate_ppm' IS NULL` drops to the pre-rework rows only. The waterfall's interest headroom (gross interest plus adjustment, minus recorded senior interest and fees) equals `loanMoney(loanId).accruedInterest` (EVM) or `accrued_interest(loan_id)` (Stellar) at the same timestamp, since the contract value is net of recorded interest. "Missing" means the key is absent or JSON `null`; new rows omit the key instead of writing `null`.

#### EVM DealTokenFactory (#1485)

`PipelineDealTokenFactory` mints a DEBT `DealToken` per loan on current factories (contracts #51 and later, including Arbitrum One), plus a CARGO token on legacy factories only (`registerDeal`, CREATE2, salt = `loanId`). The indexer records the factory's deal events and every DealToken `Transfer`. It is enabled by the optional `CHAIN_<id>_EVM_INDEXER_DEAL_TOKEN_FACTORY_ADDRESS`; unset or blank ships dark (no handler, no extra `eth_getLogs` addresses, no seed query). A malformed value fails startup naming `DEAL_TOKEN_FACTORY_ADDRESS`.

| `event_name` | `contract_address` | `params` keys |
|---|---|---|
| `DealRegistered` | factory | `loan_id`, `debt`, `cargo` (JSON `null` for a DEBT-only `DealRegistered(uint256 indexed loanId, address debt)`) |
| `DebtSynced` | factory | `loan_id`, `target`, `previous`, `minted`, `clawed` |
| `CargoSynced` | factory | `loan_id`, `target`, `previous`, `minted`, `burned` (legacy factories only) |
| `DealTokenTransfer` | the DEBT / CARGO token | `loan_id`, `token_kind` (`"debt"` or `"cargo"`), `token`, `from`, `to`, `amount` |

`loan_id` and every amount are decimal strings; addresses are EIP-55 checksummed. `DealTokenTransfer.from` is JSON `null` on a mint and `to` is JSON `null` on a burn (the zero address is never stored); `token` repeats `contract_address`. `amount` is the raw on-chain integer (the EVM DealToken has 6 decimals, the Stellar SAC 7); nothing is normalised at write time. The Stellar indexer (#1482) writes the same shapes. The name is deliberately not `Transfer` / `AssetTransfer`: those consumers filter on `event_name` without `contract_address`, so sharing a name would fold deal-token supply into USDC custody balances. Both `DealRegistered` shapes (legacy `(uint256,address,address)` and current `(uint256,address)`) are accepted per log from the same factory address, told apart by topic0; a DEBT-only deal tracks its DEBT token only (#1892). A DealToken only ever emits mint and burn transfers (`_update` reverts otherwise). `DebtSynced` / `CargoSynced` are permissionless and are emitted even when nothing moves, so rows with `minted = clawed / burned = 0` are stored as emitted.

**Runtime address discovery.** Token addresses are known only from `DealRegistered` (never from `debtAddress()` / `cargoAddress()`, which recompute from the current creation code). `DealTokenRegistry` (`indexer/deal_tokens.rs`) is a `DynamicAddressSource` of `EvmEventPoller`: at startup it is seeded from every indexed `DealRegistered` row on the chain (`ContractLogsRepo::list_deal_registrations`, regardless of `contract_address`, so a factory address change keeps watching earlier tokens; the query is shared with Stellar and a row without `cargo` seeds DEBT only, which is every deal of a current factory); during a poll each chunk is fetched with one `eth_getLogs` over the static (core) addresses only, then the registry's token addresses go in separate `eth_getLogs` calls over the same range, at most `MAX_DYNAMIC_ADDRESSES_PER_REQUEST` (25) addresses each, so a growing token list never hits a provider's address limit or touches the core filter; any failed call fails the chunk. When that fetch reveals a new `DealRegistered`, the same batched fetch over just the new token addresses covers the same range, so a mint in the registering block or transaction is not missed. The merged logs are sorted by `(block_number, log_index)`. The second fetch never runs with an empty address list. The token decoder returns `None` unless the log's emitter is a registered token, because the sPLUSD vault's ERC-20 `Transfer` shares the same topic.

**Limitation.** There is no `deal(loanId)` sweep: deals registered before the factory was indexed are not discovered. Set the factory address at deploy time, or rewind the chain cursor to at or before the factory's first `registerDeal`. Deal token addresses are fetched in separate `eth_getLogs` batches of at most 25, so a large deal count does not enlarge the core filter.

**Stellar asset-transfer tracking.** The Stellar indexer can additionally track a single asset's (SAC / SEP-41 token) `transfer` events. It persists **raw** transfers only (`from` / `to` / `amount` in `contract_logs.params`, amount as an i128 string) under `event_name = "AssetTransfer"`. No role/direction labeling — downstream consumers classify against address lists. Configured **job-level** (applies to every Stellar chain), read once at startup:

- `JOB_INDEXER_STELLAR_ASSET_ID` — Soroban `C…` id of the asset (SAC) to watch. Set alone, this is **sufficient to enable tracking** for any chain that also configures a `CHAIN_<id>_STELLAR_WITHDRAWAL_QUEUE_WALLET_ID` (see below). Unset → the whole feature ships dark.
- `CHAIN_<id>_STELLAR_WITHDRAWAL_QUEUE_WALLET_ID` — per-chain, optional. The **Withdrawal Queue Wallet**: a separate MPC custody `G…` account that actually holds the USDC for queue settlement (see [withdrawals.md](../product-specs/withdrawals.md)) — distinct from `CHAIN_<id>_STELLAR_WITHDRAWAL_QUEUE_ID`, which is just the accounting contract and never itself holds a USDC balance. When set (with `ASSET_ID` also set), every transfer where `from` or `to` is this wallet is stored unconditionally — one-sided, any counterparty (e.g. USDC moving between the Withdrawal Queue Wallet and an arbitrary LP wallet).

  Each such row also gets a computed `params.wallet_balance_after` — a running balance (`prev ± amount`), computed pre-insert the same way the indexer computes the staking vault's `shares_balance` (see `compute_position_fields` in `packages/worker/src/indexer/mappers.rs`). Read via `ContractLogsRepo::get_wallet_balance_as_of(chain_id, asset_contract_address, wallet, as_of)`, which returns the most recent `wallet_balance_after` at or before `as_of` (unix seconds) — pass `as_of = now` for the current balance. Returns `None` when nothing has been indexed yet, which callers must treat as "unknown", not zero.
- `JOB_INDEXER_STELLAR_CUSTODY_ADDRESSES` / `JOB_INDEXER_STELLAR_RAMP_ADDRESSES` — CSV address lists (`G…` or `C…`), independent of the Withdrawal Queue Wallet tracking above. When **both** are set (together with `ASSET_ID`), a transfer is additionally stored when **both** its `from` **and** `to` are in the custody∪ramp set — i.e. internal movements between tracked accounts (custody↔ramp, custody↔custody, ramp↔ramp); transfers with an untracked counterparty are not captured by this pair. Set both or neither — one without the other disables just this pair (warning log) without affecting Withdrawal Queue Wallet tracking.

#### sPLUSD share-transfer tracking (`ShareTransfer`)

Complete per-user share balance history requires every path that moves a holder's balance, not just staking. Both chains store peer-to-peer share movements as `ShareTransfer` with the same `{from, to, amount}` params and the same position math.

**Stellar.** On the StakedPipelineUSD vault the paths are:

| Contract entry point | Event emitted | `contract_logs.event_name` |
|---|---|---|
| `deposit` (assets-specified) | `deposit` | `StakingDeposit` |
| `mint` (shares-specified) | `deposit` | `StakingDeposit` |
| `withdraw` (assets-specified) | `withdraw` | `StakingWithdrawal` |
| `redeem` (shares-specified) | `withdraw` | `StakingWithdrawal` |
| `transfer` / `transfer_from` | `transfer` | `ShareTransfer` |

**There is no token-level `mint`/`burn` event to index.** The vault mutates balances through `Base::update` (`stellar-tokens`), which is pure storage mutation and emits nothing; share creation and destruction are observable *only* via the two vault events above. `FungibleBurnable` is not implemented on the contract, so `burn`/`burn_from` are not callable. Consequently there is no double-count between staking events and `ShareTransfer` — but if the contract ever starts calling `Base::mint` (which *does* emit `mint`), that event would double-count against `StakingDeposit` and must not simply be added to the dispatcher.

Share-transfer tracking needs **no configuration** — the vault is already in the poller's `contractIds` filter, so these events arrive regardless. It is deliberately a distinct `event_name` from `AssetTransfer`: the latter's consumers (`list_asset_transfers`, `get_wallet_balance_as_of`) query by `event_name` with no `contract_address` filter, on the assumption that one asset is tracked per chain. Sharing the name would fold share movements into USDC custody balances.

**Two-sided balances and the `position_events` view.** `contract_logs` permits exactly one row per on-chain event (`UNIQUE (chain_id, contract_address, block_number, log_index)`), but a transfer moves *two* holders' balances. A `ShareTransfer` row therefore carries both sides: `shares_balance_from` / `avg_buy_share_price_from` and `shares_balance_to` / `avg_buy_share_price_to`.

The `position_events` view normalises all three position-bearing row shapes — staking rows keyed on `owner` (or legacy `from`), plus each side of a `ShareTransfer` — into one row per `(holder, event)` with flat `holder` / `shares_balance` / `avg_buy_share_price` / `realized_pnl` columns. Every consumer reads the view rather than branching on `event_name`: `compute_position_fields`'s running-balance lookup, `PositionRepo::get_position_summaries`, and `PositionRepo::get_first_position_timestamp`.

**Cost basis on transfer — carry-over.** A transfer is not an economic disposal, so neither side realizes PnL and the basis travels with the shares: the sender's `avg_buy_share_price` is unchanged, and the receiver inherits the sender's basis weighted into any position they already held. This keeps protocol-wide cost basis conserved — no gain or loss is created by moving shares between holders. The alternative (marking to the current share price) would invent realized PnL for a holder who never sold. Because `get_first_position_timestamp` reads the view, a holder who acquired shares only by transfer still has an APY anchor in `/v1/pnl`.

**EVM (#1593).** `register_evm_handlers` gives the sPLUSD handler a third parser, `parse_share_transfer` (`packages/worker/src/indexer/parsers.rs`). The OZ ERC-4626 vault maps as follows:

| Vault event | `contract_logs.event_name` |
|---|---|
| ERC-4626 `Deposit` | `StakingDeposit` |
| ERC-4626 `Withdraw` (also emitted by `burnShares`) | `StakingWithdrawal` |
| ERC-20 `Transfer`, both sides non-zero | `ShareTransfer` |
| ERC-20 `Transfer` with `from` or `to` = zero address | skipped |

Params are `{from, to, amount}` with EIP-55 addresses and a decimal-string amount; the view and `fetch_prev_position` lowercase both sides. The differences from Stellar:

- Zero-value `Transfer`s are skipped, because OZ allows `transfer(x, 0)` and `transferFrom(victim, attacker, 0)` and anyone could otherwise add `ShareTransfer` rows for free. The Stellar parser stores zero-amount transfers (`parse_transfer_as` has no amount filter); on both chains `transfer_sides` ignores them, so positions are identical.
- Zero-address `Transfer`s are skipped. OZ ERC-20 emits `Transfer` on every mint and burn, but in the deployed `StakedPipelineUSD` (`pipeline-contracts@f92d719`) every mint or burn path also emits `Deposit` or `Withdraw` (`deposit`/`mint`/`withdraw`/`redeem` use the OZ `super`; `burnShares` calls `_burn` then emits `Withdraw`; treasury fee shares come from the Minter's `deposit(amount, treasury)`). Indexing the zero-address side would count the same change twice, so EVM yields the same set of rows as Stellar. A future vault upgrade that adds a mint or burn path without `Deposit`/`Withdraw` would be missed.
- The handler checks the emitter. The EVM poller offers every fetched log to every handler and the first match wins; handler addresses only control which logs are fetched. PLUSD, USDC and deal-token `Transfer`s share the signature, so the sPLUSD closure returns `None` unless `log.address()` is a configured sPLUSD vault (`is_emitted_by`), and `parse_share_transfer` repeats the check. Stellar matches on `contract_id` in `dispatch_parser`. Add no further parsers to this handler without the same check.
- No configuration or extra RPC call: the vault is a static, topic-unfiltered address, so its `Transfer` logs were already fetched (and dropped) before.

**Rollout and repair.** Running balances are correct only from the point share transfers began being indexed. On EVM a cursor rewind alone cannot repair history: a rewind inserts the missing `ShareTransfer` row, but the holders' later `StakingDeposit` / `StakingWithdrawal` rows are skipped as duplicates and keep their stale running balances. If a peer-to-peer transfer happened before the new worker image went live, repair per chain with the worker stopped:

1. Run the per-address `eth_getLogs`-vs-`contract_logs` count check from the SecurityRegistry rollout runbook, so no other late-enabled handler backfills rows that carry running fields.
2. In one transaction, `DELETE FROM contract_logs WHERE chain_id = <id> AND LOWER(contract_address) = LOWER('<vault>') AND event_name IN ('StakingDeposit','StakingWithdrawal','ShareTransfer')` and `UPDATE log_collector_state SET last_indexed_block = <first vault log block> WHERE chain_id = <id>`.
3. Start the worker. While it catches up, `/v1/pnl`, `/v1/positions/history` and LP Stake/Unstake history for that chain are incomplete.

Nothing references these rows by foreign key, and EVM RPC keeps full log history, so no data is lost. Arbitrum One is indexed from its start block with share transfers on, so it needs no repair.

On Stellar the same holds: `is_duplicate` skips re-indexed rows, so a resync alone leaves later `StakingDeposit` / `StakingWithdrawal` rows with stale `shares_balance` / `avg_buy_share_price`. For any holder who sent or received shares before share-transfer tracking shipped, delete the vault's `StakingDeposit` / `StakingWithdrawal` / `ShareTransfer` rows for that chain, then rewind the indexer cursor to the vault's first event ledger so the chain is rebuilt in order.

#### Position history and PnL (`GET /v1/positions/history`)

**`GET /v1/positions/history`.** Position history for a wallet, reading `position_events` via `PositionRepo::get_position_history`. The period surface mirrors `/v1/stats/prices` — `days` (omit for all history), `interval` (`hourly` | `daily` | `weekly`, default `daily`), `chain_id` (required; missing, malformed or not in `CHAINS` → 400, no `DEFAULT_CHAIN_ID` fallback — the chain kind comes from `CHAINS`) — plus `wallet` (required). `GET /v1/pnl` likewise requires `chain_id`. The shared `intervals::MAX_SAMPLES` cap (1_000 buckets) applies, rejecting over-wide requests with a 400 that names the estimate.

It takes **no `vault` parameter**: the protocol runs a single vault (sPLUSD), so `chain_id` identifies it. The response is a flat series — `{ wallet, vault_address, interval, history[], … }` — matching the shape of `/v1/stats/prices`. It also carries the composite Total Balance terms (see below).

**One vault per chain (#1613).** `vaults.chain_id` is unique and the table is the source of truth for the chain's current sPLUSD vault; the price poller's `upsert_vault` is `ON CONFLICT (chain_id) DO UPDATE`, so a redeploy replaces the chain's row. `/v1/stats` and `/v1/stats/vaults` read that vault's `vaults` row and its `share_prices`; `/v1/pnl` (`get_position_summaries`, `get_first_position_timestamp`, and `get_balance_events` for `avg_apy`) and this endpoint read only `position_events` on that vault's address (matched case-insensitively); events and `share_prices` on any earlier address stay in the database but are not read. `cumulative_realized_pnl` therefore restarts from zero at a redeploy, counting only the current vault. The migration `20261027000001_vaults_single_per_chain.sql` keeps, per chain, the vault with the newest `share_prices` sample (highest `id` without samples) and deletes the other rows. A chain without a `vaults` row (the price poller upserts it on start; Stellar testnet is seeded) returns empty pnl / history, so deploy the worker with the price poller enabled before relying on a new chain, and deploy the worker and API together (an older worker upserting another address fails on the unique constraint).

It is named a *positions* endpoint, not a PnL one, because it returns balances and cost basis: `shares_balance`, `avg_cost_basis`, and `cumulative_realized_pnl`. There is deliberately **no unrealized or total PnL** per bucket. `/v1/pnl` remains the point-in-time source for unrealized and total PnL. The handler lives in `routes/pnl.rs` alongside `/v1/pnl` since both share wallet normalisation and chain resolution.

Three semantics worth stating explicitly:

- **Each bucket is the *closing* position**, not an average over the bucket. Averaging a balance would be meaningless; the last event in the bucket wins (`DISTINCT ON` ordered by event position descending). A zero-balance bucket is a real data point — a full exit — and is never dropped.
- **The series is dense: one bucket per interval step across the whole window.** Quiet buckets carry the previous bucket's closing `shares_balance` / `avg_cost_basis` / `cumulative_realized_pnl`. This invents nothing — a balance is a step function, so between events the previous closing value *is* the balance. Sparse output would break consumers two ways: charts that render samples equidistantly distort the time axis when adjacent buckets are a day apart in one place and a month in another, and `history[0].timestamp` would be the wallet's first activity rather than the requested window start (a 1Y tab labelled with a date three days ago).
- **Buckets before the wallet's first position are zero-filled**, so the series always starts at the window start and clients render it verbatim rather than left-padding. This is accurate, not padding: a wallet that staked three days ago genuinely held nothing over the preceding year.

Empty history stays `history: []` with `vault_address` absent — that is distinct from a densified run of zeros, which would assert a real position of zero shares.

**Composite Total Balance (#1313).** Each item also carries optional `splusd_value` (shares × the closing `share_prices` sample of the bucket, carried forward, with a seed sample from before the window; `PositionRepo::get_share_price_closings`), `wire_out_escrow` (Stellar chains with a configured minter: PLUSD in the wallet's pending wire-outs, folded from the wallet's minter `WireOutRequested`/`WireOutSettled`/`WireOutCancelled` events via `wire_out_escrow_steps` and `fold_steps`, in the units `/v1/requests` uses; the lookup (`LP_WIRE_OUT_EVENTS_SQL`, `@>` on `params` with the canonical uppercase wallet) never returns a follow-up without its request, so the negative guard that omits the field with a `warn` is defensive only; a failed read degrades to omitting the field when the wallet has positions and is a 500 otherwise) `plusd_balance` (chains with `CHAIN_<id>_<EVM|STELLAR>_API_PLUSD_ADDRESS`, #1865: the wallet's PLUSD held, folded per movement from its `PlusdTransfer` rows via `PLUSD_HOLDER_STEPS_SQL` (`@>` on `params` with the stored wallet form, EIP-55 on EVM and uppercase strkey on Stellar), `plusd_steps` and `fold_steps`; a negative running value, an overflow or a malformed amount omits the field for the whole response with a `warn`; rounded down from the vault `asset_decimals`, omitted with a `warn` above 18; with escrow present the total sums raw PLUSD and raw escrow and rounds once; on EVM the escrow is read only when the PLUSD key is set, from the wallet's latest-request minter via `LP_WIRE_OUT_EVENTS_INFERRED_MINTER_SQL`) and `total_balance` (their sum of rounded terms). The response adds `splusd_value` and `total_balance` `SeriesStat`s. Values are 6-dp plain strings rounded down. PLUSD in the withdrawal queue, unclaimed deposits and `pending_bank_deposits` (#1285) are not in the total. With `days` omitted the window starts at the earliest of the first position, the first wire-out request and the first PLUSD movement, and a wallet with only wire-outs or only PLUSD gets a history; `vault_address` is then read from the `vaults` row. The computation lives in `packages/api/src/total_balance.rs`. Specified in [lp-total-balance.md](../product-specs/lp-total-balance.md).

**Caveat.** Carry-forward is exactly as trustworthy as event coverage. A missing or unindexed event becomes a confident flat line rather than a visible gap, which is one more reason the resync noted above matters: pre-tracking share transfers would render as plausible-looking wrong balances.

`cumulative_realized_pnl` accumulates over the wallet's **full** history, not just the requested window. The `SUM(...) OVER (...)` therefore runs inside a CTE with no time filter and `since` is applied in the outer query — filtering inside the window would restart the running total at the window boundary and silently understate it.

**Implementation.** Densification happens in Rust (`build_history_series` in `routes/pnl.rs`), not via `generate_series` in SQL. Two reasons: it keeps the gap-fill and leading-window behaviour reachable from `packages/api/tests/positions_history.rs`, which has no database, and the query keeps returning only event buckets — a handful — instead of shipping up to `MAX_SAMPLES` rows per request. `Interval::truncate` reproduces Postgres `DATE_TRUNC` in UTC (weekly buckets start Monday) so the Rust grid lands on the same instants as the query's buckets; a test pins those boundaries against values read from a real Postgres session.

`PositionRepo::get_position_history` returns the in-window buckets **plus one seed bucket** from before `since` — the wallet's standing position entering the window. Without it, a wallet that staked long ago and did nothing since would densify to a series of zeros instead of its real, unchanged balance. The `MAX_SAMPLES` cap is unchanged and now bounds the exact row count rather than an upper estimate.

### Data Model (logical entities)

```
┌─────────────────┐     ┌──────────────────┐
│ lp               │     │ deposit           │
├─────────────────┤     ├──────────────────┤
│ address (PK)     │────<│ id (PK)           │  — mirrors DepositManager.Deposited
│ kyc_status       │     │ lp_address (FK)   │    events. No attestation state —
│ kyc_provider_ref │     │ tx_hash           │    deposits are atomic on-chain.
│ screening_expiry │     │ amount            │
│ whitelisted_at   │     │ block_number      │
│ created_at       │     │ finalized         │
│ updated_at       │     │ indexed_at        │
└─────────────────┘     └──────────────────┘

┌──────────────────────┐     ┌─────────────────────────┐
│ withdrawal            │     │ yield_attestation        │
├──────────────────────┤     ├─────────────────────────┤
│ queue_id (PK)         │     │ id (PK)                  │
│ lp_address            │     │ repayment_ref (unique)   │
│ amount                │     │ destination              │
│ status                │     │  (vault | treasury)      │
│  (requested |         │     │ amount                   │
│   funding |           │     │ deadline                 │
│   funded |            │     │ salt                     │
│   claimed |           │     │ bridge_sig               │
│   sanctioned_skipped |│     │ custodian_sig            │
│   admin_released)     │     │ status                   │
│ requested_at          │     │  (pending_custodian |    │
│ funded_at             │     │   co_signed |            │
│ claimed_at            │     │   submitting |           │
│ created_at            │     │   confirmed |            │
└──────────────────────┘     │   failed | expired)      │
                              │ distribution_id (FK)     │
                              │ tx_hash (nullable)       │
                              │ created_at               │
                              └─────────────────────────┘

┌──────────────────────┐     ┌──────────────────────┐
│ yield_distribution    │     │ nav_snapshot          │
├──────────────────────┤     ├──────────────────────┤
│ id (PK)               │     │ id (PK)               │
│ type                  │     │ usyc_nav              │
│  (repayment | usyc)   │     │ usyc_holdings         │
│ loan_id (nullable)    │     │ yield_delta           │
│ vault_amount          │     │ captured_at           │
│ treasury_amount       │     │ distribution_id (FK)  │
│ status                │     │ is_baseline (bool)    │
│  (pending_trustee |   │     └──────────────────────┘
│   co_signing |        │
│   submitting |        │     ┌──────────────────────┐
│   partial |           │     │ loan_mirror           │
│   confirmed |         │     ├──────────────────────┤
│   failed)             │     │ loan_id (PK)          │
│ created_at            │     │ originator            │
└──────────────────────┘     │ borrower              │
                              │ principal             │
┌──────────────────────┐     │ commodity             │
│ loan_terms (post-MVP) │     │ status                │
├──────────────────────┤     │ ccr_bps               │
│ loan_id (PK, FK)      │     │ maturity              │
│ mgmt_fee_rate_bps     │     │ originated_at         │
│ coupon_rate_bps       │     │ closed_at             │
│ perf_fee_rate_bps     │     │ closure_reason        │
│ oet_rate_bps          │     │ last_synced_block     │
│ doc_hash              │     └──────────────────────┘
│ entered_by            │
│ entered_at            │
└──────────────────────┘

┌──────────────────────┐     ┌──────────────────────┐
│ indexed_event         │     │ tx_outbox             │
├──────────────────────┤     ├──────────────────────┤
│ id (PK)               │     │ intent_id (PK)        │
│ contract_address       │     │ method                │
│ event_name             │     │ target_contract       │
│ tx_hash                │     │ calldata              │
│ log_index              │     │ nonce (nullable)      │
│ block_number           │     │ tx_hash (nullable)    │
│ block_hash             │     │ status                │
│ finalized              │     │  (pending | submitted │
│ args (JSONB)           │     │   | confirmed |       │
│ processed              │     │   | reverted |        │
│ indexed_at             │     │   | replaced)         │
└──────────────────────┘     │ gas_price             │
                              │ retries               │
                              │ created_at            │
                              │ confirmed_at          │
                              └──────────────────────┘
```

**Removed from v2:** `mint_attestation`, `mint_queue`. Deposits are atomic on-chain; there is nothing to queue or sign on the deposit side.

### Transaction Outbox

The write-side reliability problem: Bridge must not lose transactions between decision and on-chain confirmation. The `tx_outbox` table implements the **outbox pattern**:

1. Business logic writes intent to `tx_outbox` with `status=pending` and a content-derived `intent_id` (idempotent).
2. Tx Submitter picks up pending intents, assigns nonce, submits to network, updates `status=submitted` + `tx_hash`.
3. Confirmation watcher matches on-chain receipts to outbox rows, updates `status=confirmed` or `status=reverted`.
4. On restart: submitter reconciles — checks `eth_getTransactionByHash` for all `submitted` rows, replays `pending` rows.

All outbound transactions (`fundRequest`, `yieldMint`, `setAccess`, `refreshScreening`, `skipSanctionedHead`) go through the outbox. Nonce management is centralized — the submitter is the sole writer to the EOA's nonce space.

Yield mint intents in the outbox carry the full `(YieldAttestation, bridgeSig, custodianSig)` payload in `calldata`. If a yield mint reverts (e.g. reserve-invariant tightening, hard cap breach), the failure is terminal — a new attestation with a fresh `salt` + fresh custodian co-sig is required.

#### EVM relayer

`packages/worker/src/relayer/evm/` mirrors the Soroban relayer's chain-facing modules, one for
one (`docs/exec-plans/active/evm-relayer-v5.md`). Each tick:

- **Phases 0–2.** The KYC phases (profiles, Sumsub, AML/KYT) run unchanged. KYC and EVM
  screening are always on (#2322): there is no `JOB_RELAYER_SUMSUB_ENABLED`, the allow query always requires a clear profile and either Sumsub green
  plus a clear deposit or the linked EVM address of a KYB `Passed` LP
  ([#3084](../design-docs/multi-chain-kyc-sharding.md#linked-settlement-addresses-issue-1889)), and the relayer refuses to run without the settings of its configured provider
  (`INTERCEPTA_API_KEY` for EVM AML and KYT). The e2e
  stack points `INTERCEPTA_BASE_URL` at a local stand-in.
- **Phase 3 — whitelist.**
  - Signs `WhitelistRegistry.allow(addr)` until `JOB_RELAYER_EVM_BATCH_SIZE` allows (default 50)
    have succeeded; invalid, already-allowed and failed candidates do not count. The pass also
    stops after that many failed allows (#2306).
  - Skips any address `isAllowed` already reports.
  - Marks a profile allowed only once a receipt with `status = 1` arrives within 120 s.
  - Signs with the configured chain id rather than the one the RPC reports.
  - Signs `WhitelistRegistry.disallow(addr)` for KYT-failed profiles, and for once-linked ones that
    neither a KYB `Passed` LP's current link nor the deposit path admits (#3084), that
    `isAllowed` still reports, within the same batch size and receipt wait, and marks a profile
    disallowed only once access is confirmed gone (shared with Soroban in `relayer/revoke.rs`).
- **Phase 5 — wire-in matching.** The same phase as on Soroban (below), run when the indexer's
  `CHAIN_<id>_EVM_INDEXER_MINTER_ADDRESS` is set.

There is no EVM yield-mint phase: the reworked contracts mint yield inside `PipelineMinter.repay`.

Required env:

- `CHAIN_<id>_RELAYER_SIGNER_KEY` — the address must hold `WHITELIST_MANAGER_ROLE`, with zero delay.
- `CHAIN_<id>_RELAYER_REGISTRY_ADDRESS`.
- An RPC URL: `CHAIN_<id>_RELAYER_ETH_RPC_URL`, falling back to `CHAIN_<id>_EVM_RPC_URL`.

Each EVM relayer screens only its own chain's `DepositRequested`/`WithdrawalRequested` rows (#2260).

#### AML/KYT provider config

The worker and the API read the same per-chain keys through `shared::screening` (#2363;
[design](../superpowers/specs/2026-12-02-aml-kyt-providers-design.md#provider-registry)). The
worker builds its adapters only from them; the API reads them for the voucher and `/v1/requests`
KYT gates.

| Variable | Values | Default |
|----------|--------|---------|
| `CHAIN_<id>_AML_PROVIDER` | `intercepta` (EVM, Stellar) | `intercepta` |
| `CHAIN_<id>_KYT_PROVIDER` | `intercepta` (EVM, Stellar) | `intercepta` |

Values are trimmed and case-insensitive; blank is unset. Startup fails (in both the worker and
the API) on an unknown name, when one check is `off` and the other is not, and
on `off` for an EVM chain (the EVM gates have no off variant). Screening is required on every
chain the relayer serves, Stellar included, because deposit routing is (#2522): the relayer also
fails startup on a Stellar chain set to `off`. (`off` still parses until #2380 removes it.)

Stellar KYT always sends `chainId=stellar` (mainnet, ~60 days of history by hash), so a
testnet chain is expected to get 404 (`unavailable`) for every deposit until the vendor confirms
testnet support, and so no deposit voucher. A chain Intercepta does not cover can never have its
deposits screened, routed or vouchered.

Intercepta settings (AML #2364, KYT #2373; [design](../superpowers/specs/2026-12-02-aml-kyt-providers-design.md#intercepta-aml-adapter)),
read by the worker when a chain sets `CHAIN_<id>_AML_PROVIDER` (the default) or
`CHAIN_<id>_KYT_PROVIDER` to `intercepta`; an invalid value fails that chain's relayer at startup:

| Variable | Default | Meaning |
|----------|---------|---------|
| `INTERCEPTA_API_KEY` | — (required) | `X-API-KEY` header; never logged |
| `INTERCEPTA_BASE_URL` | `https://api.web3antivirus.io/api/public` | |
| `INTERCEPTA_SCORE_THRESHOLD` | `70` | flagged at `toxicScore >=` this |
| `INTERCEPTA_HARD_FAIL_TRAITS` | `sanction_address,known_scammer,blacklist` | any of these traits flags; blank is the default; an unknown name or a list with no names fails startup |
| `INTERCEPTA_TIMEOUT_SECS` | `60` | per request |
| `INTERCEPTA_REQUESTS_PER_MINUTE` | `30` | one queue per worker process, shared by all chains |
| `INTERCEPTA_CACHE_SECS` | `300` | per-address result cache |
| `INTERCEPTA_KYT_MEDIUM` | `flagged` | `riskLevel: Medium` is `flagged` (manual review) or `clear` |
| `INTERCEPTA_KYT_DETECTORS` | all five documented codes | any of these detectors flags; blank is the default; an unknown name or a list with no names fails startup |
| `INTERCEPTA_KYT_NOT_INDEXED_SECS` | `120` | horizon: a 409 `TRANSACTION_NOT_INDEXED` seen while the first 409 is younger than this is retried, whatever the relayer tick (at the default 60 s tick: t=0, 60, then 120 s gives the verdict); a 409 at or after it is `unavailable`; the relayer does not wait: it retries on its next tick once the backoff is due, logging `not_indexed` at info meanwhile |
| `INTERCEPTA_KYT_NOT_INDEXED_BACKOFF_SECS` | `30` | first not-indexed backoff step, doubling (30, 60, … s); no vendor call is made before the step is due |

Retired: `INTERCEPTA_STELLAR_QUERY` (#2366, removed in #2427: Stellar AML calls the vendor's
`/v2/extension/stellar/account/{address}/deep-scan` with no network parameter); a
non-blank value fails startup. `INTERCEPTA_DEEP_SCAN_SCORE` (#2454: address screening is Deep Scan only, no Quick Scan, no escalation band); a value still set is ignored. `INTERCEPTA_KYT_MODE` (#2456: KYT is always deep); a value still set is ignored. `ELLIPTIC_ENABLED` (#2368; Elliptic removed in #2377). A truthy value (`1`/`true`/`yes`)
on a Stellar chain that sets neither key fails startup; otherwise it is ignored. Every provider call writes a row to
`screenings`, except an `unavailable` while the subject's latest row for that check and provider is already `unavailable` of the same class, permanent (`error_class` `permanent`, 404/422) or transient (any other class); a permanent one after a transient one is written, and a collapsed repeat leaves the earlier row with its `screened_at` and `error_class` (`INSERT_SCREENING_SQL`; migration `20261202000001_screenings.sql`: check kind, provider, chain, subject, outcome, score, signals, raw body, error class,
time).

**No Stellar yield-mint phase.** There is no Stellar yield-mint phase either: `minter.repay` mints
interest and fees in the same call (`pipeline-stellar-contracts` #33), and the phase was removed
in #1793.

- The `yield_mint_outbox` table stays. Its `confirmed` rows feed the legacy `YieldMinted` part of
  `minted_yield` (§Minted yield). Leftover Stellar rows in `pending`, `submitted`, `failed` or
  `skipped_*` are inert, and nothing reads them.
- If `CHAIN_<id>_RELAYER_STELLAR_YIELD_MINTER_ID` or `CHAIN_<id>_RELAYER_STELLAR_LOAN_REGISTRY_ID`
  is still set, the relayer ignores it and logs one deprecation warning per chain at startup.

**Phase 5 — wire-in matching (#1416), both chains.** Pure database work: no RPC, no signing.
Every cycle it joins indexed minter events to `lp_bank_deposits` by `ref_hash`
and sets `is_minted = true` on the deposits whose PLUSD has reached an LP —
either a `WireIn` staked straight to the LP, or an escrowed one resolved by its
`WireInAssigned`. Both statements skip deposits already marked, so a repeat is a
no-op and no outbox is needed. `is_minted` therefore means *the LP holds vault
shares for this wire*, not merely that PLUSD exists: an escrowed wire stays
`false` until it is assigned. Indexed `WireIn` events whose `ref_hash` matches no
deposit row at all are counted and logged at `info` alongside the two match
counts — a wire minted outside this flow, or against a reference we never
recorded. Escrowed wires the Trustee recorded for an LP are **not** in that figure: they do have a
deposit row, so nothing currently reports a wire stuck awaiting assignment (TD-118); an
escrowed wire with no recorded deposit has no row for this phase to touch. The LP pending bank deposits read (#1285) also consumes `is_minted` (the Trustee `GET /v1/lps/{id}/bank-deposits` and the Trustee UI already read it); see [deposits.md](../product-specs/deposits.md#lp-pending-bank-deposits). A deposit may also carry a matched issued payment reference (`matched_reference`, #1839); the matching phase is unchanged and keys on `ref_hash` only.

The phase has no configuration of its own: it runs when the indexer's
`CHAIN_<id>_STELLAR_INDEXER_MINTER_ADDRESS` is set, and shares that id. Deliberately so
— this phase makes no contract call, the id serves only the `receiver <> minter`
comparison, and it must be the one the indexed rows came from. A second,
relayer-scoped key could disagree, and escrowed wires would then be marked
minted. (The relayer's own `RELAYER_STELLAR_*` access-manager and PLUSD SAC ids belong to Phase 3,
which does submit transactions and so may target another deployment.)

On EVM the phase runs when the indexer's `CHAIN_<id>_EVM_INDEXER_MINTER_ADDRESS` is set, and
shares that id for the same reason. The relayer re-renders it EIP-55 checksummed whatever case it
is configured in, to match every EVM `contract_logs` row (TD-133).

The statements are shared between the chains, so the EVM indexer's Minter group (#1451:
`parse_wire_in`, `parse_wire_in_assigned`) writes the Soroban shape:

- `event_name = 'WireIn'` for `WireInRecorded`, and `'WireInAssigned'` as is;
- `contract_address` and `params.receiver` checksummed;
- `params.ref_hash` as bare lowercase hex. A `0x` prefix would make `decode(…, 'hex')` fail the
  whole statement.
- `params.id` as a canonical decimal. The EVM parser writes a JSON string and the Soroban one a
  number; Rule B compares them with `->>`, which yields text either way, and both sides of the
  join always come from the same parser.

Known gap: `WireInReturned` is not indexed, so a wire returned to the bank keeps
`is_minted = false` and reads the same as one still awaiting assignment (TD-116).

#### Custody transfers (Fordefi)

`shared::custody::CustodyTransfer` (#2465) is the provider-neutral seam for moving tokens out of an
MPC vault: `send_transfer(Transfer { chain_id, from_vault, to_address, asset, amount, idempotency_key })`
returns the provider's transfer id; `get_transfer(id)` returns `Pending`, `Completed { tx_hash }` or
`Failed { reason }`. Status is polled; there are no webhooks. Errors are `Rejected` (definitive, not
retried), `Unavailable` (nothing was created; retry later) or `Ambiguous` (the create's outcome is
unknown; see Idempotency).
`shared::fordefi::FordefiClient` implements it against the [Fordefi API](https://docs.fordefi.com/developers/program-overview).
The relayer's deposit routing step (#2466) calls it. Routing is required on every chain the relayer
serves (#2522): each chain gets its own client (on Stellar with that chain's RPC as the sequence
source) and sends from `CHAIN_<id>_FORDEFI_VAULT_ID`, the temporary vault. Behaviour, routing rows
and the voucher gate: [deposit-routing.md](../product-specs/deposit-routing.md).

| Variable | Default | Meaning |
|----------|---------|---------|
| `CHAIN_<id>_DEPOSIT_ROUTING_ASSET` | — (required) | USDC: the ERC-20 address on EVM, `USDC:<issuer G…>` on Stellar |
| `CHAIN_<id>_DEPOSIT_ROUTING_CLEAN_WALLET` | — (required) | Wallet 1 (clean, backing) |
| `CHAIN_<id>_DEPOSIT_ROUTING_FLAGGED_WALLET` | — (required) | Wallet 2 (flagged, not backing); must differ from wallet 1 |

A missing routing key fails relayer startup with a message naming it. Retired:
`CHAIN_<id>_DEPOSIT_ROUTING_ENABLED` (#2522: routing has no off mode); a false value
(`false`/`0`/`no`) fails startup, any other value is ignored.

- `from_vault` must be the chain's configured `CHAIN_<id>_FORDEFI_VAULT_ID`; any other vault is
  `Rejected`.
- `asset`: EVM is the ERC-20 contract address (`evm_transfer`, `erc20` asset, medium gas
  priority). Stellar is `CODE:ISSUER`: the client builds an unsigned classic `Payment` envelope
  itself (source = `CHAIN_<id>_FORDEFI_VAULT_ADDRESS`, sequence = the vault's current sequence + 1
  from the worker's Stellar RPC through `shared::custody::StellarSequence`, fee 0.001 XLM, valid
  for 180 s) and sends it as `stellar_raw_transaction` with `push_mode: auto`; Fordefi signs and
  broadcasts. `amount` is an integer of base units (USDC: 6 decimals on EVM, 7 on Stellar classic).
- `note`: the caller's `idempotency_key` (e.g. `deposit:<chain>:<request_id>`), for
  reconciliation in the Fordefi console.
- Requests: `POST /api/v1/transactions` with `Authorization: Bearer <API User token>`,
  `x-timestamp` (Unix seconds) and `x-signature` = base64 DER ECDSA-P256/SHA-256 over
  `<path>|<timestamp>|<body>`; `signer_type: api_signer`, so an API Signer paired with the API
  User must be running. `GET /api/v1/transactions/{id}` uses only the bearer token.
- Idempotency: `x-idempotence-id` is `shared::custody::idempotence_id(idempotency_key)`, a
  deterministic UUID the caller stores with its record before the send. Until a live run confirms
  that Fordefi answers a repeated id without a second transfer, a create whose outcome is unknown
  (timeout or dropped connection after sending, 5xx, 409, a 2xx without a readable id) is **not**
  re-sent: it returns `Ambiguous { idempotence_id }` and logs ERROR
  `custody transfer outcome unknown, not re-sent` (`provider=Fordefi`). The caller marks the
  transfer `unknown` and reconciles by the note in the Fordefi console.
- States: `completed` → `Completed` (with `hash`). `aborted`, `failed`, `cancelled`, `dropped`,
  `error_signing`, `error_pushing_to_blockchain`, `mined_reverted`, `completed_reverted` and
  `insufficient_funds` → `Failed`. Every other documented state is `Pending`, including `mined`
  (not final yet) and `stuck`, which Fordefi can still accelerate or cancel. An unknown state is
  `Unavailable`.
- Retries: a refused connection and 429 (honouring `Retry-After`, capped at 60 s) on create, and
  5xx, 429, transport errors or timeouts (30 s) on status polls, are retried 3 times with 2, 4, 8 s
  backoff. Then the call is `Unavailable` and logs `custody provider error, retries exhausted`
  (ERROR, `provider=Fordefi`). Any other 4xx, including a policy block, is `Rejected` at once.

| Variable | Default | Meaning |
|----------|---------|---------|
| `FORDEFI_API_USER_TOKEN` | — (required) | API User bearer token; never logged |
| `FORDEFI_API_SIGNING_KEY` | — (required) | API User signing key as a PKCS#8 P-256 PEM (`\n` escapes allowed). Convert an `EC PRIVATE KEY` with `openssl pkcs8 -topk8 -nocrypt`. Never logged |
| `FORDEFI_BASE_URL` | `https://api.fordefi.com` | |
| `CHAIN_<id>_FORDEFI_VAULT_ID` | — (required) | source vault UUID for this chain |
| `CHAIN_<id>_FORDEFI_VAULT_ADDRESS` | — (required) | that vault's address (`0x…` on EVM, `G…` on Stellar, where it is the payment source) |
| `CHAIN_<id>_FORDEFI_CHAIN` | — (required) | Fordefi chain id: `evm_…` (e.g. `evm_ethereum_mainnet`) on EVM chains, `stellar_mainnet` / `stellar_testnet` on Stellar |

Custody is required (#2522): the token, the key and all three per-chain keys for every chain the
relayer serves. A missing one fails relayer startup with a message naming it. Ops prerequisites belong to the
Fordefi workspace: the policy lets the API User's vaults send only to the routing wallets'
address-book entries, and the vaults hold gas (ETH, XLM).

### Data Pipeline

```
QuickNode node
      │
      ├─ latest blocks  ──► real-time dashboard data (unfinalized)
      │
      ├─ finalized blocks ──► indexed_event table
      │                              │
      │                        Reorg-safe (finalized = no reorgs)
      │
      ▼
 Event Router ────┬──────┬──────┬──────┬──────┬──────►  per event type
                  │      │      │      │      │
                  ▼      ▼      ▼      ▼      ▼
            Deposit   WQ     Yield   sPLUSD  Whitelist
            Handler  Handler Handler Handler  Handler
            (observe) (act)  (act)   (trigger)(act)
               │       │       │        │      │
               ▼       ▼       ▼        ▼      ▼
            deposit  withdrawal yield_   ─    lp table
            table    table      *        │
                                         ▼
                                  triggers Flow 4
                                  (yield mint)
                                        │
                                        ▼
                                   tx_outbox ──► Tx Submitter ──► Ethereum
```

**Handler responsibilities (v2.3):**
- **Deposit Handler:** pure observer, no tx output. Reconciles `DepositManager.Deposited` vs `PLUSD.cumulativeLPDeposits()`.
- **WQ Handler:** funds the queue head, handles stale-screening path, writes `fundRequest` / `skipSanctionedHead` / `refreshScreening` / `revokeAccess` intents to tx_outbox.
- **Yield Handler:** builds `YieldAttestation`, orchestrates Bridge sig → custodian co-sig → tx_outbox submission. Used by both Flow 3 (repayment) and Flow 4 (USYC).
- **sPLUSD Handler:** observes stake/unstake events, triggers Yield Handler's USYC flow if NAV delta > 0.
- **Whitelist Handler:** processes Sumsub webhooks, writes `setAccess` / `refreshScreening` / `revokeAccess` intents.

**Delivery guarantees.** At-least-once processing. Every handler is idempotent (keyed on `tx_hash + log_index`). The indexer persists the last finalized block number and resumes from there on restart.

---

## Part 3 — API Endpoints

### 3A. LP-Facing (consumed by Pipeline App frontend)

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/v1/lp/{address}/status` | LP profile: whitelist status, screening expiry, KYC status |
| `GET` | `/v1/lp/{address}/deposits` | Deposit history mirrored from `DepositManager.Deposited` events |
| `GET` | `/v1/lp/{address}/withdrawals` | Withdrawal history with queue position and status |
| `GET` | `/v1/queue/depth` | WQ stats: pending count, funded count, total escrowed, estimated wait |
| `GET` | `/v1/vault/stats` | sPLUSD share price, total assets, APY, accrued-undistributed yield |
| `GET` | `/v1/protocol/status` | Operational: paused contracts, shutdown state, rate-limit window |
| `GET` | `/v1/protocol/limits` | Current `maxPerWindow`, `maxPerLPPerWindow`, `maxTotalSupply`, window utilization, per-LP utilization — for deposit UI to display caps before the LP submits |
| `GET` | `/v1/protocol/reserve-health` | `reserveHealth()` view: backing, supply, headroom — for dashboard |
| `GET` | `/v1/requests` | Activity feed; `wire_ins` / `wire_outs` list the wallet's Stellar minter wires (#1314 / #1790, see [minter-cash-book.md](../product-specs/minter-cash-book.md)); `pocket_claims` lists the wallet's non-zero Stellar Pocket claims (#1789, see "Stellar Pocket indexing") |
| `GET` | `/v1/pnl` | Staking PnL; `pocket_recovered` adds the wallet's Pocket claims to the realised totals (#1789) |

### 3B. Trustee-Facing (consumed by Trustee tooling)

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/v1/trustee/repayments/pending` | Detected repayments awaiting Trustee split decision |
| `POST` | `/v1/trustee/repayments/{id}/approve` | Submit Trustee's split amounts (vault / treasury) → triggers Bridge to build attestations and request custodian co-sig |
| `GET` | `/v1/trustee/yield/usyc/status` | Current NAV baseline, current NAV, accrued delta, current split ratio |
| `GET` | `/v1/trustee/loans` | Loan book mirror (post-MVP: + loan terms) |
| `GET` | `/v1/trustee/alerts` | Active alerts: CCR crossings, payment delays, screening expirations |

### 3C. Admin / Ops

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/v1/admin/yield-attestations` | Pending yield attestations: status, co-sig state, stuck items |
| `POST` | `/v1/admin/yield-attestation/{id}/reissue` | Re-request custodian co-sig with fresh `salt` (deadline expired or sig lost) |
| `GET` | `/v1/admin/reconciliation` | Cross-check: `DepositManager.Deposited` sum vs `PLUSD.cumulativeLPDeposits()`; WQ state vs DB; etc. |
| `GET` | `/v1/admin/capital-wallet/balance` | USDC + USYC breakdown |
| `GET` | `/v1/admin/tx-outbox` | Outbox status: pending, submitted, stuck transactions |
| `POST` | `/v1/admin/tx-outbox/{id}/retry` | Manually retry a failed/stuck transaction |
| `GET` | `/v1/admin/health` | Service health: indexer lag, last finalized block, queue depths, custodian co-signer reachability |

### 3D. Dashboard Views

Read-only aggregations, exposed as SQL views or dedicated read endpoints.

| View | Content |
|---|---|
| `v_daily_deposits` | Per-day: count, total amount, avg amount, rate-limit utilization % |
| `v_daily_withdrawals` | Per-day: requested/funded/claimed, avg time-to-fund, avg time-to-claim |
| `v_yield_history` | Per-distribution: type, vault amount, treasury amount, NAV ref, date |
| `v_lp_positions` | Per-LP: deposited, withdrawn, net position |
| `v_loan_book` | Active loans, status breakdown, total principal outstanding |
| `v_yield_attestation_stats` | Time-to-cosign distribution, custodian error rate, expired-sig count |
| `v_capital_wallet_history` | Daily USDC/USYC balances, inflows, outflows |
| `v_tx_outbox_stats` | Tx success rate, avg confirmation time, gas spend |
| `v_reserve_health` | Time series of backing, supply, headroom |

---

## Part 4 — Service Architecture

### Decomposition

Bridge is described as a "single backend" for simplicity, but should be deployed as **separate internal services** sharing a Postgres database, communicating via internal RPC (gRPC or message queue). No service is internet-facing except the API Gateway.

```
                    ┌──────────────────────────────────────────────┐
                    │              Bridge Cluster                   │
                    │                                              │
 QuickNode ────────►│  ┌─────────────┐    ┌──────────────────┐    │
                    │  │ Indexer      │───►│ Postgres          │    │
                    │  │ (no keys)   │    │ (shared state)    │    │
                    │  └─────────────┘    └──────┬───────────┘    │
                    │                            │                 │
                    │  ┌─────────────┐    ┌──────┴───────────┐    │
                    │  │ Orchestrator│───►│ Tx Outbox         │    │
                    │  │ (no keys)   │    └──────┬───────────┘    │
                    │  └─────────────┘           │                 │
                    │                     ┌──────┴───────────┐    │
                    │                     │ Tx Submitter      │────►  Ethereum
                    │                     │ (holds Bridge EOA)│    │
                    │                     └──────────────────┘    │
                    │                                              │
                    │  ┌─────────────┐                            │
                    │  │ Signer      │  (holds bridgeYieldAttestor│
                    │  │ (HSM-backed)│   key — yield attestations │
                    │  └─────────────┘   only; no internet egress)│
                    │                                              │
                    │  ┌─────────────┐                            │
 Frontend ────────►│  │ API Gateway │  (reads DB, proxies to     │
 Trustee UI ──────►│  │ (no keys)   │   Orchestrator)            │
 Admin ───────────►│  └─────────────┘                            │
                    │                                              │
                    │  ┌────────────────────┐                     │
                    │  │ Custodian Co-Signer│────────────────────►  Custodian API
                    │  │ Client             │   (EIP-1271 co-sig) │  (yield only)
                    │  └────────────────────┘                     │
                    └──────────────────────────────────────────────┘
```

**Blast radius per compromise:**

| Service compromised | Can do | Cannot do |
|---|---|---|
| Indexer | Poison event data in DB | Sign attestations, submit txs, mint PLUSD |
| Orchestrator | Queue malicious yield-mint intents | Obtain custodian co-sig (so no yield mint possible) |
| Tx Submitter | Front-run tx queue, submit arbitrary txs | Forge Bridge yield sig; forge custodian sig; submit anything without EOA roles |
| Signer | Produce Bridge yield sigs without custodian co-sig | Mint PLUSD alone — still needs custodian EIP-1271 sig + YIELD_MINTER caller role |
| API Gateway | Leak read data, inject bad Trustee approvals | Sign, submit, or index |
| Custodian alone (external) | Produce a custodian sig | Mint PLUSD alone — still needs Bridge ECDSA sig + YIELD_MINTER caller role |

### Gas Strategy

| Priority | Transactions | Gas policy |
|---|---|---|
| Critical | `fundRequest`, `skipSanctionedHead` | Submit up to 2× market gas. Alert if base fee > configurable cap. |
| Normal | `yieldMint`, `setAccess`, `refreshScreening` | Submit at market gas. Defer if base fee > cap. Retry next block. |
| Deferrable | Batch whitelist updates | Wait for gas < threshold. No SLO. |

Gas cap, max retry count, and escalation thresholds are runtime config. Tx Submitter implements EIP-1559 fee estimation with configurable priority fee bounds. Stuck transactions (not mined after N blocks) are replaced with higher gas via the outbox.

### Contract Upgrade Handling

UUPS proxies mean the implementation behind a contract can change. If `PLUSD_Impl_v2` adds a new event or changes ABI, the indexer's parsing breaks. Strategy:

1. Bridge pins ABI per contract address in its config.
2. On upgrade (detected via `Upgraded(implementation)` event from the proxy), Bridge alerts ops.
3. Ops deploys updated Bridge with new ABI config. This is a coordinated deploy alongside the 48h upgrade timelock window — there is time to prepare.
4. The indexer tolerates unknown events (logs them raw, skips handler routing) rather than crashing.

### Stellar contract ids and signer roles

Source of truth: `pipeline-stellar-contracts` `deployments/networks/<testnet|mainnet>/addresses.json` (contract ids) and `config.json` (mainnet `usdc`, the `verifier`s, the `custodian`s, the `access.<role>` holders). Current values are in `.env.example`, recorded at the contracts commit named there (testnet: `e9881ac`, deployments #36 + #42; mainnet: the `.env.example` mainnet block, `4738187` interface). `VITE_STELLAR_*` keys are synced separately (frontend).

| `addresses.json` key | Contract | Worker keys | API keys | Relayer key |
|---|---|---|---|---|
| `deposit_manager` | DepositManager | indexer `CHAIN_<id>_STELLAR_INDEXER_DEPOSIT_MANAGER_ADDRESS` (required) | `CHAIN_<id>_API_STELLAR_DM_CONTRACT_ID` (vouchers) | n/a |
| `withdrawal_queue` | WithdrawalQueue | indexer `…_STELLAR_INDEXER_WITHDRAWAL_QUEUE_ADDRESS` (required) | `…_API_STELLAR_WQ_CONTRACT_ID` (vouchers; #1791 also scopes the recovery rate to it) | n/a |
| `staked_pl_usd` | sPLUSD | indexer `…_STELLAR_INDEXER_STAKED_PLUSD_ADDRESS` (required); price poller `…_STELLAR_PRICE_POLLER_STAKED_PLUSD_ADDRESS` (required when the poller runs) | n/a | n/a |
| `loan_registry` | LoanRegistry | indexer `…_STELLAR_INDEXER_LOAN_REGISTRY_ADDRESS` (optional) | `…_STELLAR_API_LOAN_REGISTRY_ADDRESS` (required, equal to the indexer key) | n/a |
| `minter` | Minter | indexer `…_STELLAR_INDEXER_MINTER_ADDRESS` (optional; also gates relayer wire-in matching) | `…_STELLAR_API_MINTER_ADDRESS` (optional; cash-book scope) with boolean switch `…_STELLAR_API_CAPITAL_ALLOCATION_FROM_MINTER` | n/a |
| `collateral_registry` | SecurityRegistry on both networks; older deployments held the legacy CollateralRegistry, see the trap below | legacy: `…_STELLAR_INDEXER_COLLATERAL_REGISTRY_ADDRESS`; SecurityRegistry: `…_STELLAR_INDEXER_SECURITY_REGISTRY_ADDRESS` (optional, #1779; see "Stellar SecurityRegistry indexing") | SecurityRegistry: `…_STELLAR_API_SECURITY_REGISTRY_ADDRESS` (optional, #1780; must equal the indexer key) | n/a |
| `deal_token_factory` | DealTokenFactory (DEBT-only since contracts #38; the testnet factory is the #42 one) | indexer `…_STELLAR_INDEXER_DEAL_TOKEN_FACTORY_ADDRESS` (optional) | n/a | n/a |
| `pocket` | Pocket | indexer `…_STELLAR_INDEXER_POCKET_ADDRESS` (optional; needs the loan-registry key for the view seed) | `…_STELLAR_API_POCKET_ADDRESS` (optional) | n/a |
| `access_manager` | AccessManager | indexer `…_STELLAR_INDEXER_ACCESS_MANAGER_ADDRESS` (optional, #1921; see "Stellar AccessManager indexing") | n/a | `…_RELAYER_STELLAR_ACCESS_MANAGER_ID` (required) |
| `plusd` | PLUSD SAC | indexer `…_STELLAR_INDEXER_PLUSD_ADDRESS` (optional; see "PLUSD transfer indexing"; also starts the seed and drift loop) | `…_STELLAR_API_PLUSD_ADDRESS` (optional, must equal the indexer key; set after the seed and acceptance (#1878)) | `…_RELAYER_STELLAR_PLUSD_SAC_ID` (required) |
| `usdc` (testnet `addresses.json`, mainnet `config.json`) | USDC SAC | `JOB_INDEXER_STELLAR_ASSET_ID` (job-level: one network per worker) | n/a | n/a |
| `config.json` `withdrawal_queue.custodian` | MPC G-account | indexer `…_STELLAR_INDEXER_WITHDRAWAL_QUEUE_WALLET_ADDRESS` | `…_API_STELLAR_WITHDRAWAL_QUEUE_WALLET_ID` | n/a |
| `config.json` `deposit_manager.verifier` = `withdrawal_queue.verifier` | public key of `STELLAR_VERIFIER_SECRET` | n/a | n/a | n/a |

Keys marked "not read yet" are ignored by this build and land with the issue named. `CHAIN_<id>_STELLAR_{USDC_ASSET,PLUSD_ASSET}_ID` in `.env.example` are documentation only. `…_RELAYER_STELLAR_YIELD_MINTER_ID` / `…_RELAYER_STELLAR_LOAN_REGISTRY_ID` belong to the Phase 4 yield-mint path (removed by #1793) and are not synced.

**Trap: `collateral_registry`.** The same key holds different contracts per network and deployment. Deployments #36 / #37 stored the legacy CollateralRegistry under it. Mainnet has since been redeployed: its `collateral_registry` is now the **SecurityRegistry** `CA5HV75F…` (#2885). Contracts #42 redeployed testnet partially (minter, DealTokenFactory, SecurityRegistry): testnet `addresses.json` `collateral_registry` is now the **SecurityRegistry** (`CDTUMAT6…`, interface `attest`, `handover`, `record_inspection`, `register`, `perfect`, `record`), and the legacy testnet CollateralRegistry `CBSMJS5Q…` keeps its history but is no longer in `addresses.json`. So both current ids go to `…_SECURITY_REGISTRY_ADDRESS` (#1779) and never to the collateral key; on testnet `…_COLLATERAL_REGISTRY_ADDRESS` stays on `CBSMJS5Q…`, and the retired mainnet CollateralRegistry is history only ([collateral-registry-events.md](./collateral-registry-events.md)). `deploy-all` keeps an existing `collateral_registry` id, so an incremental deploy can still leave the legacy contract under the key. Decide by the on-chain interface, never by the key name: `stellar contract info interface --id <id> --network <net>`. `pledge` / `lot` means CollateralRegistry, which goes to `…_COLLATERAL_REGISTRY_ADDRESS`. `register` / `perfect` / `record` means SecurityRegistry, which goes to `…_SECURITY_REGISTRY_ADDRESS`.

**Cursor rule.** The Stellar cursor is one row per chain in `log_collector_state`, shared by every contract on the chain. `CHAIN_<id>_STELLAR_START_BLOCK` seeds it only while it is 0 (`stellar/poller.rs`). A contract key added to a running chain is indexed only from the current cursor. Set the key before the contract's deploy ledger passes, or rewind with `UPDATE log_collector_state SET last_indexed_block = <ledger> WHERE chain_id = <id>` (worker stopped) to a ledger within Soroban RPC retention (about 7 days). Re-indexed events are skipped by the `contract_logs` `UNIQUE (chain_id, contract_address, block_number, log_index)` constraint. Never truncate or delete `contract_logs` or `log_collector_state`: history older than retention cannot be re-fetched. `getEvents` and `getTransaction` share the same retention window, so the AccessManager sync task can recover a scheduled call's arguments only while its transaction is within retention.

**AccessManager rollout (#1921, pipeline-test chain 99000001).** Stop the worker, set `CHAIN_99000001_STELLAR_INDEXER_ACCESS_MANAGER_ADDRESS`, rewind `log_collector_state.last_indexed_block` to at or before the earliest still-pending schedule within retention (above `oldestLedger`), start. Check that `access_manager_sync_state.last_log_id` equals the highest AccessManager `contract_logs.id` and each indexed schedule has `args_xdr`. Schedules older than retention are not indexed; the Risk Council schedules them again. Detail: [access-manager-events.md](./access-manager-events.md#cursor-and-retention).

**EVM AccessManager rollout (#1939).** Stop the worker, set `CHAIN_<id>_EVM_INDEXER_ACCESS_MANAGER_ADDRESS`, rewind `log_collector_state.last_indexed_block` in the same step, to the AccessManager deploy block or earlier than the earliest relevant schedule, start. The rewind must happen when the key is first enabled: the projection runs in `contract_logs.id` order, so a later deeper rewind or a table rebuild can leave a schedule `pending` after its execute. Check that `access_manager_sync_state.last_log_id` equals the highest AccessManager `contract_logs.id` and each indexed schedule has `calldata`. Detail: [access-manager-events.md](./access-manager-events.md#evm-cursor-and-rollout).

**SecurityRegistry rollout (#1779, pipeline-test chain 99000001).** The testnet deploy ledger 5 569 998 leaves Soroban RPC retention around 2026-11-12 (`oldestLedger` 5 464 933 on 2026-11-06 at 5.0 s per ledger, about 120 960 ledgers); re-check `oldestLedger` from `getEvents` on the day.

1. Wait until the worker image containing #1779 is live on pipeline-test; older images ignore the key.
2. Trap check: `stellar contract info interface --id CDTUMAT6XMYRX6XWHXZF3RDSQIVMRUPFXXXO57NT4VTMUU2R77SWZLUX --network testnet` must list `register` / `perfect` / `record`.
3. First-event check: `getEvents` with `startLedger` 5569998 and a `contract` filter on that id. No events: no rewind is needed, because setting the key indexes from the current cursor and the contract emitted nothing before. Events found: with the worker stopped run `UPDATE log_collector_state SET last_indexed_block = 5569998 WHERE chain_id = 99000001` (or any ledger at or below the first event) and restart; this must happen while 5 569 998 is still at or above `oldestLedger`. Replays dedupe on `contract_logs`.
4. Set `CHAIN_99000001_STELLAR_INDEXER_SECURITY_REGISTRY_ADDRESS=CDTUMAT6XMYRX6XWHXZF3RDSQIVMRUPFXXXO57NT4VTMUU2R77SWZLUX` in the `eq-lab/argocd` PR (`pipeline/test.yaml`, worker env). Keep the legacy `…_COLLATERAL_REGISTRY_ADDRESS=CBSMJS5Q…`.
5. Verify within a minute: the log line "Stellar SecurityRegistry indexer enabled"; a `security_registry_state` row with `loan_registry = CDWN5B3F…`, `paused = false`, `inspectors = []`; no SecurityRegistry `warn` lines; after the first testnet write, `contract_logs` rows named `Security…`.
6. (#1780) Once the API image containing #1780 is live, set `CHAIN_99000001_STELLAR_API_SECURITY_REGISTRY_ADDRESS` to the same id in the `eq-lab/argocd` PR (API env), after the worker key; the previous API image ignores it. Verify `GET /v1/loan-book/<id>/security?chain_id=99000001` answers `200` (an unknown loan returns `terms: null`) and that without the key it answers `404 security_registry_not_configured`.
   - **Arbitrum One (#2835, chain 42161).** Fresh deployment: the worker, API and Trustee keys from [Arbitrum One (42161)](#arbitrum-one-42161) ship together and the cursor starts at `533494738`, so no rewind is needed. Before rewinding any EVM cursor later, confirm that no other handler on that chain was switched on after the target block without its own backfill: for each configured address, compare its `eth_getLogs` count with its `contract_logs` row count, since a late-enabled handler would backfill rows whose running fields (such as wallet balances) are computed from newer state.
   - **EVM (#1940).** Once the API image containing #1940 is live, set `CHAIN_<id>_EVM_API_SECURITY_REGISTRY_ADDRESS` and `CHAIN_<id>_EVM_API_SECURITY_RECORD_NFT_ADDRESS` (both, equal to the worker's keys) in the API env, only after the worker's three EVM keys are live and the cursor is rewound (on a fresh deployment the keys may ship together in one change, as on Arbitrum One above: the API then serves `terms: null` until the worker catches up). Verify `GET /v1/loan-book/<id>/security?chain_id=<evm id>` answers `200` (an unknown loan returns `terms: null`) and that without the keys it answers `404 security_registry_not_configured`.
7. (#1783) Once the API and worker images containing #1783 are live, set `SECURITY_MARK_COMMODITIES` (and optionally the two policy keys) in the `eq-lab/argocd` PR, API first, then worker; until then the feature stays dark. Verify a mapped record answers `suggestion_status: ok` on the route.

After retention with nothing written before the key was set the steps are the same without the rewind. If something was written and fell out of retention, the events between the deploy and `oldestLedger` cannot be fetched again: rewind to `oldestLedger` if retained events precede the cursor, and the sync loop's discovery seeds the current state from views (`record(id)` / `inspection(id)` probing, `terms`, `extension_consents`, `inspectors`, `paused`, `loan_registry`) with `complete = false` on seeded rows and the lost history listed in the reference's known limitations. Rollback: unset the key; the tables stay unused and the previous image boots against the additive schema. Mainnet (chain 99000002) runs a SecurityRegistry too (`CA5HV75F…`, `.env.example` mainnet block); the same steps apply there with its own id, deploy ledger and `CHAIN_99000002_` keys.

**Full redeploy (every id changes).** Record each new contract's deploy ledger. Switch every key above in one config change. Make sure the cursor is at or below the earliest deploy ledger; if it is already past it, rewind within retention, otherwise accept the gap and note it. The old deployment's rows keep their old `contract_address`: readers scoped by the configured address ignore them, chain-scoped readers (for example the Minter rows in "Minted yield") still see them.

**Signer roles.**

| Env key | Signer | Access-manager role | Delay | Source |
|---|---|---|---|---|
| `CHAIN_<id>_RELAYER_STELLAR_SIGNER_SECRET` | relayer whitelist signer | `WHITELIST_ADMIN` | 0 | `setup-access` maps PLUSD `set_authorized` to it; `config.json` `access.whitelist_admin` |
| `STELLAR_VERIFIER_SECRET` | API voucher signer | none | n/a | its G… must equal the DM / WQ `verifier()` (`config.json` at deploy; `set_verifier` can change it) |
| none | indexer, price poller | none (read-only) | n/a | n/a |

A delayed `WHITELIST_ADMIN` holder is rejected: `AccessManager::execute` lets only an immediate caller through, and the relayer never schedules an operation. Verify with `stellar contract invoke --id <AM> --network <net> --send=no -- has_role --role WHITELIST_ADMIN --account <relayer G…>` (expect `execution_delay: 0, is_member: true`) and `stellar contract invoke --id <DM|WQ> --network <net> --send=no -- verifier` (expect the verifier G… public key). Trustee wallet roles (`TRUSTEE`, `CASH_REPORTER` delay 0, `RISK_COUNCIL` delay 86400) are frontend signers. Since contracts #41 `setup-access` also maps the SecurityRegistry methods onto `SECURITY_AGENT` (`register`, `perfect`, `handover`, `attest`, `add_doc`, `release`, …), `INSPECTION_OPERATOR` (`record_inspection`; `approve_inspection` until contracts #71 removed it), `RISK_COUNCIL` and `TRUSTEE` (`revalue`, `record_extension_consent`); no backend signer holds these roles, so backend signers are unaffected. The roles of the new minter (`CASH_REPORTER`, `TRUSTEE`, `RISK_COUNCIL`) are likewise not backend signers; see `product-specs/deposits.md` and `product-specs/loan-repayment-recovery.md`.

**Sync checklist.**

1. Pick the contracts commit.
2. Diff `addresses.json` / `config.json` against `.env.example` and both `argocd` files (`pipeline/test.yaml`, `pipeline/prod.yaml`).
3. Map each key with the table above.
4. Apply the `collateral_registry` trap check.
5. For any new or changed contract, apply the cursor rule.
6. Verify the signer roles.
7. Update `.env.example` and the recorded commit. `argocd` changes go in their own PR in `eq-lab/argocd`, merged after the backend image that reads the key is deployed.

### Key Rotation (yield-attestor keys)

Two yield-attestor addresses are registered on PLUSD: `bridgeYieldAttestor` (Bridge's signing EOA) and `custodianYieldAttestor` (custodian's EIP-1271 contract). Both are rotatable via `PLUSD.proposeYieldAttestors(newBridge, newCustodian)` + 48h timelock.

No scheduled rotation. Rotation is an emergency response to key compromise. During the 48h window both old and new addresses are registered at different times — Bridge's orchestration just continues to use whatever is currently active, and the custodian side operates analogously. Outstanding yield attestations signed by the old Bridge key remain valid until the execute-step lands on-chain; Bridge re-issues any unconfirmed attestation with the new key after rotation.

---

## Part 5 — Operational Concerns

### Arbitrum One (42161)

The only EVM chain the API and worker serve (#2835); Hoodi (`560048`) is gone. Contracts are
`pipeline-contracts@0bbec7b` (`packages/shared/vendor/pipeline-contracts/deployments/arbitrum-v1.json`);
every key takes the proxy (or single) address. The version check against the deployed implementations
is recorded in [the #2835 exec plan](../exec-plans/active/issue-2835-arbitrum-one-backend.md).

| Key (`CHAIN_42161_…`) | Value |
|---|---|
| `TYPE` | `evm` |
| `EVM_RPC_URL` | read-only **archive** RPC (see below) |
| `EVM_START_BLOCK` | `533494738` (lowest proxy creation block: WhitelistRegistry proxy) |
| `DM_ADDRESS`, `EVM_INDEXER_DEPOSIT_MANAGER_ADDRESS` | `0x7598E27C3cF989d670134F418EDf950C27244721` |
| `WQ_ADDRESS`, `EVM_INDEXER_WITHDRAWAL_QUEUE_ADDRESS` | `0x7C05B00Ab08F84c3A4b72502D2132Bb98b20E89e` |
| `EVM_INDEXER_STAKED_PLUSD_ADDRESS`, `EVM_PRICE_POLLER_STAKED_PLUSD_ADDRESS` | `0xAe7a2aABD2F59eA4cc76e8295eBBBA9fF24B208c` |
| `EVM_INDEXER_LOAN_REGISTRY_ADDRESS`, `EVM_API_LOAN_REGISTRY_ADDRESS` | `0x6FEAEc68cf6deCBfb55Bea076B37FB46fDd8A8bB` |
| `EVM_INDEXER_LOAN_REGISTRY_READER_ADDRESS` | `0xb755a36418f501ab74371EA819D21C4A05e7E8bD` (`PipelineLoanRegistryReader`; required, #2940) |
| `EVM_INDEXER_MINTER_ADDRESS`, `EVM_API_MINTER_ADDRESS` | `0x29453d621F65C38fB3b6909Db4686B99E1C93DE4` |
| `EVM_INDEXER_DEAL_TOKEN_FACTORY_ADDRESS` | `0x8F27570122481D9382bf5448f3B2637B4B4F46B0` |
| `EVM_INDEXER_PLUSD_ADDRESS`, `EVM_API_PLUSD_ADDRESS` | `0x3590589264022279c00532C837ce9ACf0c923dd5` |
| `EVM_INDEXER_SECURITY_REGISTRY_ADDRESS`, `EVM_API_SECURITY_REGISTRY_ADDRESS` | `0x72d3928E9Dc1B84fF28795F8B6334F3187973ab0` |
| `EVM_INDEXER_SECURITY_RECORD_NFT_ADDRESS`, `EVM_API_SECURITY_RECORD_NFT_ADDRESS` | `0x8de13B79B0E4C4581F54b2cFC73b6aA652A9FbEA` |
| `EVM_INDEXER_SECURITY_REGISTRY_READER_ADDRESS` | `0xD754949E721d7E18004F8ef07e10787a652d55b9` |
| `EVM_INDEXER_ACCESS_MANAGER_ADDRESS` | `0x12C1215A74fCF3BF3E20D6A115c91f918d6773A6` |
| `RELAYER_REGISTRY_ADDRESS` | `0x082Ca35daABD38C33149F017d54B946beA086817` (WhitelistRegistry) |

Not configured by any key: `PipelinePocket` `0x94879aa6A2AC3125b5D62118c954A306C31c0261`,
`PipelineMinterReader` `0x139a42Bb2E11b3051E82f68C0a81bD65fCac6D1B` (the trustee reads the Minter reader directly).

**LoanRegistry views live on the Reader (#2940).** On Arbitrum One `mutableLoanData`, `maxFeeBps` and the other
registry views (`nextLoanId`, `economicsEpoch`, `outstandingTotal`, `unabsorbedTotal`, `capitalWallet`,
`stakedPlUsd`, `pocket`, `maxResidual`) moved to `PipelineLoanRegistryReader`; on the registry they revert with
empty data. `CHAIN_<id>_EVM_INDEXER_LOAN_REGISTRY_READER_ADDRESS` is required for every EVM chain: a missing or
invalid value fails config parsing at boot naming the key. The worker reads `mutableLoanData` (pinned to the event
block) and `maxFeeBps` from the Reader; `immutableLoanData` and the logs stay on the registry. The Trustee uses the
matching `VITE_EVM_LOAN_REGISTRY_READER_ADDRESS`. No cursor rewind: once the key is set, a stalled indexer retries
the failed block against the Reader and moves on.

**Archive RPC required.** The EVM indexer reads `mutableLoanData` at each loan event's block
(`LoanMapper`, `BlockHint::from_event`) and fails the whole `index_once` cycle when that read fails;
the price-poller backfills `convertToAssets` at past blocks. Both need historical state. The public
`arb1.arbitrum.io` keeps less than ~10 000 blocks (~40 min) of state and answers `missing trie node`
beyond (checked 2026-12-17), so after a worker outage or any cursor rewind past that window the indexer
would retry the same range forever. Use an archive-capable provider for `CHAIN_42161_EVM_RPC_URL`
(and `EVM_PRICE_POLLER_RPC_URL` if set); `arb1.arbitrum.io` is fine only for read-only checks at the tip.

**Indexer tuning.** Arbitrum One makes about 4 blocks/s (Hoodi made one per 12 s). The EVM poller
sleeps `POLLING_INTERVAL_MS` after every `POLLING_BLOCK_RANGE` chunk and once more per cycle, so it
keeps up while `BLOCK_RANGE / (2 × INTERVAL_MS / 1000) > 4`. `arb1.arbitrum.io` accepts up to
100 000 blocks per multi-address `eth_getLogs` (10 000 000 for one address); a provider with a lower
cap takes its cap as the range. Documented values, set per chain (the job-wide defaults stay
1000 / 500 / 12 for other chains):

| Key | Value | Why |
|---|---|---|
| `CHAIN_42161_EVM_INDEXER_POLLING_BLOCK_RANGE` | `10000` | ~40 min of chain per `eth_getLogs`; backfill from the start block in seconds, well under the 100 000 cap |
| `CHAIN_42161_EVM_INDEXER_POLLING_INTERVAL_MS` | `1000` | ~1 request/s at the tip, ~5000 blocks/s of catch-up |
| `CHAIN_42161_EVM_INDEXER_LOG_CONFIRMATIONS_DELAY` | `20` | ~5 s behind the sequencer head |

### Observability

Structured JSON logging with correlation IDs spanning: on-chain event → indexer → handler → outbox → tx confirmation. Every flow produces metrics:

| Metric | Type | Granularity |
|---|---|---|
| `withdrawal_time_to_fund` | Histogram | Per withdrawal |
| `yield_attestation_cosign_latency` | Histogram | Per attestation (Bridge-signed → custodian-cosigned) |
| `yield_distribution_latency` | Histogram | Per distribution (event → confirmed on-chain) |
| `indexer_lag_blocks` | Gauge | Continuous |
| `reserve_health_headroom` | Gauge | Continuous (from PLUSD `reserveHealth()` view) |
| `deposit_counter_drift` | Gauge | Continuous (Deposited sum − cumulativeLPDeposits) |
| `tx_outbox_pending` | Gauge | Continuous |
| `tx_submission_errors` | Counter | Per tx type |
| `gas_spend_wei` | Counter | Per tx type |
| `custodian_cosign_errors` | Counter | Per error class |

Alerting tiers:

| Tier | Condition | Channel |
|---|---|---|
| Page | Indexer lag > 5 min, outbox stuck > 30 min, signer unreachable, custodian co-signer unreachable, shutdown detected, `deposit_counter_drift` ≠ 0, `reserve_health_headroom` below tight threshold | PagerDuty |
| Ticket | Failed tx after 3 retries, gas above cap for > 1h, Chainalysis API down, custodian co-sign errors > threshold | Slack + ticket |
| Info | Payout > $1M, attestation expired unsubmitted, screening refresh batch complete | Slack |

### SLOs

| Metric | Target | Measurement |
|---|---|---|
| Deposit confirmation → API-visible | p50 < 2 min, p99 < 5 min | From finalized block to `/v1/lp/{addr}/deposits` reflecting it |
| Withdrawal → funded | p50 < 5 min, p99 < 30 min (excluding USYC redeem) | From event to on-chain confirmation |
| Yield attestation co-sign round trip | p50 < 30s, p99 < 5 min | Bridge-signed → custodian-cosigned |
| Indexer lag | < 2 finalized blocks | Continuous |
| API availability | 99.9% | 30-day rolling |
| Yield distribution | Confirmed within 24h of Trustee approval | Per distribution |

### Secrets Management

| Secret | Storage | Rotation |
|---|---|---|
| `bridgeYieldAttestor` private key | HSM (AWS CloudHSM or custodian's key vault) | Via on-chain `proposeYieldAttestors` + 48h timelock |
| Bridge EOA private key (FUNDER / WHITELIST_ADMIN / YIELD_MINTER submitter) | HSM | Via role re-grant on AccessManager |
| Custodian co-signer API credentials | Vault (HashiCorp / AWS Secrets Manager) | Per custodian policy |
| Sumsub webhook HMAC key | Vault | On provider rotation |
| Chainalysis API key | Vault | Quarterly |
| Postgres credentials | Vault, rotated automatically | 90-day |
| Internal service mTLS certs | Cert manager (auto-provisioned) | 30-day auto-renew |

### Authentication

| Surface | Auth model |
|---|---|
| LP-facing (`/v1/lp/*`, `/v1/queue/*`, `/v1/vault/*`, `/v1/protocol/*`) | EIP-4361 (Sign-In-With-Ethereum) session token, proving LP controls the address. Rate-limited. |
| Trustee-facing (`/v1/trustee/*`) | mTLS + API key. Trustee tooling is a known internal client. |
| Admin (`/v1/admin/*`) | SSO + WebAuthn (hardware key). IP allowlist. |
| Internal services (Indexer ↔ Orchestrator ↔ Signer ↔ Submitter) | mTLS with auto-provisioned certs. No internet egress. |

### Disaster Recovery

**RPO/RTO targets.** RPO = 0 (Postgres streaming replication). RTO = 15 min (failover to hot standby).

**Full reconstruction from chain.** The database is fully reconstructible from on-chain events. Procedure: replay all indexed events from contract deployment block through the handlers. This is the "break glass" for catastrophic DB corruption. Estimated time: hours (depends on block range). Deposits, yield mints, withdrawals are all derivable from events. Per-LP deposit address history for custodian-side destination matching is also derivable.

**Indexer checkpoint.** Last finalized block number persisted in DB. On restart, resume from checkpoint. No risk of gap or double-processing (finalized events are stable, handlers are idempotent).

### Test Strategy

| Layer | Scope | Tool |
|---|---|---|
| Unit | Business logic (inflow classification, attestation construction, NAV baseline tracking, reconciliation math) | Standard test framework, mocked chain reads |
| Integration | Full flow: event → handler → outbox → mock tx submission | Anvil fork with deployed contracts |
| End-to-end | Deposit, withdraw, yield cycle against testnet deployment | Sepolia/Holesky with real contracts |
| Chaos | Kill indexer mid-flow, kill signer mid-sign, RPC flap, DB failover | Custom harness |
| Load | 10× expected peak: concurrent deposits, withdrawals, yield distributions | k6 or similar |

### Schema Migrations

Postgres migrations managed by a versioned migration tool (e.g. golang-migrate, Flyway, or framework-native). Breaking schema changes require a blue-green deploy plan. The tx_outbox and indexed_event tables are append-heavy — partition by month if volume warrants it.

---

## Decisions Required Before Implementation

These are not open items — they are **blocking decisions** that affect the implementation architecture.

| # | Decision | Options | Status | Owner |
|---|---|---|---|---|
| 1 | Deposit flow | Atomic DepositManager, no off-chain signer | Resolved (v2.3 spec) | — |
| 2 | Yield approval | Two-party EIP-712 verified on-chain (Bridge + custodian EIP-1271) | Resolved (v2.3 spec) | — |
| 3 | Waterfall computation / loan_terms store | Baseline calculator shipped (`GET /v1/loan-book/{loan_id}/waterfall`); fee rates stored per loan in `loan_fee_schedule`. Trustee may override components before broadcast. | Resolved | Product + Trustee |
| 4 | USDC/USYC movements | Managed by Trustee at custodian; Bridge only requests at funding time | Resolved | — |
| 5 | Yield split parameter | On-chain governance parameter | Resolved (v2.3 spec M6) | — |
| 6 | Custodian provider | Business decision | No architectural impact | Product |
| 7 | USYC NAV source | Hashnote HTTP API | Resolved — `usyc.hashnote.com/api/price` | Dev |
| 8 | Service decomposition | Split from day 1 | Resolved | Dev + Security |
| 9 | Stale-screening resolution | Bridge auto-refreshes via Chainalysis; fallback alert ops | Resolved | Dev |
| 10 | Yield-attestor key rotation | `proposeYieldAttestors` emergency-only, custodian manages lifecycle | Resolved | — |
| 11 | `repaymentRef` for vault vs treasury | Resolved — distinct refs per destination: `keccak256(chainId, txHash, "vault")` and `keccak256(chainId, txHash, "treasury")` | Resolved | — |
| 12 | Custodian co-sign timeout behaviour | Bridge enforces client-side timeout (default 30min) → mark attestation expired, alert ops, require fresh request with new `salt`. Fireblocks also supports server-side TTL via policy engine (belt-and-suspenders); BitGo needs client-side enforcement. Same Bridge policy regardless of custodian. | Resolved | — |
| 13 | Initial cap parameters | `maxPerWindow`, `maxPerLPPerWindow`, `maxTotalSupply` launch values | **Open** — business decision informed by expected launch TVL and LP profile | Product + Risk |
