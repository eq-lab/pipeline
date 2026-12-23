# Wallet flows

Architecture and behavior specs for the chain-agnostic deposit / withdraw / stake flows in
`packages/frontend/src/wallet/**`. This is the home for flow-shape knowledge that previously lived
as file-header docblocks inside the hooks — see [`docs/FRONTEND.md` → Code structure rules, rule 6](../FRONTEND.md#code-structure-rules).

The source hooks carry only code-level comments plus a one-line pointer back to the relevant
section here.

> **Migration status** ([issue #991](https://github.com/eq-lab/pipeline/issues/991), sub-issue #995):
> the deposit/withdraw and stake/unstake adapters below are migrated. The lower-level EVM and
> Stellar integration hooks are scaffolds pending the rest of #995. Do not delete a source comment
> until its content lives in a section here.

## Deposit / withdraw adapter (`useDepositFlow`)

**Source:** `packages/frontend/src/wallet/useDepositFlow.ts`
**Consumer:** the deposit/withdraw route, `packages/frontend/src/routes/deposit.tsx`.

A chain-agnostic adapter that exposes a single `FlowState` shape so the route never calls
EVM- or Stellar-specific hooks directly.

### Architecture

All hooks — both EVM and Stellar, both deposit and withdraw directions — are called
**unconditionally** inside `useDepositFlow` (this is required by the Rules of Hooks; the original
`deposit.tsx` likewise called both directions unconditionally and branched by direction). Inactive
chain/direction hooks disable themselves via their own `enabled` / `requestId === undefined` guards.
At the end the hook selects the active-chain, active-direction values and returns them as
`FlowState`.

### The `FlowState` contract

- The component reads **only** from `FlowState`; all chain-specific detail is hidden inside the hook.
- Per-step toast-state helpers (`step1Tx`, `step2Tx`, `step3Tx`, each `{ isPending, isSuccess,
  error }`) are included so the component can emit toasts without knowing which chain is active.
  On Stellar, `step2Tx.notice` is set while a request is rebuilt and re-signed because the request
  queue moved (#2330); the page shows it on the pending toast before the second wallet prompt.
- `amountBig` is passed **in** from the component (parsed from the text input); the hook does not own
  the input.
- `formattedBalance` is the source token's balance (deposit: USDC, withdraw: PLUSD) and
  `formattedOutputBalance` the target token's (deposit: PLUSD, withdraw: USDC); the conversion
  card shows both (#2360). `refetchBalance` re-reads both tokens of the pair, since a request or
  claim changes both.

### Design choices & invariants

- **Stellar balance scale.** Stellar balances arrive from Horizon as human-decimal strings (e.g.
  `"1.5"`) and are converted to `bigint` at 7 dp (`sacDisplayToRaw`) for amount comparisons.
- **Trustline array invariant.** `FlowState.trustlines` is always `[PLUSD (index 0), USDC (index 1)]`
  on Stellar — both rendered as steps inside the `StepsCard` regardless of direction — and always
  `[]` on EVM (no trustline UI). The **display** order is independent of the array index order:
  the `StepsCard` renders "Enable USDC" first, then "Enable PLUSD" (#1131).
- **USDC balance source.** On Stellar the deposit input balance comes from `useStellarToken` — the
  *same* source as the TopBar wallet pill — so the deposit page's balance check can never disagree
  with the header. (The SAC hook reads a separate mock key / issuer and would diverge, surfacing a
  false "Add funds" banner when the user actually holds USDC.)
- **Post-changeTrust trustline poll (#1127, supersedes the single #662 refetch).** After a
  successful `changeTrust` submit, the real path runs a bounded poll —
  `pollTrustlineUntilPresent` (`packages/frontend/src/wallet/stellar/pollTrustline.ts`), 8
  attempts × 1.5 s — re-querying the trustline until `hasTrustline` flips, because Horizon's
  `/accounts` endpoint can lag its own transaction-submission response and a single immediate
  refetch often still returns the stale "no trustline". Applies to all three changeTrust hooks
  (PLUSD, USDC, sPLUSD). The step's `isSuccess` flips immediately on tx success; only the
  needs-trustline banner waits for the poll. If Horizon lags past the ~12 s budget, the UI falls
  back to the 30 s background `refetchInterval`. Mock fast-paths keep a single refetch call.

### Business rules

- **Minimum deposit comes from the contract on both chains (#1658).** Stellar reads Soroban
  `min_deposit()` (i128) through `useStellarDepositManagerMinDeposit`, EVM reads `minDeposit()`
  through `useDepositManagerMinDeposit`; both are read once per page lifetime. The frontend owns no
  minimum value. (History: #598 lowered the old hard-coded value to $1; #641 restored $1,000; #1658
  removed it.) Gating is undefined-safe on both chains: until the read resolves `isReady`,
  `meetsMin` and `hasBalance` are not true, Confirm is disabled, the Min chip is a no-op and
  `minChipLabel` is `"Min"`. A stale cached minimum surfaces as a contract revert through the
  normal tx error path.
- **Both trustlines before Confirm.** On Stellar, both the PLUSD and USDC trustlines must be present
  before the Confirm step can proceed (per issue #604, Q3).
- **Amount never exceeds the balance (#1628).** Every direction of both flows — deposit included —
  gates its step CTAs on `amountBig <= balance` and exposes `exceedsBalance` so the page renders an
  `InlineError` "Insufficient balance" under the input while the typed amount is over the live
  balance (never while the amount is locked to an in-flight request). On the deposit tab a second
  `InlineError` "Minimum deposit is $X" shows while `0 < amount < minDeposit`; it is suppressed
  whenever `exceedsBalance` is true ("Insufficient balance" takes precedence). Quick-amount chips write
  `formatUsdcInput` (viem `formatUnits`, exact, no grouping, no 2-dp rounding) so **Max equals
  the balance to the last base unit** on 6-, 7- and 18-dp tokens, and 25/50/75% are computed in
  base units with BigInt floor division, so they can never round above the balance. The Min and
  `$5,000` / `$10,000` deposit chips are not clamped: a chip above the balance simply trips the
  insufficient-balance gate.

### EVM token decimals

EVM PLUSD and sPLUSD are **6-decimal** tokens (`PipelineUSD.sol`; the ERC-4626 vault has no
decimals offset) — never 18, never hard-coded (#1627). Every EVM scale comes from the token's
`decimals()` read: `useEvmToken(...).decimals` where the token is already mounted (home route,
stake flow), or `useEvmStakeDecimals()` (`@/wallet`, `{ plusd, splusd }`, each `undefined` while
loading) for consumers that only need the scale — `HomeStatsStrip`, `RecentActivityCard` and the
Transactions page pass it into `renderRequestRow` (assets at `plusd`, shares at `splusd`).
While a scale is still `undefined` the display helpers render their empty value (`isDisplayZero`
→ `true`, `formatBigintCurrency` → `$0.00`, `formatTokenAmount` → `—`, `buildSeries` → `null`)
instead of mis-scaling. Request amounts from `/v1/requests` are at the same token decimals.
Mocks (`/test` scenarios and route tests) seed `6`.

### XLM funding rule

`FlowState.needsXlmFunding` / `StakeFlowState.needsXlmFunding` (#1196, #1130): `true` when the
connected Stellar account cannot pay Stellar network fees, in which case every step CTA (trustline
enable, confirm, claim, stake, unstake) would fail — the page replaces the StepsCard with the
no-XLM banner (see
[`dashboard-components.md` § banner precedence](./dashboard-components.md#deposit-and-withdraw-route)).
Always `false` on EVM.

- **Source.** `useStellarXlmBalance` reads the `native` balance line from Horizon `loadAccount`.
  Unlike the token hooks, a Horizon 404 is **not** folded into "zero / no trustline" — it is
  surfaced as `accountExists: false`, the unfunded-account discriminator #1130 asked for (an
  account absent from the ledger cannot hold trustlines at all; `changeTrust` fails at
  `loadAccount`).
- **Trigger.** Zero-or-unfunded, resolved-only: `accountExists === false`, or the resolved
  `xlmBalance` parses to `0`. A still-loading (undefined) balance never triggers, so the banner
  cannot flash during initial load; the XLM query's first load also joins `isDataPending`.
- **Deliberately not fee-compared.** The rule does not compare against the fee estimate: a
  nonzero-but-below-fee XLM balance is a negligible edge (fees are ~0.00001–0.005 XLM) and the fee
  simulation itself cannot run against an unfunded source account. Reserve-aware math (trustline
  base reserve) is out of scope — see the tech-debt tracker if ever needed.
- **Mock key.** `pipeline.mock.wallet.stellar.balance.xlm` (human-decimal string; reports
  `accountExists: true`).

### Request state model

- **Active request.** The active request is the most recent `Deposit`/`Withdraw` in
  `PendingVerification` or `PendingClaim`; it locks the amount input and drives step gating.
- **Completed-deposit reset (fires once).** When the latest deposit settles to `Completed` (and no
  newer `Pending*` exists), the hook raises `isDepositCompleted` so the page resets the form to its
  initial state — there is no terminal "done" layout. The signal is gated by
  `depositCompletedRequestId` / `dismissedDepositRequestId` so the reset fires exactly once per
  completed deposit. The completed request is tracked separately from the active set (a claimed
  request drops out of the active filter); waiting for it to clear avoids re-enabling Claim during
  the API's `PendingClaim` lag.
- **Stellar recovery (API may be empty).** Until the backend request-list sub-issue lands, the
  Stellar API list can be empty, so steps are driven from **on-chain reads + a `localStorage`
  in-flight record**. The in-flight record is written when `request_deposit` succeeds and is only
  cleared by a successful claim through this browser. If the request was claimed any other way
  (different device, the API `Completed` reset, …) the record would linger and pin the form as
  "confirmed" forever. To prevent that, when the on-chain request reads back as already claimed the
  record is treated as inactive (`*InflightActive`) and physically cleared. A claimed request is
  terminal, so this reconciliation never races a genuinely in-flight one.
- **EVM request id from the receipt (#1658).** `useRequestDeposit` / `useRequestWithdrawal` decode
  `requestId` (and `queued` for withdrawals) from the mined receipt's `DepositRequested` /
  `WithdrawalRequested` event, keeping only logs emitted by the configured contract for the
  connected wallet.
- **Request list refresh (#1658, #1810).** Every confirmed write refreshes the served activity
  through one callback. See [Activity refresh after a confirmed action](#activity-refresh-after-a-confirmed-action).
  While a known request id (mutation result or in-flight record) is not yet listed by
  `/v1/requests`, `/deposit` also polls every 5 s instead of 60 s.
- **EVM in-flight record (reload guard, #1658).** After the receipt is decoded, the amount, tx hash
  and request id are persisted under `pipeline.evm.<deposit|withdraw>.inflight.<chainId>.<address>`
  (a recovery record, never a stand-in for API data). Until `/v1/requests` lists that id, the flow
  treats it as an active request: `requestIsConfirmed`, `isPendingVerification`, `isAmountLocked`
  and `step2.loading` are true, `lockedAmountRaw` is the recorded amount, and approve and confirm
  are disabled, so a reload cannot start a second request. Once the API lists the id (any
  status) the record is cleared and the API drives state; a successful claim also clears it.
- **PLUSD authorization window.** When the PLUSD trustline exists but the issuer has not yet
  authorized it, Claim is blocked (it would fail with "balance is deauthorized", contract error
  #11) and the step label reads "Claim your PLUSD — awaiting authorization".
- **Voucher polling stop rule (#313).** All four voucher hooks (EVM + Stellar, deposit +
  withdrawal) poll every 3 s while pending and share one classification
  (`api/voucherRetry.ts`):
  - **425 Too Early** is the "pending" state (the API's `reason` is `kyt_pending` or
    `not_allowed_on_chain`). It retries **without a cap**, with a growing backoff
    (`3 s + 1 s × failures`, max 15 s), and `refetchInterval` keeps polling.
  - 404 "not found" / 403 "forbidden" / "not yet" messages stay retriable as a legacy fallback,
    with the retry cap of 20. 403 is no longer the "not yet allowed" signal (that is 425); it
    now means the permanent refusal (`flagged`).
  - Any other error stops both `retry` and `refetchInterval`, settling the hook at
    `status: "failed"` instead of hitting the API every 3 s forever.
  - **Reason notes.** The 425/403 payload `reason` maps to a step note (`voucherReasonNote`):
    `aml_pending` / `kyt_pending` "checking address and transaction…", `not_allowed_on_chain`
    "awaiting on-chain authorization…", `kyc_pending` "complete KYC to continue", `flagged`
    "refused by compliance screening".
- **Claim voucher `deadline`.** The live on-chain `claim_request(request_id, verifier_signature,
  deadline)` shape (see #800) requires a `deadline`; a voucher missing or with a malformed deadline
  is not treated as claimable.

### Step model

Steps are labelled per (chain, direction):

| Step | EVM deposit | EVM withdraw | Stellar deposit | Stellar withdraw |
|------|-------------|--------------|-----------------|------------------|
| 1 | Approve USDC | Approve PLUSD | Enable PLUSD (trustline) | Enable USDC (trustline) |
| 2 | Confirm USDC transfer | Confirm PLUSD burn | Confirm USDC transfer | Confirm PLUSD burn |
| 3 | Claim PLUSD | Claim USDC | Claim PLUSD | Claim USDC |

### Terminal-success toasts and navigation (#1142)

Terminal success toasts carry the **action + amount** — "Staked 100.00 PLUSD" /
"Unstaked 25.50 sPLUSD" (stake step 2), "Deposited 1,000.00 USDC" / "Withdrawal of … PLUSD
submitted" (deposit/withdraw step 2), "+X PLUSD" / "Claimed X USDC" (claim step 3). The amount is
captured into a ref when the step's pending toast is shown (the routes clear `amountInput` on
success); the claim amount comes from `lockedAmountRaw`. Value-less fallback titles remain for
recovered in-flight requests whose ref is empty. After a **flow-terminal** success —
stake/unstake step 2, deposit/withdraw **claim** — the route navigates home (`/`); intermediate
steps (approve, trustline, request) never navigate. `ToastProvider` mounts above the router, so
the success toast survives the route change.

### Activity refresh after a confirmed action

Added by #1810. The indexer lags the chain, so the refetch that runs right after a write often
still returns the old list, and a toast "View" action leaves `/deposit` (whose 5 s poll stops on
unmount) for `/transactions` or Home. One hook, `useActionConfirmedRefresh()`
(`packages/frontend/src/api/activityRefresh.ts`), is the only confirmation point.

**Which writes.** `useDepositFlow` and `useStakeFlow` call it on the `isSuccess` rising edge (a
`prev` flag, so a mutation that stays successful never re-registers) of: request deposit, request
withdrawal, claim deposit, claim withdrawal, stake and unstake, on EVM and Stellar. A claim passes
the request id captured in a ref when `step3.onAction` sent it, because the claim mutation result
carries no id.

**Activity expectation.** Each call registers one entry in a module-level store, scoped to the
active wallet and chain id (resolved from the active view exactly as `useRequests` does) with a
deadline of 60 s. It is only a stop condition checked against the served list. No row is ever
synthesised or shown optimistically.

| Write | Shape | Met when the served list has |
|-------|-------|------------------------------|
| Request deposit / withdrawal | `{ type, requestId }` | a row of that `type` and `request_id`, any status |
| Claim | `{ type, requestId, status: "Completed" }` | that row with status `Completed` |
| Stake / unstake, or a Stellar request whose result has no `requestId` | `{ type, baselineCount }` | more rows of that `type` than `baselineCount`, read from the cached `["requests", …]` data at registration time; with no cache, any row of that `type` |

`/v1/requests` returns the wallet's full list (no pagination), which keeps the count match valid.
If pagination is added, the count match must change. Wallets are compared case-insensitively and
ids as strings.

**Polling.** `useRequests` subscribes to the store. While any open expectation for its own wallet
and chain id is unmet and unexpired, its `refetchInterval` is `3 s`, or the caller's interval if
that is shorter. Otherwise it is the caller's interval or off. This holds for every consumer
(`/transactions`, `RecentActivityCard`, `/deposit`), so the polling follows the user across the
navigation. It stops when: (a) the served list meets the expectation, (b) 60 s have passed (about
20 extra requests per action at most), (c) the consumer unmounts, or (d) the wallet or chain
differs from the expectation's. After that the existing refetch on mount and on focus applies.

**Invalidations.** On registration: `["requests"]`, `["pnl"]`, `["positionsHistory"]`, the
Stellar balance reads `["stellarSacToken"]`, `["stellarUsdcBalance"]`,
`["stellarStakedPlusdBalance"]`, and wagmi `readContract` queries whose `functionName` is
`balanceOf`. When an expectation is met, `["pnl"]` and `["positionsHistory"]` are invalidated once
more because the same indexer pass feeds them.

The toasts and the `navigate("/")` calls are unchanged. The `/deposit` known-id 5 s poll stays
(TD-172 tracks folding it into expectations).

### Step error state

Added by #1024, after a failed `requestWithdrawal` left the stepper looking fully successful (the
burn had succeeded on-chain, so the backend indexed the request as `PendingClaim` and step 2 showed
its success check) while the only failure signal was a console error and a transient toast.

- `StepState` is `"idle" | "success" | "error"`. The request step (2) and claim step (3) derive
  `"error"` from their underlying mutation: `mutation.error` set and the mutation not pending. The
  success conditions **win over error** — if the backend/on-chain state says the step genuinely
  completed (e.g. the request is `PendingClaim`), the flow is recoverable and the step stays green.
- EVM step 1 (approve) derives `"error"` from `useEvmToken().approveError` (the approval hook's
  error only, never the balance / metadata read errors), not pending, and only when no success
  condition holds. `step1Tx.error` / `step1Tx.userError` carry it so the deposit route can raise the
  same danger toast with a Details action as the stake route (#1658).
- `StepInfo.errorMessage` carries the mutation's error message only while `state === "error"`.
  As of #1034 that message is **mapped, never raw**: `toUserError` supplies the short human line
  and the raw payload moves to `StepInfo.errorDetails`, shown only inside the details dialog —
  see [`error-handling.md`](./error-handling.md).
- Rendering (`@pipeline/ui` `StepRow`): the error state red-tints the numbered badge and shows the
  message as a red line under the label, but **keeps the action button** so the user can retry —
  unlike the success state, which replaces the button with the green check pill — positive-secondary fill, positive check (#1217, Figma 1498:100812; supersedes #1189's ink recolor). Error and loading
  rows always render at full opacity.

## Stake / unstake adapter (`useStakeFlow`)

**Source:** `packages/frontend/src/wallet/useStakeFlow.ts`
**Consumer:** the stake/unstake route, `packages/frontend/src/routes/stake.tsx`.

Mirrors `useDepositFlow`: a chain-agnostic adapter exposing a single `StakeFlowState` so the route
never calls chain-specific hooks directly.

As of #1034 the stake steps carry the same error state as the deposit stepper:
`StakeStepState` is `"idle" | "success" | "error"`, derived per
[Step error state](#step-error-state) (mutation error set and not pending; success wins), with the
mapped message in `errorMessage` and the raw payload in `errorDetails` — previously stake/unstake
failures were toast-only with no stepper signal. EVM step 1 (Approve) reads
`useEvmToken().approveError`, never the aggregated `error`, so a `balanceOf` / `decimals` read
failure leaves it `idle` (#1672).

### Architecture

All hooks (both EVM and Stellar, both stake and unstake tabs) are called **unconditionally**;
inactive-tab hooks disable themselves via `undefined` arguments. The hook selects the active-chain,
active-tab values and returns `StakeFlowState`. The component reads **only** from `StakeFlowState`;
`amountBig` is passed in from the component; `step1Tx` / `step2Tx` carry per-step toast state.

### Design choices

- **Convert scale is the output token's live decimals.** `convertDecimals` — the output scale of the
  convert/preview hooks — is the output token's `decimals()` on EVM (sPLUSD on Stake, PLUSD on
  Unstake; both 6, `undefined` while loading so the preview shows `0` and the rate `—`) and **7** on
  Stellar (`SAC_DECIMALS`). The "1 PLUSD" / "1 sPLUSD" rate inputs are `parseUnits("1", <input
  token decimals>)`. Exchange-rate rows are truncated (not rounded) to 4 dp. (#1627 — the former
  hard-coded 18 showed every EVM preview as 0.00.)
- **Confirmed writes refresh the served activity (#1810).** `useStakeFlow` calls
  `useActionConfirmedRefresh` on each stake/unstake `isSuccess` edge, see
  [Activity refresh after a confirmed action](#activity-refresh-after-a-confirmed-action).
- **`stellarUsdcToken` is mounted but unused** in the stake flow — called only to satisfy the Rules
  of Hooks (`void stellarUsdcToken`).

### Steps shape by (chain, tab)

| Chain / tab | Steps (StepsCard rows) |
|-------------|------------------------|
| EVM stake | `[Approve PLUSD, Stake]` |
| EVM unstake | `[Unstake]` |
| Stellar stake | `[Enable sPLUSD (trustline), Stake]` — the Enable row is omitted entirely when `trustlineStatus === "not_required"` (#1198), leaving `[Stake]` numbered 1 |
| Stellar unstake | `[Enable PLUSD (trustline), Unstake]` |

### Trustline model

- **Stake** needs an **sPLUSD** trustline; **unstake** needs a **PLUSD** trustline (same as the
  deposit flow).
- The sPLUSD step uses the fail-safe `trustlineStatus` discriminator: "success" shows **only** when
  the trustline is confirmed `satisfied`. `not_required` (Soroban-native shares — no classic
  trustline exists to enable) still unblocks staking but **removes the Enable sPLUSD step from the
  card entirely** (#1198): a pre-completed check for an action the user can never perform is
  misleading. While the share asset is loading or errored, the step stays "idle" and staking is
  blocked — never a false-ready state.

## Single connected wallet

Issue #1512 (epic #1494), LP app only — `@pipeline/wallet-connect` (Trustee app) is unchanged.

- **One wallet at a time.** While an EVM or Stellar wallet is connected, no connect entry point for
  the other chain is offered: every connect CTA keys on the active `kind`'s wallet, and
  `ConnectModalProvider.open()` is a no-op while `useWalletPresence().isAnyConnected`; a call made while `isConnectionPending` waits for the state to settle and opens only if nothing connected (#1809). The LP `useConnectModal()` also exposes `onCancel(listener)` (#1901), fired when the modal or the terms gate is dismissed without a wallet row picked (never for a selection), mirroring `@pipeline/wallet-connect`. Nothing is
  auto-disconnected on connect; the LP disconnects, then connects again (the connect modal keeps its
  Ethereum / Stellar tabs for that choice).
- **`kind` is derived**, never stored: see [`hooks.md`](./hooks.md) (`useWalletView`). The
  `pipeline.wallet.view.kind` key and `setKind` no longer exist.
- **One precedence owner (#1848).** `walletPrecedence(evm, stellar)`
  (`packages/frontend/src/wallet/walletPrecedence.ts`) decides which wallet wins: EVM if connected,
  else Stellar, else `null`. `WalletViewProvider` maps `null` to the default `evm`, and the settlement
  link (`connectedWallet`) pairs the winner with that wallet's address. It is a pure function so
  `useSettlementAddressLink` can use it inside `AuthFlowProvider`, which is mounted above
  `WalletViewProvider`.
- **Legacy both-connected state.** If both kits come back connected (a session restored from before
  this change, or both `pipeline.mock.wallet.*` and `pipeline.mock.wallet.stellar.*` set), the app
  disconnects **both** once `useWalletPresence().isSettled` is true and leaves the LP disconnected to
  connect exactly one — no "stored kind wins" or "Stellar wins" rule. The cleanup also deletes the
  legacy `pipeline.wallet.view.kind` key. Real sessions are disconnected through each kit; for the
  mock layer, when both mock wallets are connected each reports disconnected and a one-time
  `console.warn` explains the conflict (see `packages/frontend/src/wallet/README.md`).

## Active chain for protocol reads

`useActiveChain()` (`wallet/useActiveChain.ts`, #1498) returns `{ kind, chainId }` for protocol-level
reads (stats, TVL, APY, the Protocol Dashboard, the home exchange rate). One rule, derived from the
connection flags so it holds whatever `useWalletView().kind` defaults to:

- EVM wallet connected → `evm`, `chainId = ENV.EVM_CHAIN_ID`.
- Stellar wallet connected → `stellar`, `chainId = ENV.STELLAR_CHAIN_ID`.
- No wallet connected → `stellar` (`ENV.STELLAR_CHAIN_ID`); the default stays Stellar until the
  backend serves chain-agnostic data for non-connected visitors.
- Both connected (a transient legacy state, see above) → `useWalletView().kind` breaks the tie.

Every protocol-stats API hook (`useStats`, `useDashboardSummary`, `useLoanBook`,
`useLoanSubmissions`, `useWithdrawalQueue`, `useFinancialPosition`, the TVL / yield history hooks)
takes `chainId` from its caller and includes it in its query key; none falls back to a Stellar
constant. The Protocol Dashboard reads the rule through `useDashboardChain`.

**Chain-served check (#1605).** When the active chain is not in the API's `CHAINS` the
optional-chain endpoints answer with real-looking zeros and empties (TVL "$0", empty loans, empty
feed) while the required-chain ones 400. `useChainServed()` (`api/useChainServed.ts`) turns that
into one explicit signal: it reads the public `GET /v1/chains` (#1608, `{ chains: [{ chain_id,
kind }], default_chain_id }`) once per session (`queryKey: ["chains"]`, `staleTime: Infinity`,
`retry: false`, shared by every chain id and both wallet views) and reports
`served = chains.some(c => c.chain_id === chainId)`; the Stellar view goes through the same list.
`served` is `undefined` while the request is in flight. If `/v1/chains` itself fails (network /
5xx) the hook treats the chain as served, so a flaky request can never hide a working chain.
Consumers (home, `/dashboard`, `/transactions`, `/deposit`, `/stake`, `HomeStatsStrip`) render
`ChainNotServedNotice` ("Not available on <chain> … Switch your wallet to a supported network")
instead of their protocol widgets when `served === false`, and keep their loading states while it
is `undefined`.

## Network switcher (cross-deployment links)

**Source:** `packages/wallet-connect/src/network/links.ts` (shared helpers); per-app glue in
`packages/frontend/src/wallet/networkSwitcher.ts` and `packages/trustee/src/lib/networkSwitcher.ts`.
**Consumers:** the LP `TopBar` (its always-visible `NetworkSwitcher` pill; the former
`AccountDropdown` menu row was deleted with the component in #1575); the trustee `TrusteeSidebar`'s
account chip and `⋯` `AccountMenu` popover.

### Design (issue #1032)

Each deployment (ArgoCD `test.yaml` / `prod.yaml`) is **single-network** — the existing flat env
vars (`VITE_STELLAR_NETWORK_PASSPHRASE`, contract IDs, RPC URLs, …) are set to one network's values
per environment, and testnet/mainnet live at **different origins** entirely. There is no runtime
config swap, no network store, no query re-keying, and no wallet-kit re-coordination — "switching
networks" means navigating to a sibling deployment's URL, and the separate origin naturally
isolates everything else (a fresh page load, a wallet that must reconnect on the new origin).

1. **Current-network identity** follows the active view (`useActiveChain().kind`, #1497). The
   Stellar view derives it from the deployment's own existing Stellar network passphrase — no new
   var needed for this half. The EVM view uses `networkIdFromEvmChainId(VITE_EVM_CHAIN_ID)` through
   the [chain registry](#chain-registry): chain `1` → `{ id: "mainnet", label: "Mainnet" }`, `560048`
   → `{ id: "testnet", label: "Testnet" }`, any other id → testnet-styled with the label
   `Chain <id>`. The mainnet gate (`isMainnetNetwork(kind)` / `useIsMainnetNetwork()`) follows the
   same view and drives the `HomeStatsStrip` TVL gate, the `TopBar` / `MobileNavMenu` Dashboard
   link and the `/dashboard` route guard. `networkIdFromPassphrase` maps
   `"Test SDF Network ; September 2015"` → `{ id: "testnet", label: "Testnet" }` and
   `"Public Global Stellar Network ; September 2015"` → `{ id: "mainnet", label: "Mainnet" }`.
   Any other passphrase (futurenet, standalone, …) is treated as **testnet-styled** (no
   real-funds affordance) but keeps the raw passphrase string as the visible label, since there is
   no canonical short name for it.
2. **Sibling links** come from one new env var, same name in both apps:
   `VITE_NETWORK_LINKS="mainnet=https://app.pipeline.one,testnet=https://pipeline.stage.eqlab.net"`
   (the trustee's yaml sets this to the dashboard's own sibling URLs instead). `parseNetworkLinks`
   parses it defensively — entries are `id=url`, comma-separated, order preserved; an entry missing
   `=`, an empty id/url, or a URL that fails to parse as absolute `http(s)` is dropped rather than
   thrown (an operator typo degrades the switcher, it does not break the app). A network absent
   from the var is simply not offered. **When the var is unset, or only the current network
   remains after excluding self, the switcher renders as a static network label with no menu** —
   this is the "hidden when unconfigured" behavior the issue requires, and it is also the default
   dev/local experience (the var defaults to the empty string).
3. **UI.** Both apps render the current network as an always-visible **pill** (tinted background,
   colored dot + network label) outside any menu, so the active network never requires opening a
   menu to see:
   - LP app: `TopBar`'s `topbar-network-badge` is the `NetworkSwitcher` component
     (`packages/frontend/src/components/NetworkSwitcher.tsx`). With siblings configured it is a
     button with a chevron that opens its own small popover (`topbar-network-menu`) listing
     "Switch to …" rows; with none it renders as a non-interactive pill. Chrome matches the
     restyled wallet chip (#1210, following #1185): 48 px tall, `--radius-pipeline-card` 4 px
     corners, **no border** — white surface on testnet, the amber `warning`/10 tint alone
     carrying the mainnet real-funds signal. (The LP `AccountDropdown`, which carried a second
     network row, was deleted in #1575.)
     Mounts (#1125): on desktop the pill lives **inside** `TopBar`'s wallet slot
     (`topbar-wallet-slot`, `min-w-40 justify-end gap-2`) so the gap to the wallet pill is a
     fixed 8px regardless of the balance's width; on mobile it renders as a "Network" row in
     `MobileNavMenu` (`mobile-network-switcher`) — the component itself carries no breakpoint
     classes, each mount owns visibility and spacing.
   - Trustee: no network label in the account chip (#2901); switch rows live in the `⋯`
     `AccountMenu` popover above "Sign out". The same menu holds "Your roles" and the wallet group
     (the shortened address — full on hover, click copies — then **Refresh wallet** /
     **Disconnect**, or only **Connect wallet** with no wallet) between the switch rows and
     "Sign out", each group divided; the chip itself has no wallet entry (#2901), one popover only.
   - The testnet pill dot is green (LP) / muted (menus); the mainnet dot uses the amber
     `--color-pipeline-warning` token rather than the literal brand navy, since a navy dot would
     be invisible against these apps' navy/dark-ink surfaces.
4. **Mainnet confirm.** Clicking a mainnet sibling link opens the shared styled
   `NetworkSwitchDialog` (`@pipeline/ui`) — real funds are at stake once you cross onto mainnet.
   The dialog states that the wallet must be reconnected on the other origin; Cancel/Escape/
   backdrop close without navigating. The gate is decided by `shouldConfirmNetworkSwitch(link)`
   (`@pipeline/wallet-connect`; true only for `mainnet`) — `window.confirm` is not used. Any other
   network navigates immediately via `navigateToNetworkLink` → `window.location.assign(url)` — a
   full-page, cross-origin navigation, so no in-app state carries over by design. The LP app wraps
   the pending-link state in `useNetworkSwitch()` (`packages/frontend/src/wallet/useNetworkSwitch.ts`);
   the trustee inlines the same two-state flow in `AccountMenu`.
5. **Shared vs. per-app.** The parsing/identity/navigate/gate logic (`parseNetworkLinks`,
   `networkIdFromPassphrase`, `networkIdFromEvmChainId`, `navigateToNetworkLink`, `shouldConfirmNetworkSwitch`) and the
   confirm dialog (`NetworkSwitchDialog`, `@pipeline/ui`) live once in shared packages so both
   apps run the same implementation. The thin composition that reads each app's own `ENV` and
   combines it with those helpers (`getNetworkSwitcherState`) is duplicated per app (mirrors the
   trustee/LP util-duplication precedent in `docs/frontend/utils.md` — the trustee app does not
   depend on `@pipeline/frontend`, epic #775) — each app's version is a handful of lines and is unit
   tested in place.

### Deployment note

`docker/frontend/entrypoint.sh` and `docker/trustee/entrypoint.sh` both pass `VITE_NETWORK_LINKS`
through to the runtime `window.__ENV__` injection. Operators must add the var to each environment's
ArgoCD values (`test.yaml` / `prod.yaml`) for the switcher to appear; an absent var is a safe
default (static label only), not an error.

## EVM integration

Hook behaviours of `packages/frontend/src/wallet/evm/**` against the deployed contracts
([evm-requests-queue.md](../product-specs/evm-requests-queue.md)), the chain registry and the
wrong-network rules.

### Hooks and contract surface

| Hook (`wallet/evm/`) | Calls |
| --- | --- |
| `useDepositManagerAddresses` / `useDepositManagerMinDeposit` | `plUsd()`, `usdc()`, `minDeposit()` on `VITE_DEPOSIT_MANAGER_ADDRESS`; read once per page lifetime (`CACHE_FOREVER`) |
| `useRequestDeposit` / `useClaim` | `requestDeposit(amount)`, `claimDeposit(requestId, verifierSignature)` |
| `useRequestWithdrawal` / `useClaimWithdrawal` | `requestWithdrawal(amount)`, `claimWithdrawal(requestId, verifierSignature)` on `VITE_WITHDRAWAL_QUEUE_ADDRESS` |
| `useStakedPlusd*`, `useStake` / `useUnstake` | ERC-4626 `asset`, `convertToShares`, `convertToAssets`, `deposit`, `redeem` on `VITE_STAKED_PLUSD_ADDRESS` |
| `useApproval({ token, spender })` / `useToken` | ERC-20 `allowance`, `approve`, `decimals`, `symbol`, `balanceOf` |

- **PLUSD / USDC addresses.** Both directions take them from the DepositManager (`plUsd()` /
  `usdc()`); the withdrawal queue's own accessors are not used.
- **Zero-address short-circuit.** When a configured contract address is the zero address, reads
  return `undefined` without an RPC call and writes fail with a "not configured" error (stake
  hooks: `StakedPLUSD not configured`; disconnected wallet: `Wallet not connected`).
- **Write return values.** `useWriteContract` resolves to a tx hash only, so the real path returns
  `{ hash }`; `amount` and `shares` are not decoded from the receipt. `useRequestDeposit` and
  `useRequestWithdrawal` additionally decode `requestId` (and `queued`) from the receipt's
  `DepositRequested(uint256 indexed requestId, address indexed user, uint256 amount)` /
  `WithdrawalRequested(address indexed withdrawer, uint256 indexed requestId, uint256 amount, uint256 queued)`
  event (#1658); the voucher API remains the source for claim.
- **Approval.** Deposit needs USDC approved to the DepositManager; withdraw needs PLUSD approved to
  the WithdrawalQueue; stake needs PLUSD approved to the vault; unstake needs none
  (steps: `[Approve, Request/Stake]` as in the step tables above).
- **Voucher.** `useDepositVoucher` / `useWithdrawalVoucher` call
  `GET /v1/{deposits|withdrawals}/{requestId}/voucher?wallet=&chain_id=ENV.EVM_CHAIN_ID`; the
  `signature` is passed unchanged to `claimDeposit` / `claimWithdrawal`. `deadline` is absent.

### Write pipeline

Every write runs `simulateOrFail` (`eth_call`) → `estimateGasCapped` → `writeContract`, and stops
at the first failure, surfacing it on the hook's `error`.

1. **Simulate.** Detects reverts with decoded custom-error names (some public RPCs, e.g. Hoodi
   `publicnode`, strip revert data from `eth_estimateGas` but not `eth_call`); missing client or
   account returns `RPC not ready` / `Wallet not connected`.
2. **Gas.** `estimateContractGas` plus a +20 % buffer (`gas * 12 / 10`), clamped to
   `EVM_TX_GAS_CAP = 16_777_215` (the chain's per-tx cap is `0x1000000`; viem's 21M fallback would
   be rejected before broadcast). The clamped value is passed as `gas`.
3. **Receipt.** `isPending` runs from broadcast until the receipt is mined; `isSuccess` is true only
   for receipt status `success`.

### Trustee wallet: signs actions only (#2710)

In the Trustee app a wallet never signs anyone in: the session is an email login and the roles come
from the API ([trustee-flows.md](trustee-flows.md#email-sign-in-2710)). The wallet is connected on
demand, from **Connect wallet** in the sidebar's `⋯` account menu or when an action needs a signature, and it is not
tied to the session; sign-out disconnects it. The Trustee mounts `ConnectModalProvider` without
`signMessageOnly`, since no message is signed any more. Transaction building and signing in
`@pipeline/wallet-connect` are unchanged ([trustee-flows.md](trustee-flows.md#wallet-on-demand)).

### Trustee EVM contract client

`@pipeline/wallet-connect` carries a plain-async EVM write client (`src/evm/contracts/write.ts`, #1942), the EVM counterpart of the Stellar `relay`. It has no React and runs on the memoised wagmi `Config` from `initEvmWalletConnect()`; the LP hooks above keep their own pipeline and are not migrated. Reusers: the Trustee Risk Council (#1942), the Risk Council hub and pages and the repayment-recovery step 1 (#1943: `riskCouncil.ts`, the recovery part of `minter.ts`, `logs.ts`), the EVM draw (#1573: `loanRegistry.ts`), the lifecycle writes, repay and Disburse (#1574: `loanRegistry.ts`, `minter.ts`, `dealTokenFactory.ts`), and Register debt token (#1892: `dealTokenFactory.ts`: `relayEvmRegisterDeal`, `encodeEvmRegisterDealCalldata`, `evmRegisterDealSelector`, `evmRegisterDealErrorAbi`).

- `readEvmContract({ abi, address, functionName, args })` is `readContract` on that config.
- `sendEvmContractCall({ abi, address, functionName, args, account, chainId, value?, onStageChange })` returns `{ hash, receipt }` after the receipt. Pipeline, stopping at the first failure:
  1. A set `pipeline.mock.wallet.address` throws "[wallet mock] EVM writes are not mockable; connect a real wallet" before any RPC call, like `signMessage`.
  2. The connected account (`getConnection`) must exist ("EVM wallet not connected.") and equal `account` case-insensitively ("The connected EVM wallet changed. Reconnect {short}.").
  3. A wallet on another chain than `chainId` gets `switchChain({ chainId })`; a rejection surfaces through the caller's `toUserError`. `chainId` is also passed to every call as a backstop.
  4. `simulateContract`: a revert surfaces with the decoded custom-error name when the ABI passed in holds the `error` entries.
  5. `estimateContractGas` plus 20 % (`gas * 12 / 10`), clamped to `EVM_TX_GAS_CAP = 16_777_215`.
  6. `writeContract` with the capped `gas`, then `waitForTransactionReceipt`; a receipt that is not `success` throws "transaction reverted: {hash}".
- Stages (`RelayStage`, shared with Stellar): `awaiting-signature` before the wallet prompt, then `confirming` once the hash returns. There is no `submitting` stage: an EVM wallet signs and broadcasts in one `eth_sendTransaction`.
- `sendEvmContractCallChecked(label, params)` (#1574) wraps `sendEvmContractCall`: a contract revert thrown before `awaiting-signature` (simulate or gas estimate) is rethrown as `"<label>: simulation error: <message>"`, so no signature was requested; wallet rejections, switch-chain rejections, RPC errors and a receipt revert after the prompt pass through unchanged. Labels: `drawEvmLoan`, `rolloverEvmLoan`, `updateEvmMutable`, `closeEvmLoan`, `repayEvmLoan`, `disburseEvmLoan`.
- `drawEvmLoan({ accessManager, registry, caller, chainId, args, onStageChange })` (`src/evm/contracts/loanRegistry.ts`, #1573) validates the served `DrawLoanArgs`, encodes `drawLoan(metadataURI, economics)` (`encodeEvmDrawLoanCalldata`), sends it through `AccessManager.execute(registry, calldata)` with `value 0n` and returns `{ hash, loanId }`, the id read from the registry's `LoanDrawn` log in the receipt (`readEvmDrawnLoanId`: `null` when absent or above `Number.MAX_SAFE_INTEGER`). A contract revert before the wallet prompt is rethrown as `drawEvmLoan: simulation error: …` (through `sendEvmContractCallChecked`). The Trustee Approve flow is in [trustee-flows.md](trustee-flows.md#chain-first-approve-ordering-831).
- Every EVM binding validates addresses through `requireAddress(who, name, value)` (`src/evm/contracts/args.ts`, #2060), except `requireAddresses` in `accessManager.ts`, which checks all empty fields before any invalid one.
- Lifecycle writes (#1574, `loanRegistry.ts`): `rolloverEvmLoan`, `updateEvmMutable` and `closeEvmLoan` take `{ accessManager, registry, caller, chainId, onStageChange }` plus `loanId` and `newRateBps` / `newMaturity`, `status` / `metadataUri` or `reason`, validate with `encodeEvmRolloverCalldata` / `encodeEvmUpdateMutableCalldata` / `encodeEvmCloseLoanCalldata` before any RPC call, and send `AccessManager.execute(registry, calldata)` with `value 0n`; each returns `{ hash }`. The ABI is `evmLoanRegistryLifecycleAbi` plus `accessManagerAbi` and `evmLoanRegistryErrorAbi` for error names.
- Repay (#1574, `minter.ts`): `repayEvmLoan({ minter, caller, chainId, loanId, repayment, valueDate, refHash, saleId = 0, onStageChange })` is a direct `PipelineMinter.repay` call (no AccessManager hop; `restricted` checks `canCall(msg.sender)`), returning `{ hash, repaymentId }` with the id from the Minter's `CashRepaid` log (`readEvmRepaymentId`). `evmRepaymentRefHash({ registry, loanId, nextRepaymentId })` is `0x` + `sha256("pipeline:repay:{EIP-55 registry}:{loanId}:{next}")`. The error ABI is `evmRepayErrorAbi`.
- Disburse (#1574): `disburseEvmLoan({ accessManager, minter, caller, chainId, loanId, amountRaw, valueDate, refHash, onStageChange })` sends `AccessManager.execute(minter, disburse(...))` (`encodeEvmDisburseCalldata`, selector `evmDisburseSelector()`); `readEvmLoanDisbursementState` (registry), `readEvmDeal` (`dealTokenFactory.ts`, `null` on `DealTokenFactoryNotRegistered`), `readEvmMinterPaused`, `readEvmMinterBankCash` and `readEvmRefHashSeen`. **Minter read surface:** the Hoodi Minter (source `f92d719`) exposes the legacy views `bankCash()` and `refHashSeen(bytes32)` and has no `extsload`; a `150631a` Minter moved them to `PipelineMinterReader` over `extsload`. The two reads call the legacy view first and, on a revert with empty data, fall back to `extsload` at the Minter's ERC-7201 base plus field 8 (`bankCash`) or `keccak256(refHash . (base + 20))` (`refHashesSeen`); any other error propagates. `readEvmMinterRepayment` (#2074) follows the same rule with `repayment(uint256,uint256)`, falling back to words +2 and +3 of the field-19 mapping slot.
- `scanEvmLogs({ address, topics, fromBlock, chainId, concurrency = 4, head?, retries = 3, retryDelayMs = 400 })` (`src/evm/contracts/logs.ts`, #1943) reads `eth_getLogs` through the wagmi public client in inclusive chunks of `EVM_LOG_CHUNK_BLOCKS = 50_000` blocks from `fromBlock` to the head (the default publicnode RPC rejects wider ranges), with raw `topics` so an OR of topic0 values and a padded loan id fit one call (`loanIdTopic`). Results come back in block order, a chunk that still fails after its retries rejects, and a start past the head yields `[]`. `head` pins the upper bound (else the block number is read once); each `eth_getLogs` call and the head read retry up to `retries` times with exponential backoff on a transient failure only (`isTransientRpcError`: HTTP 429 or 5xx, code -32005, timeouts, network errors; a block-range or parameter error fails at once), so one rate-limited chunk does not fail the list. `readEvmHeadBlock(chainId)` reads the head with the same retry, and `readEvmContract` takes an optional `blockNumber` so views can be read at that pinned head (`readEvmRecoveryRepayments` reads `nextRepaymentId`, the logs and the Minter `repayment` record at one head).
- The Trustee AccessManager, SecurityRegistry, RecordNft, LoanRegistry Risk Council and Minter recovery bindings built on it are in [trustee-flows.md](trustee-flows.md#risk-council-security-actions) and [trustee-flows.md](trustee-flows.md#risk-council-actions).

### Network fee estimate

`useNetworkFeeEstimate(direction)` returns a `~0.00053 ETH`-style string (5 decimals, ETH only) for
the representative call: deposit `requestDeposit(max(1000 USDC, minDeposit))`, withdraw
`requestWithdrawal(1000 PLUSD)`, stake `deposit(1000 PLUSD)`, unstake `redeem(1000 sPLUSD)`. It is
`estimateContractGas` (no `stateOverride`) with the +20 % buffer, unclamped, times live `gasPrice`.
On a revert (missing allowance or balance) it falls back to 250 000 / 180 000 / 200 000 / 200 000
gas (deposit / withdraw / stake / unstake). Disconnected, unconfigured or unresolved returns
`feeEth: undefined` (rendered `—`). Refreshes every 60 s. No USD figure (#506, #542).

`useStellarNetworkFeeEstimate(direction, inputBalance?)` returns `~0.0052 XLM`: the total fee
(the `chooseInclusionFee` bid plus the simulated resource fee) of the assembled
`request_deposit` / `request_withdrawal` / vault `deposit` / `redeem` call. The simulated amount is
1000 tokens capped at the caller's input-token balance (`feeSimulationAmount`, #2470): a larger
amount fails the token transfer in simulation. A failed simulation renders `—`.

### Stellar inclusion fee (#2783)

Every Stellar write builder (trustee and LP) bids `chooseInclusionFee(server)` from `wallet-connect`
as the transaction `fee`: `min(cap, max(MIN_INCLUSION_FEE, p90 × margin))`, where `p90` is
`getFeeStats().sorobanInclusionFee` from the app's RPC (`inclusionFee` for the classic LP
`changeTrust` txs, via `classicInclusionFee()`). The default bid is a flat **100,000 stroops**
(#2815): min, cap and fallback are all 100,000, so `getFeeStats` only matters when an env raises
the cap above the floor. Why: a Fordefi quorum can take days, Fordefi sets the sequence number
itself, and a pushed Stellar tx cannot be cancelled or accelerated; it turns Stuck only after
`max_time` (up to 72 h, #2609) and meanwhile blocks the vault (`txBAD_SEQ` for every later tx). A
bid computed at build time can lose to a later surge, so the bid has to win at mining time.
Overbidding costs nothing: the network charges the going rate, not the maximum bid (`fee_charged`
is the resource fee plus the going rate). If the stats call fails the fee is the configured
fallback, never 100; the result never goes below `BASE_FEE`. The resource fee still comes from
simulation (+20 %). Reads and simulations keep `BASE_FEE`. The trustee app reads four env knobs
(unset or invalid = default); the LP app uses the defaults:

| Env | Default | Meaning |
| --- | --- | --- |
| `VITE_STELLAR_MIN_INCLUSION_FEE` | `100000` | `MIN_INCLUSION_FEE`, floor of the bid, stroops (0.01 XLM) |
| `VITE_STELLAR_INCLUSION_FEE_MARGIN` | `1.5` | multiplier on `p90` |
| `VITE_STELLAR_INCLUSION_FEE_CAP` | `100000` | max inclusion fee, stroops |
| `VITE_STELLAR_INCLUSION_FEE_FALLBACK` | `100000` | fee when the stats call fails, stroops |

### Terms acknowledgement

`useTermsAcknowledgement` gates AppKit `open()` per wallet address with the jurisdiction
self-attestation. State is `localStorage["pipeline.wallet.termsAcknowledged.<address>"] === "true"`;
other tabs sync through the `storage` event, the current tab updates directly in `acknowledge()`.
`readTermsAcknowledged(address)` is the non-hook variant for event handlers (`useWallet.connect()`).

### Mock layer

Dev-only overrides under `localStorage` keys `pipeline.mock.wallet.*`; a present key skips the real
wagmi / viem call. Reads are reactive (`useMock`); write hooks read the key at call time. Precedence
for contract reads: named alias (`…contract.depositManager.*`, `…withdrawalQueue.*`,
`…stakedPlusd.*`), then generic `…contract.<address>.<fn>`, then zero-address short-circuit, then
real calls. Keys: `address`, `isConnected`, `chainId`, `balance.<token>`, `allowance.<token>.<spender>`,
`contract.<token>.{decimals,symbol,approve}`, `…depositManager.{plusd,usdc,minDeposit,requestDeposit,claim}`,
`…withdrawalQueue.{requestWithdrawal,claimWithdrawal}`, `…stakedPlusd.{asset,convertToShares,convertToAssets,stake,unstake}`,
`networkFeeEstimate.{deposit,withdraw,stake,unstake}`. Write mocks are JSON (`{ "hash": "0x…",
"requestId"?: "…" }`). `convertToShares` / `convertToAssets` mocks hold one 1e18-scaled rate `r`;
the output is `n * r / 1e18`. The schema and console snippets live in
`packages/frontend/src/wallet/README.md`.

### Wallet namespace labels

One helper, `namespaceLabel(kind, chainId?)` in `@pipeline/wallet-connect` (`namespaceLabel.ts`), names the two wallet namespaces everywhere in user-facing copy (#1675, closes TD-102): `evm` is the EVM chain's name (`Ethereum` without a chain id, otherwise `evmChainInfo(chainId).name`, e.g. `Hoodi`) and `stellar`/`soroban` is `Stellar`; "Soroban" and "EVM" are never shown as labels. Consumers: both `ConnectWalletModal` tab sets and `AccountWalletCard`.

### Chain registry

**Source:** `packages/wallet-connect/src/evm/chains.ts`, consumed by the shared slice
(`getEvmChain()` in `evm/chain.ts`) and by the LP app (`wallet/evm/chain.ts` exports
`evmChain = defineEvmChain(ENV.EVM_CHAIN_ID, ENV.EVM_RPC_URL)`). Each slice keeps its own thin
wrapper (the LP slice is not yet re-pointed at the shared package, #1349); both wrappers are kept in
lockstep. The chain is selected by `VITE_EVM_CHAIN_ID` / `WalletConnectConfig.evmChainId`.

| Chain id | Name             | Explorer                                   | Native | `testnet` |
| -------- | ---------------- | ------------------------------------------ | ------ | --------- |
| `1`      | `Ethereum`       | `Etherscan` — `https://etherscan.io`       | `ETH`  | `false`   |
| `560048` | `Hoodi`          | `Etherscan` — `https://hoodi.etherscan.io` | `ETH`  | `true`    |
| other    | `EVM chain <id>` | none                                       | `ETH`  | `true`    |

- **Generic fallback.** Any other id is testnet-styled (never shown as real funds), mirroring the
  unknown-passphrase rule of `networkIdFromPassphrase`.
- **RPC from config.** The RPC URL always comes from `VITE_EVM_RPC_URL` /
  `WalletConnectConfig.evmRpcUrl`, never from the registry.
- **API.** `evmChainInfo(id)` returns the registry entry (or the generic one);
  `defineEvmChain(id, rpcUrl)` builds the `@reown/appkit/networks` chain, including
  `nativeCurrency`, `rpcUrls` and `blockExplorers`, so wallets that lack the chain can add it
  (`wallet_addEthereumChain`). It is memoized per `chainId|rpcUrl` so repeated calls return the same
  object (AppKit and wagmi compare networks by reference).
- **Lazy config.** The shared slice reads the injected config inside `getEvmChain()`, never at
  module scope (config is set in the app's `main.tsx`, after imports are evaluated).

### Wrong network

Applies in the EVM view only (`useActiveChain().kind === "evm"`) with a connected EVM wallet whose
chain id differs from `ENV.EVM_CHAIN_ID`. The wallet's chain is read through
`useAccount().chainId` in both `useEvmWallet` copies (`useChainId()` returns the configured chain,
never the wallet's, so it could not detect a mismatch). `pipeline.mock.wallet.chainId` overrides it.
`useEvmNetworkGuard()` (`wallet/evm/useEvmNetworkGuard.ts`) exposes `{ expectedChain,
currentChainId, isWrongNetwork, switchNetwork, isSwitching, switchError }`.

1. **Auto-prompt.** Right after an EVM wallet connects or is restored on the wrong chain, the app
   calls wagmi `switchChain({ chainId: ENV.EVM_CHAIN_ID })` once per connection (the wallet adds the
   chain first when it does not know it, e.g. Hoodi in MetaMask). A rejection, or a wallet that
   refuses unknown chains, leaves the app on the inline fallback; it does not re-prompt until the
   next connection.
2. **Inline fallback.** While `isWrongNetwork`, the deposit / withdraw (`useDepositFlow`) and
   stake / unstake (`useStakeFlow`) steps cards disable every step action and show a one-line row
   "Switch your wallet to {chain name}" with a **Switch** button (testid
   `steps-card-chain-notice`), in the steps-card row styling
   ([`ui-components.md#stepscard`](./ui-components.md#stepscard)). Switching in the wallet clears
   the row and re-enables the steps; a failed switch surfaces a danger toast through `toUserError`
   (toast id `evm-switch-chain`). There is no standalone banner.
3. **Pill.** The `NetworkSwitcher` pill shows a wrong-network state (`--color-pipeline-danger`
   dot, label "Wrong network", `data-state="wrong-network"`); its menu's first row
   (`topbar-network-switch-chain`) is "Switch to {chain name}".
4. **Write backstop.** Every wagmi `writeContract` call under `wallet/evm/**` passes
   `chainId: ENV.EVM_CHAIN_ID`, so wagmi throws a chain-mismatch error rather than sending a
   transaction on the wrong chain.
5. **Mock mode.** With `pipeline.mock.wallet.address` set, "Switch" only logs a `console.warn`
   naming `pipeline.mock.wallet.chainId`; no auto-prompt fires and nothing is written to
   localStorage.

## Stellar integration

_Scaffold — to be migrated from `packages/frontend/src/wallet/stellar/**` under #995._

### Withdrawal request decode

`request_withdrawal`'s on-chain return shape changed without notice: the interface doc
(`docs/generated/stellar-protocol-contracts.md`, fetched 2026-06-10) records `-> u128` (the bare
request id), but the deployed contract returns a tuple `(request_id, amount)`. `scValToNative`
turns that tuple into a JS array, and the original `BigInt(String(native))` decode threw
`Cannot convert 0,500000000000 to a BigInt` (the comma is `String([0n, 500000000000n])`) — after
the burn had already succeeded on-chain, so the request id was never persisted and the Claim step
dead-ended (#1024).

`decodeRequestId` (in `useStellarWithdrawalQueue.ts`) therefore accepts **both** shapes: an
array/tuple's first element is the id; a bare bigint/number/string is used as-is. Anything else
throws, preserving the caller's decode-error message. Regenerate the interface doc when the
`stellar` CLI is available to pin the exact tuple types.

### Error normalization

Wallet kits and RPC layers can reject with plain objects, which `new Error(String(err))` rendered
as `[object Object]` (#1024). `toError` normalizes any thrown value into an `Error`:
real `Error`s pass through; objects with a string `.message` use it; strings become the message;
everything else falls back to JSON, then `String`. All withdrawal-queue mutation catches route
through it. As of #1034 `toError` lives in `packages/frontend/src/utils/userError.ts` and is the
first stage of `toUserError`, the mapping layer that turns normalized errors into user-facing copy
— see [`error-handling.md`](./error-handling.md).

## Default pockets (#1758)

Default-pockets card on `/stake`; behaviour and the verified contract surface in [`staking.md`](../product-specs/staking.md#default-pockets).

| Hook                                          | Role                                                                                                                                                                                                                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useStellarPocketReads` (`wallet/stellar`)    | Per loan id `useQueries`: `pocket(loan_id)` first (`null` on `Error(Contract, #2)`), then `claimable(holder, loan_id)` / `claimed(holder, loan_id)` only when the pocket exists; keys `["pocket", "stellar", pocketId, loanId, field, holder?]`, 30 s polling, no retry |
| `useEvmPocketReads` (`wallet/evm`)            | One `useReadContracts` batch, three calls per loan: `pocket(loanId)`, `claimable(loanId, holder)`, `claimed(loanId, holder)`; a `PocketNotOpened` revert on `pocket` means no pocket, any other failure is a per-loan `error`                          |
| `usePocketReads(kind, loanIds, holder)`       | Facade enabling only the active kind and only when `isPocketConfigured(kind)`; returns `Record<loanId, { exists?, balanceRaw?, claimableRaw?, claimedRaw?, error? }>`; `balanceRaw` is `pocketBalance(PocketData)`, the others are raw contract values |
| `useStellarPocketClaim` / `useEvmPocketClaim` | Stellar `claim(holder, loan_id)` via `claimPocket`; EVM `claim(loanId)` from the connected account (simulate, estimate, `writeContract`). Result `{ claim, isPending, isSuccess, error, loanId, amountRaw, hash, reset }`, in-flight guard; `amountRaw` is the Stellar return value or the EVM `Claimed` log's `paid` |
| `usePocketClaim(kind)`                        | Picks the active kind; on success invalidates `["pocket"]`, `["stellarSacToken"]`, `["readContract"]`, `["readContracts"]`                                                                                                                           |
| `isPocketConfigured(kind)`                    | False for an empty Stellar id or an empty / zero EVM address                                                                                                                                                                                         |

Contract bindings: `readPocket`, `readPocketClaimable`, `readPocketClaimed`, `claimPocket` (`wallet-connect/src/stellar/contracts/pocket.ts`), `pocketAbi` (`evm/contracts/pocket.ts`, covered by `vendoredAbiGuard.test.ts`) and `pocketBalance` (`pocketBalance.ts`).
