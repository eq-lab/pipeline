# Known Bugs

Bugs discovered during development that are not yet fixed. Log here, don't fix inline.

## Format

```
### BUG-<N>: <short description>
- **Date:** YYYY-MM-DD
- **Location:** file or component
- **Symptom:** what breaks / what you observe
- **Root cause:** why it happens (if known)
- **Workaround:** any temporary mitigation (if any)
```

---

## Open

### BUG-28: The trustee wire-in error mapping treats Minter code 13 as a missing trustline, but the source has 13 = `NonExistentRepayment` and 15 = `ReceiverNotAuthorized`
- **Date:** 2026-10-27
- **Location:** `packages/trustee/src/routes/-useLpBankDeposits.ts` (`mintError`). Found while planning #1712.
- **Symptom:** A `record_wire_in` that fails with `ReceiverNotAuthorized` (#15) shows the generic mint error, and a `#13` from the Minter would be shown as "The receiver has no authorized PLUSD trustline."
- **Root cause:** `contracts/minter/src/error.rs` at `ee87852` of `pipeline-stellar-contracts` numbers `NonExistentRepayment = 13` and `ReceiverNotAuthorized = 15`; the mapping was written against an earlier numbering. The deployed Minter spec ships no `#[contracterror]` enum, so the codes are not machine-checkable.
- **Workaround:** The "View details" dialog shows the raw code. Re-verify the numbering against the deployed contract before changing the mapping.

### BUG-25: An out-of-range `effective_at` becomes a 1969 date instead of a 400
- **Date:** 2026-10-02
- **Location:** `packages/api/src/routes/collateral_valuation.rs:598` (`unix_to_datetime`). Found while writing the same helper for #1413's `POST /v1/lps/{id}/bank-deposits`, which has since dropped Unix seconds for an ISO-8601 string and no longer has the helper.
- **Symptom:** A `u64` Unix-seconds field above `i64::MAX` is accepted instead of refused. `u64::MAX` stores as `1969-12-31T23:59:59Z`; the endpoint answers `201` and the anchor date is silently wrong. The function's own doc comment asserts the failure is "practically unreachable, since every valid `u64` fits", which is what the cast makes untrue.
- **Root cause:** `DateTime::from_timestamp(unix_secs as i64, 0)` — the `as i64` cast wraps rather than failing, so `u64::MAX` arrives as `-1`, a perfectly valid timestamp that `from_timestamp` accepts. The `ok_or_else` branch can therefore never fire.
- **Workaround:** None needed in practice (no real caller sends such a value), and not fixed here — a different endpoint's file. The fix is `i64::try_from(unix_secs).ok().and_then(|secs| DateTime::from_timestamp(secs, 0))`; taking the timestamp as an ISO-8601 string, the way `routes::lp_bank_deposits` now does, sidesteps the cast entirely.

### BUG-19: `packages/ui` `tsc --noEmit` fails on `TextField.stories.tsx` — CSF3 args typing gap
- **Date:** 2026-09-17
- **Location:** `packages/ui/src/components/TextField/TextField.stories.tsx` lines 47, 52, 57 (each `Story`'s `args`).
- **Symptom:** `yarn workspace @pipeline/ui exec tsc --noEmit` fails with `TS2322` on each story: `type: "email"; placeholder: string` etc. is "missing the following properties ... value, onChange". Confirmed pre-existing on `main` (commit `9eeef7ca`, #1256) — not introduced by #1250.
- **Root cause:** `meta.args` only sets `type`/`placeholder`/`invalid` defaults, not `value`/`onChange`. Under `@storybook/react-vite`'s CSF3 typing, any `ComponentProps` key not defaulted at the meta level stays *required* (not `Partial`) on every individual `Story`'s `args`, even though the actual render is supplied by the file's `Controlled` wrapper (which injects `value`/`onChange` itself, bypassing `args` entirely at runtime). The type only fails statically; Storybook itself renders fine.
- **Workaround:** #1250's `OtpInput.stories.tsx` avoided the same trap by defaulting `value: ""` and `onChange: () => {}` in `meta.args`, so per-story `args` can freely omit or override them. Applying the same default pair to `TextField.stories.tsx`'s `meta.args` would fix this without changing runtime behavior (the `Controlled` wrapper's own `value`/`onChange` still win at render time). Not fixed inline — out of scope for #1250, which didn't touch `TextField`.
- **Impact:** `yarn workspace @pipeline/ui lint` (eslint + prettier) passes regardless — this is a `tsc`-only gap, so it doesn't block CI unless a `tsc --noEmit` step is added to it.

### BUG-16: `NeedsAttention` silently drops load errors — no error UI at all
- **Tracked:** #1064
- **Date:** 2026-08-07
- **Location:** `packages/trustee/src/components/useNeedsAttention.ts:176` (sets `errorMessage: error.message` on the `"error"` state) / `packages/trustee/src/components/NeedsAttention.tsx` (never reads `errorMessage` or branches on `state === "error"`).
- **Symptom:** When the underlying query the panel depends on fails, `useNeedsAttention` computes a mapped error state, but `NeedsAttention.tsx` has no render branch for it at all — the panel silently renders as if there were nothing to show (no red text, no "couldn't load" note, nothing). A trustee has no way to know the panel failed to load rather than genuinely having zero items needing attention.
- **Root cause:** The component was never wired to the hook's `state`/`errorMessage` fields — only `rows`/`loanRows` are consumed. Predates #1037; out of scope there per the resolved Open Question (adopting `InlineError` here requires first wiring the missing render branch, which is a distinct, larger change than the mapping-layer sweep).
- **Workaround:** None. Fix requires adding an error-state branch to `NeedsAttention.tsx` (and, per the #1037 pattern, an `InlineError` there) — tracked as follow-up, not fixed inline.

### BUG-14: Trustee loan detail Documents card shows the empty state for loans indexed before commit `f73d54d`
- **Tracked:** #1067
- **Date:** 2026-08-07
- **Location:** `packages/shared/src/loan_snapshot.rs:26-31` (`LoanSnapshot.documents`, `#[serde(default)]`)
- **Symptom:** A loan's Documents card (`packages/trustee/src/routes/loans.$id.tsx`, issue #1039) renders "No documents provided." even though the loan's on-chain IPFS metadata lists real documents.
- **Root cause:** `GET /v1/loan-book`'s `documents` field was added by commit `f73d54d`. Loans whose `contract_logs.params.snapshot` row was indexed *before* that commit deserialize `documents` to `[]` (the field defaults on deserialize) rather than backfilling from the still-available on-chain metadata. This is correct never-fabricate behavior on the frontend — the API genuinely serves `[]` for these rows — but the underlying data gap is real.
- **Workaround:** None applied. The loan-registry indexer resync (#442) re-indexes historical snapshots and will backfill `documents` for these loans once it runs; no frontend workaround should be attempted (do not re-fetch metadata client-side — see #1039's exec plan for why that was rejected).

### BUG-9: `KycRepo::GroupedRequest::from_row` formats `amount`/`assets`/`shares` as raw on-chain integers, not dollar strings
- **Tracked:** #1071
- **Date:** 2026-07-21
- **Location:** `packages/shared/src/kyc_repo.rs` — `GroupedRequest::from_row` (~line 122-127).
- **Symptom:** `amount: row.amount.map(|a| a.to_string()).unwrap_or_default()` (and the equivalent for `assets`/`shares`) calls `.to_string()` directly on the raw `BigDecimal` pulled from `contract_logs.params`, never through `base6_to_decimal_string`. If ever consumed by an API response, this would render e.g. `"1200000000"` instead of `"1200.000000"` — for both EVM and Stellar rows, unrelated to the #901 decimal-scale fix.
- **Root cause:** Missing `base6_to_decimal_string` call. Discovered while auditing every `base6_to_decimal_string` consumer for #901's Stellar-scale bug; `GroupedRequest` is currently unused by any API route or worker consumer (confirmed via repo-wide grep) so there is no live user-visible impact today.
- **Workaround:** None needed while unconsumed. Fix before wiring `GroupedRequest` to any endpoint.

## Resolved

### BUG-44: On EVM a loan repaid with interest cannot be closed in the trustee app [FIXED 2026-12-23 / #3049]
- **Date:** 2026-12-22
- **Location:** `packages/trustee/src/routes/-record-repayment.ts` (`nothingToMint`), `not_minted_yield` of `GET /v1/loan-book/{id}/financials`. Found while building the EVM trustee journey (#2876).
- **Symptom:** The Close loan checklist needs `not_minted_yield` at 0. On anvil, a `repay` with 0.0001 USD of senior interest left `minted_yield` 0 and `not_minted_yield` 0.0001, so the checklist stays unmet.
- **Root cause:** On `pipeline-contracts@0bbec7b` `repay` mints no interest, and `mintYield(amount)` carries no loan id, so the API has nothing to credit to the loan.
- **Workaround:** None in the app; `closeLoan` called directly on the registry is not blocked by this figure.
- **Resolved:** #3049 serves an EVM loan's recorded interest, fees and OET as its `minted_yield`, so `not_minted_yield` is always 0 on EVM ([yield-apy-semantics.md](../product-specs/yield-apy-semantics.md)). Covered by an API unit test and the EVM trustee journey's `evm.trustee.interest-closed` (#3039).

### BUG-43: `CompanyDocsModal.test.tsx` — "saves changed profile fields and submits existing documents without uploading files" is timing-flaky [FIXED 2026-12-07 / #2547]
- **Tracked:** #2547, seen in the full gate for #1990 (gate log 2026-12-07T19-03-22-93495).
- **Date:** 2026-12-07
- **Location:** `packages/frontend/src/components/CompanyDocsModal.test.tsx`, helper `pickCountry`.
- **Symptom:** `Unable to find an accessible element with the role "option" and name "United States"`. Passes alone and in a sequential full run (3019/3019).
- **Root cause:** `pickCountry` typed into the Country combobox and then read the option list with the synchronous `getByRole("option", …)`. Under the parallel gate the list had not rendered yet when the lookup ran.
- **Impact:** Spurious red gate.
- **Workaround:** Re-run the gate.
- **Resolved:** 2026-12-07 by #2547 — the lookup is now `await screen.findByRole("option", …)`. `CountryField` cannot swap the combobox between `countryBox()` and the click: loading and ready render the same `Combobox` element at the same position (no remount), and `countryBox()` waits for it to be enabled, which only happens once `useCountries` is ready. Component unchanged.

### BUG-37: `GET /v1/lps` OpenAPI documents `payment_details` as a required path parameter [FIXED 2026-12-07 / #1990]
- **Date:** 2026-11-13
- **Location:** `packages/api/src/routes/lps.rs` (`LpsQuery`). Found while planning #1887.
- **Symptom:** `/api-docs/openapi.json` lists `payment_details` under `GET /v1/lps` as a required **path** parameter.
- **Root cause:** `LpsQuery` lacks `#[into_params(parameter_in = Query)]`. The handler reads it correctly from the query string (`Query<LpsQuery>`), so the Trustee console is unaffected (its types are hand-mirrored, TD-42).
- **Workaround:** None needed in the console. Fix in a backend issue; do not generate clients from the current spec for this endpoint.
- **Resolved:** #1990 adds `#[into_params(parameter_in = Query)]` to `LpsQuery`, so the spec documents `payment_details` as a query parameter; the e2e check `stellar.known-bugs.lps-openapi-query` is now required.

### BUG-41: An EVM withdrawal claim reverted for an unfunded queue reports "That request could not be found" [FIXED 2026-12-07 / #2016]
- **Date:** 2026-11-18
- **Location:** `packages/frontend/src/utils/userError.ts` (`matchHttp`). Found in the #1971 browser pass.
- **Symptom:** `claimWithdrawal` reverted with `ERC20InsufficientAllowance(queue, 0, 400e6)` (the custodian had not approved the queue for USDC); the toast says "That request could not be found. It may have already been processed."
- **Root cause:** The custom error `0xfb8f41b2` is not in the app's ABI, so viem's message reads `Unable to decode signature … was not found on the provided ABI`, which the HTTP rule `/not found/i` matches.
- **Workaround:** None needed for funds; the claim succeeds once the custodian approves the queue.
- **Resolved:** #2016 — `matchHttp` skips text containing `not found on the provided ABI`, so the revert falls through to the EVM rules ("The transaction was rejected by the contract." when the text carries `execution reverted`, else the generic line). #2541 added the two ERC20 errors to the WithdrawalQueue ABI and `toClaimUserError`, so the claim step now shows "Withdrawals are not funded yet. Please try again later."

### BUG-22: `cargo clippy --all -- -D warnings` fails on `main` — unknown lint `clippy::duration_suboptimal_units` [RESOLVED 2026-12-04 / #2504, #2509]
- **Date:** 2026-09-24
- **Location:** `packages/worker/src/asset_price_collector/mod.rs:42` (`#[allow(clippy::duration_suboptimal_units)]`, added by #1023). Found while running the `test-fast` gate for #1265, a frontend-only change with zero Rust files touched.
- **Symptom:** `cargo clippy --all -- -D warnings` fails workspace-wide with `error: unknown lint: clippy::duration_suboptimal_units` / `-D unknown-lints` implied by `-D warnings`, before reaching any of #1265's (nonexistent) Rust changes. Confirmed pre-existing: `git log` shows the `#[allow(...)]` line landed in #1023, long before this branch; `git stash` back to the base commit reproduces the same failure.
- **Root cause:** The local toolchain is `clippy 0.1.94 (e408947bfd 2026-03-25)`, which has no lint named `duration_suboptimal_units` — likely a lint that never shipped on stable, or was renamed/removed since #1023 was authored against a different clippy version. `-D warnings` promotes clippy's own `unknown-lints` warning to a hard error, so a stale `#[allow(...)]` for a nonexistent lint now fails the whole workspace build.
- **Workaround:** None applied — not this issue's file to touch. A fix would replace or drop that `#[allow(clippy::duration_suboptimal_units)]` attribute (check what lint, if any, the current clippy actually flags for that duration expression) in a follow-up unrelated to #1265.
- **Resolved:** 2026-12-04 — the toolchain is pinned to 1.100 in `rust-toolchain.toml` (TD-115, #2504), and `cargo clippy --all -- -D warnings` passes on it. #2509 removed the stale `#[allow(clippy::duration_suboptimal_units)]` on `CYCLE_DELAY`: clippy 1.100 knows the lint and does not flag `Duration::from_secs(60)` even with `-W clippy::duration_suboptimal_units`.

### BUG-27: The Stellar whitelist phase skips its disallow pass on every tick with no allow candidates [FIXED 2026-11-27 / #2258]
- **Date:** 2026-10-08
- **Location:** `packages/worker/src/relayer/stellar/whitelist.rs` — `phase_sync_whitelist_stellar`. Found while mirroring it as `relayer/evm/whitelist.rs` (`docs/exec-plans/active/evm-relayer-v5.md`).
- **Symptom:** With Elliptic enabled, a profile that turns KYT-failed (`kyt_status = 2`) kept `on_chain_allowed = TRUE` until some other profile became an allow candidate.
- **Root cause:** The function returned from `if candidates.is_empty() { return; }` before the disallow pass.
- **Resolved:** #2258 splits the phase into `process_allows` and `process_disallows`; `run_passes` skips only the allow pass when there are no candidates, so the disallow pass runs every tick. The SQL of the disallow pass is not covered by a test (no Postgres harness, see #1693).

### BUG-42: The LP app's Stellar Horizon reads and trustline writes fail on an `http://` Horizon (the e2e stack) [FIXED 2026-11-18 / #2014]
- **Date:** 2026-11-18
- **Location:** `packages/frontend/src/wallet/stellar/` — `new Horizon.Server(horizonUrl)` in `useStellarToken.ts`, `useStellarXlmBalance.ts`, `useStellarSacToken.ts`, `useStellarDepositManager.ts`, `useStellarStakedPlusd.ts`, `useStellarWithdrawalQueue.ts`. Found in the #1971 browser pass.
- **Symptom:** On the e2e stack (`VITE_STELLAR_HORIZON_URL=http://localhost:58000`) the connected test wallet's USDC balance shows `—` and the deposit input stays disabled, although Horizon serves 1000 USDC for the account. The Stellar deposit and withdrawal walk of the e2e skill cannot run.
- **Root cause:** `Horizon.Server` throws `Cannot connect to insecure horizon server` for an `http` URL unless constructed with `{ allowHttp: true }`; the Soroban RPC client already passes `allowHttp: sorobanRpcUrl.startsWith("http://")`. Production (https) is unaffected.
- **Workaround:** None in the browser; `run.ts` covers the Stellar LP flow without the app.
- **Resolved:** #2014 constructs all six clients with `{ allowHttp: horizonUrl.startsWith("http://") }`, as the Soroban RPC clients do. The Stellar LP browser pass then ran end to end on a fresh stack (USDC balance, PLUSD trustline, deposit, claim, stake, withdrawal, desktop and 375 px): see the "#2014 rerun" section of [`docs/e2e/release-run.md`](../e2e/release-run.md).

### BUG-40: The LP app hides the Claim step of a pending deposit when the remaining USDC is below the minimum deposit [FIXED 2026-11-18 / #2015]
- **Date:** 2026-11-18
- **Location:** `packages/frontend/src/routes/deposit.tsx` (`low-balance-banner` branch on `flow.hasBalance === false`) and `useDepositFlow.ts` (`evmHasBalance` compares the balance with `minDeposit`). Found in the #1971 browser pass on EVM.
- **Symptom:** After `requestDeposit` of the whole balance (the anvil minimum is 1000 USDC and the test wallet holds 1000), the deposit page replaces the steps card with "Add funds to your USDC balance", so the Claim button of the `PendingClaim` request is unreachable; Activity lists it as Pending with no action.
- **Root cause:** The banner is chosen on the wallet balance alone, not on whether a deposit request is waiting for its claim.
- **Workaround:** Bring the balance back above the minimum (on the stack: `anvil_dealERC20`); the steps card and Claim return.
- **Resolved:** #2015 shows the low-balance and USDC-trustline banners only on `flow.isBelowMinimum` (`useDepositFlow`: balance below the minimum and no confirmed deposit request), so a deposit request awaiting verification or its claim keeps the steps card on both EVM and Stellar.

### BUG-39: The EVM worker drops the DEBT-only `DealRegistered(uint256,address)` [FIXED 2026-11-19 / #1892]
- **Date:** 2026-11-19
- **Tracked:** #1892; found while planning #1892.
- **Location:** `packages/worker/src/indexer/deal_token_parsers.rs`, `deal_tokens.rs`.
- **Symptom:** An EVM `registerDeal` leaves no `DealRegistered` row and no audit-log entry, and the DEBT token's `Transfer`s are not indexed.
- **Root cause:** The decoder declares only the legacy `DealRegistered(uint256,address,address)`, `decode_log` validates topic0, and Hoodi / `150631a` emit `DealRegistered(uint256,address)`.
- **Workaround:** None needed for the UI (it reads `deal()` on chain).
- **Resolved:** #1892 accepts both shapes per log (`cargo: null` for DEBT-only) and tracks the DEBT token alone. No Hoodi registration existed before the fix (scan from block 3 955 455 to head), so nothing needs a backfill.

### BUG-38: A re-schedule after the contract's schedule entry lapses is dropped by the indexer (nonce restarts at 1) [FIXED 2026-11-16 / #1927]
- **Date:** 2026-11-16
- **Tracked:** #1927 (epic #1920); Found while planning #1922.
- **Location:** `packages/shared/src/access_manager_repo.rs` (`INSERT_SCHEDULED_SQL`) and the unique key `(chain_id, contract_address, operation_id, nonce)` of `access_manager_operations`.
- **Symptom:** After a schedule is executed, canceled or expires, a later schedule of the same arguments by the same caller (typical for `set_default(loan)` and `cure(loan)`) can leave no row, or only the old executed, canceled or expired one, so the console shows nothing or a stale row.
- **Root cause:** The contract nonce restarts at 1 once the temporary schedule entry's TTL lapses (`storage.rs:327`, `lib.rs:339`), so the new schedule has the same key as the old row and `ON CONFLICT DO NOTHING` drops it.
- **Workaround:** None; the Risk Council can still execute by retyping the arguments, as before #1920.
- **Resolved:** #1927 keys the table on `(chain_id, contract_address, operation_id, schedule_ledger, nonce)` and closes the newest schedule of the id logged before the closing event. Schedules dropped before the fix stay missing until the Risk Council schedules again.

### BUG-36: `-useRiskCouncil.test.tsx` — "relays schedule and execute with the right params" is timing-flaky [FIXED 2026-11-11 / #1888]
- **Tracked:** #1888, seen on PR #1883 (CI run 42809806303).
- **Date:** 2026-11-11
- **Location:** `packages/trustee/src/api/-useRiskCouncil.test.tsx`, test "useRiskCouncilRelay > relays schedule and execute with the right params" (the final `result.current.hash` assertion).
- **Symptom:** `expected null to be 'H'`.
- **Root cause:** `useRiskCouncilRelay` returns `hash: mutation.data?.hash ?? null`. `@tanstack/query-core` delivers the mutation result to React through `notifyManager`, whose default scheduler is a real `setTimeout(cb, 0)`. `mutateAsync` can resolve before that timeout fires, and React's async `act` flushes with `setImmediate`, whose order against `setTimeout(0)` is not deterministic in Node, so the synchronous read can happen before the success render.
- **Impact:** Spurious red CI.
- **Workaround:** Re-run the job.
- **Resolved:** 2026-11-11 by #1888 — the assertion now uses `waitFor`. The 5 s / 15 s delayed invalidations scheduled in `onSuccess` by the Trustee mutation hooks (`useRiskCouncilRelay`, `useReverseRepay`, `useRecordPayment`, `useRecordIncome`) run on fake `setTimeout` in the success-path hook tests and are cleared in `afterEach`, so they no longer leak past their test (hygiene, not the cause of the flake). Hooks unchanged.

### BUG-34: `encodeUpdateMutableArgs` sends 5 args to a 3-arg `update_mutable`, and the contract overwrites `metadata_uri` [FIXED 2026-11-11 / #1893]
- **Date:** 2026-11-11
- **Location:** `packages/wallet-connect/src/stellar/contracts/loanRegistry.ts` (`encodeUpdateMutableArgs`), `packages/trustee/src/api/useUpdateLifecycle.ts` and the Update-lifecycle dialog on `/loans/$id`. Found while planning #1805; follow-up #1893.
- **Symptom:** The console sends `update_mutable(loan_id, metadata_uri, status, new_ccr, new_location)`; the deployed contract is `update_mutable(loan_id: u32, status: LoanStatus, metadata_uri: String)` (`pipeline-stellar-contracts` `contracts/loan-registry/src/lib.rs`), so the call fails with an argument-count / decode error.
- **Root cause:** The encoder predates the contract's 3-arg signature. The contract also overwrites `metadata_uri`, so the dialog's "blank sends an empty string" behavior would wipe it, and it only allows `Performing` and `WatchList` toggles or a same-status metadata update on `Approved` / `Default`.
- **Workaround:** None. Not fixed in #1805; tracked by #1893 (drops the CCR and location inputs from the dialog and prefills or requires `metadata_uri`).
- **Resolved:** 2026-11-11 by #1893 (PR #1894) — `update_mutable` sends the 3-arg layout; the dialog drops the CCR and location inputs.

### BUG-35: `toLoanId` drops loan id 0, but the registry's ids start at 0 [FIXED 2026-11-11 / #1896]
- **Date:** 2026-11-11
- **Location:** `packages/wallet-connect/src/stellar/contracts/loanRegistry.ts` (`toLoanId`). Found while planning #1805.
- **Symptom:** On a fresh registry the first drawn loan has id 0, `extractDrawnLoanId` returns `null`, and the Approve flow shows no "View loan" deep link. The mint itself is unaffected.
- **Root cause:** `toLoanId` requires `n > 0`, but `next_loan_id` starts at 0 (`storage.rs`).
- **Workaround:** Open the loan from `/loans`.
- **Resolved:** 2026-11-11 by #1896 — `toLoanId` and `toWireId` accept any u32 including 0; tests cover id 0.

### BUG-29: The Stellar yield-mint relayer phase signs `mint_yield` against a Minter that has no such function
- **Date:** 2026-10-27
- **Location:** `packages/worker/src/relayer/stellar/yield_mint.rs` (lines ~110-160), `yield_mint_outbox_repo.rs` (~150-180). Found while planning #1712.
- **Symptom:** The phase simulates `mint_yield` on `CHAIN_99000001_RELAYER_STELLAR_YIELD_MINTER_ID`, which is the same Minter (`CAPL5WN3…AIFK` on testnet) whose deployed spec has no `mint_yield`. It discovers work from `PaymentRecorded`, so once repayments land through `Minter.repay` (#1712) each one creates an outbox row whose simulation fails with "non-existent contract function" on every cycle.
- **Root cause:** The phase predates the Minter folding `repay` into one signature that mints the interest and fees itself. It cannot double-mint, but it adds noise and a stuck row per repayment. EVM already removed its phase for the same reason (see the TD referenced at `tech-debt-tracker.md` near line 1970).
- **Workaround:** None. The fix is backend: delete the Stellar phase or skip rows whose `PaymentRecorded` has a same-transaction `CashRepaid`.
- **Resolved:** 2026-11-03 — Resolved by #1793 (phase deleted).

### BUG-11: EVM yield-mint phase has no "nothing to mint" skip (potential retry-forever)
- **Tracked:** #1068
- **Date:** 2026-07-29
- **Location:** `packages/worker/src/relayer/yield_mint/mod.rs` + `packages/shared/src/yield_mint_outbox_repo.rs::discover_pending` (EVM path).
- **Symptom:** The Stellar phase was fixed (`skip_nothing_to_mint_stellar`, discovered 2026-07-29) to skip pure-principal repayments before submit, because `yield_minter.mint_yield` reverts with `ZeroAmounts` when there is no yield to distribute, and that revert also rolls back the in-tx `consume_yield` mark, so the row retries every cycle forever. The EVM path has **no equivalent skip** — a `pending` row for a zero-yield repayment would submit repeatedly.
- **Root cause:** The fix was scoped to Stellar (the confirmed live symptom). Whether EVM actually loops depends on the EVM `YieldMinter` contract's behaviour on zero amounts (separate contract, not confirmed here). The EVM `PaymentRecorded` params carry the same fields, so the same worker-side sweep is portable if needed.
- **Workaround:** None. If EVM zero-yield repayments appear stuck in `pending`, port `skip_nothing_to_mint_stellar` to the EVM discover path (checksum-address variant).
- **Resolved:** 2026-11-03 — Resolved by #1793 (phase deleted): obsolete. The EVM phase was deleted by `evm-relayer-v5` and `yield_mint_outbox_repo.rs::discover_pending` is deleted by #1793. #1068 can be closed.

### BUG-12: Stellar yield-mint nothing-to-mint skip has no on-chain backstop
- **Tracked:** #1069
- **Date:** 2026-07-29
- **Location:** `packages/shared/src/yield_mint_outbox_repo.rs::skip_nothing_to_mint_stellar`.
- **Symptom:** The nothing-to-mint detection is now **worker-side only** (SQL over the `PaymentRecorded` event in `contract_logs`); the earlier contract-error fallback (`Error(Contract, #1)` → skip at submit) was intentionally removed. If a zero-yield row is ever *not* caught by the sweep — a NULL/missing amount field in the event, a `loan_registry` address mismatch, or the event field names drifting from `senior_interest / mgmt_fee / perf_fee / oet_alloc` — the row stays `pending` and retries forever with no backstop. The sweep is conservative (`NULL = 0` is unknown → not skipped), so the failure mode is "loops" not "wrongly skipped".
- **Root cause:** Design choice (worker-side only, no on-chain call) trades the authoritative contract guard for avoiding an RPC round-trip. The Stellar parser (`loan_registry_parsers.rs:236-246`) always writes all seven fields, so NULLs shouldn't occur in practice — but nothing enforces that at the sweep. Also unrelated: the sweep duplicates the contract's mint rule in SQL, so if `pipeline-stellar-contracts` changes what counts as mintable, the sweep could skip a row that should mint (uncaught, since the mint is no longer attempted).
- **Workaround:** None needed while the parser guarantees the fields. If robustness is required, re-add a submit-time contract-error fallback, or add a monitor that alerts on `pending` rows older than N cycles.
- **Resolved:** 2026-11-03 — Resolved by #1793 (phase deleted): the nothing-to-mint sweep is gone with it.

### BUG-30: Trustee white screen after sign-in and after logout on staging (`Uncaught undefined`)
- **Date:** 2026-10-28
- **Location:** `packages/trustee/src/auth/useAuthRedirect.ts`, `auth/TrusteeSessionProvider.tsx` (`signOut`), `main.tsx`; `@tanstack/react-router` 1.168.25 `Match.js` / `CatchBoundary.js`. Issue #1731 (recurrence of #921 / #1008).
- **Symptom:** After the wallet sign-in completes or after Sign out, `#root` is empty (white page) and the console shows only `Uncaught undefined`. A refresh fixes it. Staging only.
- **Root cause:** (1) Logout issued two overlapping navigations to `/sign-in` (the provider's `signOut` and `useAuthRedirect`); sign-in overlapped the hook's navigation with the root `beforeLoad` redirect and the address-bar self-heal. (2) The root match id is constant and its active/pending/cached copies share one `_nonReactive`, so an overlapping load can leave the rendered root match `pending` after another load cleared its `loadPromise`; `Match` throws that `undefined` during render. (3) TanStack's `CatchBoundary` renders its error component only `if (error)`, so the falsy throw passes every router boundary and unmounts the React root.
- **Resolved:** 2026-10-28 by #1731 — `useAuthRedirect` is the only auth navigation owner (`replace: true`, skips in-flight targets, self-heal gated on an idle router), `signOut` no longer navigates, `AppErrorBoundary` catches a falsy throw and `lib/diagnostics.ts` logs the value with router state. The exact staging interleaving was not reproduced headlessly; the reporter confirms on staging. The upstream router fix is TD-158.

### BUG-20: `SignInModal`/`CreateAccountModal` submit-attempt validation path is unreachable in a real browser
- **Date:** 2026-09-21
- **Location:** `packages/frontend/src/components/SignInModal.tsx`, `CreateAccountModal.tsx` (both via `useAuthCredentialsForm.ts`'s `handleSubmit`/`submitAttempted`). Found during #1281 planning.
- **Symptom:** Both modals' `Sign In`/`Sign Up` `<button type="submit">` is `disabled` exactly when the form is invalid (`disabled={!isValid}`). HTML's implicit form submission (pressing Enter in a field) is a no-op when the form's only submit button is disabled, so a user can never trigger `handleSubmit`'s `submitAttempted = true` path with invalid data in a real browser — the two fields' errors can only ever be revealed by blur, never by a submit attempt. The `docs/user-stories/epic-1247/1248-kyb-signin-modal.md` and `1249-kyb-create-account.md` stories that describe "trigger the form's submit" with invalid data (e.g. 1249's Story 4) are therefore unexecutable by a human or the QA agent's Chrome DevTools MCP flow.
- **Root cause:** Unit tests reach the `submitAttempted` branch only because they call `fireEvent.submit(form)` directly, bypassing the browser's disabled-button gating entirely — so the code path has real test coverage but no real user-reachable trigger. The two validation-reveal timings (blur vs. submit-attempt) were designed as complementary, but submit-attempt is dead in practice given the disabled-until-valid submit button.
- **Workaround:** Blur-triggered validation (`handleEmailBlur`/`handlePasswordBlur`) is the only path a real user exercises; #1281's own user-stories doc (`docs/user-stories/epic-1247/1281-create-account-error.md`) exercises the blur path only for this reason. Not fixed here — a real fix would mean either enabling the submit button unconditionally (and validating in the handler) or removing the submit-attempt reveal branch as dead code; both are behavior changes outside #1281's scope.
- **Resolved:** 2026-10-21 by #1346 — the submit-attempt reveal was removed as dead code from `useAuthCredentialsForm`, `useForgotPasswordForm` and `useResetPasswordForm` (blur is the only reveal; sign-in's never-shown "Enter the correct password" copy deleted). Enabling the button instead was rejected because the disabled-until-valid button is the designed Figma state.

### BUG-23: Account setup modal can discard the wrong staged file after an uncertain upload
- **Date:** 2026-09-29
- **Location:** `packages/frontend/src/components/CompanyDocsModal.tsx` (`reconcile`, introduced by #1371).
- **Symptom:** After a network failure during an upload of two different files with the same filename, server read-back may remove the wrong staged file, leaving the accepted one queued for a duplicate retry and losing the failed one from the draft. The modal also permits staged-file removal while its `Check uploads` read is pending, so stale index removal can drop a different file.
- **Root cause:** Reconciliation matches returned documents to staged files by filename and then removes staged entries by array index, without locking staging or resolving duplicate-name ambiguity.
- **Workaround:** Avoid selecting duplicate filenames in one batch. After an uncertain upload, inspect the saved document list before retrying and reselect any missing files. Fix the modal reconciliation separately from Account page issue #1373.
- **Resolved:** 2026-10-20 by #1572 — `CompanyDocsModal` now reconciles through the shared `components/account/reconcileUploads.ts` helper the Account page already used: duplicate names on either side are kept as ambiguous (nothing removed, Submit blocked, "Discard uncertain staged files" offered) instead of removing the first same-name copy; the staged list passed to `reconcile` is the one the request was issued for, and the rows stay disabled for the whole request window.

### BUG-17: trustee `yarn lint` fails — three unused `_input` mock params in `-origination-new-page.test.tsx`
- **Date:** 2026-08-19
- **Location:** `packages/trustee/src/routes/-origination-new-page.test.tsx` lines 9, 106, 274 (shipped with #1101, commit `069c4e2`).
- **Symptom:** `yarn lint` in `packages/trustee` exits non-zero: `@typescript-eslint/no-unused-vars` × 3 — `'_input' is defined but never used`.
- **Root cause:** Mock callbacks declare an `_input` parameter they never read; the trustee eslint config doesn't set `argsIgnorePattern: "^_"`, so the underscore convention isn't honored.
- **Workaround:** None needed for CI (found while running the lint gate for #1119, which doesn't touch this file). Fix is either dropping the params or adding `argsIgnorePattern` to the eslint config.
- **Resolved:** 2026-10-19 — `yarn workspace @pipeline/trustee lint` is green on `main` (the unused `_input` params were removed in a later test rewrite); verified while auditing for #1579.

### BUG-24: Tech-debt tracker has two divergent `## Post-MVP` sections, and five TD numbers each name two different things
- **Resolved:** 2026-10-01 by #1390 (PR #1406) — the two `## Post-MVP` blocks were merged entry by entry with every contested claim re-checked against the code. TD-80 kept the second block's text (it records #1380's `account_status` gating, which the code confirms); TD-81 took the first block's, so the second block's verified-false "credential stuffing against `login` is unthrottled" is gone, with the second block's rejected-`governor` reasoning appended; the first block's TD-82 was a byte-identical stray of the `## Known Gaps` copy and was dropped. One `## Post-MVP` section remains. The collision set was **13 numbers, not the five named in the heading and Symptom above** — TD-7, TD-73 and TD-83 through TD-88 collided too; the 13 frontend / `## Known Gaps` members moved to TD-100…TD-112, leaving TD-1…TD-112 each held exactly once, and `## Format` now carries a single `**Next free number:**` authority so the next appender cannot re-collide. All 8 live inbound references (code and docs) were re-pointed by reading each one's surrounding prose rather than matching the number. Archived plans under `docs/exec-plans/completed/` keep the old numbers by design. Separately, this pass corrected TD-85's cited mechanism: `AccountRepo::set_password_hash` does not exist in the workspace.
- **Date:** 2026-09-30, corrected 2026-10-01.
- **Location:** `docs/exec-plans/tech-debt-tracker.md`
- **Symptom:** Two `## Post-MVP` sections (lines 1471 and 1508 at time of writing). Separately, `## Known Gaps` and the Post-MVP blocks run **independent numbering sequences over overlapping ranges**, so TD-80, TD-81, TD-82, TD-92 and TD-93 each name two unrelated entries — a frontend one and a backend one.
- **Root cause:** A merge that appended a Post-MVP block instead of reconciling it, compounded by a renumbering of the frontend entries (recorded in `docs/exec-plans/completed/issue-1284-lp-account-page.md`) that walked into the backend range.
- **Correction to this entry's first version — read before acting on it.** It said the two blocks hold "byte-identical" entries and that the first is stale. **Both claims are wrong.** The blocks have *diverged*: edits over months landed in one or the other, so each holds content the other lacks, and neither is wholesale newer. Verified example: the first block's TD-81 says `POST /v1/auth/login` "is now bounded (3 attempts per 60s per address and per client, `login_attempts`)" — which matches the code (`MAX_LOGIN_ATTEMPTS`, migration `20260922000002_login_attempts.sql`) — while the second block's TD-81 says credential stuffing against `login` "is unthrottled", which is false. So the block everyone treated as stale is, in that entry, the accurate one.
- **Why the mistake was unanimous:** the second block ends at the highest TD number, so it looks like the live one, and new entries do go there. That does not make each of its entries newer than its same-numbered twin, which is the inference three execution plans and this bug report all made.
- **Workaround:** Anchor any edit on a heading **plus its subtitle**, never on `### TD-<N>` alone. Do not assume either block supersedes the other. Before editing or citing an entry, check its claim against the code — one has already been found false.
- **Fix:** Not a deletion. It is a manual entry-by-entry merge with each claim re-verified against the code, plus a decision on whether the two sequences become one or get separate prefixes, plus a sweep of inbound references — which live in code as well as docs (`packages/shared/src/lp_repo.rs:16,292`, `packages/api/src/error.rs:42`, `packages/frontend/src/components/AccountDropdown.test.tsx:20`, and four places under `docs/product-specs/`). Tracked as #1390 and deliberately deferred until #1384 and #1385 merge, so the file is not moving under in-flight branches. Archived exec plans cite the old numbers and should not be rewritten.

### BUG-21: Tech-debt tracker has two entries both numbered TD-73
- **Resolved:** 2026-10-01 by #1390 (PR #1406) — the create-account password-policy entry (2026-09-21) is now **TD-101**; the unidentified-wire-matching-queue entry (2026-09-18) keeps TD-73. Its one live inbound reference, `docs/frontend/auth-components.md:286`, was re-pointed at TD-101. The workaround above is obsolete: `## Format` now carries a single `**Next free number:**` authority for the whole file, so new entries no longer skip a range to dodge collisions.
- **Date:** 2026-09-22
- **Location:** `docs/exec-plans/tech-debt-tracker.md` — the unidentified-wire-matching-queue
  entry ("No unidentified-wire matching queue — `lp_id` is required at deposit-entry time",
  2026-09-18) and the create-account password-policy entry ("Create-account password policy is
  derived from Figma copy only, no backend counterpart", 2026-09-21) both carry the id `TD-73`.
  Found while logging new tech debt for issue #1283.
- **Symptom:** Any cross-reference to "TD-73" is ambiguous between two unrelated gaps (a backend
  wire-matching gap and a frontend password-policy gap).
- **Root cause:** A numbering collision when the second entry was added — not renumbered here per
  the exec plan's instruction to log the duplicate rather than fix it inline.
- **Workaround:** New entries from #1283 onward start at TD-87, skipping the ambiguous range. A
  future pass should renumber one of the two TD-73 entries and update any inbound references.

### BUG-18: frontend vitest suite broken on Node ≥20.19 — `localStorage` is undefined in jsdom tests
- **Resolved:** 2026-08-27 by #1003 — a probe-and-repair storage shim in each jsdom workspace's `test-setup.ts` (frontend, wallet-connect, trustee): if the `localStorage`/`sessionStorage` global is missing or throwing (Node 20.19+/22+/26 defines an experimental WebStorage global that shadows jsdom's), it is replaced with a real `Storage` from a fresh `JSDOM` window (passes jsdom's `StorageEvent` IDL check), falling back to a Map-backed store. Flag-based fixes proved version-fragile: `NODE_OPTIONS=--no-experimental-webstorage` is rejected by CI's Node 20 ("not allowed in NODE_OPTIONS"), and worker `execArgv` behaved differently across Node 20/26 (locally masked by Homebrew yarn running its own newer Node — the BUG-6 quirk). All three suites green (1532 + 160 + 898); the two lingering `-deposit.test.tsx` toast failures were stale pre-#1142 title assertions, updated in the same PR. A `js-unit-tests` vitest job now runs the suites in CI.
- **Date:** 2026-08-24
- **Location:** all `packages/frontend` tests that touch `localStorage` (e.g. `useStellarSacToken.test.tsx`, `-deposit.test.tsx`); found while running the test gate for #1196.
- **Symptom:** `TypeError: Cannot read properties of undefined (reading 'clear'/'setItem')` on bare `localStorage`, plus Node's `ExperimentalWarning: localStorage is not available because --localstorage-file was not provided`.
- **Root cause:** Node 20.19+/22+ defines an experimental `globalThis.localStorage` that is non-functional without `--localstorage-file`; because the key already exists on `globalThis`, vitest's jsdom environment does not install jsdom's own `localStorage` over it. Repo pins no Node version (`engines`/`.nvmrc` absent).
- **Workaround:** run vitest with `NODE_OPTIONS="--localstorage-file=<tmpfile>"` (note: that file is shared across worker processes — pair with `--no-file-parallelism` to avoid cross-file pollution). Proper fix: pin a Node version for the repo or add `vite.config.ts` test setup that force-installs a storage shim.
- Separately observed on this machine (all reproduce at branch HEAD with no working-tree changes, unrelated to #1196): 2 flaky failures in `-deposit.test.tsx` "Deposit page — toast emissions" (the toast never appears within the 3 s window), and 57 failures across `-index.test.tsx` / `useTermsAcknowledgement.test.tsx` — `[vitest] No "usePositionsHistory" export is defined on the "@/api" mock`. The `-index.test.tsx` half was a genuinely missing mock export, fixed with #1186; the `useTermsAcknowledgement.test.tsx` failures are this bug's `localStorage` symptom itself (pass with the `--localstorage-file` workaround).

### BUG-6: Frontend vitest suite — widespread `localStorage` undefined failures
- **Resolved:** 2026-08-27 by #1003 — a probe-and-repair storage shim in each jsdom workspace's `test-setup.ts` (frontend, wallet-connect, trustee): if the `localStorage`/`sessionStorage` global is missing or throwing (Node 20.19+/22+/26 defines an experimental WebStorage global that shadows jsdom's), it is replaced with a real `Storage` from a fresh `JSDOM` window (passes jsdom's `StorageEvent` IDL check), falling back to a Map-backed store. Flag-based fixes proved version-fragile: `NODE_OPTIONS=--no-experimental-webstorage` is rejected by CI's Node 20 ("not allowed in NODE_OPTIONS"), and worker `execArgv` behaved differently across Node 20/26 (locally masked by Homebrew yarn running its own newer Node — the BUG-6 quirk). All three suites green (1532 + 160 + 898); the two lingering `-deposit.test.tsx` toast failures were stale pre-#1142 title assertions, updated in the same PR. A `js-unit-tests` vitest job now runs the suites in CI.
- **Tracked:** #1003 (consolidated with the two `localStorage` BUG-8 entries)
- **Date:** 2026-06-30 (root cause identified 2026-07-10, issue #814)
- **Location:** `packages/frontend` — wallet store tests, prominently `src/wallet/stellar/useStellarWallet.test.tsx` (21 failures) and broadly across the suite (`yarn workspace @pipeline/frontend test` reports ~615 failed / ~489 passed).
- **Symptom:** Tests crash in `beforeEach`/`afterEach` with `TypeError: Cannot read properties of undefined (reading 'clear')` at `localStorage.clear()` — i.e. the `localStorage` global is undefined in the jsdom test environment for these files. `useStellarWallet.test.tsx` fails identically (21/21) when run in isolation. Confirmed pre-existing: reproduces with the #716 working tree stashed, so it is unrelated to the dashboard route work. Test files that don't touch `localStorage` (e.g. the new `-dashboard.test.tsx`, `HomeStatsStrip.test.tsx`) pass.
- **Root cause (found 2026-07-10, this machine's dev environment):** On this machine, `which yarn` resolves to `/opt/homebrew/bin/yarn`, whose shebang is `#!/opt/homebrew/opt/node/bin/node` — an **absolute path** to Homebrew's Node (v26.0.0 at the time of writing), bypassing the shell's `PATH`-selected nvm Node (v20.20.2, per `.nvmrc`) entirely. Node v26 ships an experimental built-in `globalThis.localStorage`; when vitest's `jsdom` environment (via `yarn` → the Homebrew Node process) tries to install its own `window.localStorage`, the two collide and the global is left `undefined` in the test's `globalThis`. Confirmed: running the exact same test file's `vitest` binary directly with the nvm-pinned Node 20 binary (bypassing yarn's shebang) — `node <nvm-path>/node ../../node_modules/.bin/vitest run <file>` — makes every one of these failures disappear; the entire suite goes from ~615 failed to 1 pre-existing unrelated flake (BUG-7). This is a **local dev-machine toolchain issue**, not a code defect — CI and any correctly-`nvm`'d shell are unaffected.
- **Workaround:** Invoke `vitest`/`tsc`/`eslint` via the nvm-selected Node binary explicitly (e.g. ``$(command -v node) node_modules/.bin/vitest run`` from the workspace root, or `nvm use` before `yarn ...`) rather than through a `yarn` whose shebang hardcodes a different Node install. Longer-term: `yarn` should resolve Node via `PATH`/`env` rather than an absolute Homebrew path — outside this repo's control (a local Homebrew/yarn install detail), but worth flagging to anyone hitting mysteriously-failing frontend tests on macOS.

### BUG-8: `@pipeline/wallet-connect` — `localStorage` undefined in several jsdom test files
- **Resolved:** 2026-08-27 by #1003 — a probe-and-repair storage shim in each jsdom workspace's `test-setup.ts` (frontend, wallet-connect, trustee): if the `localStorage`/`sessionStorage` global is missing or throwing (Node 20.19+/22+/26 defines an experimental WebStorage global that shadows jsdom's), it is replaced with a real `Storage` from a fresh `JSDOM` window (passes jsdom's `StorageEvent` IDL check), falling back to a Map-backed store. Flag-based fixes proved version-fragile: `NODE_OPTIONS=--no-experimental-webstorage` is rejected by CI's Node 20 ("not allowed in NODE_OPTIONS"), and worker `execArgv` behaved differently across Node 20/26 (locally masked by Homebrew yarn running its own newer Node — the BUG-6 quirk). All three suites green (1532 + 160 + 898); the two lingering `-deposit.test.tsx` toast failures were stale pre-#1142 title assertions, updated in the same PR. A `js-unit-tests` vitest job now runs the suites in CI.

- **Tracked:** #1003 (consolidated; see comment there)
- **Date:** 2026-07-10
- **Location:** `packages/wallet-connect/src/evm/mock.test.ts`, `packages/wallet-connect/src/evm/useEvmWallet.test.tsx`, `packages/wallet-connect/src/stellar/useStellarWallet.test.tsx` (39 tests across these 3 files).
- **Symptom:** `yarn workspace @pipeline/wallet-connect test` (and each file run standalone, e.g. `vitest run src/stellar/useStellarWallet.test.tsx`) fails with `TypeError: Cannot read properties of undefined (reading 'clear')` at `localStorage.clear()` in `beforeEach`/`afterEach` hooks, and similar `localStorage` accesses inside the hooks under test. Reproduces on a clean checkout of this branch's base commit (`4f742af`, before any #831 work), confirming it is pre-existing and unrelated to issue #831.
- **Root cause:** Not investigated. `vite.config.ts`'s `test.environment` is `"jsdom"` with `globals: true`, so `localStorage` should be jsdom-provided; something in this package's `test-setup.ts` or dependency versions leaves the global `localStorage` unset for these three files specifically (other test files in the same package, e.g. `sacBalance.test.ts`, `loanRegistry.test.ts`, `connectionStore.test.ts`, pass cleanly).
- **Workaround:** None applied. Run the unaffected files individually to validate unrelated changes (as done for issue #831's `loanRegistry.test.ts`).

### BUG-8: LP frontend tests using `localStorage` fail on Node ≥ 22 (`Cannot read properties of undefined (reading 'clear')`)
- **Resolved:** 2026-08-27 by #1003 — a probe-and-repair storage shim in each jsdom workspace's `test-setup.ts` (frontend, wallet-connect, trustee): if the `localStorage`/`sessionStorage` global is missing or throwing (Node 20.19+/22+/26 defines an experimental WebStorage global that shadows jsdom's), it is replaced with a real `Storage` from a fresh `JSDOM` window (passes jsdom's `StorageEvent` IDL check), falling back to a Map-backed store. Flag-based fixes proved version-fragile: `NODE_OPTIONS=--no-experimental-webstorage` is rejected by CI's Node 20 ("not allowed in NODE_OPTIONS"), and worker `execArgv` behaved differently across Node 20/26 (locally masked by Homebrew yarn running its own newer Node — the BUG-6 quirk). All three suites green (1532 + 160 + 898); the two lingering `-deposit.test.tsx` toast failures were stale pre-#1142 title assertions, updated in the same PR. A `js-unit-tests` vitest job now runs the suites in CI.
- **Tracked:** #1003 (consolidated; see comment there)
- **Date:** 2026-08-10
- **Location:** any `packages/frontend` test touching `localStorage` (observed: `useDeploymentMonitorPanel.test.tsx`, all cases fail in `beforeEach` → `localStorage.clear()`)
- **Symptom:** With current Node (warning: `ExperimentalWarning: localStorage is not available because --localstorage-file was not provided`), Node's built-in experimental `localStorage` global resolves to `undefined` inside vitest and shadows the jsdom environment's implementation, so every test in the file errors before running. Pre-existing on `main`; unrelated to any code change.
- **Root cause:** Node 22+ ships an experimental WebStorage global; vitest's jsdom environment does not override it.
- **Workaround:** run with `NODE_OPTIONS="--no-experimental-webstorage"` — all tests pass. Fix candidates: add that flag to the package `test` script, or set `--localstorage-file`.

---

### BUG-10: `capital_allocation.rs::normalize_to_canonical` does non-truncating division
- **Tracked:** #1070
- **Date:** 2026-07-21
- **Resolved:** 2026-08-14 by #1070 — the `asset_decimals > CANON` branch now floors the quotient with `.with_scale_round(0, RoundingMode::Down)`, mirroring `shared::chains::normalize_usdc_amount`. Regression-tested through the public `compute_capital_allocation` (`packages/api/tests/capital_allocation.rs::normalize_floors_sub_base_unit_fractions_not_rounds`): a 7-decimal amount ending in `…5` leaves a half-base-unit fraction that truncates below the 6-dp display in any single bucket, but the un-floored `in_transit` and `withdrawal_queue` fractions would sum to a phantom whole base unit in `total`; with truncation `total` is exact.
- **Location:** `packages/api/src/routes/capital_allocation.rs` — `normalize_to_canonical` (~line 239-248).
- **Symptom:** `raw / BigDecimal::from(10i128.pow(asset_decimals - CANON))` used plain `BigDecimal` division, which did not floor to a whole base-unit integer — `123456789 / 10 = 12345678.9`, not `12345678`.

### BUG-15: Origination detail page has no error state — a failed submissions fetch renders "not found"
- **Tracked:** #1065
- **Date:** 2026-08-07
- **Resolved:** 2026-08-13 by the #1065 PR — `-origination-detail.ts` gains an `error` state (loading → error → not-found precedence, reading `useLoanSubmissions().error`), surfaced per the #1037 pattern: friendly "Failed to load the submission." with the raw failure behind View details. A router-state submission still renders `ready` when the list query errors.
- **Location:** `packages/trustee/src/routes/-origination-detail.ts` / `origination.$id.tsx`.
- **Symptom:** A failed `useLoanSubmissions` fetch fell through to the same "Submission not found." UI as a truly-missing id, discarding the failure entirely.

### BUG-18: `-dashboard.test.tsx` asserts the pre-#1053 raw status literal — fails on `main`
- **Tracked:** #1062
- **Date:** 2026-08-11
- **Resolved:** 2026-08-11 by #1060 (the #1058 follow-up), which changed the assertion to the humanized "In review" label and deliberately removed this entry — it was fixed before ever landing on `main`. The entry was re-introduced by the #1080 tracking-annotation carry-over from the `docs/998` branch, and #1062 was filed from the stale text. Confirmed 32/32 passing on `main` 2026-08-13.
- **Location:** `packages/frontend/src/routes/-dashboard.test.tsx` (assertion now at ~line 979).
- **Symptom:** The origination Status cell renders the #1053 humanized "In review" label, but the assertion expected the backend literal "InReview".

### BUG-17: `dashboards.md` In Origination row-field spec is stale (pre-#814 column set)
- **Tracked:** #1063
- **Date:** 2026-08-11
- **Resolved:** 2026-08-11 by #1060 (the #1058 follow-up), which rewrote the In Origination bullet to describe the #814 8-column set (Originator, Commodity, Facility, Corridor, Rate, Maturity, Submitted, Status) and the #1053 humanized status labels. Same carry-over story as BUG-18: the entry re-entered `main` via #1080 after the fix, and #1063 was filed from the stale text.
- **Location:** `docs/product-specs/dashboards.md` — "In Origination tab" bullet (Panel B section).
- **Symptom:** The spec described the pre-#814 row fields ("Active Loans table layout plus a Status column").

### BUG-13: pre-commit `frontend lint` stage fails on pre-existing prettier debt
- **Tracked:** #1066
- **Date:** 2026-07-29
- **Resolved:** 2026-08-12 by the #1066 formatting-only PR — `prettier --write` on the 7 frontend files still failing (`TopBar.tsx`/`TopBar.test.tsx` had healed since the entry) plus 2 `packages/ui` files found during #1072 (`Button.stories.tsx`, `CoinIcon.tsx`). `yarn lint` is clean in both packages; trustee and wallet-connect were checked and carried no debt.
- **Location:** `packages/frontend` + `packages/ui` committed files failing repo-wide `prettier --check`.
- **Symptom:** The husky pre-commit hook's lint stage exited 1 for any commit, since the debt predated the commit under way (bypassed with `--no-verify` by #953).

### BUG-2: `swap-vertical.svg` is an SVG wrapper around a base64 PNG
- **Tracked:** #1073
- **Date:** 2026-05-18
- **Resolved:** 2026-08-12 by the #1073 PR — replaced with true vector geometry (two 1.5px round-cap stroke arrows, ink `#262524` = `--color-pipeline-ink`), traced pixel-exactly from the embedded 22×22 raster since the Figma MCP used by #246 was not available; verified by rasterising the new SVG and diffing masks against the original PNG. It was the last raster-in-SVG asset in `packages/ui/src/assets/icons/`.
- **Location:** `packages/ui/src/assets/icons/swap-vertical.svg` — imported by `ConversionCard.tsx`.
- **Symptom:** The swap-arrows icon wrapped a base64 PNG (`<image href="data:image/png;base64,…">`), same stale-raster pattern #246 fixed for `coin-usdc.svg`.

### BUG-1: `Typography.stories.tsx` fails strict TS check with unused `React` import
- **Tracked:** #1072
- **Date:** 2026-05-12
- **Resolved:** 2026-08-12 by the #1072 PR — dropped the unused `import React` there and in `ConversionCard.stories.tsx`, which had developed the identical TS6133 since the entry was logged; `npx tsc --noEmit` from `packages/ui` is clean again.
- **Location:** `packages/ui/src/typography/Typography.stories.tsx:2`, `packages/ui/src/components/ConversionCard/ConversionCard.stories.tsx:1`
- **Symptom:** `npx tsc --noEmit` from `packages/ui` reported `TS6133: 'React' is declared but its value is never read` (`noUnusedLocals`; React 19's JSX runtime needs no explicit import). Storybook builds were unaffected.

### BUG-8: `-deposit.test.tsx` Stellar voucher mocks nest `signatureBytes` under `data` instead of top-level
- **Tracked:** #1074
- **Date:** 2026-07-09
- **Resolved:** 2026-08-12 by the #1074 PR — `signatureBytes` moved to the mock's top level (matching `UseStellarDepositVoucherResult`/`UseStellarWithdrawalVoucherResult`), `deadline` added under `data` (required since #800), and two click-triggers-write tests added for the Stellar deposit and withdrawal claim paths, asserting `write(requestId, signatureBytes, deadline)`.
- **Location:** `packages/frontend/src/routes/-deposit.test.tsx` — the `@/api` mock factory for `useStellarDepositVoucher` / `useStellarWithdrawalVoucher`.
- **Symptom:** The mock nested `signatureBytes` inside `data`, but the real hooks expose it top-level; the Stellar claim `onAction` read the top-level field, so `sig` was always `undefined`. Latent because no test clicked the Stellar Claim button.

### BUG-4: `-deposit.test.tsx` — "step 2 shows loading affordance" test fails
- **Tracked:** #1075
- **Date:** 2026-06-19
- **Resolved:** 2026-06-19 by #690 (test-harness gaps sweep). Confirmed on `main` 2026-08-12 while triaging #1075: 107/107 pass, including both PendingVerification loading-affordance tests.
- **Location:** `packages/frontend/src/routes/-deposit.test.tsx` > "step 2 shows loading affordance (not greyed) when request status is PendingVerification"
- **Symptom:** 1 failure — the expected spinner element was not found in the rendered output.

### BUG-5: `-index.test.tsx` — "clicking Connect calls useWallet().connect()" test fails
- **Tracked:** #1076
- **Date:** 2026-06-19
- **Resolved:** 2026-06-19 by #690, which rewrote the test as "clicking Connect opens the shared ConnectWalletModal via useConnectModal().open()" — asserting the `ConnectModalProvider` indirection instead of expecting `useAppKit().open` directly (modal-opening behaviour is covered by `ConnectModalProvider.test.tsx`). Confirmed on `main` 2026-08-12 while triaging #1076: 57/57 pass.
- **Location:** `packages/frontend/src/routes/-index.test.tsx` > "Home page — disconnected state"
- **Symptom:** `mockOpen` (from `useAppKit`) expected once, called 0 times — the button's `onConnect` went through `useConnectModal().open`, a no-op without a `ConnectModalProvider` in the test wrapper.

### BUG-3: `useStellarWithdrawalQueue.test.tsx` — 8 failing tests
- **Tracked:** #1077
- **Date:** 2026-06-17
- **Resolved:** 2026-06-19 by #690 (test-harness gaps sweep) — the chain mock now provides `withdrawalQueueId`, and the "not configured" path is explicitly tested. Confirmed 28/28 passing on `main` 2026-08-12 while triaging #1077; the entry was simply never moved here.
- **Location:** `packages/frontend/src/wallet/stellar/useStellarWithdrawalQueue.test.tsx`
- **Symptom:** 8 failures (16 pass), e.g. expected `/Declined/` but received `"WithdrawalQueue not configured"`.
- **Root cause:** The mocked test setup left the WithdrawalQueue contract unconfigured, so the hook short-circuited before the paths under test.

### BUG-7: `PortfolioPlaceholderCard.test.tsx` — tooltip balance test is time-sensitive
- **Tracked:** #1078
- **Date:** 2026-07-01
- **Resolved:** 2026-08-12 by #1082. The originally logged root cause was wrong: `generateCurve` balances are seed-deterministic and `Date.now()` only shifts timestamp labels. The real cause was the default period changing to `all` (curve starts at $200), putting the hovered mid-chart slot below the asserted $1,000. Fixed by hovering the last slot, which is pinned to `END_BALANCE` for every period.
- **Location:** `packages/frontend/src/components/PortfolioPlaceholderCard.test.tsx` line 261
- **Symptom:** The tooltip test failed with `$636.59` against a `toContain("$1,")` assertion.

### BUG-9: `useRequests.test.tsx` fails at module load — stale `@creit.tech/stellar-wallets-kit` mock
- **Tracked:** #1079
- **Date:** 2026-08-10
- **Resolved:** 2026-08-12 by #1081 — added `addressUpdatedEvent`/`disconnectEvent` subscribe stubs to the test's kit mock, matching the sibling test files.
- **Location:** `packages/frontend/src/api/useRequests.test.tsx`
- **Symptom:** Whole suite failed at module load: `No "addressUpdatedEvent" export is defined on the "@creit.tech/stellar-wallets-kit" mock` (raised from `wallet-connect`'s module-scope subscription in `connectionStore.ts`).

### BUG-26: A malformed EVM contract address is silently dropped, and an all-malformed config indexes foreign logs
- **Tracked:** not yet filed — found while comparing the two indexer arms for #1435; relevant to #1436.
- **Date:** 2026-10-09
- **Location:** `packages/worker/src/indexer/mod.rs:54-83` (five `filter_map(|a| a.parse().ok())` blocks), fed by the five `env_csv_require` calls in `IndexerJobSettings::from_chain_env` (`packages/worker/src/indexer/config.rs`).
- **Symptom:** Two failure modes, by how much of the config is malformed. **Partial** — a typo in one of `CHAIN_<id>_DM_CONTRACTS` / `_WQ_` / `_SPLUSD_` / `_LOAN_REGISTRY_` / `_YIELD_MINTER_CONTRACTS` leaves that group's address list empty or short, and the indexer starts, logs "indexer job started", polls, and indexes nothing from that contract — no error, no warning, cursor advancing past the un-indexed blocks. **Total** — if every list is malformed, `EvmEventPoller::poll` flattens them into an empty `all_addresses`, and `Filter::serialize` omits the `address` field entirely for an empty set (`FilterSet::to_value_or_array` returns `None` at len 0, `alloy-rpc-types-eth-0.8.3/src/filter.rs:136-143`, used at `:568`). `eth_getLogs` then returns **every** log in the range, and since the decode closures in `evm_parsers.rs` match on topic0 alone and never re-check `log.address`, any foreign contract emitting a known signature is decoded and written to `contract_logs` attributed to ours. Silent data corruption, not silent absence.
- **Root cause:** `env_csv_require` validates only that the CSV is non-empty — it never checks that an entry is a valid address — and `mod.rs` then discards unparseable entries with `.ok()` rather than propagating the failure. The Stellar arm does the opposite: `validate_contract_id` checks length and alphabet, `stellar_strkey::Contract::from_string` checks the CRC on the minter id, and duplicate ids across roles abort startup.
- **Impact:** Latent today (no EVM chain is in `CHAINS`), but #1436 configures five EVM address lists by hand against a fresh mainnet deployment — exactly the situation both modes are invisible in. The advancing cursor makes either unrecoverable without a manual cursor reset, and the total mode additionally requires deleting the foreign rows.
- **Workaround:** Verify each configured address appears in the startup logs / produces rows before trusting a new EVM chain config.
- **Suggested fix:** Parse addresses at config time with `?` instead of `.ok()`, and reject an empty resolved address set outright — an unfiltered `eth_getLogs` is never what the caller meant.

### BUG-31: `AddEmailModal.test.tsx` — "an async onSubmit disables Save while pending" is timing-flaky [FIXED 2026-11-03 / #1837]
- **Tracked:** #1837 (filed 2026-11-03) — seen during #1817 verification (2026-11-02); the file is untouched on that branch.
- **Date:** 2026-11-02
- **Location:** `packages/frontend/src/components/AddEmailModal.test.tsx`, test "AddEmailModal (#1459) > an async onSubmit disables Save while pending, then re-enables it".
- **Symptom:** Fails roughly 1 run in 4 under the full `vitest run` (passes 3/3 in isolation and in the same CI run). The pending-state assertion races the mocked async `onSubmit` resolving.
- **Root cause:** Suspected: the test awaits a real `setTimeout`-backed promise and asserts the disabled state in between; under load the submit settles before the assertion.
- **Impact:** Spurious red CI on unrelated PRs.
- **Workaround:** Re-run the job.
- **Suggested fix:** Hold the `onSubmit` promise open with a deferred resolver, assert disabled, then resolve and assert re-enabled.
- **Resolved:** 2026-11-03 by #1837 — the real race was the post-resolve check: `findByRole("Save")` matched the already-present button immediately, before the `.finally(() => setIsSubmitting(false))` state update flushed. The test now resolves the deferred promise inside `act` and asserts re-enable via `waitFor`; `AddEmailModal.tsx` is unchanged.

### BUG-32: Testnet minter lacks the PLUSD `MINTER` role — every minter mint fails at simulation
- **Date:** 2026-11-09
- **Location:** Testnet deployment, AccessManager `CDP7TUNBGIKDBGEUZCA6WEDVJ7BTJFXNIPQF6HWEDV7SAAS7VN75WHTW` (`VITE_STELLAR_LOAN_REGISTRY_EXECUTOR_ID`), minter `CAPL5WN3FAUAD3TTUNU7NTEMKCW24D7GM7UXJMNYRS6BHO3WTAJKAIFK`.
- **Symptom:** `record_wire_in`, `record_income` and the interest/fee leg of `repay` fail at simulation with the AccessManager's `Error(Contract, #1)` after the Cash reporter role check passes.
- **Root cause:** `get_target_function_role(PLUSD, mint) = MINTER` and `can_call(minter, PLUSD, mint) = {immediate: false}`: the minter has not been granted `MINTER` on PLUSD.
- **Impact:** The Trustee app's Mint PLUSD, Bank income and Record Coupon / Repayment bookings cannot complete on testnet (found while verifying #1762). The role gating and the `ref_hash_seen` pre-check are unaffected.
- **Workaround:** None in the app; ops must grant `MINTER` on PLUSD to the minter.
- **Suggested fix:** Grant the role on the AccessManager, then re-run the #1762 user stories end to end.

### BUG-33: Escrowed-wire and wire-out bindings reject id 0, but minter ids start at 0 [FIXED 2026-11-09 / #1765]
- **Tracked:** #1765 — originated in the unmerged #1763 and #1764 PRs; found while planning #1765.
- **Date:** 2026-11-09
- **Location:** `packages/wallet-connect/src/stellar/contracts/wireInEscrow.ts` and `wireOutSettlement.ts` (`requireWireId`, `id < 1`).
- **Symptom:** `wire_in(0)` exists on `CAPL5WN3…`. An escrowed wire-in 0, or the first wire-out on a fresh minter, cannot be confirmed or acted on.
- **Root cause:** `contracts/minter/src/storage.rs` `next_id` returns 0 first, so ids start at 0.
- **Workaround:** None.
- **Resolved:** 2026-11-09 by #1765 — both guards accept any non-negative integer; their tests cover id 0.
