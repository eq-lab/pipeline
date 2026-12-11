# Tech Debt Tracker

Shortcuts, structural gaps, and deferred cleanup. Log here, don't fix inline.

## Format

```
### TD-<N>: <short description>
- **Date:** YYYY-MM-DD
- **Location:** file, package, or area
- **Gap:** what's missing or suboptimal
- **Impact:** what breaks or degrades if left unresolved
- **Suggested fix:** approach when we address it
```

**Next free number: TD-212.**

The whole file is one `TD-<N>` sequence: a new entry takes the next free number and bumps this
line, whichever section it lands in.

---

## Known Gaps

### TD-211: Risk Council scheduled rows come from trustee actions, not the chain's schedule index

- **Date:** 2026-12-10
- **Location:** `packages/api/src/routes/trustee_actions.rs` (`scheduled`), `packages/trustee/src/api/useRiskCouncil.ts` (`useScheduledCouncilOps`) — Issue #2674.
- **Gap:** `GET /v1/trustee/actions/scheduled` serves at most 100 done schedules not consumed by a later done execute with the same params; cancelled or expired schedules stay listed (the app drops them after reading `get_schedule = 0`), and an execute whose params JSON differs from the schedule's consumes nothing.
- **Impact:** Each listed call costs one `get_schedule` read per page; past 100 unconsumed schedules on a chain the oldest drop out.
- **Suggested fix:** Read the AccessManager schedule index planned in epic #1920 instead.

### TD-210: The unrestricted and unlisted role-vault warnings are logged on every email request

- **Date:** 2026-12-10
- **Location:** `packages/api/src/fordefi_roles.rs` (`fresh_access`) — Issues #2648, #2662.
- **Gap:** While a role vault sits in a Fordefi vault group open to everyone, or in no listed vault group (#2662), the API logs the warning each time it resolves an email session's roles, not once per sync.
- **Impact:** Log noise while the misconfiguration lasts (the trustee app polls `/v1/auth/me` every minute per user); no effect on grants, which fail closed.
- **Suggested fix:** Rate-limit the warning per vault, or have the worker read the role vault ids and warn once per sync.

### TD-209: A sent draw_loan action is guarded against a second draw only in page state

- **Date:** 2026-12-09
- **Location:** `packages/trustee/src/routes/-useOriginationReview.ts` — Issue #2616.
- **Resolved (#2616 review):** `POST /v1/trustee/actions` refuses a `draw_loan` with `409` while another `draw_loan` of the same `metadata_uri` on the chain is not `failed`/`rejected`/`expired` (a `rebuild_needed` one counts until it has a rebuild); the caller's idempotent retry still returns its action. Showing the existing action on the origination page after a reload is not done: Approve shows the 409 message. The original entry follows.
- **Gap:** After an email trustee sends a `draw_loan` action, Approve is blocked only while the page keeps the mutation result. After a reload, and until the indexer links the drawn loan to the submission, Approve can queue a second `draw_loan` for the same submission. The API does not check for an open or done draw of the same `metadata_uri`.
- **Impact:** Fordefi approvers see two draw requests for one submission; approving both mints two loans.
- **Suggested fix:** in `POST /v1/trustee/actions`, refuse a `draw_loan` while another `draw_loan` with the same `metadata_uri` is not `failed`/`rejected`/`rebuild_needed` (409), and show the existing action on the origination page.

### TD-208: Trustee action failures are classified by words in Fordefi's error text

- **Date:** 2026-12-09
- **Location:** `packages/worker/src/trustee_actions.rs` (`state_moved`, `EXPIRY_GRACE_SECS` 5 min) — Issue #2614.
- **Gap:** `rebuild_needed` versus `failed` is decided by result-code words (`txBAD_SEQ`, `txTOO_LATE`, `txSOROBAN_INVALID`, footprint, resource, archived entry) and the absence of `Error(Contract, …)` in Fordefi's free-text error, not by the transaction result XDR. The cash-book type list is duplicated between the migration's partial index and future action types, and counts every `close_ramp`, not only one with a loss.
- **Impact:** A moved-state failure Fordefi words differently ends `failed` (the trustee resubmits by hand instead of one click); a `close_ramp` without loss waits for the cash book needlessly.
- **Suggested fix:** read the result XDR by `tx_hash` from the Stellar RPC and classify on the result code; decide the loss from the ramp amount at submit when cash-book types become actions.

### TD-207: Trustee action thresholds and margins are constants; Fordefi outages re-queue every tick

- **Date:** 2026-12-09
- **Location:** `packages/worker/src/trustee_actions.rs` (`STALE_CREATING_SECS` 15 min, resource margin 20 %, fee margin 50 %) — Issue #2613.
- **Gap:** The stale-`creating` threshold and the simulation margins are not configurable. While Fordefi is unreachable, a `queued` action goes `queued → creating → queued` on every tick, adding two history rows each time. An expired action's Fordefi transaction is not cancelled in Fordefi.
- **Impact:** History noise during an outage; an expired transaction stays visible to approvers in Fordefi (approving it fails on chain).
- **Suggested fix:** env-configurable values; a `next_attempt_at` backoff as in deposit routing; abort the Fordefi transaction when an action expires.

### TD-206: Deposit routing thresholds are constants and `unknown` rows need a manual fix

- **Date:** 2026-12-04
- **Location:** `packages/worker/src/relayer/deposit_routing.rs` (`STALE_SENDING_SECS` 15 min, `STUCK_PENDING_SECS` 30 min) — Issue #2466.
- **Gap:** The stale-`sending` and stuck-`pending` thresholds are not configurable. An `unknown` routing (ambiguous send or a worker that died mid-send) is never re-sent: an operator reconciles it in the Fordefi console and updates the `deposit_routings` row by hand (to `pending` with the transfer id, or back to `new`).
- **Impact:** The stuck alert fires on every tick after 30 minutes; the clean deposit's voucher waits for the manual fix.
- **Suggested fix:** env-configurable thresholds; once Fordefi's repeat behaviour for an `x-idempotence-id` is confirmed (#2465), re-send `unknown` rows with the stored `idempotence_id` instead of alerting.

### TD-205: Intercepta KYT not-indexed retry state is in memory and pruned only by an answer

- **Date:** 2026-12-03
- **Location:** `shared::intercepta::InterceptaClient` (`not_indexed` map) — Issue #2407.
- **Gap:** the per-hash 409 retry state (first 409, next try due) lives in the worker process, and an entry leaves only when that hash gets its next answer (a result, another error, or a 409 after the window).
- **Impact:** a restart starts the window again for every pending deposit; a deposit that leaves the unverified queue mid-window without being screened again keeps a small entry until restart.
- **Suggested fix:** prune entries older than the window plus a few relayer ticks when one is inserted, if deposits can leave the queue unscreened.

### TD-204: Intercepta KYT on Stellar always asks for mainnet

- **Date:** 2026-12-03
- **Location:** `shared::intercepta::InterceptaKyt::new` (`chainId=stellar`) — Issues #2373, #2375; the test-environment switch and real run are #2421.
- **Gap:** the vendor guide lists only `stellar` mainnet (~60 days of history by hash), and the vendor has not said whether testnet is covered or under which `chainId`. The adapter has no setting for the Stellar network of Screen Transaction.
- **Impact:** a testnet chain switched to `CHAIN_<id>_KYT_PROVIDER=intercepta` is expected to get 404 (`unavailable`) for every deposit, so no deposit gets a voucher. The test environment's Stellar KYT must not be switched until the vendor answers.
- **Suggested fix:** once the vendor confirms testnet support, add a KYT-specific Stellar network setting (Stellar AML needs none: it has its own path since #2427) and switch the test environment by config.

### TD-203: Intercepta known-trait list is only what the trial key returned

- **Date:** 2026-12-02
- **Location:** `shared::intercepta::KNOWN_TRAITS` — Issue #2364.
- **Gap:** `INTERCEPTA_HARD_FAIL_TRAITS` is checked against the six trait names seen in the 2026-12 trial responses, not the vendor's full list (not published yet).
- **Impact:** a real vendor trait (e.g. a mixer or laundering trait) cannot be made hard-fail by config until its name is added in code; it still counts through `toxicScore`.
- **Suggested fix:** replace the list with the vendor's trait catalogue once received (epic #2361 open question 1).

### TD-202: Stellar screening can still be switched off

- **Date:** 2026-12-01
- **Location:** `shared::screening` (the `off` provider), `stellar_allow_candidates_sql` / `stellar_disallow_candidates_sql`, the API's Stellar voucher gate — Issues #2322, #2363, #2522.
- **Gap:** Since #2522 `intercepta` is the Stellar default and the relayer refuses `off` on every chain (deposit routing needs screening), but the `off` provider still parses and the on/off SQL variants and the startup warning from #2263 remain.
- **Impact:** dead code only: no served chain can run with screening `off`. The API still reads an `off` key for its gates, but the relayer for that chain does not start.
- **Suggested fix:** remove the `off` provider and the `kyt_gate` / `stellar_screened` branches (#2380).

### TD-200: MCP audit counts 0 result bytes for streamed (SSE) responses

- **Date:** 2026-11-23
- **Location:** `packages/mcp/src/http.ts` (`resultBytes` in the auth/audit middleware) — Issue #2158.
- **Gap:** `resultBytes` is the length of a buffered response body; a streamed (SSE) body has no known length and is recorded as 0. The audit `outcome` is `ok` or `error` by HTTP status; a JSON-RPC error inside a `200` is `ok` until tools report their rejection reason.
- **Impact:** Audit lines under-report size for streamed responses. Today the transport answers JSON, so nothing is streamed.
- **Suggested fix:** count bytes while streaming the body; map tool rejection reasons to `outcome` when the tools land (children of epic #2153).

### TD-201: MCP `deployment` reads only the first container and `matchLabels` selectors

- **Date:** 2026-11-23
- **Location:** `packages/mcp/src/k8s.ts` (Kubernetes adapter of `Cluster`) — Issue #2162.
- **Gap:** `image` is the first container's image of the Deployment template; the pod list uses only `spec.selector.matchLabels` (a Deployment selecting by `matchExpressions` alone fails to decode and is reported as `cluster_unavailable`).
- **Impact:** A service with a sidecar shows one image; a Deployment selecting by `matchExpressions` only makes every call that includes it fail. The argocd charts were not checked (no access from this task).
- **Suggested fix:** return every container's image; build the label selector from `matchExpressions` as well.

### TD-197: Audit-log rate fields and pre-rework registry snapshots still carry floored bps

- **Date:** 2026-11-20
- **Location:** `packages/api/src/routes/audit_log.rs` (`new_rate_bps`, `economics_rate_pct` through `ppm_to_bps_floor`), `packages/shared/src/loan_snapshot.rs` (`genesis_rate_ppm` / `current_rate_ppm` fallback) — Issue #2126.
- **Gap:** `EconomicsAmended` / `LoanRolledOver` audit rows still floor the ppm `new_rate` to whole bps and a 2-dp percent. Snapshot rows from earlier (pre-rework) LoanRegistry addresses are not backfilled with the ppm keys and keep the `bps × 100` fallback.
- **Impact:** Display only: no consumer reads the audit fields, and the API is scoped to the current registry (#1538). A fractional rate shows rounded down in the audit log.
- **Suggested fix:** Emit `new_rate` unfloored in the audit log when a consumer needs it; backfill old-registry rows only if they are ever served again.

### TD-196: Fee targets above the contract fee cap are never caught up

- **Date:** 2026-11-19
- **Location:** `packages/api/src/routes/waterfall.rs` (`fit_interest_to_fee_cap`), `docs/product-specs/yield.md` — Issue #2124.
- **Gap:** The registries cap `mgmt + perf + oet` at `max_fee_bps` of the interest paid. A loan whose fee rates exceed that cap every period has its excess moved to the vault coupon, so the unpaid mgmt/perf targets grow without bound and are never recovered.
- **Impact:** Treasury receives permanently reduced fees on such loans, and the vault coupon takes the difference.
- **Suggested fix:** Set fee rates at or below the cap at origination, or have the contracts allow carrying a fee deficit. Contracts are frozen, so this is a product decision.

### TD-192: The LP app's e2e test wallets share one flag but need a key per chain

- **Date:** 2026-11-18
- **Location:** `packages/frontend/src/wallet/stellar/config.ts`, `packages/frontend/src/wallet/evm/config.ts`, `scripts/e2e/lib/env.ts` — Issue #1968.
- **Gap:** `VITE_E2E_WALLET` turns on both the Stellar module and the EVM connector. A `--chains evm` stack sets it and keeps the apps on the standalone Stellar passphrase, but has no `E2E_WALLET_SECRET`, so the Stellar module's dynamic import rejects ("E2E_WALLET_SECRET is not") and the Soroban tab lists an **E2E test wallet** row that does nothing. A `--chains stellar` stack is unaffected (its EVM chain id is not `31337`).
- **Impact:** A console error and a dead row on the Soroban tab of an EVM-only stack; the EVM walk is unaffected.
- **Suggested fix:** Show each wallet row only when that chain's key is present, or give each chain its own flag.

### TD-191: The e2e stack patches pipeline-contracts' anvil values to read them from the env

- **Date:** 2026-11-18
- **Location:** `scripts/e2e/stack.ts` (`patchChainValues`, `EVM_ROLES`) — Issue #1966.
- **Gap:** `script/base/ChainValues.sol` at `3b74e98` hard-codes anvil's default-mnemonic accounts and mainnet USDC for chain `31337`. The contracts cache build rewrites those addresses to `vm.envAddress("E2E_EVM_<name>")` so a per-run mnemonic and the mock USDC can hold the roles.
- **Impact:** A ref that renames, adds or drops an anvil value stops the cache build until `EVM_ROLES` is updated; the cache directory is keyed by ref only, so a change to the patch itself needs the old `pipeline-contracts@<ref>` cache removed by hand.
- **Suggested fix:** Have pipeline-contracts read the anvil values (or all of them) from the env with the current addresses as defaults, then drop the patch.

### TD-144: Stellar deal-token polling fans out one `getEvents` request per 25 registered tokens

- **Date:** 2026-10-14
- **Location:** `packages/worker/src/indexer/stellar/poller.rs` (phase 2 of `poll`), `packages/worker/src/indexer/stellar/rpc.rs` (`get_events`) — Issue #1482.
- **Gap:** The DEBT/CARGO token set grows by two contracts per registered deal, and every poll asks `getEvents` for all of them, batched 25 contract ids per request.
- **Impact:** Requests per poll grow as `ceil(2N / 25)` for N deals (about 8 per ledger at 100 deals). Closed loans stay in the set forever.
- **Suggested fix:** Query CARGO movements through a topic filter on the factory address instead of per-token contract ids, and prune tokens of closed loans whose DEBT synced to 0.

### TD-129: EVM cumulative-repayment reconstruction mixes two points in time

- **Where:** `packages/worker/src/indexer/loan_mapper.rs` — `reconstruct_cumulative`.
- **Gap:** #1434 D3 replaced the removed `cumulativeRepaymentData()` eth_call with an
  off-chain reconstruction. Six of the seven `RepaymentData` fields accumulate from indexed
  `PaymentRecorded` / `PaymentUnrecorded` rows up to and including the event being
  processed, while `senior_principal_repaid` is overwritten from `MutableLoanData.repaid`,
  read block-pinned at the **end** of that block. Two `PaymentRecorded` logs in one block
  therefore leave the earlier event's snapshot with `senior_principal_repaid` already
  counting the later payment while the other six do not.
- **Why it stands:** the override is load-bearing. When `START_BLOCK` sits after a loan's
  first payments those rows are not in `contract_logs` at all, so the accumulation
  understates permanently; the on-chain read heals that. The other six fields have no
  on-chain source left to heal from — precisely the absence D3 works around. Reading
  `repaid` as-of-event rather than as-of-block is not expressible: `BlockId` is
  block-granular, so it would need trace-level or archive access.
- **Impact:** narrow — same-block multiple payments on one loan, reachable via batched
  calls. The EVM arm runs in no environment today (`CHAINS` is Stellar-only in both argocd
  files), so this is latent. Stellar is unaffected: it kept its on-chain
  `cumulative_repayment_data` getter and returns `Some(...)`.
- **Suggested fix:** if same-block multiples ever matter, drop the override and accept that
  a late `START_BLOCK` understates, or backfill the missing history once and keep the
  accumulation authoritative.

### TD-1: Lint command not yet configured

- **Date:** 2026-04-21
- **Location:** Root package.json, AGENTS.md
- **Gap:** No unified lint command across Rust (cargo clippy) and TypeScript (eslint). AGENTS.md references cargo clippy individually but no single `make lint` or script covers both.
- **Impact:** Agents cannot run a single lint step; minor friction.
- **Suggested fix:** Add a root `Makefile` or `justfile` with `lint` target calling both `cargo clippy --all -- -D warnings` and frontend eslint.

### TD-2: Architecture boundary linting not configured

- **Date:** 2026-04-21
- **Location:** packages/
- **Gap:** No automated enforcement of the layering model (worker must not import api, api must not import worker directly, etc.). Rust module visibility helps but is not sufficient.
- **Impact:** Dependency violations can creep in silently.
- **Suggested fix:** Evaluate `cargo deny` for dependency auditing; document module pub/priv visibility conventions in ARCHITECTURE.md.

### TD-3: Frontend component library not selected [RESOLVED-BY-DECISION 2026-10-28 / #1671]

- **Date:** 2026-04-21
- **Location:** packages/frontend
- **Gap:** Component library decision deferred (Shadcn/ui vs Radix UI primitives). package.json is empty of UI dependencies.
- **Impact:** Frontend sprint cannot begin without this decision.
- **Suggested fix:** Evaluate and select before first frontend feature implementation sprint.
- **Resolution (2026-10-28, #1671):** `@pipeline/ui` is the component library in practice (Button, StepRow, Modal primitives, theme tokens); no further selection needed.

### TD-4: MPC vendor not selected [RESOLVED-BY-DECISION 2026-10-28 / #1671]

- **Date:** 2026-04-21
- **Location:** packages/worker, docs/SECURITY.md
- **Gap:** Fireblocks vs BitGo RFI in progress. Worker cannot implement MPC signing until SDK is chosen.
- **Impact:** Loan disbursement, LP payout, and USYC rebalancing automation blocked.
- **Suggested fix:** Complete RFI, select vendor, add SDK dependency to worker Cargo.toml.
- **Resolution (2026-10-28, #1671):** Superseded by the BitGo/KMS direction tracked in #1318 / #1319; the open security work lives there.

### TD-5: Storybook preview imports theme.css only as a commented TODO [RESOLVED 2026-10-28 / #1671]

- **Date:** 2026-05-12
- **Location:** packages/ui/.storybook/preview.ts
- **Gap:** `src/styles/theme.css` does not exist yet; the import line is commented out with a TODO so `yarn storybook` works without the file. Once the theme issue lands, the comment must be enabled.
- **Impact:** Stories won't pick up design tokens until theme.css is created and the import is uncommented.
- **Suggested fix:** Enable the import in preview.ts when the Phase-3 theme/token issue lands.
- **Resolution (2026-10-28, #1671):** `packages/ui/.storybook/preview.ts` imports `../src/styles/theme.css` for real.

### TD-7: packages/frontend/tsconfig.tsbuildinfo not gitignored [RESOLVED 2026-10-28 / #1671]

- **Date:** 2026-05-12
- **Location:** packages/frontend/tsconfig.tsbuildinfo, .gitignore
- **Gap:** The `tsconfig.tsbuildinfo` build cache file is not listed in the root `.gitignore` or any package-level `.gitignore`. Git reports it as modified after every TypeScript build.
- **Impact:** The file can inadvertently be staged/committed, polluting history with binary build artifacts.
- **Suggested fix:** Add `**/tsconfig.tsbuildinfo` (or `tsconfig.tsbuildinfo`) to the root `.gitignore`.
- **Resolution (2026-10-28, #1671):** `git check-ignore packages/frontend/tsconfig.tsbuildinfo` matches and the file is not tracked.

### TD-6: No Foundation/Tokens Storybook story [RESOLVED 2026-11-18 / #1329]

- **Date:** 2026-05-12
- **Location:** packages/ui/src/foundation/
- **Gap:** There is no Storybook story that previews every `--color-pipeline-*`, `--text-pipeline-*`, `--radius-pipeline-*` token so reviewers can compare values to Figma visually. Deferred from Issue #41 to keep that issue tightly scoped to the `@theme` declaration.
- **Impact:** Token verification is manual (DevTools console); visual regression is invisible until a consuming component breaks.
- **Suggested fix:** Add a `Foundation/Tokens.stories.tsx` that renders color swatches, type ramp samples, and radius examples alongside the token names and expected values.
- **Resolution (2026-11-18, #1329):** `packages/ui/src/foundation/Tokens.stories.tsx` (`Foundation/Tokens`: `Colors`, `TypeRamp`, `Radii`) enumerates the tokens from the `@theme` block of `theme.css`.

### TD-100: Same-tab mock bridge not testable in jsdom

- **Date:** 2026-05-14
- **Location:** `packages/frontend/src/wallet/mock.ts` — `installSameTabMockBridge`
- **Gap:** jsdom's `localStorage` uses non-configurable property descriptors, so `localStorage.setItem` cannot be replaced via direct assignment or `vi.spyOn`. The bridge's patching behavior (dispatching `pipeline-mock:wallet` when a mock key is written from the DevTools console) cannot be verified in the vitest/jsdom test suite. Tests cover the observable result (hook re-renders when the custom event fires) but not the patch mechanism itself.
- **Impact:** The bridge works in real browsers (verified manually) but the unit-test coverage gap means a regression could slip through.
- **Suggested fix:** Add a Playwright/browser test in CI that opens the dev server, sets a mock key via DevTools evaluation, and asserts the UI updates without a reload. Alternatively, refactor the bridge to be injectable/mockable (e.g., accept a `storage` parameter in `installSameTabMockBridge` for test injection).

### TD-8: LoanMintedMapper does metadata fetch inside the indexer transaction, blocking forward progress on URI outage

- **Date:** 2026-05-22 (policy revised 2026-05-25)
- **Location:** `packages/worker/src/indexer/loan_mapper.rs` — `LoanMintedMapper::populate_details`, called from `index_once` inside `repo.pool.begin()` ... `tx.commit()`.
- **Gap:** Each `LoanMinted` event triggers (a) an `eth_call tokenURI(loanId)` and (b) an `https://` or `ipfs://` JSON fetch with 1s/5s/30s retry. The current policy is "never skip `loan_details`": any unrecoverable failure propagates out of `insert(...)`, the indexer's outer transaction rolls back, and the entire block range is retried on the next polling cycle. While the URI source is unavailable the indexer literally does not advance past the affected range — and because all event types share the same `index_once` transaction, deposit/withdrawal/staking indexing is also stalled.
- **Impact:** Strict consistency (every `contract_logs` LoanMinted has a matching `loan_details` row), at the cost of liveness. A prolonged IPFS gateway outage halts the indexer entirely. Operator mitigation: point `JOB_INDEXER_IPFS_GATEWAY_URL` at a private pinned gateway.
- **Suggested fix:** Lift the fetch out of the indexer transaction. The mapper writes only the `contract_logs` row (and enqueues a backfill record). A separate worker consumes the queue, performs `tokenURI` + fetch + upsert into `loan_details` with its own retry budget. The indexer always advances; `loan_details` arrives eventually. This is a meaningful change to the failure model — adopt it when the volume of `LoanMinted` events or the unreliability of the URI source justifies the engineering cost.

### TD-9: Outdated loans-data product spec — references non-existent on-chain reader

- **Date:** 2026-05-22
- **Location:** `docs/product-specs/loans-data.md`
- **Gap:** The spec documents a `LoanRegistry.getImmutable(loanId)` reader returning a Solidity `ImmutableLoanData` struct. Neither exists on the deployed `LoanRegistryUpgradeable` contract (verified — it inherits ERC-721 and exposes `tokenURI(uint256)` only; the immutable data lives in the off-chain JSON document `tokenURI` points at).
- **Impact:** New readers will trust the spec, look for `getImmutable`, find nothing, and either implement against a fictional ABI or get blocked. Issue #363 deliberately left the spec untouched (scope creep) and added the correct design in this tracker plus the active exec plan.
- **Suggested fix:** Rewrite the "ImmutableLoanData" section of `loans-data.md` to describe (1) the off-chain JSON schema fetched via `tokenURI(loanId)`, (2) the indexer's `loan_details` table materialisation, (3) ops query for failed fetches: `contract_logs LEFT JOIN loan_details WHERE event_name='LoanMinted' AND loan_details.loan_id IS NULL`. File a separate `documentation,backlog` Issue and link it here.

### TD-10: Extract Modal + Switch UI primitives into `@pipeline/ui`

- **Date:** 2026-05-25
- **Partially resolved 2026-08-25 (#1158):** `Switch` now lives in `@pipeline/ui` (design-exact library switcher) and `FirstConnectionModal` consumes it. The Modal/ModalOverlay half of this entry remains open.
- **Location:** `packages/frontend/src/components/FirstConnectionModal.tsx`
- **Gap:** The inline `Toggle` (Switch) component and the portal overlay pattern used by `FirstConnectionModal` are implemented inline with no reusable primitive in `@pipeline/ui`. If a second consumer needs a modal or toggle, it will duplicate the styles.
- **Impact:** Style drift risk if the design token values change (`#208000`, `rgba(56,55,53,0.18)`, scrim opacity) — two places must be updated. Low severity until a second consumer appears.
- **Suggested fix:** When a second modal or toggle consumer appears in the codebase, extract `Switch` (role="switch", off/on colour tokens) and `Modal` / `ModalOverlay` (portal + focus trap + scrim + `role="dialog"`) into `@pipeline/ui` and update all consumers.

### TD-11: Dual `@stellar/stellar-sdk` versions (15.1.0 direct + 14.4.3 via blend-sdk) [RESOLVED 2026-10-28 / #1671]

- **Date:** 2026-06-02
- **Location:** `packages/frontend/package.json`, `node_modules/@blend-capital/blend-sdk/node_modules/@stellar/stellar-sdk`
- **Gap:** `@blend-capital/blend-sdk@3.2.2` bundles its own `@stellar/stellar-sdk@14.4.3` in a nested `node_modules`, while the app directly depends on `15.1.0`. Two copies are shipped in the bundle. The Soroban RPC lifecycle in `blendPool.ts` uses the direct `15.1.0` import; blend-sdk uses its own `14.4.3` internally. There is no version conflict today — both resolve correctly via Yarn's hoisting — but bundle size increases and type mismatches are possible if the two diverge further.
- **Impact:** Mild bundle size increase from dual stellar-sdk copies. Low risk in practice since both packages use the SDK only internally and types are not shared across the boundary.
- **Suggested fix:** When blend-sdk releases a version that declares `@stellar/stellar-sdk@^15` as a peer/dependency range, upgrade blend-sdk and verify the direct install deduplications. Track with `yarn why @stellar/stellar-sdk` to confirm dedup. File a follow-up issue if that version ships.
- **Resolution (2026-10-28, #1671):** Only `@stellar/stellar-sdk@15.1.0` is installed for the app and `@blend-capital/blend-sdk` has no nested copy (the remaining nested `14.2.0` copies belong to `@trezor/*`).

### TD-12: `yarn workspace @pipeline/frontend lint` fails on `main` (Prettier drift in 11 files) [RESOLVED 2026-10-28 / #1671]

- **Date:** 2026-06-04
- **Location:** `packages/frontend/src` — 11 files including `StartHereCard.tsx`, `TopBar.test.tsx`, `WelcomeHeader.tsx`, `routes/index.tsx`, `routes/-index.test.tsx`
- **Gap:** The frontend lint script's Prettier check exits 1 on a clean `main` checkout — formatting drifted without the gate catching it (CI does not currently fail on it).
- **Impact:** The local lint gate is permanently red, so agents cannot use `lint` exit status as a pass/fail signal for their own changes; per-file checks are needed instead. New drift accumulates silently.
- **Suggested fix:** One-shot `prettier --write` pass over the workspace in a dedicated chore PR, then make CI run the same lint script so drift fails fast.
- **Resolution (2026-10-28, #1671):** `yarn workspace @pipeline/frontend lint` is clean on `main` ("All matched files use Prettier code style!").

### TD-14: Replace `STELLAR_VERIFIER_SECRET` with KMS/BitGo provisioning

- **Date:** 2026-06-11
- **Location:** `packages/api/src/config.rs`, `.env.example`
- **Gap:** The Stellar ed25519 signing key is provisioned via a flat `STELLAR_VERIFIER_SECRET` env var (Strkey `S…` seed in plaintext). For production this should be backed by KMS or BitGo key management, mirroring the EVM `SIGNER_KEY` path.
- **Impact:** The seed is exposed in environment configuration; key rotation requires a restart. Acceptable for the initial iteration (Issue #555), not for mainnet production use.
- **Suggested fix:** Introduce a per-chain `CHAIN_<id>_STELLAR_VERIFIER_SECRET` var alongside a KMS/BitGo integration path (matches the future per-chain naming scheme for mainnet).

### TD-15: `STELLAR_VERIFIER_SECRET` is chain-agnostic (flat)

- **Date:** 2026-06-11
- **Location:** `packages/api/src/config.rs`
- **Gap:** A single `STELLAR_VERIFIER_SECRET` is shared across all Stellar chains. If testnet and mainnet ever need different signing keys (e.g., after a `set_verifier` rotation on one but not the other), the config cannot express that.
- **Impact:** On-chain verifier rotations must be applied atomically to all chains simultaneously if the flat var is used.
- **Suggested fix:** Rename to `CHAIN_<id>_API_STELLAR_VERIFIER_SECRET` per chain. Track against TD-14 above.

### TD-16: Stellar `lp_profiles` whitelist path not seeded [RESOLVED 2026-06-15 / #562]

- **Date:** 2026-06-11
- **Location:** `packages/shared/src/kyc_repo.rs`, `is_on_chain_allowed`
- **Gap:** `is_on_chain_allowed` runs identical SQL for Stellar and EVM (Decision #4 in exec plan #555). Stellar voucher requests will 403 until `lp_profiles` rows exist for the wallet on the Stellar chain. No tooling or migration seeds those rows.
- **Impact:** Stellar voucher signing is technically implemented but operationally inert until an ops process or separate Issue populates `lp_profiles` for Stellar wallets.
- **Resolved by #562:** Issue #562 added `KycRepo::populate_profiles_from_deposits_stellar` (case-sensitive Strkey insert) and `fetch_profiles_to_allow_stellar` (case-sensitive lookup, no Crystal gate). The Stellar relayer job calls them every cycle so `lp_profiles` is now seeded the same way the EVM path seeds itself.

### TD-17: Stellar relayer signer is a plaintext `S…` seed

- **Date:** 2026-06-15
- **Location:** `packages/worker/src/relayer/config.rs::StellarRelayerSettings`, `.env.example::CHAIN_<id>_RELAYER_STELLAR_SIGNER_SECRET`
- **Gap:** The Stellar relayer's ed25519 signing key is provisioned via a flat `CHAIN_<id>_RELAYER_STELLAR_SIGNER_SECRET` env var (Strkey `S…` seed in plaintext). Parallel to TD-14 (the API voucher key). For production this should be backed by KMS or BitGo key management, mirroring the EVM `SIGNER_KEY` path.
- **Impact:** The seed is exposed in environment configuration; key rotation requires a restart. Acceptable for the initial iteration (Issue #562), not for mainnet production use. The relayer signer also holds the `executor` role on the access-manager, so a leak lets an attacker whitelist arbitrary addresses.
- **Suggested fix:** Introduce a KMS-backed signer behind the `StellarRelayerSettings.signing_key` field (e.g. fetch the seed from AWS KMS at startup). Pair with TD-14 in a single migration if possible.

### TD-13: CI does not run the frontend unit test suite (vitest) [RESOLVED 2026-10-19 / #1579]

- **Date:** 2026-06-04
- **Location:** `.github/workflows/` — Lint workflow runs docs lint, Rust clippy, TS typecheck; Tests workflow runs Rust unit tests only
- **Gap:** `yarn workspace @pipeline/frontend test` (778 vitest tests) is not executed by any CI check, so PRs can merge with a red frontend suite.
- **Impact:** Already happened: #476 (PR #488) merged green CI but broke `src/routes/-index.test.tsx` ("clicking Sell navigates…") — tracked as Issue #492. Regressions surface only when someone runs the suite locally.
- **Suggested fix:** Add a frontend-tests job (`yarn workspace @pipeline/frontend test --run`) to the Tests workflow and make it a required check.
- **Resolution (2026-10-19, #1579):** CI runs the JS unit suites: `.github/workflows/tests.yml` executes `yarn workspace @pipeline/frontend test`, `@pipeline/wallet-connect test` and `@pipeline/trustee test`.

### TD-18: Stellar price-poller uses Utc::now() instead of canonical ledger close-time

- **Date:** 2026-06-16
- **Location:** `packages/worker/src/price_poller/stellar/poller.rs` — `StellarPricePoller::fetch_share_price`
- **Gap:** `simulateTransaction` returns the `latestLedger` sequence but not its close-time. The current implementation uses `Utc::now()` at sample time, introducing at most `poll_interval_secs` (≤60s) skew relative to the actual ledger close-time.
- **Impact:** The `block_timestamp` column for Stellar rows in `share_prices` is wall-clock sample time rather than ledger close-time. The skew is well below the API's hour/day bucketing granularity — no user-visible impact at current polling cadences. Exact timestamps matter if sub-minute granularity is ever needed.
- **Suggested fix:** Fetch the canonical ledger close-time via `getLedgerEntries(LedgerHeader)` using the `latestLedger` sequence returned by simulate. This adds one extra RPC round-trip per poll tick. Implement when downstream consumers require exact-to-the-ledger timestamps.

### TD-19: StepRow still uses raw className override instead of Button size="compact" [RESOLVED 2026-10-26 / #1331]

- **Date:** 2026-06-18
- **Location:** `packages/ui/src/components/StepRow/StepRow.tsx` (~lines 170–178)
- **Gap:** `StepRow` uses `className="!h-8 ..."` to override the `primary-dark` button height.
  Issue #608 introduced a first-class `size="compact"` prop on `Button` — `StepRow` should
  migrate to that prop for consistency and to remove the raw `!important` override.
- **Impact:** No user-visible regression; purely a code-quality inconsistency between two call
  sites of the same component.
- **Suggested fix:** Replace `className="!h-8 ..."` in `StepRow.tsx` with `size="compact"` on
  the `Button` prop; adjust any test assertions that relied on the className value directly.
- **Resolution (2026-10-26, #1331):** `StepRow` now renders `Button variant="primary-dark" size="compact" className="w-22"`; compact supplies the 32px height.

### TD-20: `ConnectChooserModal` is dead code — superseded by `ConnectWalletModal` [RESOLVED 2026-10-19 / #1579]

- **Date:** 2026-06-18
- **Location:** `packages/frontend/src/components/ConnectChooserModal.tsx` (and its test)
- **Gap:** `ConnectChooserModal` is no longer imported from any non-test production file since `ConnectWalletModal` replaced it (Issue #558). Its own test file exercises it in isolation only.
- **Impact:** Dead code accumulates maintenance overhead; any future token or style changes must be applied in two places.
- **Suggested fix:** Delete `ConnectChooserModal.tsx` and `ConnectChooserModal.test.tsx` after confirming via `grep -rn ConnectChooserModal` that no production import exists. Update the `ConnectWalletModal.tsx` JSDoc comment that still references it.
- **Resolution (2026-10-19, #1579):** `ConnectChooserModal` and its test no longer exist under `packages/frontend/src/components/`.

### TD-22: Active-chain `isConnected` derivation is duplicated across three files

- **Date:** 2026-06-19
- **Location:** `packages/frontend/src/api/useRequests.ts`, `packages/frontend/src/routes/transactions.tsx`, `packages/frontend/src/components/RecentActivityCard.tsx`
- **Gap:** The three-line active-chain `isConnected` derivation (`kind === "stellar" ? isStellarConnected : isEvmConnected`) was intentionally inlined at the two render sites (Issue #644 Option A) to keep the bug fix minimal and low-risk. It now exists in three places.
- **Impact:** Any future change to chain-selection logic (e.g. a third chain) must be applied in three places.
- **Suggested fix:** Extract a small `useActiveChainConnection()` hook (e.g. in `packages/frontend/src/wallet/`) returning `{ kind, isConnected, address }` and have all three files consume it.

### TD-23: `discover_pending_stellar` SQL has no automated coverage; silent-failure mode [PARTIALLY REALIZED 2026-06-23] [RESOLVED 2026-11-03 / #1793]

- **Resolved:** obsolete: Stellar Phase 4 deleted by #1793.

- **Date:** 2026-06-22 (incident 2026-06-23)
- **Location:** `packages/shared/src/yield_mint_outbox_repo.rs` — `YieldMintOutboxRepo::discover_pending_stellar`
- **Gap:** The Stellar discovery query is the one piece of the yield-mint phase (Issue #683) with zero automated coverage — the project's no-DB-test rule precludes a unit test, and the orchestration tests exercise the trait surface via an in-memory store, not the SQL. Its correctness depends on an invisible coupling to the indexer's stored `PaymentRecorded` `params` shape and the loan-registry `C…` strkey in `contract_logs.contract_address`.
- **What happened (2026-06-23):** the coupling broke exactly as predicted. The original SQL read `repayment_id` from **top-level** `params->>'repayment_id'`, derived from reading only the raw parser (`indexer/stellar/loan_registry_parsers.rs`). But the indexer also runs `LoanEventMapper` enrichment (`indexer/loan_mapper.rs:448-465`) which nests it under `params->'event'`. Discovery inserted `repayment_id = NULL` → `null value in column "repayment_id" ... violates not-null constraint`, aborting every relayer cycle. Fixed by switching both `repayment_id` references to `params->'event'->>'repayment_id'` (now identical to EVM `discover_pending`). Not silent in the end (NOT-NULL caught it) — but only because the column happens to be NOT NULL; a nullable column would have silently never minted.
- **Impact:** Still no regression guard. A future change to the indexer's JSON path or address format would re-break discovery with no test catching it.
- **Suggested fix:** Add a DB-backed (or fixture-driven `contract_logs` → outbox) integration test that inserts a `PaymentRecorded` row in the indexer's exact enriched shape and asserts a pending outbox row is discovered with non-null `loan_id`/`repayment_id`. Gate it to skip gracefully when no test DB is available, matching the existing `discover_*` test convention.
- **Dedup note:** post-fix, `discover_pending_stellar` is byte-identical to `discover_pending` (only the caller's `contract_address` bind value differs). Candidate to collapse into one method; kept separate for now (deliberate choice 2026-06-23) — fold into the integration-test work above.

### TD-24: `confirm_submitted_stellar` NULL `tx_hash` branch is a perpetual no-op [RESOLVED 2026-11-03 / #1793]

- **Resolved:** obsolete: Stellar Phase 4 deleted by #1793.

- **Date:** 2026-06-22
- **Location:** `packages/worker/src/relayer/stellar/yield_mint.rs` — `confirm_submitted_stellar`, the `row.tx_hash` `None` arm
- **Gap:** A `submitted` row with `tx_hash IS NULL` logs an error and `continue`s every cycle with no path to resolution. Unreachable today (the Stellar `mark_submitted_stellar` always sets `tx_hash`), so it is defensive-only — not a live bug.
- **Impact:** If the invariant is ever broken, the row sticks in the active set forever, re-logging an error each cycle, never failing out for operator review.
- **Suggested fix:** Change the branch to `mark_failed(&key, "submitted row missing tx_hash")` so the row leaves the active set and surfaces for operator review instead of looping.

### TD-26: Loan Book table rows missing Figma-specified `border-radius: 4px`

- **Date:** 2026-07-01
- **Location:** `packages/frontend/src/components/dashboard/LoanBookTable.tsx` (`DesktopTable`)
- **Gap:** Figma node 3704:1095 (`.row`) specifies `border-radius: var(--radius-radius-l, 4px)` on each row. The HTML table rendering model does not support `border-radius` on `<tr>` elements — browsers ignore it. The value exists in the design system as `--radius-pipeline-card: 4px` but cannot be applied to a semantic `<table>/<tr>` structure.
- **Impact:** Cosmetic only — row corners are square instead of 4px rounded as in Figma. No functional or accessibility impact.
- **Suggested fix:** If the rounded corners are required, replace the semantic `<table>` with a `<div>`-based grid layout (role="table", role="row", role="cell" for accessibility). This is a layout restructure, not a one-liner, and should be a separate issue.

### TD-25: Duplicated Soroban simulate-fee constant (`SIM_FEE` vs `VIEW_PRECHECK_FEE`) [RESOLVED 2026-11-03 / #1793]

- **Resolved:** obsolete: Stellar Phase 4 deleted by #1793.

- **Date:** 2026-06-22
- **Location:** `packages/worker/src/relayer/stellar/yield_mint.rs` (`SIM_FEE = 1_000_000`), `packages/worker/src/relayer/stellar/whitelist.rs` (`VIEW_PRECHECK_FEE = 1_000_000`)
- **Gap:** Two modules define differently-named constants for the same concept (the simulate-only fee that is never charged), with identical values. Issue #683 created `relayer/stellar/sim_decode.rs` as the shared simulate home but left the fee constant duplicated to avoid touching the stable whitelist module.
- **Impact:** No bug today (values match). Drift risk: a future change to one is silently not reflected in the other.
- **Suggested fix:** Move the simulate fee into `sim_decode.rs` (e.g. `pub const SIMULATE_FEE: u32 = 1_000_000;`) and point both `whitelist.rs` and `yield_mint.rs` at it; reconcile the two names.

### TD-27: Panel D (Yield History) lacks by-source / T-bill / decomposed-trailing series

- **Date:** 2026-07-01
- **Location:** `packages/frontend/src/components/dashboard/YieldHistoryPanel.tsx`, `useYieldHistoryPanel.ts`
- **Gap:** Three of the four series described in the original #715 spec are NOT served by
  the API despite that issue being closed: (a) cumulative PLUSD minted split by source
  (loan-repayment vs T-bill); (b) real-time T-bill accrual (rolling since last weekly USYC
  distribution); (c) trailing-30d yield split into loan-yield vs T-bill contributions.
  `GET /v1/stats/yield` returns only a single blended `accrued` series and a blended `apy`.
  Backend follow-up issue: **#738**. Seams are clearly labelled with `TODO(#738)` comments.
- **Impact:** Dashboard shows blended cumulative yield and blended APY only; the by-source
  breakdown promised in the Figma spec is not shown.
- **Suggested fix:** Land #738 (backend endpoint delivering decomposed APY + by-source accrued),
  then wire the new series into `useYieldHistoryPanel` and `YieldHistoryPanel`.

### TD-28: YieldBarChart has no hover/tooltip interaction

- **Date:** 2026-07-01
- **Location:** `packages/frontend/src/components/dashboard/YieldBarChart.tsx`
- **Gap:** The home chart (`PortfolioPlaceholderCard`) supports hover → vertical cursor line +
  tooltip. `YieldBarChart` is v1 only (no hover), mirroring the deferred touch interaction
  in the home chart.
- **Impact:** Users cannot inspect individual bar values on the Yield History chart.
- **Suggested fix:** Add `onPointerMove` / `onPointerLeave` and a floating tooltip component
  to `YieldBarChart` when the interaction UX is prioritised (follow-up issue under epic #712).

### TD-29: Footer nav links are placeholder stubs — real URLs not yet wired

- **Date:** 2026-07-01
- **Location:** `packages/frontend/src/components/Footer.tsx` — `FOOTER_LINKS` const
- **Gap:** All five footer links (Docs · White Paper · GitHub · X (Twitter) · Telegram) are rendered with `href="#"` and `aria-disabled="true"`. No real URLs were available at the time of implementation (Issue #746, Open Question 1 resolved as "stub for now"). The links do not navigate.
- **Impact:** Footer is presentationally complete but not functionally wired. No broken/misleading destinations ship; the links simply do nothing.
- **Suggested fix:** Once the real URLs are confirmed (e.g. `https://docs.pipeline.one/`, White Paper PDF, GitHub org link, X profile, Telegram channel), update the `href` values in `FOOTER_LINKS`, remove `aria-disabled="true"`, add `target="_blank" rel="noopener noreferrer"`, and remove this entry.

### TD-30: `fetch_unverified_transfers` is not chain-scoped [RESOLVED 2026-11-27 / #2260]

- **Resolved:** the unscoped fetch is deleted; the EVM Crystal step uses `fetch_unverified_transfers_for_chain` with its own chain, and `CHAIN_<id>_CRYSTAL_BLOCKCHAIN` overrides the global `CRYSTAL_BLOCKCHAIN`. The original entry follows.

- **Date:** 2026-07-06
- **Location:** `packages/shared/src/kyc_repo.rs` — `fetch_unverified_transfers`
- **Gap:** The original (EVM/Crystal) `fetch_unverified_transfers` selects unscreened
  `DepositRequested`/`WithdrawalRequested` rows across **all** chains (no `chain_id` filter).
  In a mixed EVM+Stellar deployment an EVM relayer could pick up Stellar rows (and would
  lowercase their case-sensitive Strkey addresses). The new Stellar Elliptic phase uses a
  chain-scoped `fetch_unverified_transfers_for_chain`, so Stellar is safe; the EVM path
  should be scoped too.
- **Impact:** Latent cross-chain screening in mixed deployments; no impact in single-chain
  or EVM-only deployments today.
- **Suggested fix:** Add a `chain_id` parameter/filter to `fetch_unverified_transfers` and
  pass the EVM relayer's `chain_id`, mirroring `fetch_unverified_transfers_for_chain`.

### TD-31: KYT disallow is DB-only on both chains (no on-chain deauthorize) [RESOLVED 2026-11-27 / #2264]

- **Resolved:** both disallow passes go through `packages/worker/src/relayer/revoke.rs`. It checks on-chain access, submits `WhitelistRegistry.disallow` (EVM) or `set_authorized(addr, false)` (Soroban), and sets `on_chain_allowed = FALSE` only once access is confirmed gone; a failed submission is retried after a per-wallet in-memory backoff (#2298). Candidates are every `kyt_status = 2` profile whatever its flag, so rows the old DB-only pass already cleared are revoked too, at the cost of one view call per KYT-failed profile per tick. The original entry follows.

- **Date:** 2026-07-06 (widened to EVM 2026-10-08)
- **Location:** the disallow passes of `packages/worker/src/relayer/stellar/whitelist.rs` (`phase_sync_whitelist_stellar`) and `packages/worker/src/relayer/evm/whitelist.rs` (`phase_sync_whitelist_evm`)
- **Gap:** When a profile becomes KYT-failed (`kyt_status = 2`), the relayer sets
  `on_chain_allowed = FALSE` in the DB but submits no on-chain revocation. Stellar has no
  `set_authorized(addr, false)` path; EVM does not call `WhitelistRegistry.disallow`, although
  the relayer's `WHITELIST_MANAGER_ROLE` covers it. The EVM pass mirrors the Stellar one
  deliberately (`docs/exec-plans/active/evm-relayer-v5.md`). A previously authorized, now-sanctioned
  wallet keeps on-chain access until an admin revokes it.
- **Impact:** Automated relayer does not revoke on-chain access on a KYT failure; requires a
  manual/admin revocation flow (same as EVM).
- **Suggested fix:** Add a `set_authorized(addr, false)` submission path to `StellarWhitelister`
  (and the EVM equivalent) and wire the disallow pass to it, or formalise the separate admin
  revocation flow for both chains.

### TD-32: Trustee app duplicates env-accessor + Docker entrypoint plumbing with the LP app

- **Date:** 2026-07-07
- **Location:** `packages/trustee/src/lib/env.ts`, `docker/trustee/entrypoint.sh`
- **Gap:** Issue #777 scaffolds `packages/trustee` as a thin app that imports `@pipeline/ui`
  only. Its runtime-env accessor (`readString`/`readNumber` pattern) and Docker entrypoint
  (`jq`-built `window.__ENV__` writer) are copy-pasted from `packages/frontend`, not shared.
  The wallet/API client/formatter extraction into a shared package is the explicit scope of
  the epic #775 follow-up sub-issue #778.
- **Impact:** Two copies of the same env-accessor shape to keep in sync until #778 lands;
  low risk since the trustee surface is currently a single key (`VITE_API_BASE_URL`).
- **Suggested fix:** When #778 extracts shared frontend code, fold the env-accessor pattern
  (or a shared factory for it) and the entrypoint script generation into the shared package
  so both apps consume one implementation.

### TD-33: Trustee eslint config omits the wallet/api import-restriction blocks [RESOLVED 2026-07-08 / #791]

- **Date:** 2026-07-07
- **Location:** `packages/trustee/eslint.config.js`
- **Gap:** `packages/frontend/eslint.config.js` has `no-restricted-imports` blocks confining
  wagmi/viem/AppKit/react-query/Stellar SDK imports to `src/wallet/**` and `src/api/**`, plus
  a `no-restricted-globals` guard on bare `fetch`. The trustee scaffold has none of these
  because those modules do not exist there yet (Issue #777 imports `@pipeline/ui` only, no
  wallet/api deps).
- **Impact:** None today — there is nothing in `packages/trustee` for the guards to protect.
  Adding wallet/API deps directly (bypassing #778's shared extraction) would go unguarded.
- **Resolved by #791:** the sign-in flow landed the wallet-connect slice as the new
  `@pipeline/wallet-connect` shared package (not trustee-local files), so the trustee itself
  never imports wagmi/viem/AppKit/Stellar SDKs directly — `packages/trustee/eslint.config.js`
  now has an unconditional `no-restricted-imports` block for those packages (no carve-out
  needed, since no legitimate trustee file imports them) plus a `no-restricted-globals` guard
  confining bare `fetch` to `src/api/**` (`apiFetch` in `src/api/client.ts`, which injects the
  bearer token). `@pipeline/wallet-connect` has its own equivalent boundary scoped to its
  `src/evm/**`/`src/stellar/**` modules.

### TD-34: Trustee sign-in "Connect Wallet" button is a documented no-op [RESOLVED 2026-07-08 / #791]

- **Date:** 2026-07-08
- **Location:** `packages/trustee/src/components/SignInCard.tsx`
- **Gap:** Issue #787 ships the sign-in gate UI only (Figma node `4174-31660`). The
  "Connect Wallet" button's `onClick` performs no network call, no wallet-connect flow, and
  no redirect — it is a `// TODO(#778)` stub. There is no auth/session/wallet layer in
  `packages/trustee` yet (that extraction is #778), and spec #453 explicitly puts
  Authentication / 2FA / operator onboarding out of scope.
- **Impact:** The sign-in screen is visual-only; navigating to `/sign-in` does not gate any
  other route today (no route guard exists), and clicking Connect Wallet does nothing
  observable. Acceptable for a UI-only issue; would be a real gap if shipped as the only
  auth surface.
- **Resolved by #791:** `SignInCard` now calls `useTrusteeSession().signIn()`, which drives
  wallet-connect → `GET /v1/auth/challenge` → sign → `POST /v1/auth/verify` → stores the JWT in
  `sessionStorage` → redirects to `/`. A `401` renders as an inline "not authorized" error on
  the card. `TrusteeShell` now gates every route (`RouteGate`): unauthenticated → `/sign-in`,
  authenticated on `/sign-in` → `/`.

### TD-35: `@pipeline/wallet-connect` duplicates rather than moves the LP wallet-connect slice

- **Date:** 2026-07-08
- **Location:** `packages/wallet-connect/src/{evm,stellar}/*`, `packages/frontend/src/wallet/*`
- **Gap:** #791 extracted a minimal wallet-connect slice (connect/disconnect, address, the
  picker modal, provider mounting, plus net-new `signMessage`) into a new shared package
  per the exec plan's approach (a), but **copied** rather than **moved** the LP's
  `evm/{chain,config,mock}.ts`, `stellar/{chain,config,connectionStore,mock}.ts`,
  `ConnectModalProvider.tsx`/`ConnectModalContext.ts`, and `ConnectWalletModal.tsx` (plus the
  `connect-hero-ship.webp` asset) rather than re-pointing the LP app's imports at the new
  package. The exec plan's fallback path ("If moving risks LP regressions within this issue's
  blast radius, copy the minimal slice and log the duplication as tech-debt for #778") was
  taken to keep #791's blast radius scoped to the Trustee app and avoid touching LP import
  sites/tests under this issue.
- **Impact:** Two copies of connect/disconnect/config/mock logic for EVM and Stellar chain +
  wallet plumbing exist today (LP-owned in `packages/frontend/src/wallet`, shared in
  `packages/wallet-connect`). They are behaviourally identical at the point of the copy but
  will drift if one is changed without the other (e.g. a `useEvmWallet` bugfix). The LP app
  does **not** yet consume `@pipeline/wallet-connect` — it still owns its terms-gate-coupled
  `WalletGateProvider`/`useTermsAcknowledgement` wiring, which `@pipeline/wallet-connect`
  deliberately decouples from (see the package's `WalletGateContext.ts`).
- **Suggested fix:** #778 (shared wallet/api extraction, currently `backlog`) should re-point
  `packages/frontend`'s imports at `@pipeline/wallet-connect` for the overlapping surface
  (connect/disconnect, address, connectors, the connect modal, `signMessage`) and delete the
  LP-local duplicates, keeping only genuinely LP-specific code (`WalletGateProvider`, the
  deposit/withdraw/stake contract hooks, the terms-acknowledgement flag) in
  `packages/frontend/src/wallet`.

### TD-36: Trustee sidebar nav badges have no backend count source [RESOLVED 2026-11-16 / #1350]

- **Date:** 2026-07-08
- **Location:** `packages/trustee/src/lib/nav.ts` (`TrusteeNavItem.badgeCount`), `packages/trustee/src/components/TrusteeSidebar.tsx` (`NavBadge`)
- **Gap:** The Figma design (node `4116:8855`) shows count badges on Origination (1), Loans
  (4), and Cash Management (3) — presumably counts of pending/actionable items per section.
  The backend source now exists (`GET /v1/attention-counts`, #1864); the frontend wiring is #1350.
  Until then issue #786 omits the numbers entirely rather than deriving them client-side. The badge slot (`NavBadge`) is built and renders nothing when
  `TrusteeNavItem.badgeCount` is `undefined`, ready to light up once a real count exists.
- **Impact:** The sidebar under-represents the Figma mock (no badges) until a backend source
  lands; no functional impact, just a deferred visual/product feature.
- **Resolved:** Badges are wired to `GET /v1/attention-counts` via `useNavBadgeCounts`.
- **Suggested fix:** In #1350, populate `badgeCount` on the relevant `TRUSTEE_NAV_ITEMS`
  entries from `GET /v1/attention-counts` (via a query hook passed into
  `TrusteeSidebar`/`NavItem`, not a hardcoded value).

### TD-37: Trustee sidebar has no mobile/responsive behavior

- **Date:** 2026-07-08
- **Location:** `packages/trustee/src/components/TrusteeSidebar.tsx`
- **Gap:** Issue #786 implements the Figma sidebar (node `4116:8855`) as desktop-only: a fixed
  320px `<aside>` with no collapse, drawer, or off-canvas behavior below any breakpoint. The
  Figma frame itself is desktop-only, so there is no design reference for mobile yet.
- **Impact:** On narrow viewports the fixed 320px sidebar competes with the main content area
  for space; there is no hamburger/collapse affordance to reclaim it.
- **Suggested fix:** Once a mobile nav design exists (own Figma frame), add a breakpoint-gated
  collapse/off-canvas variant, likely mirroring the LP app's `MobileNavMenu` pattern
  (`packages/frontend/src/components/MobileNavMenu.tsx`).

### TD-38: Trustee `formatCompactUsd`/`formatFullUsd` duplicate the LP frontend's money formatters

- **Date:** 2026-07-08
- **Location:** `packages/trustee/src/utils/formatUsd.ts` vs.
  `packages/frontend/src/utils/formatCompactUsd.ts` / `packages/frontend/src/lib/usdc.ts`
- **Gap:** Issue #797 needed trustee-local money formatters for the Overview page's Capital
  Allocation card, but the trustee app deliberately does not depend on `@pipeline/frontend`
  (epic #775 keeps the two apps separate) and has no shared formatting package to pull from.
  The result is two near-identical `formatCompactUsd` implementations (trustee's trims
  trailing decimal zeros to match the Figma legend precision; the LP one always shows one
  decimal) plus a second `formatFullUsd` port of the LP whole-dollar formatter.
- **Impact:** Low today (small, well-tested pure functions) but any future rounding/precision
  fix has to be applied in both places.
- **Suggested fix:** If a third consumer needs the same formatting, extract a shared
  `@pipeline/format` (or similar) package both `frontend` and `trustee` can depend on, rather
  than depending on either app package directly.

### TD-39: Capital Allocation bar has no real proportions (bucket percentages not served)

- **Date:** 2026-07-08
- **Location:** `packages/trustee/src/components/CapitalAllocationCard.tsx`
- **Gap:** The Figma design for the Overview page's Capital Allocation card (node `4116:8934`)
  shows a proportionally-filled segmented bar with per-bucket percentages (7% / 4% / 1% / 83% /
  4%). `GET /v1/capital-allocation` serves only bucket values + `total`, no percentage/proportion
  fields, and computing `bucket/total` client-side is forbidden by the project rule [no
  frontend-computed metrics]. Issue #797 (human-confirmed decision, 2026-07-08) ships an inert,
  equal-width placeholder bar instead — styled per Figma's segment colours but not driven by
  real data.
- **Impact:** The bar does not visually communicate the actual allocation split; only the
  legend's dollar values are real. Cosmetic only — no correctness risk since no percentage is
  claimed anywhere in the UI.
- **Suggested fix:** Once the backend serves either the raw proportions or `total` is populated
  reliably enough that a server-computed percentage field can be added to the response, wire the
  bar's segment widths to that field (still not computed client-side).

### TD-40: Trustee Overview drift text + provenance chips are static mock strings [RESOLVED 2026-10-28 / #1671]

- **Date:** 2026-07-09
- **Location:** `packages/trustee/src/components/CapitalAllocationCard.tsx`
- **Gap:** Issue #807 adds the reconciliation drift header
  ("RECONCILES TO PLUSD BACKING · DRIFT < 0.01%") and the 4 provenance chips ("on-chain balance ·
  current block", "Relayer API · refreshed 2m ago", "Trustee feed · reconciled today", "stale
  values are labeled inline") as hard-coded mock text — neither is backed by any API field.
  `GET /v1/capital-allocation` has no drift/provenance data at all.
- **Impact:** The values are always identical regardless of actual reconciliation state; if the
  real drift ever exceeded 0.01% or a data source actually went stale, the UI would not reflect
  it. Cosmetic/interim only — explicitly authorised by the requester as static mock chrome (#807),
  not a silent correctness bug.
- **Suggested fix:** Wire to real provenance/drift data once the backend serves it — e.g. a
  drift percentage field plus per-source last-updated timestamps/status — and replace the static
  strings and `PROVENANCE_CHIPS` config with data-driven rendering.
- **Resolution (2026-10-28, #1671):** The static drift header and provenance chips are gone from `CapitalAllocationCard.tsx`; `-CapitalAllocationCard.test.tsx` asserts they are not rendered.

### TD-41: Trustee Capital-Wallet balance is a client-side interim source + client-side total sum + client-side legend percentages + client-side proportional bar

- **Date:** 2026-07-09 (extended same-day, PR #811 review follow-up)
- **Location:** `packages/trustee/src/api/useUsdcCustodyBalance.ts`,
  `packages/trustee/src/components/useCapitalAllocationCard.ts`,
  `packages/trustee/src/components/CapitalAllocationCard.tsx`,
  `packages/wallet-connect/src/stellar/sacBalance.ts`
- **Gap:** Issue #805 reads the Capital Wallet bucket's USDC balance directly from the Stellar
  contract (`usdc.balance(ENV.STELLAR_USDC_CUSTODY_ID)` via the new shared
  `@pipeline/wallet-connect` `getSacBalance` helper) as an interim substitute for the backend
  `capital_wallet` bucket, which `GET /v1/capital-allocation` still serves as `null`
  (`packages/api/src/routes/capital_allocation.rs` has not indexed it). Four client-side
  behaviors stem from this, all deliberate and guarded:
  1. The Capital Wallet legend value prefers the backend bucket but falls back to this on-chain
     read.
  2. The displayed total is a client-side sum (`backend total + on-chain balance`), added ONLY
     while the backend bucket is `null` (double-count guard).
  3. **Scope addition (human, Figma node `4116:8961`):** each legend row also shows
     `bucket_value ÷ displayed_total` rounded to the nearest whole percent (or `"< 1%"` for a
     strictly-positive sub-1% share, per a same-day PR #811 review follow-up) — a client-computed
     percentage, explicitly requested to reverse TD-39's "no client-computed percentages"
     deferral now that the on-chain-augmented total is considered authoritative enough to divide
     by. Percentages are independently rounded per bucket and NOT normalized to sum to 100.
  4. **Review follow-up (human, PR #811):** the previously-inert, equal-width allocation bar
     (TD-39) now sizes each segment's width to that bucket's EXACT (unrounded) share of the same
     displayed total (`row.barFraction`) — a second, related client-computed proportion, using
     the raw fraction (not the rounded percent text) so segments sum to ~100%. A bucket with an
     unknown value/total renders no segment.
- **Impact:** None of this is fabricated data — all four behaviors sum/divide two or more
  real, authoritative sources (backend response + live on-chain read) — but it is arithmetic the
  backend should eventually own outright once `capital_allocation.rs` indexes `capital_wallet`
  and (if ever added) serves a proportion/percentage field. Until then, the total, every bucket's
  percentage, and every bar segment's width silently change if either source's shape changes
  (e.g. decimal scale), since the trustee performs the conversion (`sacRawToDisplay`-style
  7-decimal → human-unit string, duplicated locally per TD-38's precedent since the trustee
  cannot depend on `@pipeline/frontend`).
- **Suggested fix:** Remove `useUsdcCustodyBalance` and the total-sum/percentage/bar-fraction
  computation logic in `useCapitalAllocationCard.ts` (and the proportional-width rendering in
  `CapitalAllocationCard.tsx`) once the backend serves a non-null `capital_wallet` bucket (and,
  if a percentage/proportion field is ever added server-side, prefer that instead of computing
  `barFraction`/`percentDisplay` client-side) — the existing "prefer backend value" guards already
  make this a no-op removal for callers.

### TD-42: Trustee Origination page duplicates the LP `loan_data` extractor, and two Figma cells have no backend source

- **Date:** 2026-07-09 (updated 2026-07-10, issue #814; updated 2026-07-13, issue #843)
- **Location:** `packages/trustee/src/api/useLoanSubmissions.ts`,
  `packages/trustee/src/routes/-useOriginationTable.ts`,
  `packages/trustee/src/routes/origination.tsx` (issue #813);
  `packages/trustee/src/api/useLoanBook.ts`,
  `packages/trustee/src/routes/-useLoansTable.ts`,
  `packages/trustee/src/utils/formatUsd.ts` (`scaleRegistryAmount` /
  `formatRegistryCompactUsd` / `formatRegistryFullUsd`, issue #843); mirrored on the LP side by
  `packages/frontend/src/api/useLoanSubmissions.ts` (pre-existing),
  `packages/frontend/src/components/dashboard/originationRow.ts` (`mapSubmissionToRow`, issue
  #814), and the `formatFullUsd` (in `packages/frontend/src/utils/formatCompactUsd.ts`) /
  `formatMaturityDate` / `formatSubmittedDate` (`packages/frontend/src/utils/formatDate.ts`)
  formatters — hand-mirrored, byte-for-byte, from the trustee's `formatUsd.ts` / `formatDate.ts`;
  further pair (issue #1667): `packages/frontend/src/api/useChainServed.ts` ↔
  `packages/trustee/src/api/useChains.ts` (`ChainItem` / `ChainsResponse` types and the `["chains"]` query).
- **Gap:** The Trustee Origination page and the LP Protocol Dashboard's In-Origination tab (#814)
  both read `GET /v1/loan-book/submissions` and now render the **same eight-column field set**
  (Originator/Commodity/Facility/Corridor/Rate/Maturity/Submitted/Status), but the two apps
  cannot share code (epic #775 keeps them separate), so `useLoanSubmissions.ts`'s typed
  interfaces (`EconomicsInput`, `LocationInput`, `SubmitLoanRequest`, `SubmissionView`) and the
  field-mapping logic (`mapSubmissionToRow`: base-6/bps/date parsing, `—` fallbacks, corridor
  arrow substitution) are hand-mirrored on both sides — same precedent as TD-38's `formatUsd.ts`
  duplication, now widened by #814 to also cover the extractor and the two new date/full-USD
  formatters. Additionally, two Figma cells on the trustee page have no backend field to source
  them, resolved as deliberate omissions/placeholders for #813 (human, issue #813 comment) and
  mirrored identically on the LP side (human, issue #814 comment):
  1. The Figma "Commodity · valuation" sub-line ("NSR · Net Smelter Return" / "Standard · price
     × quantity") is omitted entirely on **both** apps — `ValuationMode` lives in
     `loan_collateral_valuations` keyed by an on-chain `loan_id`, which pre-mint submissions
     don't have yet.
  2. The Figma "Review" button on `InReview` rows is rendered inert/disabled on the **trustee**
     page only — no submission-review/detail route exists in the trustee app yet. The **LP**
     dashboard doesn't attempt this treatment at all (resolved, issue #814): it keeps its
     existing simple color-coded status label, since the LP app is read-only for submissions
     with no review route.

  **Addendum (issue #843, Trustee Loans page — a fourth hand-mirroring):** the Trustee Loans page
  (`useLoanBook.ts` + its self-contained `LoanBookSummary`/`LoanBookEntry`/`TopConcentration`/
  `LoanBookResponse` types, `-useLoansTable.ts`'s row/summary mapping, and the new
  `scaleRegistryAmount`/`formatRegistryCompactUsd`/`formatRegistryFullUsd` helpers in the trustee
  `formatUsd.ts`) hand-mirrors the LP frontend's `useLoanBook.ts` and
  `packages/frontend/src/utils/formatCompactUsd.ts::scaleRegistryAmount` (issue #842) rather than
  sharing them — the same epic-#775 app-separation constraint. Two extra wrinkles specific to this
  page: (a) the trustee `useLoanBook` types carry the **post-#833 Trustee-only summary fields**
  (`deployed_senior`, `weighted_rate`, `weighted_tenor_days`, `at_risk_wl_and_default_*`,
  `top_concentration`, per-loan `senior_outstanding`/`ccr_bps`/`spot_*` — `ccr_reported_at` was
  removed by #1432, the contract no longer reports a CCR) that the
  pre-#833 LP hook does **not**, so the two loan-book hooks have already drifted; and (b) the
  `scaleRegistryAmount` ×1000 helpers and `-useLoansTable.ts`'s `correctCcrBps` (÷1000) are the
  trustee copies of the **#840 registry-scale workaround** — cross-linked to TD-42-adjacent debt so
  they are removed **together with the LP copies when backend issue #840 is fixed** (otherwise the
  Loans-page amounts render 1000× too big and CCR 1000× too small). See #843's exec plan
  (`docs/exec-plans/completed/issue-843-trustee-loans-page.md`) RISK 1 for the CCR/at-risk% scale-mix
  detail.

  **Addendum (issues #845 / #847, replaced by #1906 — a fifth hand-mirroring):** the Loan detail
  page's Security card hand-mirrors a subset of the backend `LoanSecurityResponse`
  (`packages/api/src/security_state.rs`) as `packages/trustee/src/api/useLoanSecurity.ts`'s
  self-contained `LoanSecurityResponse` (terms ratios, valuation value/debt/LTV/stale flag, margin
  call, prices, `refresh_pending`; every field optional; since #1767 also the record and inspection
  display fields) — same epic-#775 app-separation
  constraint, no LP counterpart. It replaced the earlier `useLoanValuation.ts` mirror of
  `CollateralValuationResponse`, removed with the `/valuations` endpoint (backend #1786). The
  loan-book `LoanBookEntry` hand-mirror also carries the `loan_id`/`chain_id` fields (used as the
  `/loans/$id` route param and the `/security` path segment) and the additive `ltv_bps` /
  `margin_call_open` / `price_stale` fields.

  **Addendum (issue #852, Trustee Loan detail — a sixth hand-mirroring):** the loan detail's
  "Registry state & derived" section hand-mirrors the backend `LoanFinancialsResponse` DTO
  (`packages/api/src/routes/loan_financials.rs`) as `packages/trustee/src/api/useLoanFinancials.ts`'s
  self-contained `LoanFinancialsResponse` type (its `LocationView` companion was removed by #1432 —
  the contract no longer reports a location) — same epic-#775 constraint, no LP
  counterpart. **Scale (open, #852):** unlike `/valuations`, this endpoint's money fields are
  registry/loan-snapshot-sourced, so they are treated as **#840 1000×-low** and scaled with
  `formatRegistryCompactUsd` in `-useLoanDetail.ts::buildFinancials` — **to be verified against real
  data**; if it turns out correct-scale, swap to `formatCompactUsd` (part of the #840 workaround
  family, removed together when #840 is fixed). The `Custodian co-sig on mint` row has
  no field on this endpoint yet and renders `—` pending clarification (the `Epochs` row is now
  sourced from the endpoint's `epoch` object, #857).

  **Addendum (issue #1039, Trustee Loan detail — `documents` mirror drift closed, `reported_ccr_bps`
  resolved by removal):** `useLoanBook.ts`'s `LoanBookEntry` hand-mirror had drifted from the
  backend DTO — `documents` (added backend-side by commit `f73d54d`) was missing from the trustee
  TS type and silently discarded on the wire. #1039 added it (`LoanDocumentDto`, a further
  trustee-local duplicate of `useLoanSubmissions.ts`'s identical type — a fourth hand-mirroring
  alongside those already tracked above). `reported_ccr_bps` was likewise served by the backend
  but never mirrored; #1432 resolved the gap by deleting the field from the backend response
  (the contract no longer reports a CCR), rather than by belatedly mirroring it.
- **Impact:** Any change to the `loan_data` shape, base-6/bps/date conventions, or
  `SubmissionView` fields must now be manually ported across **three** hand-mirrored call sites
  (trustee's `-useOriginationTable.ts`, LP's `originationRow.ts`, and each app's own
  `formatUsd`/`formatDate` formatters) or the surfaces will silently drift out of sync. The
  omitted valuation cell means both Origination surfaces are visually incomplete relative to the
  Figma reference until a backend field exists.
- **Suggested fix:** Extract a shared, framework-agnostic `loan_data` parsing package (types +
  base-6/bps/date formatters) now that a **second** consumer (the LP side, #814) exists on top of
  the trustee's; until then keep both hand-mirrored per the epic #775 app-separation rule. Add a
  `valuation_mode`/similar field to `SubmissionView` (backend change) to un-omit the valuation
  sub-line, and wire a submission-review route (separate Type-1 sub-issue of epic #775) to make
  the trustee's Review button live.

  **Addendum (issue #1805):** the API's `draw_loan` block (`DrawLoanArgs` / `DrawLoanEconomics`,
  `loan_book.rs`) is now hand-mirrored in three places: the API Rust types, the trustee
  `useLoanSubmissions.ts` (nullable fields) and the wallet-connect `DrawLoanArgs` (non-null
  variant, validated at encode time).

### TD-43: `draw_loan` mint↔review reconciliation has no backend fallback; `SubmitLoanRequest` gains a third hand-mirrored copy

- **Date:** 2026-07-10
- **Location:** `packages/trustee/src/routes/-useOriginationReview.ts` (issue #831);
  `packages/wallet-connect/src/stellar/contracts/loanRegistry.ts` (its own `SubmitLoanRequest`/
  `EconomicsInput`/`LocationInput` port, deliberately self-contained per the package's boundary
  rule — see TD-42 for the existing trustee/LP hand-mirroring this now triples).
- **Gap:** Approve's chain-first flow (mint the loan on-chain, then call the existing
  `POST /v1/loan-book/submissions/{id}/review`) has a frontend-only idempotency guard: if the
  mint succeeds but the review call then fails, re-clicking Approve in the SAME session skips
  the on-chain step (`useDrawLoan`'s `isSuccess` acts as an in-memory "minted" marker) and retries
  only the review call. A **hard page reload** between mint-success and review-failure loses that
  marker — a subsequent Approve would attempt another on-chain `draw_loan` call (whether the
  contract itself dedupes/rejects a re-mint of an already-registered loan is unconfirmed). There
  is no backend reconciliation: the worker already indexes the `loan_drawn` event but nothing
  auto-flips the DB submission to `Approved` from it, so a lost review call has no server-side
  recovery path today. Separately, `@pipeline/wallet-connect`'s `loanRegistry.ts` necessarily
  defines its own narrow `SubmitLoanRequest` (only the 5 `draw_loan`-relevant fields) rather than
  importing the trustee's — the package cannot depend on either app — adding a third hand-mirrored
  shape alongside TD-42's trustee/LP pair.
- **Impact:** A rare operational edge case (mint succeeds, review fails, operator reloads before
  retrying) can leave a loan minted on-chain with its DB submission stuck `InReview` with no
  automated way to reconcile — requires manual intervention (direct DB update or a future backend
  tool) until the follow-up below ships. The type triplication risks silent drift if `draw_loan`'s
  accepted shape changes without updating all three copies.
- **Suggested fix:** File a follow-up backend issue (Epic #775 / Stellar epic #444) to have the
  worker auto-flip a submission to `Approved` when it observes the matching indexed `loan_drawn`
  event, closing the reload gap without any frontend change. Consider the same shared
  `loan_data`-parsing package suggested by TD-42's fix, extended to also host the ScVal-encoding
  transform matrix, if a third on-chain consumer ever needs it.
- **2026-11-06 (#1792):** the API now serves contract-ready `draw_loan` args (`SubmissionView.draw_loan`), so the wallet-connect transform can shrink to ScVal encoding in the frontend follow-up #1805. The hand-mirrored `SubmitLoanRequest` copies remain.

### TD-44: Stellar vault `assets`/`shares` (`StakingDeposit`/`StakingWithdrawal`) have no read-time USDC normalization yet

- **Date:** 2026-07-21 (revised same day — see #901's read-time-not-write-time architecture correction)
- **Location:** `contract_logs` rows for `StakingDeposit`/`StakingWithdrawal` (raw, correctly
  unmodified — Stellar's native 7-decimal scale, per the worker's `parse_vault_deposit`/
  `parse_vault_withdraw`). No `ContractLogsRepo` method currently reads these events at all.
- **Gap:** #901 added `shared::chains::normalize_usdc_amount`/`LoanSnapshot::normalize_usdc_for_display`
  and wired them into every `ContractLogsRepo` method an API route actually consumes
  (loan-registry economics, withdrawal-queue, flow-events, yield-mints). No repo method reads
  `StakingDeposit`/`StakingWithdrawal` today — the only place these events are touched at all is
  `kyc_repo.rs`'s `GroupedRequest`/`RequestEventRow` (BUG-9), which is unused dead code. So
  neither `assets` (USDC — would need the same `normalize_usdc_amount` treatment once a real
  consumer exists) nor `shares` (the vault's own share-token amount — ERC-4626 `decimals_offset`
  convention, `staked-pipeline-usd/src/lib.rs`: `decimals() = ASSET_DECIMALS + decimals_offset`,
  not necessarily 7-decimal parity with USDC, needs separate confirmation) have any normalization
  path yet. No live impact today since nothing reads them.
- **Impact:** If either field is ever surfaced as a displayed/computed figure (e.g. a "your vault
  shares" balance or a fixed deposit/withdraw amount), `assets` will read 10× too large (same bug
  class as #901) and `shares` will be wrong by whatever the actual `decimals_offset` turns out to
  be — not necessarily the same factor.
- **Suggested fix:** When a real consumer of `StakingDeposit`/`StakingWithdrawal` amounts is
  added, add the corresponding `ContractLogsRepo` method and call
  `shared::chains::normalize_usdc_amount` on `assets` at **read time** (mirroring #901's other six
  methods — never at indexer decode/write time). For `shares`, first confirm the deployed
  `StakedPipelineUSD` contract's actual `decimals_offset` (check `pipeline-stellar-contracts`
  deployment config or query `staked_pl_usd.decimals()` directly) before normalizing it.

### TD-45: `loan_assays`/`loan_offtake_terms` still allow UPDATE/DELETE at the DB level

- **Date:** 2026-07-22 (#914)
- **Location:** `packages/shared/migrations/20260708000003_loan_assays.sql`,
  `20260708000004_loan_offtake_terms.sql`.
- **Gap:** Both tables are append-only **by application convention only** — #914's new
  `CollateralValuationRepo::insert_assay`/`insert_offtake` only ever `INSERT`, never
  `UPDATE`, and no route exposes an update/delete path. But the migrations' own
  comments call out that "DB-level REVOKE of UPDATE/DELETE is deferred to a
  follow-up migration" — that follow-up was never logged here and never landed.
  Nothing at the database layer actually prevents a row from being altered or
  removed outside the API (a manual `UPDATE`/`DELETE`, a future careless endpoint,
  direct DB access).
- **Impact:** The append-only audit guarantee the spec calls for — *"no silent edit
  or hard delete, because document fraud is a primary loss driver in commodity
  finance"* (`docs/product-specs/collateral-valuation.md:106`) — is enforced only by
  convention, not by the database. A bug or a compromised DB credential could alter
  or erase assay/offtake history undetected.
- **Suggested fix:** A migration that `REVOKE UPDATE, DELETE ON loan_assays,
  loan_offtake_terms FROM <api role>` (or similar), so the guarantee holds even if
  application code regresses.

### TD-46: Trustee `formatFractionPct` (decimal-fraction → 1dp percent) is duplicated across two route presenters [RESOLVED 2026-10-28 / #1339]

- **Date:** 2026-07-20
- **Location:** `packages/trustee/src/routes/-useLoansTable.ts` (private `formatFractionPct`,
  issue #843) and `packages/trustee/src/routes/-risk-council-escalate.ts` (private
  `formatFractionPct`, issue #782) — byte-identical logic, hand-mirrored rather than shared
  because the original wasn't exported.
- **Gap:** Both format the same `at_risk_wl_and_default_pct` / `top_concentration.share`-shaped
  decimal-fraction strings (e.g. `"0.0430"` → `"4.3%"`), but neither file exports the helper, so
  the second usage (the Risk Council Escalate-to-Default page) re-implements it locally instead
  of importing it — the same class of duplication TD-38/TD-42 already track for money formatters.
- **Impact:** Low — the function is 5 lines and stable (protocol ratio formatting), but a third
  consumer would make the drift risk (e.g. rounding-mode changes only applied in one copy) worth
  fixing before it repeats again.
- **Suggested fix:** Export `formatFractionPct` from `-useLoansTable.ts` (or lift it into
  `src/utils/` alongside `formatUsd.ts`'s money formatters, per `docs/FRONTEND.md` rule 3) and
  have both presenters import the shared copy.
- **Resolution:** Lifted into `packages/trustee/src/utils/formatFractionPct.ts`; both presenters import it (#1339).

### TD-47: `packages/frontend` has pre-existing Prettier formatting drift blocking the pre-commit hook [RESOLVED 2026-10-28 / #1671]

- **Date:** 2026-07-28 (#947)
- **Location:** At minimum `src/api/README.md`, `src/api/useStatsYield.ts`,
  `src/components/ConnectWalletModal.test.tsx`, `src/components/TopBar.test.tsx`,
  `src/components/TopBar.tsx`, `src/wallet/ConnectModalProvider.test.tsx`,
  `src/wallet/README.md`, `src/wallet/stellar/connectionStore.ts`,
  `src/wallet/stellar/contracts/stakedPlusd.test.ts` (per `yarn --cwd packages/frontend lint`
  at the time of #947; the list may grow before this is fixed).
- **Gap:** `.husky/pre-commit`'s "frontend lint" step runs `yarn --cwd packages/frontend lint`
  unscoped (whole workspace, not just staged files) via Prettier's `--check`. These 9 files
  fail that check even though none of them were touched by #947 — the drift predates this
  change and was not introduced by it. This blocked a backend-only commit (Rust + docs, no
  frontend files) until bypassed with `--no-verify` after explicit user approval.
- **Impact:** Any commit — even one that never touches `packages/frontend` — currently fails
  the pre-commit hook's frontend-lint step, forcing either an unrelated formatting fix bundled
  into an unrelated PR, or a `--no-verify` bypass (which also skips every other pre-commit
  check, not just this one).
- **Suggested fix:** Run `yarn --cwd packages/frontend format` (Prettier `--write`) across the
  9 files above in a dedicated formatting-only commit/PR, then confirm `yarn --cwd
  packages/frontend lint` passes clean so the hook stops blocking unrelated work.
- **Resolution (2026-10-28, #1671):** Same as TD-12: `yarn workspace @pipeline/frontend lint` is clean on `main`.

### TD-48: Penalty `escalating` flag is stored but never applied

- **Date:** 2026-07-30 (#966)
- **Location:** `packages/shared/src/collateral_valuation_repo.rs` (`PenaltyTierJson.escalating`),
  `packages/shared/src/collateral_valuation/mod.rs` (`assemble_penalties` / `ConcentrateInputs::valuate`)
- **Gap:** The offtake penalty schedule carries an `escalating` boolean (also accepted by the
  `POST /offtake` endpoint), but the waterfall math treats every tier as flat — `escalating`
  is never read. Escalating penalties (a per-step rate that ramps with the excess) are not
  implemented.
- **Impact:** A deal authored with an escalating penalty basis is under-penalised — the
  collateral value and CCR read higher than the offtake terms intend. Silent, like the ppm
  units bug (#966) it sits next to.
- **Suggested fix:** Decide the escalation formula with the credit team, thread `escalating`
  into `PenaltyTier`, and branch the per-tier charge in `valuate`; add a spec worked example
  and round-trip test. Until then, treat `escalating: true` schedules as unsupported.

---

### TD-49: DepositManager contract error `#3` → "Amount exceeds the deposit limit." is an unverified mapping

- **Date:** 2026-08-06 (#1034)
- **Location:** `packages/frontend/src/utils/userError.ts` (Soroban contract-error table)
- **Gap:** The Soroban contract source is not vendored in this repo and the generated interface
  doc carries no `#[contracterror]` enum, so error `#3`'s meaning could not be confirmed. The
  mapping ships on circumstantial evidence (user-docs "a single deposit cannot exceed $5M";
  `maxPerLPPerWindow` default `5_000_000e6`; the reported ~5M repro threshold) — resolved with
  the user on #1034 as a deliberately flippable table entry.
- **Impact:** If `#3` means something other than the amount cap, users see a wrong (but
  harmless) specific message; the details dialog always carries the raw error either way.
- **Suggested fix:** Confirm the enum against the deployed WithdrawalQueue/DepositManager
  contract source (contracts repo / `stellar contract info`), then correct or confirm the
  table entry — a one-line change.

### TD-50: Trustee Loan detail's Documents card is a stand-in for the v3 §S5 tab strip [RESOLVED-BY-DECISION 2026-11-18 / #1686]

- **Date:** 2026-08-07 (#1039)
- **Location:** `packages/trustee/src/routes/loans.$id.tsx` (`DocumentsCard`);
  `docs/design-docs/trustee-dashboard-v3-design-assignment.md` §S5.
- **Gap:** The v3 design assignment specifies Documents as one of six tabs (Ledger / Terms /
  Movements / Documents / Location / Activity) on the loan detail page. The implemented page has
  no tab strip at all (the #847/#859/#862/#866 card layout); #1039 rendered Documents as an
  always-on card instead, placed directly before Other actions in every §S5 variant — an
  author-approved interim, not the spec'd structure.
- **Impact:** None today (the card satisfies the same user need), but a future full tab-strip
  migration will need to relocate this card's content rather than build it fresh.
- **Suggested fix:** Scope the §S5 tab-strip migration as its own issue once prioritized; move the
  Documents card's list markup into the new Documents tab body unchanged.
- **Resolution (2026-11-18, #1686):** #1686 closed as not planned. The v3 §S5 tab strip was a
  design assignment whose Figma file was never delivered, and its S5 content is stale (CCR retired
  by #1786, proposals replaced by AccessManager scheduled operations #1920, MPC retired by the user
  docs #1747). The Documents card is the loan-detail documents surface; any restructure comes as a
  fresh issue with real frames.

### TD-51: `packages/trustee` has the same pre-existing Prettier formatting drift as TD-47/TD-12 (`packages/frontend`) [RESOLVED 2026-08-07 / #1037]

- **Date:** 2026-08-07 (found during #1039)
- **Location:** Confirmed on the `feat/1039-loan-detail-documents` branch's base commit (i.e.
  pre-existing, not introduced by #1039): `packages/trustee/src/routes/loans.$id_.record-coupon.tsx`,
  `packages/trustee/src/routes/loans.$id_.record-repayment.tsx`,
  `packages/trustee/src/routes/risk-council.writedown.$id.tsx`, plus four test files that #1039
  touched with a single-line fixture addition each (`-record-repayment-page.test.tsx`,
  `-risk-council-reterm-page.test.tsx`, `-risk-council-writedown-page.test.tsx`,
  `-useLoansTable.test.ts`) — their pre-existing bodies fail `prettier --check` for unrelated
  reasons elsewhere in the file, so `yarn --cwd packages/trustee lint` fails on a clean checkout
  independent of #1039's changes (verified via `git stash`).
- **Impact:** Same as TD-12/TD-47 but for the trustee package: `yarn lint` fails on `main`,
  CI/pre-commit gates relying on it are already broken, and any future change to these files
  will look larger than it is if lint is fixed opportunistically inside an unrelated PR.
- **Suggested fix:** One-shot `prettier --write` pass over `packages/trustee` in a dedicated
  formatting-only chore PR (mirrors TD-47's suggested fix for `packages/frontend`), then confirm
  `yarn --cwd packages/trustee lint` passes clean.
- **Resolved by #1037:** the error-UX adoption sweep touched all seven previously-listed files
  (plus several more), and each edit was followed by `prettier --write` on the whole file rather
  than a diff-only fix (the files were already being substantially rewritten, so bringing them
  fully into compliance cost nothing extra). `yarn --cwd packages/trustee lint` now passes clean
  with zero Prettier violations across the package — verified via `prettier --check .`.

### TD-52: Trustee `userError.ts` duplicates the LP `packages/frontend/src/utils/userError.ts` chain-generic half

- **Date:** 2026-08-07 (#1037)
- **Location:** `packages/trustee/src/utils/userError.ts` (`toError`, `parseSorobanContractErrorCode`, the
  wallet/user-rejection regex list) vs. `packages/frontend/src/utils/userError.ts`'s identically-named
  exports (#1034).
- **Impact:** The ~60-line chain-generic half of the mapping layer (normalizing unknown thrown values,
  parsing `Error(Contract, #N)`, detecting wallet rejections) is now duplicated verbatim across the two
  apps, alongside the trustee-specific `ApiError.status` table and preflight-guard/simulation-error
  branches that have no LP equivalent. Same duplication shape already tracked for
  `formatCompactUsd`/`formatFullUsd` (TD-38), the `loan_data` extractor (TD-42), and
  `formatFractionPct` (TD-46) — see `docs/frontend/utils.md` → "Trustee app" for the running precedent.
- **Root cause:** D1 in the #1037 exec plan (`docs/exec-plans/completed/issue-1037-trustee-error-ux.md`
  once archived) rejected hoisting into `@pipeline/wallet-connect` because `packages/frontend` has no
  workspace dependency edge to it (TD-35 — the LP wallet code was copied, not moved, and never
  re-pointed), and rejected `@pipeline/ui` because it has no `utils/` directory and is a presentational
  package. Consolidating now would need TD-35 resolved first, or the LP module duplicated a second time.
- **Suggested fix:** Gate on TD-35 (`packages/frontend` re-pointed at `@pipeline/wallet-connect`). Once
  that lands, hoist `toError`/`parseSorobanContractErrorCode`/the rejection-pattern list into
  `@pipeline/wallet-connect` and have both `packages/frontend/src/utils/userError.ts` and
  `packages/trustee/src/utils/userError.ts` import the shared half, keeping only their
  status-table/copy differences local.

### TD-53: Frontend Prettier drift blocks the pre-commit hook [RESOLVED 2026-10-28 / #1671]

- **Date:** 2026-08-10
- **Location:** `packages/frontend` (`.husky/pre-commit` step 3c), 7+ files incl.
  `src/api/useStatsYield.ts`, `src/wallet/stellar/connectionStore.ts`,
  `src/components/ConnectWalletModal.test.tsx`, `src/wallet/ConnectModalProvider.test.tsx`,
  `src/wallet/stellar/contracts/stakedPlusd.test.ts`, and two READMEs.
- **Gap:** `main` is not Prettier-clean under `packages/frontend`, but the pre-commit hook
  runs `yarn --cwd packages/frontend lint` (Prettier `--check`) unconditionally on every
  commit — so any commit that stages code fails the hook regardless of what it touched.
  Discovered while committing the backend-only #1029 removal, which had to use
  `--no-verify`. CI does not catch this (lint-frontend runs only `tsc --noEmit`), so the
  drift is invisible in PRs and contributors are evidently bypassing the hook.
- **Impact:** The pre-commit gate is effectively unusable for any commit until the drift is
  fixed; encourages routine `--no-verify`, which also skips the Rust fmt/clippy checks.
- **Suggested fix:** Run `yarn --cwd packages/frontend format` (Prettier `--write`) to
  reformat the drifted files in a dedicated frontend chore PR, then add a
  `format:check` CI step so drift can't silently return. Alternatively scope the hook's
  Prettier check to staged files (lint-staged) so unrelated debt doesn't block commits.
- **Resolution (2026-10-28, #1671):** Same as TD-12: `yarn workspace @pipeline/frontend lint` is clean on `main`.

### TD-54: No lint guard against spec-style comments creeping back into frontend source [RESOLVED 2026-10-20 / #1355]

- **Date:** 2026-08-11 (#998, epic #991)
- **Location:** `packages/frontend/src`, `packages/trustee/src`, `packages/ui/src` — enforcement of
  `docs/FRONTEND.md` Code-structure rule 6 ("Comments describe code; specs describe behavior").
- **Gap:** The #991 migration moved flow/design-defining comments into `docs/frontend/*` across all
  three UI packages, but nothing mechanical stops new over-long header docblocks or Figma-binding
  comments from accumulating again; the guard is rule 6 + review discipline only. Resolved Open
  Question in the #991 exec plan explicitly deferred a lint rule until the backlog cleared — it now
  has (#994–#998).
- **Impact:** Comment drift can silently re-diverge code from the specs the migration created.
- **Suggested fix:** A lightweight lint (ESLint rule or a `scripts/` check like `lint-docs.ts`)
  flagging header docblocks over ~N lines in `packages/*/src/**` that lack a `spec:` pointer, plus
  flagging Figma node IDs (`\d{3,}[:-]\d{3,}`) in comments outside `docs/`.
- **Resolution (2026-10-20, #1355):** `scripts/lint-comments.ts` (`yarn lint:comments`, pre-commit, CI) errors on header docblocks > 3 lines without a `spec:` pointer and on Figma node ids in comments, ratcheting against `scripts/lint-comments.baseline.json` (211 spec-less headers and 59 node-id comments on landing); baselined files may only improve, new files are held to the full rule. Paying the baseline down is ongoing hygiene, not a tracked gap — see `docs/FRONTEND.md` rule 6.

### TD-55: `CollateralValuationInput::asset` is stored un-normalized

- **Date:** 2026-08-11
- **Location:** `packages/api/src/routes/loan_book.rs` (`validate_submission`), fed into
  `CollateralValuationRepo::insert_pending` → `loan_collateral_valuations.asset`.
- **Gap:** #1023 added a non-empty check on `asset` but (by the resolved scope: "non-empty
  only") does not trim or upper-case it. The original value is stored verbatim and then used
  as (a) the `loan_asset_prices` series key `(asset, provider, timestamp)` and (b) the
  MetalpriceAPI `currencies=` symbol. A submission of `" XAU "` or `"xau"` passes validation.
- **Impact:** For StandardGoods loans the collector would poll a malformed symbol, log a
  per-pair error and skip it, so the loan reads silently *unpriced* — the same "fails
  quietly, monitoring gap" failure mode #1023 set out to close, just via a different field.
  Not a mispricing (reader and collector both key off the same stored string), and
  MetalConcentrate prices each metal via `asset_for_metal` (clean symbols) independently, so
  the blast radius is StandardGoods anchors.
- **Suggested fix:** Trim (and likely upper-case) `asset` at submission before persisting, or
  validate it against `[A-Z0-9]{2,6}`. Consider the same normalization for
  `price_provider`. Low-risk, no schema change.
- **Resolution (2026-11-19, #1328):** `submit_loan` and `resubmit_loan` trim and upper-case `asset` and trim and lower-case `price_provider` before validation; `asset` must match `[A-Z0-9_-]{1,16}` (same rule as `SECURITY_MARK_COMMODITIES`). Migration `20261119000001` backfills stored anchors. Metal and element names in the valuation math (`assemble_metals`, `assemble_penalties`) now match case- and whitespace-insensitively, and `POST /assay` and `POST /offtake` store trimmed names and reject empty or case-duplicate names. A stored list that already holds names differing only by case would now match twice; not expected in real data.

### TD-56: No global React error boundary in the LP frontend

- **Date:** 2026-09-10
- **Location:** `packages/frontend/src/` — grep for `ErrorBoundary`/`componentDidCatch`/
  `errorComponent` returns nothing; `routes/dashboard.tsx` and every other route render their
  panel trees directly.
- **Gap:** Issue #1234's exec plan discovered this the hard way: `f0f6f54`'s breaking change to
  `/v1/dashboard/tvl-history` and `/v1/dashboard/yield-history` (a bare array → an envelope
  object) went unnoticed by the frontend for one commit, and because nothing catches a render
  `TypeError`, the entire `/dashboard` route white-screened rather than one panel showing an
  error state.
- **Impact:** Any single component throwing during render (a bad API shape, a null-safety miss)
  takes down the whole route instead of being contained to the panel/card that broke.
- **Suggested fix:** Add a top-level `ErrorBoundary` in `routes/__root.tsx` (or per-route) that
  renders a generic "something went wrong" fallback instead of a blank page. Consider a
  per-panel boundary around each `PanelContainer` child for finer-grained containment, matching
  the existing `state="error"` treatment. Not built as part of #1234 — that issue only fixed the
  specific parsing bug; this is the containment gap around it.

### TD-57: `link_address` trusts a client-supplied `stellar_address` with no proof of key ownership [RESOLVED 2026-11-02 / #1824]

- **Resolved:** #1824 deleted `POST /v1/lps/me/link-address` and links addresses only through a signed challenge (`GET`/`POST /v1/lps/me/link-address/{challenge,verify}`); see `docs/product-specs/kyb-lp-verification.md` § Settlement Address. Rows linked before it are kept with a `NULL` (unproven) signer. The original entry follows.

- **Date:** 2026-09-15 (narrowed 2026-09-15, widened 2026-09-30 — see below)
- **Location:** `packages/api/src/routes/lps.rs` — `link_address`
- **Gap:** `link_address` is `/me`-keyed: it requires `AuthClaims` and looks the LP up by
  `owner_account_id` (`my_lp`), so a caller can only ever reach the LP its own account registered —
  there is no separate ownership check to bypass. That closes the original "anyone can act on any LP"
  gap. What's still open: `link_address` authenticates *who is calling* but not that they hold the key
  for the `stellar_address` in the request body — a registered owner can type in any Strkey and it gets
  recorded as the LP's settlement address, with no signature proving they control it. `owner_address`
  (the wallet-registration identity, `NULL` for an email signup) and `stellar_address` (the settlement
  identity) are deliberately decoupled, so neither it nor `owner_chain_id` can double as that proof —
  both are history, not authorization (TD-82: "`lps.owner_chain_id` / `owner_address` are dead
  authorization columns").
- **Impact:** Widened 2026-09-30 (#1379). Previously theoretical: the endpoint's predicate required
  `kyb_status = 'Passed'`, and nothing anywhere wrote `kyb_status`, so every call returned `409` and this
  gap could never be exercised. #1379 removes that status gate — the address may now be set at any
  non-terminal status, before any reviewer has looked at the entity — and #1274 is what will make
  `kyb_status` reachable at all, so the gap goes live once both have landed. With the status gate gone,
  authorization (`/me` + `owner_account_id`) is the *only* remaining control on this endpoint. The
  exposure has a bound, though, which keeps this from being unbounded: the address is fixed once the KYB
  decision is final, and a refused (`Failed`) LP cannot set one at all, so a malicious or careless owner
  gets at most one address burned per LP that reaches `Passed`, and none via one that is refused. That
  bound is a property of the write predicate alone and does not rely on `accounts.status = 'Suspended'`
  (also set at `Failed`), which is enforced nowhere until #1380. This is a bound on the blast radius, not
  a fix — the underlying gap (no proof of key ownership) is untouched and stays open.
- **Suggested fix:** Require a signed challenge over the *intended* `stellar_address` at `link_address`
  time — mirror `routes::auth`'s existing challenge/verify flow (`GET /v1/auth/challenge`,
  `POST /v1/auth/verify`), but scoped to proving ownership of `stellar_address` specifically rather than
  issuing a session JWT.

### TD-58: `ConnectWalletModal` still carries its own copy of the two-pane modal shell

- **Date:** 2026-09-17
- **Location:** `packages/frontend/src/components/ConnectWalletModal.tsx` lines 9–39
  (`FOCUSABLE`/`trapFocus`), 442–490 (`RightImagePanel`), 524–564 (the four modal effects), and
  594–714 (overlay + panel + close button + `createPortal`).
- **Gap:** Issue #1248 extracted this exact shell into
  `packages/frontend/src/components/AuthModalShell.tsx` for the new KYB modals
  (`SignInModal`, and #1249/#1250 downstream). `ConnectWalletModal` was left untouched — it is
  merged, QA-verified, and on the critical connect path — so the repo now carries two copies of
  the focus trap, the capture-phase Escape handler, the body-scroll-lock effect, and the
  right-image hero panel.
- **Impact:** A future fix to any of those four effects (e.g. the unguarded body-scroll-lock
  counter, or the Escape-key capture-phase collision noted in `auth-components.md`) has to be
  applied twice, and the two modals can silently drift apart visually.
- **Suggested fix:** Refactor `ConnectWalletModal` to render through `AuthModalShell` once the
  KYB modals (#1248–#1253) have shipped and stabilized, then delete the duplicated block.

### TD-59: `--color-pipeline-negative-strong`/`-secondary` diverge from `--color-pipeline-negative` [RESOLVED 2026-10-28 / #1677]

- **Date:** 2026-09-17
- **Location:** `packages/ui/src/styles/theme.css`.
- **Gap:** The KYB sign-in error frame (Figma node 6486:81595) binds `content-test/negative` =
  `#b20000` and `fill/negative-secondary` = `#b2000029` (`rgba(178,0,0,0.16)`) — a different
  Figma variable namespace than the repo's existing `--color-pipeline-negative: #c0392b`
  (`content/negative`, used for status text like "Rejected"). Issue #1248 added the two new
  tokens (`--color-pipeline-negative-strong`, `--color-pipeline-negative-secondary`) token-exact
  to the KYB frame rather than reusing or reconciling with the existing red.
- **Impact:** The repo now ships two visually distinct "error red" tokens
  (`#c0392b` vs `#b20000`) with overlapping intent and no documented rule for which a new
  feature should reach for.
- **Suggested fix:** Designer reconciliation — either the KYB frames should be restyled onto
  the existing `--color-pipeline-negative`, or the existing negative/danger tokens should be
  updated to `#b20000` repo-wide, in a dedicated design-system pass.
- **Resolution (2026-10-28, #1677):** Kept both tiers as intentional Figma `content/*` vs `content-test/*` semantics and documented the rule in `docs/FRONTEND.md`; no visual change.

### TD-60: `OtpModal`'s verification is a hardcoded mock (`MOCK_VALID_CODE`) [RESOLVED 2026-10-19 / #1579]

- **Date:** 2026-09-17 (revised 2026-09-18 per the change request on #1250)
- **Location:** `packages/frontend/src/components/useOtpModal.ts`.
- **Gap:** Issue #1250's Figma has no success frame for the OTP screen. Per the 2026-09-18
  change request, `useOtpModal` mocks verification by showing the loader for
  `MOCK_VERIFY_DELAY_MS` (800ms) and then accepting exactly `MOCK_VALID_CODE` (`123456`,
  firing `onVerified?.(code)`) and rejecting every other code into the error state.
  `onSubmit?.(code)` / `onVerified?.(code)` are the seams #1254 replaces the mock with. There
  is no OTP issuance/verification endpoint yet (#1240's Sumsub `/v1/kyc/*` routes are
  wallet-keyed, not email-account auth).
- **Impact:** Anyone testing `/test?tab=auth` → "Open OTP screen" will see every code rejected,
  which reads like a bug unless this doc/tracker entry is read first.
- **Suggested fix:** #1254 (auth session/orchestration/wiring) replaces the mock timer with a
  real verification call once the backend endpoint exists.
- **Resolution (2026-10-19, #1579):** `MOCK_VALID_CODE` is gone — `useOtpModal` verifies against the real passcode endpoint since the auth wiring (#1362).

### TD-61: `AuthModalShell` top-aligns while every KYB Figma frame centres its content column

- **Date:** 2026-09-17
- **Location:** `packages/frontend/src/components/AuthModalShell.tsx`.
- **Gap:** Every KYB Figma frame (sign-in `6486:81615` y=186/h=544, OTP, company-docs `6486:81679`
  y=140/h=636, account-in-review `6486:81745` y=224/h=468) vertically centres its 400px content
  column. `AuthModalShell` top-aligns it (`items-center justify-start` on the flex parent) because
  the shell was lifted verbatim from `ConnectWalletModal`. Issue #1250 added an opt-in
  `align?: "start" | "center"` prop (default `"start"`) rather than silently re-laying-out the
  already-reviewed `SignInModal`/`CreateAccountModal` screens. `OtpModal`, `AccountInReviewModal`
  (#1253), and `ForgotPasswordModal` (#1280) all opt into `align="center"`; `SignInModal` and
  `CreateAccountModal` are the remaining top-aligned hold-outs.
- **Impact:** `SignInModal`/`CreateAccountModal` remain slightly off from their Figma frames'
  vertical centering pending a design decision on whether to follow the other screens' opt-in.
- **Suggested fix:** A designer/QA pass decides whether #1248/#1249 should also set
  `align="center"`; if so, flip their default or pass the prop explicitly, then consider whether
  `align` should default to `"center"` repo-wide once no consumer relies on `"start"`.

### TD-62: `CompanyDocsModal` rejected-file feedback has no Figma treatment

- **Status (2026-09-22):** Still open, retargeted by #1278's V1.0 redesign.
- **Date:** 2026-09-18
- **Location:** `packages/frontend/src/components/account/AccountUploadRow.tsx` (rejection
  caption; previously `DocumentUploadRow.tsx`, deleted by #1278).
- **Gap:** Neither V1.0 Figma frame (`6701-96852` empty, `6701-96881` uploaded — previously
  `6486-81679`/`6486-81817`) designs a rejection state for an oversize or wrong-type file pick.
  The implementation reuses the row's existing caption copy (`pdf, jpg, png files up to 10MB`)
  recolored to `--color-pipeline-negative-strong` with `role="alert"`, rather than inventing new
  copy or layout.
- **Impact:** The rejection treatment is a stand-in, not a verified design — a designer may want
  distinct copy, an icon, or a different layout for this state.
- **Suggested fix:** A designer pass specifies a real rejection treatment; the QA Figma
  comparison should not file this as a bug against the current stand-in.

### TD-63: `CompanyDocsModal`/`AccountDocumentsCard` uploaded-row thumbnail is not a PDF-page preview

- **Status (2026-09-22):** Still open, retargeted by #1278's V1.0 redesign.
- **Date:** 2026-09-18
- **Location:** `packages/frontend/src/components/UploadedFileRow.tsx` (previously
  `DocumentUploadRow.tsx`, deleted by #1278).
- **Gap:** Figma's uploaded frame (`6701-96881`, previously `6486-81817`) shows a rendered
  PDF-page thumbnail (a mock PNG asset) for the uploaded document tile. This repo has no PDF
  renderer, so `application/pdf` uploads (and any upload when `URL.createObjectURL` is
  unavailable) keep the same brand-tint glyph tile as the empty state; only
  `image/jpeg`/`image/png` uploads get a real `<img>` preview via `URL.createObjectURL`.
- **Impact:** The uploaded state for PDF documents (the majority of expected uploads) visually
  diverges from the Figma mock, on both `CompanyDocsModal` and the Account page.
- **Suggested fix:** Add a PDF-page-thumbnail renderer (e.g. `pdf.js`) if pixel-fidelity for this
  state becomes a priority; until then this is an accepted, documented subset.

### TD-64: `OwnersModal` drop-zone subtitle binds to a misspelled, non-namespaced Figma variable [RESOLVED 2026-10-28 / #1671]

- **Status (2026-09-22):** Resolved by deletion. `FileDropZone.tsx` was deleted by #1278 — neither
  it nor #1284's Account page ever gained a consumer, so this gap no longer has a location.
- **Date:** 2026-09-18
- **Location:** `packages/frontend/src/components/FileDropZone.tsx`.
- **Gap:** The drop-zone subtitle ("pdf, jpg, png files up to 10MB") binds in Figma to
  `text-tertairy` (`#7d7d7d`) — a misspelled, non-namespaced legacy variable. Every other color
  on both Owners frames resolves through `content-test/*`, `fill-test/*`, or `border-test/*`.
  Shipped as `--color-pipeline-ink-muted`, the same order of channel-difference (≤8/255 per
  channel) that #1248 and #1251 both resolved by reusing an existing token, rather than adding a
  fourth ink token named after a typo.
- **Impact:** None visually (the composite difference is imperceptible); a future design-token
  reconciliation pass should rebind the Figma variable, not the code.
- **Suggested fix:** Ask design to rebind `text-tertairy` to `content-test/secondary` in the
  Figma library.
- **Resolution (2026-10-28, #1671):** Already resolved by deletion (#1278); `FileDropZone.tsx` no longer exists and nothing references it.

### TD-65: `OwnersModal` banner hint tooltip has no specified trigger, offset, or arrow [RESOLVED 2026-10-28 / #1671]

- **Status (2026-09-22):** Resolved by deletion. `KybInfoBanner.tsx` was deleted by #1278 — neither
  it nor #1284's Account page ever gained a consumer, so this gap no longer has a location.
- **Date:** 2026-09-18
- **Location:** `packages/frontend/src/components/KybInfoBanner.tsx`.
- **Gap:** The hint tooltip (Figma node `6486:82392`) is a loose canvas instance, not a child of
  either Owners frame — it specifies only the tooltip's copy and dimensions, not how it is
  triggered, how far it sits from the glyph, or whether it has an arrow/caret.
- **Impact:** Shipped as hover-only (`mouseenter` show, `mouseleave` hide; focus deliberately
  not a trigger — the shell's open-time auto-focus lands on this button and showed the tooltip
  on open, per user direction 2026-09-18 — so keyboard users currently cannot reach the tooltip
  content), 8px above the glyph (`mb-2`), no arrow, and with no Escape handler (the shell owns
  Escape in the capture phase and would close the modal instead of just the tooltip).
- **Suggested fix:** A designer pass should attach the tooltip node to the Owners frame directly
  and specify trigger/offset/arrow explicitly.
- **Resolution (2026-10-28, #1671):** Already resolved by deletion (#1278); `KybInfoBanner.tsx` no longer exists and nothing references it.

### TD-66: `OwnersModal` Submit threshold (≥1 file) has no designed requirement [RESOLVED 2026-10-28 / #1671]

- **Status (2026-09-21):** Resolved by retirement. `OwnersModal` and `useOwnersModal.ts` — the
  file this entry is about — were deleted (issue #1279); the Owners step, and its Submit
  threshold, no longer exist.
- **Date:** 2026-09-18
- **Location:** `packages/frontend/src/components/useOwnersModal.ts`.
- **Gap:** Neither Owners Figma frame provides an owner-count input, per-owner grouping, or a
  required-document list — the default frame (0 files) renders Submit disabled and the enabled
  frame (2 files) renders it solid, which is the only non-arbitrary rule consistent with both:
  Submit enables once at least one file is present.
- **Impact:** The real product requirement (e.g. "at least one document per declared owner") is
  unknown; the current rule may under- or over-collect documents relative to what compliance
  actually needs.
- **Suggested fix:** A designer/PM pass should specify the real completion requirement for this
  step, likely tied to a future owner-count or owner-list input.
- **Resolution (2026-10-28, #1671):** Already resolved by retirement (#1279); `OwnersModal` and `useOwnersModal.ts` no longer exist.

### TD-67: `OwnersModal` drop zone's drag-over and rejection states have no Figma treatment [RESOLVED 2026-10-28 / #1671]

- **Status (2026-09-22):** Resolved by deletion. `FileDropZone.tsx` was deleted by #1278 — neither
  it nor #1284's Account page ever gained a consumer, so this gap no longer has a location.
- **Date:** 2026-09-18
- **Location:** `packages/frontend/src/components/FileDropZone.tsx`.
- **Gap:** Neither Owners Figma frame designs a drag-over state or a file-rejection state for the
  drop zone. Both reuse existing tokens on existing copy — the same resolution shape as TD-62:
  drag-over recolors the dashed border `--color-pipeline-ink-subtle` → `--color-pipeline-ink`
  with no new copy or layout; rejection recolors the zone's existing subtitle to
  `--color-pipeline-negative-strong` with `role="alert"`.
- **Impact:** Both states are stand-ins, not verified designs — a designer may want distinct
  copy, an icon, or a different layout.
- **Suggested fix:** A designer pass specifies real drag-over and rejection treatments; the QA
  Figma comparison should not file this as a bug against the current stand-ins.
- **Resolution (2026-10-28, #1671):** Already resolved by deletion (#1278); `FileDropZone.tsx` no longer exists and nothing references it.

### TD-68: `--color-pipeline-positive-strong` diverges from `--color-pipeline-positive` [RESOLVED 2026-10-28 / #1677]

- **Date:** 2026-09-18
- **Location:** `packages/ui/src/styles/theme.css`.
- **Gap:** The KYB Account-in-review "notified" state (Figma node `6486:81764`) binds
  `content-test/positive` = `#208000` — a different Figma variable namespace than the repo's
  existing `--color-pipeline-positive: #1a6600` and a visibly different green. Resolved
  token-exact with a new `--color-pipeline-positive-strong` token, the same resolution shape as
  TD-59 (`--color-pipeline-negative-strong`).
- **Impact:** Two "positive" content tokens now exist with different values; a future consumer
  must pick the right one deliberately.
- **Suggested fix:** A designer reconciliation pass should confirm whether the legacy
  `--color-pipeline-positive` should be retired in favor of the `-strong` value, or whether both
  are intentionally distinct semantics.
- **Resolution (2026-10-28, #1677):** Both are intentional (`content/*` vs `content-test/*`); `--color-pipeline-positive-strong` now aliases `--color-pipeline-positive-primary` and the rule is documented in `docs/FRONTEND.md`.

### TD-69: The KYB epic's "review banner" deliverable has no node in the source-of-truth Figma

- **Date:** 2026-09-18
- **Location:** `docs/frontend/auth-components.md#accountinreviewmodal`, issue #1253.
- **Gap:** Issue #1253 asked for "the review banner (node 6486:81744)". That node is a
  byte-identical loose duplicate of the Owners step's info banner (already shipped as
  `KybInfoBanner` in #1252), parked on the canvas inside the Owners column — not a child of
  either Account-in-review frame. A document-wide name sweep for "banner"/"under review" turns up
  no other candidate in the source-of-truth "KYB Onboarding" section; the only account-under-review
  affordance anywhere in the file is a dashboard card (`6590:86947`, "Account under review" +
  `View Status`) in the superseded "Draft 14 Sept" section — a production LP-dashboard change
  gated on real auth state, out of this epic's current scope.
- **Impact:** #1253 ships the two-state review screen with no banner. If a review banner is still
  wanted, it needs a promoted, non-draft Figma frame before it can be built.
- **Suggested fix:** A designer promotes `6590:86947` (or a new frame) out of draft status; a
  future sub-issue (likely alongside #1254's dashboard/auth-state work) builds it then.

### TD-70: `AccountInReviewModal`'s "notify me" flip is a local, non-persistent mock [RESOLVED 2026-10-05]

- **Date:** 2026-09-18
- **Location:** `packages/frontend/src/components/AccountInReviewModal.tsx`.
- **Gap:** Clicking "Notify me" only flips local React state to the "We'll notify you"
  confirmation — there is no subscription endpoint, no polling, and no reviewed-status source.
  Reopening the modal resets it. The same shape as TD-60 (`OtpModal`'s mocked verification).
- **Impact:** The confirmation is presentational only; a real notify-me subscription and a real
  review-status fetch are both unbuilt.
- **Suggested fix:** #1254 replaces `onNotifyMe`/the local flip with a real subscription call and
  a real account-status source once the backend endpoint exists.
- **Resolved 2026-10-05:** `AuthFlowProvider` now saves the preference through
  `POST /v1/lps/me` `notify_on_review: true` (backend #1377) and seeds the modal from
  `lp.notify_on_review`; the modal waits for the save and surfaces failures. A live
  review-status source remains #1254's.

### TD-71: `ForgotPasswordModal` has no designed post-submit state

- **Date:** 2026-09-21.
- **Location:** `packages/frontend/src/components/ForgotPasswordModal.tsx`.
- **Gap:** No confirmation, no "check your email" screen, and no "set a new password" screen
  exists anywhere in the V1.0 Figma section `6486:81556`, and no connector leaves the Forgot
  Password frame (`6704:107100`). Submitting on `/test` shows a stand-in confirmation line and
  closes the modal instead — the same treatment #1250 used for the missing OTP success frame,
  approved 2026-09-18. Same shape as TD-60.
- **Impact:** The backend exists (2026-10-14,
  `docs/product-specs/api-authorization-password-reset.md`) and #1359 (2026-10-15) wired the flow
  end-to-end **without** designs: `ResetLinkSentModal` ("Check your inbox") borrows the OTP frame's
  chrome and `ResetPasswordModal` (`/reset-password`, form / expired-link / done views) borrows the
  Forgot Password frame's — see `docs/frontend/auth-components.md`. Both are stand-ins; their copy
  and layout are implementer-chosen.
- **Suggested fix:** A designer pass adds the two frames (plus `— Enable` / error companions) to
  the V1.0 section; the QA Figma comparison should not file the stand-ins as bugs until then.

### TD-72: `ForgotPasswordModal` enabled/error/hover states are derived, not designed

- **Date:** 2026-09-21.
- **Location:** `packages/frontend/src/components/ForgotPasswordModal.tsx`.
- **Gap:** Figma has no `— Enable` and no `— Validation error` companion frame for Forgot
  Password, and no hover/focus state for its two un-inerted links. The implementation derives the
  enabled-submit treatment from Sign in's `— Enable` frame (`6486:81576`), the validation-error
  treatment from Sign in's `— Validation error` frame (`6486:81595`), and hover/focus from repo
  convention (`hover:underline` + the shell's existing focus-visible outline token).
- **Impact:** These three states are stand-ins, not verified designs — a designer may specify
  different treatment once a Forgot-Password-specific frame exists.
- **Suggested fix:** A designer pass adds `— Enable`/`— Validation error` companion frames for
  this screen; the QA Figma comparison should not file this as a bug against the current
  derivation.

### TD-73: No unidentified-wire matching queue — `lp_id` is required at deposit-entry time

- **Date:** 2026-09-18
- **Location:** `packages/api/src/routes/lp_bank_deposits.rs` — `record_bank_deposit`
  (`POST /v1/lps/{id}/bank-deposits`, #1413, which replaced `POST /v1/lp-ledger/deposits`);
  `packages/shared/migrations/20261002000001_lp_bank_deposits.sql`
- **Gap:** The old `bank_transactions` migration's module comment described `lp_id = NULL` as "unidentified,
  goes to the queue in task 11" — i.e. a wire can land before anyone knows which LP it belongs to, and gets
  matched later. That was never implemented, and #1413 closed the door further: `lp_bank_deposits.lp_id` is
  `NOT NULL` and the LP comes from the request path, so an unattributed arrival cannot be represented at all.
- **Impact:** Fine for the manual-entry flow (an operator who already knows whose wire it is), but any real
  "unidentified wire" (e.g. an automated bank feed with no reference match) has nowhere to go yet.
- **Suggested fix:** When task 11's queue is built, give unattributed arrivals their own table (not a
  nullable `lp_id` on `lp_bank_deposits`), with a `GET` for the queue and a `POST .../match` that moves a
  row into `lp_bank_deposits` and appends the paired `lp_ledger` row — reusing
  `LpBankDepositRepo::insert` + `LpLedgerRepo::insert_deposit`'s shared-transaction shape.
- **Update (#1839):** an unattributable wire now goes to on-chain escrow (#1763), and `GET /v1/lps?payment_details=` plus the optional `payment_details` on the record route cover attributable ones.

### TD-101: Create-account password policy is derived from Figma copy only, no backend counterpart [RESOLVED 2026-10-19 / #1579]

- **Date:** 2026-09-21
- **Location:** `packages/frontend/src/components/useAuthCredentialsForm.ts`
  (`meetsPasswordPolicy`), consumed by `CreateAccountModal.tsx`.
- **Gap:** Email/password auth endpoints do not exist yet (epic #1247's auth-wiring slice is
  blocked), so `meetsPasswordPolicy` (`length >= 8 && /\d/.test(p) && /[^A-Za-z0-9]/.test(p)`) is
  derived purely from the Figma error frame's copy ("At least 8 characters, including a number
  and a special character") — nothing in the design or a backend spec defines the exact character
  classes. Two readings were made without a source of truth to check against: (1) there is
  **deliberately no letter requirement**, because the copy does not mention one — pinned by a unit
  test asserting `12345678!` is valid; (2) "special character" is implemented as "not
  `[A-Za-z0-9]`", so punctuation, symbols, whitespace, and non-ASCII all count.
- **Impact:** When the real signup endpoint lands, the frontend's policy and the server's policy
  could disagree (e.g. the server might require a letter, or restrict the special-character set),
  producing a client-accepted / server-rejected password with no client-side warning ahead of
  time.
- **Suggested fix:** When #1254 (or the auth-wiring epic slice) adds the real signup endpoint,
  reconcile `meetsPasswordPolicy` against the server's actual validation rule — either by mirroring
  the server's regex exactly or by moving complexity validation server-side only and using the
  client-side rule purely as an early, best-effort hint.
- **Resolution (2026-10-19, #1579):** `packages/api/src/password.rs::validate_password_policy` enforces exactly the frontend rule (≥ 8 UTF-16 code units, a digit, a non-alphanumeric character); `ResetPasswordModal` and `CreateAccountModal` share `meetsPasswordPolicy`, and a server `400` is still surfaced inline as a fallback.

### TD-74: `/account`'s dev-only guard must be removed when #1282 wires the header account icon [RESOLVED 2026-10-19 / #1579]

- **Date:** 2026-09-21
- **Location:** `packages/frontend/src/routes/account.tsx` (`beforeLoad`).
- **Gap:** The route redirects to `/` when `ENV.IS_DEV` is false, mirroring `/test`'s guard
  (#1259/#1260), because #1284 must not create a reachable-but-unwired production entry point
  before #1282 links the header's account icon to it.
- **Impact:** Until #1282 lands, `/account` is unreachable outside the dev server, and `?state=`
  preview links are dev-only as a side effect of the same guard.
- **Suggested fix:** #1282 removes the guard in the same change that adds the header link.
- **Resolution (2026-10-19, #1579):** `routes/account.tsx` now guards with `!ENV.IS_DEV && !isAuthenticated && !isAnyConnected` (#1458): the route is reachable in production for authenticated or wallet-connected users; the dev-only redirect is gone.

### TD-75: Account-page Save has no real transition; needs #1267 + #1273, wired by #1254

- **Date:** 2026-09-21
- **Location:** `packages/frontend/src/components/account/useAccountDocuments.ts` (`handleSave`).
- **Gap:** `onSave` is a pure no-op-by-default seam. Clicking Save never moves
  `AccountDocumentsState` to `under-review` — that requires a real upload (#1267) and read-back
  (#1273) round trip.
- **Impact:** None today (presentational-only issue); #1254 must wire `onSave` to the real
  submission flow and re-derive state from the server response, not from local staged state.
- **Suggested fix:** #1254 composes #1267's upload call with #1273's read-back and feeds the
  result into `deriveDocumentsState`.

### TD-76: Account panel has no designed "under review" frame — shipped as a stand-in

- **Date:** 2026-09-21
- **Location:** `packages/frontend/src/components/account/AccountDocumentsCard.tsx`
  (`"under-review"` branch).
- **Gap:** None of the six Account-page Figma frames design an "under review" state; the copy and
  chrome are assembled from the warning banner (`6701-98137`) and the home dashboard's card
  (`6701-98417`), correcting its "Veryfying" typo.
- **Impact:** A designer pass may specify different treatment once a real frame exists; QA's Figma
  comparison should not file the stand-in as a defect.
- **Suggested fix:** Designer ask: an Account-panel "under review" frame.

### TD-77: "Verify your account" vs "Verify your identity" — design-file inconsistency

- **Date:** 2026-09-21
- **Location:** `packages/frontend/src/components/account/AccountDocumentsCard.tsx` (banner title
  by state).
- **Gap:** `6701-98137` (no staged files) reads "Verify your account"; `6701-98175` (staged files
  present) reads "Verify your identity", with an identical caption and identical styling — nothing
  about the user's situation changes between the two frames.
- **Impact:** Cosmetic only; shipped verbatim per-frame rather than silently normalized.
- **Suggested fix:** Designer ask: reconcile the two titles into one.

### TD-78: Verified-row chevron has no destination — shipped decorative

- **Date:** 2026-09-21
- **Location:** `packages/frontend/src/components/account/AccountDocumentRow.tsx`.
- **Gap:** Every Verified row carries a `.drill-in` chevron-right in the Figma frames, but no
  document-detail frame exists anywhere in V1.0.
- **Impact:** None — rendered `aria-hidden`, not a button, so it has no dead-end click target.
- **Suggested fix:** Designer ask: a document-detail frame, or drop the chevron.

### TD-79: `useActiveWalletAccount` duplicates `TopBar`'s inline wallet derivation [RESOLVED 2026-10-20 / #1575]

- **Date:** 2026-09-21
- **Location:** `packages/frontend/src/wallet/useActiveWalletAccount.ts` vs.
  `packages/frontend/src/components/TopBar.tsx`.
- **Gap:** The hook was extracted from the exact derivation `TopBar.tsx` already performs inline,
  but `TopBar` itself was left untouched (touching it would collide with #1282's header rewrite).
- **Impact:** Two copies of the same logic until #1282 lands.
- **Suggested fix:** #1282 adopts `useActiveWalletAccount` when it rewrites the header.
- **Resolution (2026-10-20, #1575):** Obsolete — the #1458/#1556 header rework replaced `TopBar`'s inline derivation with `useWalletPresence().isAnyConnected`; `TopBar` no longer derives an active-wallet account at all, so there is nothing left to deduplicate.

### TD-102: Wallet-namespace labels diverge three ways across the app [RESOLVED 2026-10-28 / #1675]

- **Date:** 2026-09-21
- **Location:** `ConnectWalletModal` ("EVM"/"Soroban"), `AccountDropdown` ("EVM"/"Stellar"),
  `AccountWalletCard` ("Ethereum"/"Stellar", per the Account Figma frames).
- **Gap:** Three different label pairs for the same two namespaces, each locally correct for its
  own Figma frame.
- **Impact:** Cosmetic inconsistency across surfaces.
- **Suggested fix:** One designer decision on canonical namespace labels, applied everywhere at
  once rather than guessed per-surface.
- **Resolution (2026-10-28, #1675):** `namespaceLabel()` in `@pipeline/wallet-connect` is the single source ("Ethereum"/"Stellar"); both connect modals and `AccountWalletCard` use it.

### TD-103: Account-page wallet row ships a generic glyph, not the frame's MetaMask branding

- **Date:** 2026-09-21
- **Location:** `packages/frontend/src/components/account/AccountWalletCard.tsx`.
- **Gap:** The connected wallet row's leading tile shows a MetaMask mark in the Figma frame.
  Connector-specific branding is not derivable presentationally (the active wallet's actual
  connector isn't known at this layer), so a generic wallet glyph ships instead.
- **Impact:** Visual divergence from the frame for MetaMask-connected users; cosmetic only.
- **Suggested fix:** Thread the actual connector id through if/when it becomes available, and swap
  in per-connector marks.

### TD-104: No mobile frames for the Account page

- **Date:** 2026-09-21
- **Location:** `packages/frontend/src/components/account/AccountPage.tsx`.
- **Gap:** V1.0 Account frames are desktop-only. The 480px content column already behaves as a
  reasonable single-column mobile layout; page padding is reduced below `md` as a best-effort
  adaptation, not a designed mobile treatment.
- **Impact:** Untested against any mobile Figma reference, because none exists.
- **Suggested fix:** Designer ask: mobile Account-page frames.

### TD-105: Submit/Save enables at ≥ 1 file on both KYB upload surfaces, no designed threshold

- **Date:** 2026-09-22
- **Location:** `packages/frontend/src/components/account/useAccountDocuments.ts` (`canSave`).
- **Gap:** Neither `CompanyDocsModal`'s nor the Account page's Figma frames provide a per-document
  completeness rule — the raw-upload model gives the LP no way to signal "I'm done." The empty
  frame shows the button disabled, the many-files frame shows it solid, which is the only
  non-arbitrary rule consistent with both: enable once at least one file is staged. Successor to
  the retired TD-66 (`OwnersModal`'s identical gap, resolved by that screen's retirement).
- **Impact:** The real product requirement (e.g. "one file per required document") is unknown; the
  current rule may under- or over-collect documents relative to what compliance actually needs.
- **Suggested fix:** A designer/PM pass should specify the real completion requirement for both
  surfaces.

### TD-106: Shared KYB upload primitives live under `components/account/` but have a second, non-Account consumer

- **Date:** 2026-09-22
- **Location:** `packages/frontend/src/components/account/AccountUploadRow.tsx`,
  `AccountRequirementsList.tsx`, `useAccountDocuments.ts`, and `AccountIconTile.tsx`.
- **Gap:** #1278 makes `CompanyDocsModal` — an onboarding-time modal, not part of the Account page
  — a second consumer of these four files. Their `Account*`-prefixed names now describe only one
  of their two call sites, a naming smell rather than a correctness issue.
- **Impact:** None functional; a future reader may be misled into thinking these are Account-page
  internals.
- **Suggested fix:** Promote and rename them to `components/Kyb*` (e.g. `KybUploadRow`,
  `KybRequirementsList`, `useKybDocumentUpload`) in a dedicated PR — it touches four shipped
  components, four consumers, three test files, and two docs, so it is deliberately not bundled
  into #1278's redesign.

### TD-107: `CompanyDocsModal`'s "closing keeps progress" is local state, not persistence

- **Date:** 2026-09-22
- **Location:** `packages/frontend/src/components/CompanyDocsModal.tsx`.
- **Gap:** Per the epic's 2026-09-21 flow-semantics decision, dismissing the modal must not
  discard staged files. With no reset-on-open effect, `useAccountDocuments` holds the files for
  the lifetime of the mounted component — but that is presentational only. A future consumer that
  unmounts `CompanyDocsModal` on close (rather than just hiding it) would still lose the staged
  files.
- **Impact:** The "resumable onboarding" behaviour is not real yet; it only survives within a
  single mounted session of the component.
- **Suggested fix:** Needs #1267 (upload transport) + #1273 (read-back), wired by #1254. Companion
  to TD-75 (the Account page's `Save` has no real transition either).

### TD-108: Trustee `toUserError`'s 403 copy is hardcoded to the Origination-review wording

- **Date:** 2026-09-22.
- **Location:** `packages/trustee/src/utils/userError.ts` (`matchApiStatus`), first worked around by
  `packages/trustee/src/routes/-useLpCounterpartiesTable.ts`.
- **Gap:** `matchApiStatus`'s `403` branch always returns *"You are not authorized to review
  submissions."* — copy specific to the Origination review flow, seeded from
  `-useOriginationReview.ts`'s `mapReviewError`. A non-trustee staff JWT hitting any other
  trustee-role-gated endpoint (e.g. `GET /v1/lps`, issue #1270) would show that misleading
  sentence via the shared mapper.
- **Impact:** Every new page that can 403 for a different reason than "not authorized to review
  submissions" must pre-check `error instanceof ApiError && error.status === 403` itself, before
  calling `toUserError`, to override the copy — a per-page workaround rather than a shared fix.
- **Suggested fix:** Make the 403 copy caller-suppliable (e.g. a second parameter alongside
  `fallback`), or move it out of the generic status table into a per-page map.

### TD-109: `navigator.clipboard` + 1500 ms "Copied" reset duplicated six ways [RESOLVED 2026-10-28 / #1673]

- **Date:** 2026-09-22
- **Location:** `packages/ui/src/components/ErrorDetailsDialog/useErrorDetailsDialog.ts`,
  `packages/frontend/src/components/useAccountDropdown.ts`,
  `packages/frontend/src/components/XlmFundingBanner.tsx`,
  `packages/frontend/src/routes/deposit.tsx`,
  `packages/frontend/src/components/account/AccountWalletCard.tsx`, and now
  `packages/frontend/src/components/useFundingDetailsModal.ts` (issue #1283).
- **Gap:** Each site reimplements the same feature-detected `navigator.clipboard.writeText` +
  silently-no-op-on-rejection + `copied` state with a 1500 ms reset, rather than sharing one hook.
- **Impact:** None functional — behavior is identical across all six sites — but any future change
  to the copy-feedback contract (timing, a toast instead of a label flip, etc.) means editing six
  files.
- **Suggested fix:** Extract a shared `useCopyToClipboard(text: string)` hook, most naturally in
  `@pipeline/ui` since three of the six call sites already live in `packages/frontend` and one in
  `packages/ui`.
- **Resolution (2026-10-28, #1673):** `useCopyToClipboard` now lives in `@pipeline/ui` (with an `execCommand` fallback, #1317) and every site uses it.

### TD-110: No backend source for LP trust-account wire details

- **Date:** 2026-09-22
- **Location:** `packages/frontend/src/components/fundingDetails.ts` (`FUNDING_DETAILS_PLACEHOLDER`),
  consumed by `FundingDetailsModal.tsx` (issue #1283).
- **Gap:** No endpoint serves the LP-facing trust-account bank details (company name, bank
  name/address, account number, IBAN, SWIFT/BIC). `FundingDetailsModal` ships an honest `—`
  default per row plus a `/test`-only fixture; there is no way to populate it in production yet.
- **Impact:** #1282 must not mount `FundingDetailsModal` against real users until this is
  resolved — see Open Question 2 on issue #1283.
- **Suggested fix:** Fold the read into #1285 (which already owns the LP-visible trust-account
  surface), raise a dedicated backend sub-issue, or accept the details as a hardcoded product
  constant — a designer/PM + backend decision, not a frontend one.
- **Update (2026-11-02, #1815):** The backend source landed as `GET /v1/lps/me/payment-details`
  (see `docs/product-specs/deposits.md` § LP Funding Details). Only the frontend wiring (#1817)
  remains, so this stays open until that merges.

### TD-89: `FundingDetailsModal`'s `Contact Support` has no destination [RESOLVED 2026-11-03 / #1817]

- **Date:** 2026-09-22
- **Location:** `packages/frontend/src/components/FundingDetailsModal.tsx`.
- **Gap:** The Figma frame shows a `Contact Support` link with no linked destination anywhere in
  the V1.0 file (same shape as TD-78's decorative chevron). Shipped as an inert seam
  (`onContactSupport?`, no-op default).
- **Impact:** None today — the surface isn't mounted in production yet.
- **Suggested fix:** Designer ask: define the real destination (mailto, support page, chat widget)
  before #1282 mounts the modal.
- **Resolution (2026-11-03, #1817 live review):** `Contact Support` is `<a href="mailto:support@pipeline.one">`
  (`SUPPORT_EMAIL` in `FundingDetailsModal.tsx`); the `onContactSupport` seam was removed.

### TD-90: `AddUsdCard`'s "Verifying account…" typo-correction diverges from its home-card source

- **Date:** 2026-09-22
- **Location:** `packages/frontend/src/components/AddUsdCard.tsx` (`verifying` variant).
- **Gap:** The Figma frame reads "Veryfying account…". `account-page.md`'s `under-review`
  stand-in already ships the corrected spelling for the same caption (citing the #1248
  design-file-artifact precedent); this issue does the same on the home card that stand-in
  borrows the copy from, so the two surfaces continue to agree. The typo itself is unresolved in
  the source Figma file.
- **Impact:** None functional — purely a documented divergence from the literal frame text.
- **Suggested fix:** Designer ask: fix the typo at the source so future exports don't reintroduce
  it.

### TD-91: No mobile frames for the Bank transfers surfaces

- **Date:** 2026-09-22
- **Location:** `packages/frontend/src/components/FundingDetailsModal.tsx`,
  `packages/frontend/src/components/AddUsdCard.tsx`.
- **Gap:** No mobile frames exist for either surface — the whole V1.0 family is desktop-only (same
  call as TD-104). `AddUsdCard` is width-driven by its grid slot and the modal already caps at
  `calc(100vw - 32px)`.
- **Impact:** None today, since neither surface is mounted in production.
- **Suggested fix:** No invented mobile layout; revisit once #1282 mounts the card into a real
  responsive grid.

### TD-111: No UI control to disconnect a wallet after #1362 [RESOLVED 2026-10-12 / #1458]

- **Date:** 2026-09-24
- **Location:** `packages/frontend/src/components/TopBar.tsx`,
  `packages/frontend/src/components/MobileNavMenu.tsx`,
  `packages/frontend/src/components/account/AccountWalletCard.tsx`.
- **Gap:** #1362 removed the header's `WalletPill` + `AccountDropdown` (desktop) and the wallet
  address/balance/Disconnect rows (mobile) — the only two "Disconnect" affordances anywhere in the
  app — because neither Figma frame for the new header (`6701:98403` / `6701:97929`) shows any
  wallet UI. `AccountWalletCard` (`/account`, per #1284) has a `Connect Wallet` action but no
  disconnect one; `useActiveWalletAccount` only exposes `connect`.
- **Impact:** Once a wallet is connected there is no in-app way to disconnect it short of using the
  wallet extension itself (e.g., MetaMask's own site-permissions UI) or clearing site data. Low
  severity (wallet connection is a read/sign convenience, not a security boundary the app needs to
  revoke), but a real, user-facing gap worth closing.
- **Resolved by #1458:** the "No Verified Account" Figma frame (`6701:98137`) turned out to carry a
  divider + `Disconnect` row (`7127:15564`/`7127:15570`) on every connected wallet-card state, so
  the design decision this entry was waiting on arrived. `useActiveWalletAccount` gained
  `disconnect` (dispatches to the active namespace's own `disconnect()`), and `AccountWalletCard`
  renders the divider + `Disconnect` row after the `Wallet`/`USDC balance` rows on every connected
  state — signed-in and wallet-only alike. See
  [`account-page.md#wallet-card`](../frontend/account-page.md#wallet-card).

### TD-112: `AccountDropdown` is orphaned dead code after #1362 [RESOLVED 2026-10-20 / #1575]

- **Date:** 2026-09-24
- **Location:** `packages/frontend/src/components/AccountDropdown.tsx`,
  `AccountDropdown.test.tsx`, `useAccountDropdown.ts`.
- **Gap:** `TopBar` was the component's only production caller; #1362 stopped rendering it (see
  TD-111 and `dashboard-components.md#accountdropdown`). The files remain in the tree with their
  tests passing, but nothing imports them outside their own test file any more.
- **Impact:** None functionally — dead code that still compiles and tests green. Reduces signal for
  future readers who may assume it is still wired.
- **Suggested fix:** Delete it. TD-111 (the disconnect gap this component's pattern could have fed)
  was resolved by #1458 without reusing this component — `AccountWalletCard` grew its own
  `Disconnect` row directly from the Figma frame instead. This entry is now purely "delete dead
  code," unblocked by nothing.

---
- **Resolution (2026-10-20, #1575):** `AccountDropdown.tsx`, `useAccountDropdown.ts` and `AccountDropdown.test.tsx` deleted; `dashboard-components.md#accountdropdown` removed and the remaining doc references rewritten.

### TD-113: Nothing stops the same wire being recorded twice as two deposits

- **Date:** 2026-10-02
- **Location:** `packages/api/src/routes/lp_bank_deposits.rs` (`record_bank_deposit`),
  `packages/shared/migrations/20261002000001_lp_bank_deposits.sql` — Issue #1413.
- **Gap:** The superseded `bank_transactions` carried a caller-supplied `idempotency_key UUID UNIQUE`,
  and `POST /v1/lp-ledger/deposits` turned a repeat into `409`. The column set agreed for
  `lp_bank_deposits` (#1413 decision 1) drops it, and no other constraint distinguishes two rows with
  the same `lp_id`, `amount`, and `occurred_at`, so `POST /v1/lps/{id}/bank-deposits` has no
  double-submit guard at all.
- **Impact:** A double-click, a client retry on a timed-out request, or a refreshed form posts the
  wire twice. Each attempt also appends its own `lp_ledger` `Deposit` row, so the LP's `committed`
  and `balance` overstate what arrived, and nothing in the data says which of the two is spurious —
  two genuine same-amount wires on the same day look identical. The correction is a manual
  `Correction` ledger row, and the duplicate deposit row stays (the table is append-only by
  intent).
- **Suggested fix:** Restore a caller-supplied `idempotency_key UUID NOT NULL UNIQUE` and map `23505`
  to `409`, the shape the removed endpoint already had. A weaker alternative is a partial unique
  index on `(lp_id, amount, occurred_at)`, but that also refuses the legitimate duplicate wire, so
  the explicit key is the better answer.
- **Resolved by #1413 (2026-10-05):** `20261005000001_lp_bank_deposits_ref_hash.sql` made
  `payment_reference` `NOT NULL UNIQUE`, and `record_bank_deposit` maps the `23505` to `409`. The
  guard is the wire's own reference rather than a caller-generated key, which is stricter than the
  suggested fix — two wires sharing a reference are refused even when genuinely distinct — and is
  what the Stellar minter already enforces on `ref_hash` (`RefHashSeen`), so the two layers now
  agree. A legitimately repeated bank reference is the remaining edge: see TD-114.

---

### TD-114: A bank reference reused by the bank is unusable forever, on-chain irreversibly

- **Date:** 2026-10-05
- **Location:** `packages/api/src/routes/lp_bank_deposits.rs` (`reference_hash`),
  `packages/shared/migrations/20261005000001_lp_bank_deposits_ref_hash.sql` — Issue #1413;
  `contracts/minter/src/lib.rs` (`consume_mint_ref`) in `pipeline-stellar-contracts`.
- **Gap:** `ref_hash` is `sha256(payment_reference)` and nothing else, so a reference identifies a
  wire globally and for all time. Banks do recycle reference strings across statements and across
  payers. The first use takes the string in `lp_bank_deposits` (`409` for anyone after it) and, once
  the mint lands, burns the hash in the minter's `ref_seen` map, which has no un-mark path.
- **Impact:** A second genuine wire that happens to carry a seen reference cannot be recorded at
  all, and there is no override — the operator has to invent a distinct reference, which breaks the
  one property the column exists for (matching the bank statement). The same bites a reset dev or
  staging database against a long-lived contract: the chain still remembers hashes whose rows are
  gone, so re-seeded deposits cannot mint.
- **Suggested fix:** Salt the hash with something per-row — `sha256(id ‖ payment_reference)` was the
  alternative weighed on #1413 — so the on-chain key is unique per deposit while the reference stays
  the human-facing field, and drop `UNIQUE (payment_reference)` for a per-LP uniqueness at most. It
  costs the property that the hash is reproducible from the reference alone, and the hash can only
  be computed after the insert assigns an id.

---

### TD-115: CI's Rust toolchain floats, so lint failures arrive out of nowhere [RESOLVED 2026-12-04 / #2504]

- **Resolution:** `rust-toolchain.toml` pins channel 1.100 (clippy, rustfmt) and both workflows
  install the same channel (`dtolnay/rust-toolchain@1.100`), so CI runs the toolchain the file
  names instead of fetching it a second time. The `double_must_use` allow was not revisited; open a
  new entry if it is worth narrowing.

- **Date:** 2026-10-05
- **Location:** `.github/workflows/lint.yml:26` (`dtolnay/rust-toolchain@stable`); no
  `rust-toolchain.toml` in the repo; `#![allow(clippy::double_must_use)]` at the root of all three
  crates — `packages/shared/src/lib.rs`, `packages/api/src/lib.rs`, `packages/worker/src/lib.rs`.
- **Gap:** CI resolves `stable` at run time — it was on rustc 1.99.0 on 2026-10-05 — while
  developers run whatever they last installed (1.96.0 here). A clippy release can therefore turn
  every open PR red without a single line changing, and `cargo clippy --all -- -D warnings` passing
  locally proves nothing about CI. It happened on #1413: clippy 1.99 started reading
  `#[async_trait]`'s expansion as a doubled `#[must_use]` and failed every trait declared that way
  across all three crates — `shared`'s `bitgo::client`, `email`, `loan_metadata`, `log_mapper`,
  `price_provider` and `yield_mint_outbox_repo`, `api`'s `captcha`, and `worker`'s
  `indexer::chain_poller`, `indexer::loan_metadata`, `relayer::stellar::yield_mint` and
  `relayer::yield_mint::on_chain` — 27 errors in a PR that touches none of them.
- **Impact:** A toolchain bump lands as a mystery failure on whoever opens the next PR, and the fix
  gets bolted onto an unrelated branch — which is exactly what #1413 had to do. The crate-level
  `allow` now suppresses the lint everywhere in `shared`, including any genuinely doubled
  `#[must_use]` we write by hand.
- **Suggested fix:** Pin the toolchain in-repo (`rust-toolchain.toml`, matched by the workflow) so
  local and CI lint the same code with the same compiler, and bump it deliberately in its own PR —
  where the resulting lint sweep belongs. With a pin in place, revisit whether the `allow` is still
  needed: a newer `async_trait` may stop emitting the attribute, in which case it should narrow to
  the traits that need it or disappear.

---

### TD-116: A returned escrow wire is indistinguishable from one awaiting assignment

- **Date:** 2026-10-05
- **Location:** `packages/worker/src/indexer/stellar/parsers.rs` (`parse_wire_in`,
  `parse_wire_in_assigned`), `packages/worker/src/relayer/stellar/wire_in_match.rs` — Issue #1416;
  `contracts/minter/src/lib.rs` (`return_wire_in`) in `pipeline-stellar-contracts`.
- **Gap:** #1416 indexes `WireIn` and `WireInAssigned`, which between them cover
  `WireInStatus::{Direct, Assigned}`. The fourth state, `Returned`, has its own event —
  `WireInReturned` — and it is not indexed. A wire received into escrow and later sent back to the
  bank therefore keeps `is_minted = false` forever, which is the same value a wire still waiting
  for an operator to assign it carries.
- **Impact:** The two cases are opposite in meaning — in one the money is gone, in the other it is
  sitting in escrow pending a decision — and nothing in our data separates them. The matching
  phase also counts both under one "unmatched" figure, so the warn line cannot tell an operator
  whether anything needs doing. Anyone reading `is_minted = false` has to go to the chain to find
  out which it is.
- **Suggested fix:** Add `parse_wire_in_returned` (topics `id`, map `{amount, ref_hash}` — needs no
  new ScVal helper) and give the deposit a terminal state rather than a single boolean: the three
  on-chain outcomes do not fit one flag. A nullable `minted_at` plus a `returned_at`, or a status
  column, both work; the choice belongs with whatever first needs to display it.
- **Update (#1480):** `WireInReturned` is now indexed; the remaining gap is only the deposit's terminal state in `lp_bank_deposits` / the matching phase.
- **Update (#1285):** the LP pending-deposit read excludes returned wires at read time. A deposit the Trustee returned off-chain without ever minting still reads as pending; a Trustee "mark returned" write is the follow-up.

---

### TD-117: Wire-in matching is only half chain-scoped — `lp_bank_deposits` has no `chain_id`

- **Date:** 2026-10-06
- **Location:** `packages/shared/src/lp_bank_deposit_repo.rs` (`WireInMatcher`),
  `packages/shared/migrations/20261002000001_lp_bank_deposits.sql` — Issue #1416.
- **Gap:** All three matching statements filter `contract_logs` by `chain_id` and
  `contract_address`, but `lp_bank_deposits` carries no chain column at all — a deposit is
  identified by `ref_hash` alone, globally. The scoping therefore constrains which events may
  match, never which deposits.
- **Impact:** One database serving two Stellar networks (the testnet sentinel `99000001` and a
  production chain) has no separation on the deposit side: a rehearsal `record_wire_in` on testnet
  carrying a reference that exists in production produces the same `sha256`, and the production
  deposit is flipped `is_minted = true`. The plan for #1416 claims chain scoping as decision 5;
  this is the half of it that does not exist.
- **Suggested fix:** Add `chain_id` to `lp_bank_deposits` (the API knows it from the LP's chain)
  and join on it in all three statements. Until then, do not point two chains' relayers at one
  database — which is also true of nothing else in the system, so it is an easy assumption to
  break unknowingly.

---

### TD-118: Nothing reports an escrowed wire stuck awaiting assignment

- **Date:** 2026-10-06
- **Location:** `packages/worker/src/relayer/stellar/wire_in_match.rs` (`WireInMatchSummary`),
  `packages/shared/src/lp_bank_deposit_repo.rs` (`count_unmatched_wire_ins`) — Issue #1416.
- **Gap:** The phase's `unmatched` figure counts `WireIn` events whose `ref_hash` matches no
  deposit row. An escrowed wire always has a deposit row — that row is where the reference the
  contract was handed came from — so it is never counted. Nothing else computes "deposits with
  `is_minted = false` whose `ref_hash` does have an indexed `WireIn`", which is the figure that
  would actually surface a wire waiting for `assign_wire_in`.
- **Impact:** A wire can sit in escrow indefinitely while the phase reports `direct = 0,
  assigned = 0, unmatched = 0` and, because the log line is gated on one of those being non-zero,
  prints nothing at all. The state is invisible to operators until someone asks why a deposit is
  still unminted. Found in review of #1416, where the field's own doc claimed the opposite.
- **Suggested fix:** A fourth count — deposits `NOT is_minted` whose `ref_hash` has a matching
  `WireIn` row for this chain and contract — reported beside the other three, and worth a `warn`
  once it has been non-zero for longer than an operator would take to act. Pairs naturally with
  TD-116, which wants the same row to distinguish `Returned`.
- **Update 2026-11-09 (#1763):** the Trustee console now lists escrowed wires (Cash Management → Escrowed wires); the worker-side count and warn are still open.

---

### TD-119: Wire-in matching rescans the whole indexed history every tick

- **Date:** 2026-10-06
- **Location:** `packages/shared/src/lp_bank_deposit_repo.rs` (`mark_minted_assigned`,
  `count_unmatched_wire_ins`) — Issue #1416.
- **Gap:** Rule B self-joins `contract_logs` on `w.params->>'id' = a.params->>'id'` — a JSONB
  expression on both sides, served by no index (the GIN index on `params` does not answer `->>`
  equality, and there is no expression index). The statement carries no high-water mark and no
  time bound, so every tick — every 60s by default, every 5s in the local `.env` — rescans the
  contract's entire indexed history. `NOT d.is_minted` stops the writes, not the scan.
  `count_unmatched_wire_ins` has the same shape against `contract_logs`.
- **Impact:** Cost grows linearly with the number of wires ever recorded, for a result that is
  almost always "nothing changed". Invisible at today's volumes (the minter is not deployed and
  the table is empty), and a slow squeeze later — the kind that is noticed as general database
  load rather than traced back to this phase.
- **Suggested fix:** Keep a per-chain cursor of the last processed `contract_logs.id` the way the
  indexer keeps `log_collector_state`, or bound the join to the ledgers since the oldest
  `NOT is_minted` deposit. An expression index on `(params->>'id')` filtered to the two event
  names would help the join itself, but does nothing about the unbounded range.

---

### TD-120: A contract id configured after its contract went live silently misses every earlier event

- **Date:** 2026-10-06
- **Location:** `packages/shared/src/db.rs` (`log_collector_state`, keyed by `chain_id` alone);
  `packages/worker/src/indexer/stellar/poller.rs` — surfaced by Issue #1416.
- **Gap:** The indexer's cursor is per chain, not per contract. Adding a contract id to an
  already-running chain starts polling it from the chain's *current* ledger, and nothing rewinds
  to pick up what that contract emitted before. This is not new to #1416 — `loan_registry_id` and
  `minter_id` (renamed in #1793) have always had it — but #1416 makes it consequential, because the expected
  rollout is exactly "ship the var unset, set it once the minter is deployed".
- **Impact:** Every `WireIn` emitted between the contract going live and the variable being set is
  never indexed, so those deposits stay `is_minted = false` permanently. They are invisible to the
  phase's figures too: `count_unmatched_wire_ins` counts indexed events with no deposit, not
  deposits with no event, so the phase reports `0/0/0` and (below the gate) logs nothing at all.
  Soroban RPC also keeps only ~7 days of event history, so the window to recover by re-indexing
  closes on its own.
- **Suggested fix:** Key `log_collector_state` by `(chain_id, contract_address)` so a newly
  configured contract starts from its own zero, or provide an explicit operational re-index with a
  start ledger. Short of that, the deploy checklist must set the id *before* the contract is used,
  and TD-118's "deposits awaiting a wire" count would at least make the gap visible.

### TD-140: The BitGo client has no caller

- **Date:** 2026-10-08
- **Location:** `packages/shared/src/bitgo/`. Left behind by `docs/exec-plans/active/evm-relayer-v5.md`.
- **Outbox half:** resolved 2026-11-03 / #1793 (module deleted; table + LEGACY_YIELD_MINTED_SQL kept).
- **Gap:** The EVM yield-mint phase was its only consumer and is deleted: the reworked EVM
  contracts mint yield inside `PipelineMinter.repay`, so there is nothing for it to submit. It was
  kept because BitGo is the architecture's named MPC vendor. Tracked by #1705.
- **Impact:** Dead code that still compiles and reads like a live path; `BITGO_*` env vars are
  gone from `.env.example`, so the client cannot be configured from it.
- **Suggested fix:** Delete `shared::bitgo` and `pub mod bitgo;` (and update the BitGo mention in
  `ARCHITECTURE.md`), or reconnect it when a BitGo signer returns.

### TD-141: An EVM `allow` stuck in the mempool blocks every later one

- **Date:** 2026-10-08
- **Location:** `packages/worker/src/relayer/evm/whitelist.rs` — `EvmWhitelister::submit_allow`.
- **Gap:** There is no fee bumping or replacement. alloy's default `SimpleNonceManager` reads the
  `pending` nonce, so after a 120 s confirmation timeout the stuck transaction keeps its nonce and
  every later `allow` queues behind it.
- **Impact:** A gas spike can stall whitelisting on that chain until the stuck transaction is mined
  or dropped. Each tick logs a timeout per candidate; the database is left untouched, so nothing is
  lost once it clears.
- **Suggested fix:** On timeout, rebroadcast the same nonce with bumped fees, or keep a per-chain
  nonce in the relayer and replace stale transactions explicitly.

### TD-159: `GET /v1/lps/me/payment-details` issues an unbounded number of references per LP

- **Date:** 2026-11-02
- **Location:** `packages/api/src/routes/lp_bank_deposits.rs`, `lp_requested_bank_details`.
- **Gap:** There is no rate limit or per-LP cap, and every successful call adds a row.
- **Impact:** An eligible LP (`Passed` with a linked address) can grow the table without bound.
  Every row still resolves to one LP, so attribution is not at risk.
- **Suggested fix:** A per-LP rate limit, or reusing the most recent reference within a short
  window, if product agrees.

---

## Post-MVP

- Automated bank integration (repayment identification currently manual)
- On-chain LTV oracle writes and automated enforcement triggers
- Withdrawal queue 4-tier mechanism (MVP is simple FIFO)
- Multiple Loan Originators
- Public bug bounty programme
- GenTwo MTN issuance

### TD-80: Email/password sessions cannot be revoked

- **Date:** 2026-09-22
- **Location:** `packages/api/src/auth.rs`, `packages/api/src/routes/auth/password.rs`
- **Gap:** Email logins issue the same stateless 24h ES256 JWT as wallet logins. There is still no refresh token, no `sessions` table, and no logout endpoint, so an issued token cannot be invalidated before it expires.
- **Impact:** No logout and no "sign out everywhere" on demand. **Closed by the password-reset work (2026-10-14):** a reset now ends every session on the account — `AuthClaims` refuses any token whose `iat` predates `accounts.password_changed_at` (`account_status::gate_session`). **Closed by #1380:** suspension no longer waits for the token to expire. `AuthClaims` (`packages/api/src/auth.rs`) reads `accounts.status` on every bearer-authenticated request via `account_status::gate_request`, and both mint paths (`POST /v1/auth/login`, `POST /v1/auth/verify`) refuse a suspended account via `account_status::gate_token_issue`, so `Suspended` — from a terminal KYB refusal or an operator action — bites on the account's very next request.
- **Suggested fix:** A 15-minute access token plus a rotating opaque refresh token in a `sessions` table — this also buys logout and "sign out everywhere", the remaining case for it now being per-session logout rather than suspension or password reset. Decided against for #1266 in favour of reusing the existing token; revisit before real LP traffic.

### TD-81: No rate limiting on signup / resend-otp

- **Date:** 2026-09-22
- **Location:** `packages/api/src/routes/auth/password.rs`
- **Gap:** `POST /v1/auth/login` is now bounded (3 attempts per 60s per address and per client, `login_attempts`), and so is `forgot-password` (10 per hour per client, scope `password_reset_ip`), but `signup` and `resend-otp` still have only the Turnstile captcha plus the per-account OTP cooldown. There is no per-client or global limit on either.
- **Impact:** Signup floods are bounded only by the captcha — and when `TURNSTILE_SECRET_KEY` is unset the captcha is a no-op, so both endpoints are entirely open. Once email delivery is real, a flood also burns send quota and sender reputation. The per-account OTP cooldown caps mail *per address*, not the rate at which an attacker walks new addresses.
- **Suggested fix:** Reuse `LoginAttemptRepo` — it is already scope-keyed and replica-safe. Add an `ip` counter on `signup`/`resend-otp` with a looser limit than login's. Note the same `X-Forwarded-For` dependency: with no proxy in front there is no client address to key on. An in-process `governor` limiter is one line but is per-replica, so it bounds nothing if the API runs more than one instance; a Postgres- or Redis-backed counter is the version that actually holds.

### TD-82: `lps.owner_chain_id` / `owner_address` are dead authorization columns

- **Date:** 2026-09-22
- **Location:** `packages/shared/src/lp_repo.rs`, `packages/shared/migrations/20260922000001_accounts_email_password_auth.sql`
- **Gap:** `lp_owner_guard` now authorizes on `owner_account_id`. The original owner pair is still written on wallet registration and still exposed in `LpResponse`, but nothing reads it for a decision, and it is `NULL` for every email signup.
- **Impact:** Two columns that look like authorization state and are not. A future reader may reintroduce a check against them, which would silently fail open for email-registered LPs (both columns `NULL`).
- **Suggested fix:** Once no consumer reads them, drop both columns and the `lps_owner_fk` constraint. Until then they are history only — the migration comment and the module doc both say so.

### TD-83: A fresh signup passcode resets the OTP attempt cap

- **Date:** 2026-09-22
- **Location:** `packages/api/src/routes/auth/password.rs`, `packages/shared/src/otp_repo.rs`
- **Gap:** `attempts` is per code, not per account. Issuing a new passcode supersedes the old row and starts a fresh row at `attempts = 0`, so the guess budget resets. There is no ceiling on how many codes an account may be issued in total. (The budget itself is not racy — `OtpRepo::claim_attempt` spends the attempt and checks the ceiling in one statement.)
- **Impact:** Much reduced now that the budget is one guess per code: both issue paths share a 60-second cooldown under a row lock, so an attacker gets ~1 guess per minute (~1,440/day, roughly a 0.14% daily chance of landing a given code). Still unbounded in total, so it remains worth closing. The captcha raises the cost further, and is a no-op when `TURNSTILE_SECRET_KEY` is unset.
- **Suggested fix:** A per-account ceiling on codes issued per rolling hour (the `otp_codes` rows already carry `created_at`, so this is a `count(*)` inside the existing locked transaction — no new state, replica-safe). Pairs naturally with the rate-limiting work in TD-81.

### TD-84: Roles hang off the wallet credential, not the account

- **Date:** 2026-09-22
- **Location:** `packages/api/src/routes/auth/password.rs`, `packages/api/src/routes/auth/wallet.rs`, `packages/shared/migrations/20260626000001_auth_users.sql`
- **Gap:** `accounts` is now the principal, but `roles` still lives on `auth_users` — a *credential* table. Wallet login issues `user.roles`; email login issues `Vec::new()` unconditionally. The same account therefore carries different privileges depending on which credential it authenticated with.
- **Impact:** Harmless today, because every role-holder (trustee, originator) signs in by wallet and no role-holder has a password. It stops being harmless the moment one of them sets one: they would authenticate successfully and then be silently unauthorized, which reads as a broken permission system rather than a missing role. It also means "grant this person the trustee role" has no answer for an email-only account.
- **Suggested fix:** Move `roles` to `accounts` and have both paths read it from there, leaving `auth_users` as pure credential material. The migration is mechanical (`accounts.roles TEXT[]`, backfilled as the union of the account's `auth_users` rows); the work is auditing the `has_role` call sites. Do this before issuing a password to anyone holding a role.

### TD-85: A signed-in user cannot change their password

- **Date:** 2026-09-22
- **Location:** `packages/api/src/routes/auth/password.rs`, `packages/shared/src/account_repo.rs`
- **Gap:** `#1266` shipped without password reset (descoped) and without change-password. **Reset closed 2026-10-14:** `POST /v1/auth/forgot-password` + `/reset-password` (`packages/api/src/routes/auth/password_reset.rs`) recover a verified account by a single-use emailed link, so the forgotten-password, mistyped-at-signup and overwritten-pending-password dead ends all have a way out. Change-password for an authenticated caller is still missing.
- **Impact:** A signed-in user who wants to rotate their password has to sign out and go through "forgot password" (wired end-to-end by #1359, 2026-10-15), which also ends every session they hold.
- **Suggested fix:** `POST /v1/auth/change-password` behind `AuthClaims`, taking the current and the new password, verifying the current one under `login`'s attempt limit, and stamping `password_changed_at` like a reset does (so other sessions end).

### TD-86: `login_attempts` rows are never collected

- **Date:** 2026-09-22
- **Location:** `packages/shared/migrations/20260922000002_login_attempts.sql`, `packages/shared/src/login_attempt_repo.rs`
- **Gap:** The table is keyed rather than appended, so it holds one row per distinct `(scope, key)` — but a key is only removed when that caller later signs in successfully. An address or client that fails and never returns leaves its row behind for good. `password_reset_ip` rows (`forgot-password`, 2026-10-14) are never cleared at all, since that endpoint has no success to clear on.
- **Impact:** Unbounded growth proportional to distinct addresses and client addresses attempted, which under a credential-stuffing run is exactly the set an attacker controls. No correctness impact (an expired window restarts in place), purely storage and index bloat.
- **Suggested fix:** A periodic `DELETE FROM login_attempts WHERE window_start < now() - interval '1 hour'` — `idx_login_attempts_window` already supports it. Either a worker job or an opportunistic sweep on a small fraction of calls; do not run it on every request.

### TD-88: OTP resend restarts the countdown even when no captcha token was available [RESOLVED 2026-10-21 / #1571]

- **Date:** 2026-09-24
- **Location:** `packages/frontend/src/components/useOtpModal.ts` (`onResend`), `packages/frontend/src/components/useEmailAuthFlow.ts` (`handleOtpResend`). Found while implementing #1265.
- **Gap:** `useOtpModal`'s `onResend` always restarts the 59s countdown once its `resend()` promise settles, whether it resolved or rejected. `useEmailAuthFlow.handleOtpResend` returns immediately (a no-op resolve) when no Turnstile token is currently held, e.g. a click that lands in the narrow window right after a previous resend reset the widget and before its next token has arrived. That click restarts the countdown without ever calling `resend-otp`.
- **Impact:** Rare (the invisible widget usually yields a token near-instantly), but when hit, the user sees the countdown restart and believes a fresh code is on its way when none was sent — indistinguishable from the backend's own deliberate cooldown-window silence (see TD-87), but here even the *cooldown* accounting is wrong, not just the mail.
- **Suggested fix:** `handleOtpResend` should signal "not ready yet" distinctly from "sent" (e.g. reject instead of silently resolving), and `useOtpModal.onResend` should only restart the countdown on a genuine send — or simpler, disable the `Resend` button (not just gate the handler) whenever no captcha token is currently held.
- **Resolution (2026-10-21, #1571):** already fixed in code by #1375 — `handleOtpResend` rejects with the captcha-state message ("Verification is still loading…" / failed / expired / unavailable) when no token is held, and `useOtpModal.onResend` shows that message and keeps the countdown untouched on rejection (`OtpModal.test.tsx` "a rejected resend … does not restart the countdown"). #1571 added the flow-level regression test (a Resend click with no token makes no `resend-otp` call and leaves the countdown alone) and closes the entry.

### TD-87: A single mistyped digit strands the user for up to a minute, silently

- **Date:** 2026-09-23
- **Location:** `packages/api/src/routes/auth/password.rs`, `packages/api/src/otp.rs`
- **Gap:** A passcode allows one guess, lives 60s, and cannot be re-sent until 60s after the previous send. A user who fumbles a digit therefore has a dead code and no way to get another until the cooldown elapses — and `resend-otp` answers `202` throughout, mailing nothing, because any other status would reveal that the address holds an unverified account.
- **Impact:** The most common user error in the flow now produces a dead end with no feedback: the screen says "check your inbox", no email arrives, and nothing explains why. Expect support load and drop-off at exactly the step where a new LP is being onboarded. The window is worst immediately after a send (a typo at t+5s means ~55s of silence).
- **Suggested fix:** No security-preserving message exists for the anonymous caller, so fix it in the UI instead: the frontend knows when it last triggered a send, so it can render the remaining cooldown on the OTP screen and disable Resend until it elapses (`useOtpModal` already runs a 59s countdown — wire it to the burn, not just to the initial send). Alternatively reconsider the 1-guess/60s TTL pairing: three guesses with a 10-minute TTL gave the same practical security once the cooldown is the binding control, and far more slack.

### TD-92: Deleting a KYB document is unbounded, so the per-LP cap can be cycled

- **Date:** 2026-09-24
- **Location:** `packages/api/src/routes/lps.rs` (`delete_my_document`), `packages/shared/src/kyb_document_repo.rs` (`delete`, `count_for_lp`)
- **Gap:** `DELETE /v1/lps/me/documents/{doc}` removes the row outright rather than tombstoning it (decided deliberately in #1267). `KYB_MAX_DOCUMENTS_PER_LP` can therefore only count live rows, so `upload ×20 → delete ×20 → repeat` never trips the cap.
- **Impact:** No correctness or storage-footprint problem — every object is removed with its row, so nothing accumulates. The cost is request volume: an authenticated LP can drive unlimited Spaces PUT/DELETE calls and API bandwidth at will. Bounded by the per-file size limit and by the account having to exist and be verified, so this is an abuse ceiling rather than an open door.
- **Suggested fix:** A per-LP upload rate limit (N uploads per hour, tracked like `login_attempts`) rather than reinstating tombstone rows, which were rejected on purpose. Only worth building if the pattern is actually observed.

### TD-93: A rejected KYB document can be erased along with the reason it was rejected

- **Date:** 2026-09-24
- **Location:** `packages/api/src/routes/lps.rs` (`delete_my_document`), `packages/shared/migrations/20260924000001_kyb_documents_untyped_and_storage.sql`
- **Gap:** Because delete is a hard delete, an LP removing a `Rejected` document also removes `reject_reason`, `reviewed_by`, and `reviewed_at`. Nothing records that the document was ever submitted or refused.
- **Impact:** An applicant can erase evidence that staff already reviewed and turned down. Bounded by the `Verified` freeze — a document staff *approved* can never be deleted — so a passed KYB always still refers to the bytes that earned it. The exposure is the rejection trail, not the approval trail, and there is no regulatory requirement pinned to it today.
- **Suggested fix:** If a rejection trail is ever required, append review decisions to the existing audit log (`docs/product-specs/audit-logging.md`) at the moment `review_document` runs, rather than depending on the document row surviving. That keeps the history independent of what the LP can delete.

### TD-94: A KYB upload can pin 100MB of API heap, and nothing bounds concurrency

- **Date:** 2026-09-25
- **Location:** `packages/api/src/routes/lps.rs` (`read_files`, `upload_my_documents`), `packages/api/src/config.rs` (`KybLimits::max_request_bytes`)
- **Gap:** Every accepted file is held in `Vec<UploadedFile>` until it is stored, because the content sniff must see the bytes before they go to Spaces. One request can therefore hold `KYB_MAX_FILES_PER_REQUEST × KYB_MAX_DOCUMENT_BYTES` (100MB at the defaults), and no concurrency limit applies to the route. Splitting the profile onto its own endpoint confined this to `POST /v1/lps/me/documents` — editing an entity no longer passes through a route that admits 100MB — but did not reduce the ceiling for uploads themselves.
- **Impact:** Ten concurrent uploads from verified accounts is roughly 1GB RSS. Signup is self-serve, so any verified account can reach it. Not a correctness problem and bounded per request, but it is an availability ceiling that scales with attacker concurrency rather than with anything we control.
- **Suggested fix:** Either stream each file to Spaces as it is drained — sniffing the first chunk rather than the whole buffer, which would hold one file rather than the batch — or put a `tower::limit::ConcurrencyLimitLayer` on this route alone. Streaming is the better fix and the larger change; the limiter is a one-line stopgap. Ingress-level request limits would also cover it, which is the conventional answer and why this is logged rather than built.

### TD-95: The per-LP document cap is not atomic with the inserts

- **Date:** 2026-09-25
- **Location:** `packages/api/src/routes/lps.rs` (`upsert_my_lp`), `packages/shared/src/kyb_document_repo.rs` (`count_for_lp`)
- **Gap:** `count_for_lp` and the per-file inserts run on separate connections with no lock or constraint between them. Two concurrent `POST /v1/lps/me` from the same account can both read `held = 19`, both pass `check_document_cap`, and leave the LP above `KYB_MAX_DOCUMENTS_PER_LP`.
- **Impact:** An LP can exceed its cap by roughly the number of requests it runs in parallel. Distinct from TD-92, which is about cycling the cap with deletes rather than racing it. Storage impact only — the cap is an abuse ceiling, not a correctness invariant, and every document still passes type and size validation.
- **Suggested fix:** `SELECT ... FOR UPDATE` on the `lps` row for the duration of the upload, or a trigger enforcing the count. Both serialise an LP's concurrent uploads, which is the point; neither is worth doing unless the overshoot turns out to matter.

### TD-96: A SendGrid send failure re-opens the signup enumeration oracle

- **Date:** 2026-09-28
- **Location:** `packages/api/src/routes/auth/password.rs:237` (the `NotifyExistingOwner` arm)
- **Gap:** That arm runs only for addresses holding a *verified* account, and the send is propagated with `?` (accepted trade-off, #1368). The `?` was dead code until #1368 wired a real provider; it is reachable now.
- **Impact:** A SendGrid rejection of that one recipient (suppression list, prior hard bounce) returns `500` where an unregistered address returns `202` — the exact "is this address a Pipeline customer?" signal the always-`202` contract exists to suppress. Also sharpens TD-81/TD-86: unlimited `signup` now burns send quota and sender reputation, not just CPU.
- **Suggested fix:** Swallow-and-log on this arm, or a durable outbox. One fix covers this and TD-97 — see there.

### TD-97: A failed send burns the passcode and the cooldown

- **Date:** 2026-09-28
- **Location:** `packages/api/src/routes/auth/password.rs:511` (`issue_and_send_passcode`)
- **Gap:** The `otp_codes` row is written — starting the 60s cooldown — *before* the send, and the send is propagated with `?` (accepted trade-off, #1368).
- **Impact:** If the send fails, the code exists, the cooldown runs, no mail arrives, and `resend-otp` answers `202` and mails nothing for the next minute — a user with no working passcode for up to a minute per failed send. That is TD-87's dead end, now provider-triggerable. Also sharpens TD-81/TD-86: unlimited `signup` / `resend-otp` now burns send quota and sender reputation, not just CPU.
- **Suggested fix:** Void the OTP row on send failure and swallow-and-log, or a durable outbox. One fix covers this and TD-96 — a durable outbox (or swallow-and-log plus a void) removes both the enumeration leak and the burned cooldown in one change.

### TD-98: The KYB transition and review SQL predicates are not integration-tested

- **Date:** 2026-09-30
- **Location:** `packages/shared/src/lp_repo.rs` (`submit_for_review`, `decide_kyb`, `link_address`), `packages/shared/src/kyb_document_repo.rs` (`review`) — Issue #1274.
- **Gap:** The repo's test rule forbids any test that reaches a real Postgres, so every pure predicate that states these rules (`KybStatus::may_transition_to`, `submit_blockers`, `pass_blockers`, `allows_document_review`) is unit-tested, but the SQL `WHERE`/`EXISTS` clauses that actually enforce them — including the `Failed` → `accounts.status = 'Suspended'` transaction and the race-closing `EXISTS` in document review — are not exercised by any automated test.
- **Impact:** A future edit to one of these queries can silently diverge from the pure function beside it (which is exactly the duplication the exec plan for #1274 accepted deliberately) with nothing but manual verification to catch it.
- **Suggested fix:** A DB-backed integration test tier, gated behind an explicit opt-in (not `DATABASE_URL`/`POSTGRES_URL`, per the repo's test rule) and run in CI against a throwaway Postgres — likely worth doing once, for every repo bound into SQL this way, rather than per issue.

### TD-99: A lost KYB decision email is lost silently and forever

- **Date:** 2026-10-01
- **Location:** `packages/api/src/routes/lps.rs` (`decide_kyb`), `packages/shared/src/email/` — Issue #1378.
- **Gap:** The decision email is sent inline and best-effort: the verdict commits first, and a send failure — or a failure to read the owning account for its verified address — is swallowed with a `tracing::warn!`. There is no retry, no outbox row, and no flag on `lps` recording that a notification was owed and never delivered; the only trace is a log line. Deliberate for epic #1376 (the verdict must not depend on SendGrid being reachable), and an outbox was explicitly ruled out of that epic's scope.
- **Impact:** An LP that opted in to hear the outcome of its review can be told nothing, and neither the LP nor a trustee can see that it happened. `ChangesRequested` is the costly case: the record sits unfrozen awaiting a correction the LP does not know was asked for, and the cycle stalls until someone opens the app. The inline send also puts SendGrid's 10s client timeout on the trustee's request latency.
- **Suggested fix:** A durable outbox table written in the same transaction as the decision, drained by a worker with retry and a dead-letter state. One change covers TD-96 and TD-97 as well — the auth emails have the same shape of problem from the other direction (they propagate where they should swallow), and an outbox removes the choice.

### TD-121: The home route briefly flashes the legacy layout while `GET /v1/lps/me` is in flight [PARTIALLY RESOLVED 2026-10-20 / #1576]

- **Date:** 2026-10-07
- **Location:** `packages/frontend/src/routes/index.tsx`, `packages/frontend/src/auth/AuthFlowProvider.tsx` — Issue #1422.
- **Gap:** `deriveHomeState` treats `lpRead === "unknown"` (the LP read has not resolved yet) as `"legacy"` rather than `"unverified"`, since there is no designed loading state for the home grid. `AuthFlowProvider`'s `GET /v1/lps/me` starts at app mount (it sits above the router in `main.tsx`), so a signed-in, wallet-disconnected user sees today's pre-#1419 layout for one request round-trip before the grid swaps to `"unverified"` (or stays `"legacy"` once the read resolves).
- **Impact:** A one-RTT layout flash on every fresh load for exactly the population this state targets (signed in, KYB bypassed or incomplete, no wallet). Cosmetic, not a data-correctness issue — nothing fabricated renders during the window.
- **Suggested fix:** A designed loading state for the home grid (skeleton or the `"zero"` composition held briefly) would remove the flash, but Figma has not designed one; revisit once states 3–6 make the full state machine's loading behavior worth designing once rather than per state.
- **Extended 2026-10-07 (#1423):** the same shape now applies to the **balance** reads. `deriveHomeState`'s `plusdIsZero`/`splusdIsZero` inputs come from `isDisplayZero`, and `isDisplayZero(undefined, d)` is `true`, so a connected `UnderReview` LP that actually holds PLUSD renders state 3 for one balance round-trip before the grid falls back to `"legacy"` — the inverse of the LP-read flash above, and fixed by the same designed loading state.
- **Partial resolution (2026-10-20, #1576):** the LP-read half is closed — `deriveHomeState` returns `"loading"` while `lpRead === "unknown"` and the route renders a skeleton through `HomeDashboardGrid` (compact-state geometry, `aria-busy`, no CTA), so the legacy layout no longer flashes before `GET /v1/lps/me` resolves. The **balance-read** flash in the 2026-10-07 extension (unresolved balances read as displayed-zero, so a PLUSD-holding `UnderReview`/`Passed` LP renders state 3 / `"legacy"` for one balance round-trip) remains open.

### TD-122: Four near-identical desktop home-grid branches in `routes/index.tsx` [RESOLVED 2026-10-20 / #1577]

- **Date:** 2026-10-07
- **Location:** `packages/frontend/src/routes/index.tsx` (`Home`'s `homeState === "zero" | "unverified" | "kyb-pending" | "legacy"` ternary) — Issues #1422 and #1423, following #1421's precedent of adding a branch rather than refactoring.
- **Gap:** The four branches share the same 7-column grid shape (`grid-cols-7 gap-4`, the same `RecentActivityCard` absolute-position wrapper, the same `QnaSection` footer slot) and differ only in which card fills each of the two left-hand slots and which handlers get wired to the shared cards. Nothing is extracted — each branch is a full, separately-maintained copy.
- **Impact:** A shared-structure change (grid gap, `RecentActivityCard` positioning, `QnaSection` wrapper) now needs editing in four places, and that cost grows again once states 4–6 (#1424–#1426) land as further branches.
- **Suggested fix:** Extract the shared grid shell (RecentActivityCard slot, QnaSection footer, grid classes) into a small composer that takes the two left-hand slots as render props or children, once states 4–6 make seven near-identical branches the alternative.
- **Resolution (2026-10-20, #1577):** By then seven branches. The shell (grid container, Recent-activity slot, Balances wrapper, `QnaSection` footer) lives in `routes/-HomeDashboardGrid.tsx` (`HomeDashboardGrid` with `hero` / `balances` / `third` slots, plus `CompactBalances` and `CompactAddUsdStack`); `routes/index.tsx` picks the slot contents per state. Verified byte-identical for all seven states by diffing the grid's `outerHTML` before and after.

### TD-123: Both loan-registry readers construct the six new mutable-data fields as zero placeholders [RESOLVED 2026-10-08 / #1433, #1434]

- **Date:** 2026-10-07. **Stellar half closed 2026-10-08 (#1433). EVM half closed 2026-10-08 (#1434).**
- **Location:** `packages/worker/src/indexer/loan_registry_reader.rs` (EVM) and `stellar/loan_registry_reader.rs` (Stellar) — Issue #1432, decision D4.
- **Gap:** #1432 reshaped the shared `MutableLoanDataView`/`LoanSnapshot` to the reworked contracts' field set (`current_rate`, `carved_out`, `disbursed`, `repaid`, `written_down`, `interest_adjustment`), but deliberately left the per-arm readers' actual decode untouched. #1433 replaced every `// #1433:` placeholder on the Stellar arm; #1434 replaced every `// #1434:` placeholder on the EVM arm (`decode_mutable_loan_data`, `decode_immutable_loan_data`) with a real decode of the corresponding contract fields, including the `ppm_to_bps` conversion for `current_rate`/`senior_interest_rate_bps`.
- **Resolution:** Both readers now decode all fields for real; `grep -rn '// #143[34]:' packages/` returns nothing.

### TD-124: During a rolling deploy, the API must be upgraded before the worker

- **Date:** 2026-10-07 (direction corrected 2026-10-08 — the original entry had the compatibility backwards).
- **Location:** `packages/shared/src/loan_snapshot.rs` (`LoanSnapshot`) — Issue #1432, decision D2/R2.
- **Gap:** #1432 removed `#[serde(deny_unknown_fields)]` from `LoanSnapshot` and added six fields with `#[serde(default)]` (`current_rate`, `carved_out`, `disbursed`, `repaid`, `written_down`, `interest_adjustment`), while deleting `ccr_bps`, `last_reported_ccr_timestamp` and `current_location` (no `#[serde(default)]`, required on `main`). This makes compatibility strictly **one-directional, new-reads-old**: a post-#1432 binary deserializing a pre-#1432 snapshot ignores its extra `ccr_bps`/`last_reported_ccr_timestamp`/`current_location` keys (no guard to violate) and defaults the six missing new fields — succeeds. The reverse fails on **both** counts at once: a pre-#1432 binary (`deny_unknown_fields` + `ccr_bps` etc. required, no default) deserializing a post-#1432 snapshot hits unknown-field rejection for the six new keys *and* missing-field rejection for the three deleted ones.
- **Impact:** `ContractLogsRepo` (`packages/shared/src/contract_logs_repo.rs:297,364,446,1006`) propagates that deserialize failure as an `anyhow::Error` from `serde_json::from_value`, failing the whole query — not a per-row degradation. So in a rolling deploy, if the **worker** is upgraded first, every API pod still running the old binary throws on the first snapshot the new worker writes, for every query that touches that loan. If the **API** is upgraded first, new API instances read old-shaped snapshots from the still-old worker without error (defaults fill the gap) until the worker catches up. **Operational constraint: roll the API before the worker, never the reverse, for this change.**
- **Suggested fix:** None needed given the ordering constraint is followed — note it in the deploy runbook if one exists, or treat this entry as that note.

### TD-125: `1250-kyb-otp.md` still routes the reader through a trigger that no longer exists

- **Date:** 2026-10-08
- **Location:** `docs/user-stories/epic-1247/1250-kyb-otp.md` — found while writing `1442-otp-error-edit.md` for Issue #1442.
- **Gap:** Every story in that doc opens by telling the reader to go to `/test?tab=auth` and click "Open OTP screen". That trigger was removed from `packages/frontend/src/routes/test.tsx` when #1362 landed the production entry point (TopBar → Sign Up / Sign In → OTP), so the doc's pre-conditions cannot be satisfied as written.
- **Impact:** The QA pass for epic #1247 executes every user-stories doc under `docs/user-stories/epic-1247/`; #1250's stories dead-end at step 1 and have to be re-derived by hand against the production path each time, or get skipped. #1442's new doc writes its stories against the production entry point instead, so the two docs now disagree on how to reach the same screen.
- **Suggested fix:** Rewrite #1250's pre-conditions against the production entry point, and sweep the other epic-1247 docs for the same stale `/test?tab=auth` trigger (`1265-wire-kyb-auth.md` names it too) in one pass rather than per issue.

### TD-126: `LoanRolledOver`/`EconomicsAmended` store `new_rate` in the contract's raw `ONE` scale with no conversion [RESOLVED 2026-10-21 / #1595]

- **Date:** 2026-10-08. **Widened 2026-10-08 (#1434)** — confirmed the same gap on the EVM arm.
- **Location:** `packages/worker/src/indexer/stellar/loan_registry_parsers.rs` and `packages/worker/src/indexer/parsers.rs` (`parse_loan_rolled_over`, `parse_economics_amended` on both arms), `packages/api/src/routes/audit_log.rs` (`format_action` arms for both events) — Issue #1433 finding F8, Issue #1434 finding F16.
- **Gap:** Both contracts' `new_rate` is the same `ONE = 1_000_000` fixed-point value as `current_rate`/`senior_interest_rate` (Stellar: `lib.rs:30`, `storage.rs:344`; EVM: `LoanRegistryUpgradeable.sol:17`), and every parser on both arms writes it into the event params unconverted. The loan mapper stores those params under `params.event`, but `audit_log.rs` read `new_rate` / `new_maturity_timestamp` at the top level of `params`, so both fields rendered `null` in the Trustee feed (#1532) — the raw-scale value was never actually visible there.
- **Impact:** The rollover / amendment rows showed no rate or maturity at all; once read from the nested object the raw value would have rendered a 10% rate as `100000`.
- **Suggested fix:** Read the nested `event` object and convert at read time, so already-stored rows need no backfill.
- **Resolution:** `format_action` reads `params.event.new_rate` / `new_maturity_timestamp` and renders `details.new_rate_bps` through `shared::loan_economics::ppm_to_bps_floor` (ppm to bps, e.g. `150000` to `1500`). The parsers still store the raw 1e6-scaled value, which `EconomicsEventRow` and the waterfall epoch timeline rely on.

### TD-127: `docs/product-specs/loans-data.md` "Key events" section is v1 design-era drift

- **Date:** 2026-10-08
- **Location:** `docs/product-specs/loans-data.md` (the "Key events" section) — Issue #1433, finding F9.
- **Gap:** Lists `LoanMinted`, `LoanStatusChanged`, `MetadataUpdated` and a flat 8-arg `PaymentRecorded` — event names the indexer has never used on either chain arm — alongside the deleted `LocationUpdated`. It predates both the EVM and Stellar contract implementations.
- **Impact:** A reader of this spec gets a wrong picture of the actual on-chain event surface; no code depends on it.
- **Suggested fix:** Rewrite the section against the current contract sources (`pipeline-stellar-contracts/contracts/loan-registry/src/event.rs` and the EVM equivalent) once both #1433 and #1434 have landed.

### TD-128: `docs/references/smart-contracts.md` documents a LoanRegistry surface neither shipped repo implements

- **Date:** 2026-10-08
- **Location:** `docs/references/smart-contracts.md` (`:1026`, `:1051-1052`, `:1069-1071`, `:1168`, `:1297`, `:1462`, `:1470`) — Issue #1433, scope note.
- **Gap:** The reference documents the v2.3 *designed* EVM contract (`updateCCR`, `updateLocation`, `ccrBps`, `location`) rather than either shipped repo's current LoanRegistry.
- **Impact:** A reader of this 1,600-line reference gets a surface that does not exist on-chain today; no code depends on it.
- **Suggested fix:** Realign the reference against the shipped contracts — its own standalone issue given its size, out of scope for a parser-realignment bug fix.

### TD-129: EVM cumulative repayment totals are reconstructed off-chain and six of seven fields have no self-heal

- **Date:** 2026-10-08
- **Location:** `packages/worker/src/indexer/loan_registry_reader.rs` (`cumulative_repayment_data` → `None`), `packages/worker/src/indexer/loan_mapper.rs` (`reconstruct_cumulative`, `accumulate_repayments`) — Issue #1434, finding F3, decision D3, risk R1.
- **Gap:** `cumulativeRepaymentData()` no longer exists on the reworked EVM contract; its replacement `RepaymentTotals` (`LoanRegistryUpgradeable.sol:28-32,96`) is a private, lossy 3-field mapping (`mgmtFee`+`perfFee` merged into `interestFees` at `:331`; `equityDistributed`/`oetAlloc` not accumulated at all). The mapper reconstructs the full 7-field total from indexed `PaymentRecorded`/`PaymentUnrecorded` rows instead. `senior_principal_repaid` is overridden from `mutable.repaid` and self-heals even if a row was never indexed; the other six fields (`offtaker_received`, `senior_interest`, `equity_distributed`, `mgmt_fee`, `perf_fee`, `oet_alloc`) do not.
- **Impact:** A `PaymentRecorded` row that is never indexed (RPC gap, a `start_block` set past existing payments, a parser regression) leaves those six fields permanently understated, with no on-chain read to correct them. Reachable on stage, which runs Hoodi (560048, see TD-131); no on-chain read corrects the six fields.
- **Suggested fix:** A reconciliation job comparing `loanMoney().accruedInterest` against `gross − (senior_interest + mgmt_fee + perf_fee) + interest_adjustment` would detect drift; not part of this Issue.

### TD-130: EVM relayer's yield-mint phase targets a contract that no longer exists [RESOLVED 2026-10-13 / feature/evm-relayer]

- **Date:** 2026-10-08
- **Location:** `relayer/config.rs:27-29` (`yield_minter_address` doc comment), `relayer/yield_mint/mod.rs` — Issue #1434, finding F14.
- **Gap:** Both still document and submit against `PipelineYieldMinter`, which does not exist anywhere in `pipeline-contracts/src/` — it was replaced by `PipelineMinter` in the contracts rework.
- **Impact:** Was latent while no EVM chain ran; stage now runs Hoodi (560048, TD-131). Resolved by deleting the phase.
- **Suggested fix:** Out of epic #1431 scope (decision 4) — track as its own issue once the relayer's EVM arm is scheduled for work.
- **Resolution:** The phase is deleted rather than rewritten: the reworked contracts mint yield inside `PipelineMinter.repay`, so there is nothing for a relayer to submit (`docs/exec-plans/active/evm-relayer-v5.md`, D1). `relayer/yield_mint/` and its `yield_minter_address` setting are gone; the orphaned BitGo client is TD-140.
- **Follow-up (#1595):** `YieldMinted` is no longer indexed, so the Dashboard's `cumulative_yield_total` and `/v1/dashboard/yield-history` froze; they now add Minter `CashRepaid` mints (net of `CashRepaymentReversed`) to the historical `YieldMinted` rows (#1533), as the LoanBook `minted_yield` does (#1525). The portfolio `GET /v1/stats/yield` is a separate gross-accrual estimate and is unaffected.

### TD-131: No Ethereum mainnet deployment of the reworked contracts, and no prod environment mapping for EVM [PARTIALLY RESOLVED 2026-11-18 / #1503]

- **Date:** 2026-10-08 (narrowed 2026-11-18)
- **Location:** `pipeline-contracts/deployments/` (only `hoodi-v5.json` is post-rework; no mainnet file), `argocd/pipeline/prod.yaml` (`CHAINS="99000002"`, zero `VITE_*` EVM addresses) — Issue #1434, finding F9.
- **Gap:** A post-rework Hoodi deployment exists (`hoodi-v5.json`, contracts #50/#53) and stage (`argocd/pipeline/test.yaml`) runs it: `CHAINS="99000001,560048"`, API/worker `CHAIN_560048_*` and LP/Trustee `VITE_EVM_*` addresses are mapped (argocd #498–#501). What remains is mainnet only: no Ethereum mainnet deployment of the reworked contracts, so there are no addresses or deploy block to put in `prod.yaml`, and `pipeline-contracts` still has no deploy CI job or doc naming which deployment serves which environment.
- **Impact:** Blocks #1436 (Ethereum mainnet config) in substance. Prod EVM stays dark by design. The exact variables to flip once a mainnet deployment exists are in the #1436 comment; the repo-side env docs (`.env.example`, `docs/FRONTEND.md`) are current for Hoodi v5 (#1503).
- **Suggested fix:** Deploy the reworked contracts to mainnet, then follow #1436; stand up a deploy pipeline and environment mapping for `pipeline-contracts`, analogous to what `pipeline-stellar-contracts` has for `test.yaml`'s deployment-id references.

### TD-132: `outstanding` is defined two ways between the EVM contract and the API [PARTIALLY RESOLVED 2026-10-15 / #1524]

- **Date:** 2026-10-08
- **Location:** `LoanRegistryUpgradeable.sol:657` (`_outstanding = disbursed − repaid − writtenDown`) vs. `packages/api/src/routes/loan_book.rs:1374` (`original_senior_tranche − senior_principal_repaid`) — Issue #1434, finding F4.
- **Gap:** The two values are not interchangeable — one nets off write-downs and gross disbursed, the other nets off original tranche size and cumulative principal repaid — and nothing in either codebase states this is deliberate.
- **Impact:** Unverified whether the two converge in every state transition; not touched by #1434 because `loanMoney()` (the contract's getter for its definition) has no consumer and was deliberately not called (F4).
- **Suggested fix:** A reconciliation check or an explicit doc note on which definition each Trustee surface uses and why.
- **Resolution (partial):** All LoanBook readers (`loan_book.rs`, `ccr_history.rs`, `collateral_valuation.rs`, `waterfall.rs`) now use `LoanSnapshot::outstanding_senior_principal()` = `disbursed − repaid − written_down`, the contract definition. The remaining sites (`portfolio.rs`, `capital_allocation.rs`, `financial_position.rs`) are tracked by #1534.

### TD-133: EVM `WireInMatcher` (not yet written) has a `receiver` casing trap waiting for it [RESOLVED 2026-10-13 / feature/evm-relayer]

- **Date:** 2026-10-08
- **Location:** Future `relayer/evm/wire_in_match.rs` (does not exist yet); precedent at `relayer/stellar/wire_in_match.rs` — Issue #1434, finding F12.
- **Gap:** The EVM Minter parser writes `receiver` as `to_checksum(None)` (mixed-case EIP-55); `CHAIN_<id>_YIELD_MINTER_CONTRACTS` is typically configured lowercase in env. A matcher ported verbatim from the Stellar arm's `l.params->>'receiver' <> $2` string comparison would be true for every row.
- **Impact:** Latent while no EVM `WireInMatcher` existed; stage now runs Hoodi (560048, TD-131). Recorded so its author does not inherit a silent bug.
- **Suggested fix:** Lowercase (or checksum) both sides of the comparison before the EVM matcher is written.
- **Resolution:** The EVM relayer reuses the shared `phase_match_wire_ins` and binds the minter as `EvmRelayerSettings::minter_id()`, which re-renders `CHAIN_<id>_EVM_INDEXER_MINTER_ADDRESS` with `to_checksum(None)` whatever case it is configured in, so both sides of `receiver <> minter` and the `contract_address` filter are EIP-55. Pinned by `tests/evm_relayer_config.rs`; exercised end to end on a Hoodi v5 fork, where an escrowed wire (receiver = minter) stayed unmatched until its `WireInAssigned`.

### TD-134: The EVM indexer sleeps `POLLING_INTERVAL_MS` twice per cycle, so the effective cadence is double the configured value

- **Date:** 2026-10-09
- **Location:** `packages/worker/src/indexer/poller.rs:120` (inter-chunk sleep in `EvmEventPoller::poll`) and `packages/worker/src/indexer/mod.rs:163` (cycle sleep in `index_loop`) — Issue #1435, open question Q1.
- **Gap:** `index_once` caps `end` at `cursor + block_range - 1`, so `poll` runs exactly one chunk per cycle under normal operation and its trailing sleep composes with the loop's own. An operator who sets 500 ms gets a ~1 s cadence. EVM-only: `StellarEventPoller::poll` has no inter-chunk sleep, so the Stellar arm's cadence is exactly its configured value.
- **Impact:** Cosmetic today (nobody tunes to the millisecond), but #1435 made the knob per-chain, so the doubling is now inherited by every per-chain override and will mislead whoever sizes a mainnet cadence. Documented in `.env.example` rather than fixed.
- **Suggested fix:** Drop the trailing sleep in `poll` after the final chunk (or skip it when `current > to_block`). That makes the real cadence equal the configured value, so to preserve today's behaviour the defaults must be **doubled** (500 → 1000 ms), not halved — halving them would land on a 250 ms real cadence, four times today's RPC poll rate.

### TD-135: A `Failed` KYB verdict suspends the account, so no authenticated surface can ever render its declined copy

- **Date:** 2026-10-12
- **Location:** `LpRepo::decide_kyb` (`packages/shared/src/lp_repo.rs`) sets `accounts.status = 'Suspended'` in the same transaction as a `Failed` verdict; `AuthClaims::from_request_parts` (`packages/api/src/auth.rs`) re-reads account status on every bearer request and refuses with `403 account_suspended` (`packages/api/src/account_status.rs`) — Issue #1426.
- **Gap:** `GET /v1/lps/me` 403s from the request immediately after a `Failed` verdict lands, so the home route's `lpRead` can never resolve to `"loaded"` with `kyb_status: "Failed"` (it sees `"error"` and renders `"legacy"`), and `/account`'s production read never reaches `readState: "loaded"` either. Since #1465, the in-session `account_suspended` 403 also signs the LP out via the global `subscribeSessionEnded` seam (the `suspended` reason) before `/account` can render, so `useAccountPage`'s own 403 stand-in is demoted to a defensive fallback (still shipped and tested, for a tree mounted without the root subscriber, or a future call site the header sniff misses) rather than the realistic path it was before. No authenticated surface renders the declined copy at all in a running app anymore — `AddUsdCard variant="declined"`, the home route's `"kyb-problem"` branch, `AccountDocumentsCard`'s `failed` banner, and `useAccountPage`'s stand-in are all unit-testable only.
- **Impact:** A `Failed` LP is signed out and sees "This account is suspended. Contact support." on their next sign-in attempt, never the purpose-built home card, document banner, or declined-stand-in copy. QA cannot verify any of those three surfaces end-to-end against a live `Failed` account.
- **Suggested fix:** Decide whether `Failed` should actually suspend the account (freezing login for anyone, forever) or should instead freeze only writes the way `UnderReview`/`Passed` do, leaving reads open so `kyb_status: "Failed"` is observable. A product/backend decision, not a frontend one.

### TD-136: `kyb_decision_reason` and per-document `reject_reason` are served and rendered nowhere

- **Date:** 2026-10-12
- **Location:** `GET /v1/lps/me` serves `kyb_decision_reason` on the LP and `reject_reason` on each document (`packages/api` LP response shape); `documentsFromLp` (`packages/frontend/src/components/account/accountPageState.ts`) maps `LpDocument` to `AccountDocumentRecord` and drops `reject_reason` on the floor — Issue #1426.
- **Gap:** Neither the home route's declined card, the Account page's `invalid`/declined banners, nor `AccountDocumentRow` render either field. An LP told to "re-upload" or "check and try again" is never told *why* — which document, what was wrong with it.
- **Impact:** LP support burden: every `ChangesRequested`/`Failed` verdict requires a support contact to learn the reason already sitting in the API response.
- **Suggested fix:** Thread `kyb_decision_reason` into the home/`Account` declined copy and `reject_reason` into `AccountDocumentRow`'s rejected-row caption. A product/design decision (copy, placement), not purely mechanical — logged rather than fixed inline.

### TD-137: No Figma frame exists for the Account page's declined (`Failed`) state

- **Date:** 2026-10-12
- **Location:** `docs/frontend/account-page.md` § "The under review stand-in" — Issue #1426.
- **Gap:** The Account column in the Figma file holds only `6701-98137`, `6701-98175`, `6701-97942`, `6701-98061`, `6701-98099`, `6701-97982`, `6701-98022` — none a declined/`Failed` state. The page ships a stand-in built from designed parts (the `under-review` banner chrome with `failed` styling and the already-shipped 403 copy), the same pattern already used for the `under-review` stand-in itself.
- **Impact:** No ground truth to pixel-verify the declined Account banner against; a future designer pass could redesign it as a dedicated frame and invalidate the stand-in.
- **Suggested fix:** Designer ask — request a dedicated declined-state Account frame.

### TD-138: The home grid derives connection from the active wallet view; the header derives it from any-wallet presence [RESOLVED 2026-10-28 / #1671]

- **Date:** 2026-10-12
- **Location:** `packages/frontend/src/routes/index.tsx` (`isConnected` from `useWalletView().kind`) vs `TopBar`/`MobileNavMenu` (`useWalletPresence().isAnyConnected`, #1458) — Issue #1460.
- **Gap:** A Stellar-connected visitor whose active wallet view is still the default EVM sees the header's account icon (`isAnyConnected` is true) over a "Sign Up" zero-state grid (the home route's `isConnected` reads the EVM view, which is disconnected). `setKind` is only ever called by the Account page / its dropdown, never by `ConnectWalletModal`, so a freshly Stellar-connected visitor who has not yet visited `/account` stays on the EVM view by default.
- **Impact:** Visually inconsistent combination, first observable once #1460 shipped state 7 (a sessionless zero/wallet-only split that depends on the active view). No functional breakage — the header's affordances (account icon → `/account`) still work.
- **Suggested fix:** Either derive the header's icon from the active view too, or derive the home grid's connection from any-wallet presence and resolve balances/activity across both namespaces. Both are product decisions, not mechanical fixes.
- **Narrowed by #1475 (2026-10-13):** entering `/account` now persists the single connected namespace as the active view, so the grid agrees with the header from then on, and the home heading keys on the header condition (`isAuthenticated || isAnyConnected`). Remaining gap: a visitor who connects one namespace and never opens `/account` still sees the zero-state grid under the account icon.
- **Resolved by #1512 (2026-10-14):** `useWalletView().kind` is derived from the connected wallet, so the grid, the header and `/account` always agree.
- **Resolution (2026-10-28, #1671):** `useWalletView().kind` in `packages/frontend/src/wallet/WalletViewContext.tsx` is derived from the connected wallet (#1512), so the grid, header and `/account` agree.

### TD-139: Completing Add email from the wallet-only state (#1460) lands the visitor in `"legacy"`, not a designed state

- **Date:** 2026-10-12
- **Location:** `packages/frontend/src/components/homeState.ts` (`"legacy"` fallback) — Issue #1460, following #1459's Add email flow.
- **Gap:** After `Start Verification` → Add email → OTP → session, the visitor is signed-in + connected + `lpRead: "absent"` (no LP profile submitted yet). `deriveHomeState`'s `"unverified"` branch requires `!isConnected`, so this combination falls through to `"legacy"` — today's pre-#1419 taller-card layout, with no `AddUsdCard` at all, dropping the "Verify your account" card the visitor just acted on.
- **Impact:** The one-click registration path #1460 opened up lands the visitor on a layout with no verification CTA, immediately after they asked to verify. Documented as the expected follow-on in the #1460 user-stories doc so QA does not file it as a defect.
- **Suggested fix:** Design state "signed in, connected, KYB not started" (session + connected + `NotStarted`/absent) as its own home state, the same way states 2–7 were each designed individually.

### TD-142: Stellar `Pledged` rows carry only ids, not the pledged lot's details
- **Date:** 2026-10-14
- **Location:** `packages/worker/src/indexer/stellar/collateral_registry_parsers.rs` — Issue #1481.
- **Gap:** The `pledged` event has no data fields, and Soroban `simulateTransaction` reads only current state, so a `lot()` read at index time would return later state during catch-up. The row stores `{loan_id, lot_id}` only.
- **Impact:** Consumers cannot see the original quantity, kind or valuation of a lot from `contract_logs` alone.
- **Suggested fix:** Enrich from the pledge transaction's `resultMetaXdr` ledger-entry diff, which is ledger-accurate. Decoding the `pledge` invocation args is more fragile when a multisig or admin contract wraps the call.

### TD-143: Implicit lot stage transitions are not materialised in `contract_logs`
- **Date:** 2026-10-14
- **Location:** `packages/worker/src/indexer/stellar/collateral_registry_parsers.rs` — Issue #1481.
- **Gap:** Release or liquidation to zero quantity (lot becomes `Delivered` / `Sold` / `Paid`) and `set_control(Acknowledged)` on an `Assigned` receivable change the stage without a `stage_updated` event; the indexer stores events as emitted and derives nothing.
- **Impact:** A consumer reading only `StageUpdated` rows sees a stale stage.
- **Suggested fix:** Derive the stage at read time using the rules in `docs/references/collateral-registry-events.md`, or add a materialised lot-state projection once enrichment (TD-142) exists.

### TD-145: EVM CollateralRegistry rows are raw events
- **Date:** 2026-10-14
- **Location:** `packages/worker/src/indexer/collateral_registry_parsers.rs` — Issue #1484.
- **Gap:** `Pledged` carries only ids (a block-pinned `lot()` read would be needed for lot details); implicit stage changes (release or liquidate to zero, `setControl` moving Assigned to Acknowledged) emit no event and are not synthesised; `Released` and `Liquidated` carry no remaining quantity; `MarginCall` can repeat and nothing fires on recovery; `value_per_unit` and quantities are stored raw at 6 decimals on EVM versus 7 on Stellar.
- **Impact:** A consumer of `contract_logs` alone cannot reconstruct lot state or compare values across chain kinds without per-chain scaling and read-time derivation.
- **Suggested fix:** Enrich `Pledged` with a block-pinned `lot()` read, derive implicit stages at read time (see `docs/references/collateral-registry-events.md`), and scale by chain kind in the consumer.

### TD-146: EVM deal-token discovery has no backfill sweep and grows every `eth_getLogs` address list

- **Date:** 2026-10-14
- **Location:** `packages/worker/src/indexer/deal_tokens.rs`, `packages/worker/src/indexer/poller.rs` (`fetch_chunk_logs`) — Issue #1485.
- **Gap:** The deal-token registry is seeded only from indexed `DealRegistered` rows (no `deal(loanId)` sweep), so deals registered before the factory was indexed are never tracked. Each deal also adds two addresses to every chunk's token fetch; the address-limit failure mode is resolved (#1493): token addresses are fetched in separate `eth_getLogs` calls of at most 25, apart from the core contracts, so only the per-chunk call count grows (one extra call per 25 tokens).
- **Impact:** Operators must set the factory address at deploy time or rewind the cursor to recover earlier deals. Request count per chunk grows linearly with the number of deal tokens.
- **Suggested fix:** An optional startup sweep over `deal(loanId)` for known loan ids.

### TD-148: `not_minted_yield` is structurally about 0 for minter-era repayments and its fee inputs disagree

- **Date:** 2026-10-15
- **Location:** `packages/api/src/routes/loan_financials.rs` (`build_response`), `packages/shared/src/minted_yield.rs` — Issue #1525.
- **Gap:** Minter repayments mint interest and fees atomically, so `not_minted_yield = (interest + fees) - minted_yield` is about 0 once a repayment is indexed. The `fees` field still excludes `oet_alloc`, but `not_minted_yield` now counts `oet_alloc` on the realized side, like the minted fee leg (`mgmt_fee + perf_fee + oet_alloc` from `PaymentRecorded`).
- **Impact:** The field carries no signal for minter-era loans and its inputs are not like for like.
- **Suggested fix:** Revisit the field's semantics and likely retire it (and the trustee close gate that reads it) in a later issue.

### TD-149: Portfolio read loan snapshots unscoped by LoanRegistry address [RESOLVED 2026-10-26 / #1538]

- **Date:** 2026-10-15
- **Location:** `packages/shared/src/contract_logs_repo.rs` (the former unscoped `list_latest_loan_snapshots_for_chain`, `list_loan_lifecycle_events`, `get_earliest_origination_date`, all deleted in #1538), `packages/api/src/routes/portfolio.rs` — Issue #1526.
- **Gap:** LoanBook, financial position, capital allocation (#1586) and the dashboard (#1595) use the registry-scoped repo methods, while `GET /v1/stats/yield` in `portfolio.rs` keeps the chain-only variants, so each query pair is duplicated.
- **Impact:** After a LoanRegistry redeploy on the same chain, portfolio yield can mix the old and new registry's loan ids, and the duplicated repo methods must be kept in step.
- **Suggested fix:** #1538 migrates the portfolio to the scoped methods, adds the scoped `get_earliest_origination_date`, and deletes the unscoped duplicates.
- **Status:** resolved. Financial position and capital allocation migrated in #1586, the dashboard in #1595, `/v1/stats/yield` in #1538 (scoped readers added, unscoped duplicates deleted).

### TD-150: The submission link is not LoanRegistry-scoped

- **Date:** 2026-10-16
- **Location:** `packages/shared/src/submitted_loan_repo.rs` (`link_drawn`), `packages/shared/migrations/20261015000001_submitted_loans_target_chain.sql` (`submitted_loans_chain_loan_uk`) — Issue #1529.
- **Gap:** `submitted_loans.(chain_id, loan_id)` carries no registry address, so it cannot tell two LoanRegistry deployments on one chain apart (the #1526 rationale).
- **Impact:** After a redeploy on the same chain, a reused `loan_id` collides with the old registry's link. `link_drawn` skips it, the indexer logs a `warn`, and the new submission stays unlinked until an operator unlinks the stale row.
- **Suggested fix:** #1545 adds the registry address to the link and the unique index.

### TD-151: No EVM `draw_loan` from the Trustee app — Approve is gated to Stellar-targeted submissions [RESOLVED 2026-11-18 / #1573]

- **Resolved (#1573):** `useDrawLoan` has an EVM arm (`drawEvmLoan`, `AccessManager.execute(registry, drawLoan)`), the API serves the EVM `draw_loan` block at 6 decimals, and Approve opens on `ENV.EVM_CHAIN_ID` (`drawChainReason`); other chain ids keep the gate.
- **Date:** 2026-10-16
- **Location:** `packages/trustee/src/routes/-useOriginationReview.ts` (`approveBlockedReason`), `packages/trustee/src/api/useDrawLoan.ts`
- **Gap:** Submissions can now target an EVM chain (#1529 backend, #1536 form), but the trustee's chain-first Approve (#831) only knows the Stellar executor → `draw_loan` path. #1536 therefore disables Approve for a non-Stellar target with an explanatory line; Reject / Request changes still work.
- **Impact:** An EVM-targeted submission cannot be approved from the Trustee app until an EVM draw path exists (the LoanRegistry `mintLoan`/draw call signed by the trustee's EVM wallet, plus the same simulate-then-sign ordering and idempotency guard). Until then such submissions sit `InReview` or are drawn out-of-band and linked by the indexer.
- **Suggested fix:** An EVM `useDrawLoan` arm selected by `target_chain_id`, reusing the `@pipeline/wallet-connect` EVM wallet; drop the gate once it lands.

### TD-152: Trustee on-chain loan actions are Stellar-only — gated for non-Stellar loans [PARTIALLY RESOLVED 2026-11-19 / #1574 / #1892]

- **Date:** 2026-10-16
- **Location:** `packages/trustee/src/lib/targetChains.ts` (`loanActionChainReason`, the gate since #1574), `packages/trustee/src/routes/-useLoanDetail.ts` (`onChainBlockedReason`), `packages/trustee/src/routes/loans.$id.tsx` (`ON_CHAIN_ACTIONS`), `packages/trustee/src/routes/-record-coupon.ts`, `packages/trustee/src/routes/-record-repayment.ts`, `packages/trustee/src/api/useRollover.ts`, `useUpdateLifecycle.ts`, `useRecordPayment.ts`, `useCloseLoan.ts`
- **Gap:** The Trustee loan book now lists loans from every configured chain (#1537), but the trustee-wallet writes (`rollover`, `updateMutable`, `record_payment`, `close_loan`) only know the Stellar executor path — the same gap as TD-151 for `draw_loan`. #1537 therefore disables Roll over / Update lifecycle / Record coupon / Close loan for a loan whose `chain_id` is not the Stellar chain, with an explanatory line, and the Record Coupon / Record Repayment pages refuse to submit. Disbursement complete (DB-only) is unaffected. The Risk Council pages (#1761) carried the same gate until #1943, which opened them (and recovery step 1) on the configured EVM chain.
- **Impact:** An EVM loan can be viewed and its off-ramp marked complete, but its lifecycle cannot be managed from the Trustee app until EVM write paths exist.
- **Suggested fix:** EVM arms of the four write hooks selected by the loan's `chain_id`, signed by the `@pipeline/wallet-connect` EVM wallet; drop the gate (and TD-151's) once they land. The EVM record arm is `PipelineMinter.repay(loanId, repaymentData, valueDate, refHash, saleId)` (`MINT_CALLER_ROLE`), not `LoanRegistry.recordPayment`, which only the Minter can call (#1712).
- **Cash reporter bookings (#1762):** the EVM arms of `record_wire_in` (Mint PLUSD) and `record_income` (Bank income) are also unbuilt: there is no EVM minter write client and no EVM AccessManager `can_call` read, so those actions stay disabled on an EVM session with the existing reasons.
- **Repayment recovery (#1711):** step 1 (`MinterUpgradeable.reverseRepay(loanId, repaymentId, refHash)` through the EVM AccessManager, `MINTER_OPS_ROLE`) runs on EVM since #1943, with the candidates read as described in TD-190. Step 2, the corrected `Minter.repay` (`MINT_CALLER_ROLE`), runs on EVM since #1574 through the `useRecordPayment` EVM arm.
- **EVM client (#1942):** the reusable EVM write client now exists (`packages/wallet-connect/src/evm/contracts/write.ts`: `sendEvmContractCall`, `readEvmContract`), with the AccessManager bindings (`accessManager.ts`: `relayEvm`, `executeEvmScheduledOperation`). #1573 reused it (`sendEvmContractCall` now also returns the receipt); #1574 reuses it and `evm/contracts/loanRegistry.ts` for the lifecycle writes, adds `sendEvmContractCallChecked` (simulate-before-sign wrap) and a direct `PipelineMinter.repay` / `AccessManager.execute(minter, disburse)` in `minter.ts`; the LP app's `wallet/evm` hooks keep their own pipeline.
- **Status (#1943, #1574):** the Risk Council hub, Escalate, Amend economics, Default resolution and the recovery card and dialog run on the configured EVM chain (`packages/wallet-connect/src/evm/contracts/{riskCouncil,minter,logs}.ts`). Since #1574, Roll over, Update lifecycle, Record coupon / Record repayment (including recovery step 2), Close loan and Disburse run on the configured EVM chain too (`loanActionChainReason`; any other non-Stellar chain id keeps the Stellar-only copy). Register debt token runs on the configured EVM chain since #1892 (`AccessManager.execute(factory, registerDeal(uint256))`, `LOAN_REGISTRY_MANAGER_ADMIN_ROLE`, a separate trustee signature after Approve), and registering clears the Disbursement card's "Register this loan's debt token first.". What remains for EVM is the cash reporter bookings above (`record_wire_in`, #1501; `record_income`).

### TD-153: Cash Management's custody balance and ramp hooks are hardcoded to Stellar instead of following the signed-in chain [RESOLVED 2026-10-27 / #1669]

- **Date:** 2026-10-22
- **Location:** `packages/trustee/src/api/useUsdcCustodyBalance.ts` (Stellar `getSacBalance`), `packages/trustee/src/api/useRampEvents.ts`, `useRampAddresses.ts`, `useReviewRampEvent.ts`, `useCapitalAllocation.ts` (`chain_id=ENV.STELLAR_CHAIN_ID`) — Issue #1600.
- **Gap:** Product rule (2026-10-22): a per-network Trustee page follows the chain the trustee signed in with (`useSessionState().chainId`, `auth/sessionStore.ts`), and only cross-network pages aggregate every chain. #1600 applied it to the Withdrawal Queue tab; the rest of Cash Management still reads Stellar unconditionally, so an EVM session sees a Hoodi withdrawal queue next to a Stellar custody balance and Stellar ramp events.
- **Impact:** Inconsistent page for an EVM session until EVM cash management exists (the EVM arms of the custody read and the ramp endpoints are not built — see TD-151/TD-152 for the same shape on loans).
- **Suggested fix:** Thread `useSessionState().chainId` through the Cash Management hooks once the EVM custody read and ramp endpoints exist; until then, label those sections with their chain the way the Withdrawal Queue tab does.
- **Resolved by #1669:** `useRampEvents` and `useRampAddresses` follow `useSessionState().chainId` (Stellar only as the no-session fallback), `RampEvent` carries `chain_id`, review takes the chain from the event (no query string), and the ramp section shows a chain chip plus sub-line. The SwapDialog custody balance is gated to the Stellar session and shows `—` otherwise; the missing EVM custody read is TD-156.

### TD-154: `useStakeFlow` step 1 reads the aggregated `useEvmToken().error`, so read failures paint the approve row [RESOLVED 2026-10-28 / #1672]

- **Date:** 2026-10-26
- **Location:** `packages/frontend/src/wallet/useStakeFlow.ts` (EVM step 1 error) — found while fixing #1658.
- **Gap:** The deposit/withdraw flow now derives step-1 `"error"` from `useEvmToken().approveError` (approval errors only). The stake flow still uses the aggregated `error`, which also carries balance and metadata read failures.
- **Impact:** A failed `balanceOf` / `decimals` read can show an "Approve" error on the stake step row.
- **Suggested fix:** Switch `useStakeFlow` to `approveError`, with a test mirroring the `useDepositFlow` one.
- **Resolution:** `useStakeFlow` derives EVM step-1 `"error"` from `useEvmToken().approveError`; `useStakeFlow.test.tsx` covers the approve-error cases (#1672).

### TD-155: The LP detects an unserved chain by probing `/v1/pnl` with a synthetic wallet [RESOLVED 2026-10-27 / #1605]

- **Date:** 2026-10-22
- **Location:** `packages/frontend/src/api/useChainServed.ts` — Issue #1605 (PR #1619).
- **Gap:** The API exposes no configured-chains list, so the LP learns whether the active EVM chain is served by issuing `GET /v1/pnl?wallet=0x000…0&chain_id=<id>` once per chain and reading a `400 unknown chain_id`. It works because `RequiredChain` validates `chain_id` before the wallet is parsed, but it is a workaround: a synthetic wallet on an analytics endpoint, one extra request per chain per session, and a coupling to that handler's argument order (if the wallet were parsed first, the probe would misreport an unserved chain as served — which the hook treats as the safe default, so the failure mode is "no notice", never a false notice).
- **Impact:** None visible today; the user flagged it as a bottleneck to retire. The Trustee has the mirror-image gap (its target-chain selector can offer a chain the API does not serve, #1602).
- **Resolution:** #1608 shipped `GET /v1/chains`; `useChainServed` now reads that list once (`queryKey: ["chains"]`) and the probe is gone.

### TD-156: Cash Management's EVM custody USDC balance read is missing, so the SwapDialog balance shows `—` on an EVM session [RESOLVED 2026-11-16 / #1765, #1684]

- **Date:** 2026-10-27
- **Location:** `packages/trustee/src/api/useUsdcCustodyBalance.ts` (Stellar SAC `getSacBalance` only), `packages/trustee/src/routes/-cash-management.ts` (`usdcBalanceValue` gated to the Stellar session) — found while fixing #1669.
- **Gap:** There is no EVM read of the custody wallet's USDC balance. #1669 gates the SwapDialog balance to the Stellar session so an EVM session never shows another chain's number.
- **Impact:** On an EVM session the SwapDialog "Balance" and Max chip show `—`.
- **Suggested fix:** Add an EVM arm of `useUsdcCustodyBalance` (ERC-20 `balanceOf` on the EVM custody address via the shared viem client), selected by the session chain; drop the gate once it lands.
- **Resolution:** Resolved by #1765: the SwapDialog is removed; no Cash Management view shows a custody balance any more. #1684 added the EVM arm (`getErc20Balance` + `VITE_EVM_USDC_ADDRESS` / `VITE_EVM_USDC_CUSTODY_ADDRESS`) and dropped the Capital Allocation card's Stellar-only gate.

### TD-157: Trustee has no on-chain `Minter.disburse`, so trustee-drawn Stellar loans stay `Approved` and `repay` reverts `WrongCurrentStatus`

- **Date:** 2026-10-27
- **Location:** `packages/trustee/src/routes/-useLoanDetail.ts` and the off-ramp "Disbursement complete" action (DB-only, `docs/frontend/trustee-flows.md`); `packages/wallet-connect/src/stellar/contracts/minter.ts` (no `disburse` binding) — found while planning #1712.
- **Gap:** `registry.disburse` moves a loan `Approved → Performing` and is reached only through `Minter.disburse` (`only_owner`, so through the AccessManager role `TRUSTEE`). The trustee app records "Disbursement complete" in the database only and never makes that call.
- **Impact:** A loan drawn from the trustee app stays `Approved` on chain. `Minter.repay` (the Record Coupon / Record Repayment path since #1712) then reverts with registry `#3 WrongCurrentStatus` until someone disburses out of band. The testnet registry currently holds no loans, so the end-to-end path has not been simulated successfully.
- **Suggested fix:** A wallet-connect `Minter.disburse` binding through the executor, signed by the trustee wallet, called from the "Disbursement complete" action with the usual simulate-then-sign ordering and an idempotency guard.
- **Resolved:** #1898 (wallet-connect `disburse` binding, Trustee Disburse card on `/loans/$id`).

### TD-158: `@tanstack/react-router` 1.168.x lets a thrown `undefined` white-screen the app; upgrade to >= 1.170

- **Date:** 2026-10-28
- **Location:** `packages/trustee` and `packages/frontend` (`@tanstack/react-router`, `@tanstack/router-core`, `@tanstack/router-plugin`).
- **Gap:** 1.168.x `CatchBoundary` renders its error component only `if (error)` and `Match` throws the shared `_nonReactive` `loadPromise`, which overlapping loads clear to `undefined` (the #1731 white screen). 1.170.x stores `[error]` in the boundary and no longer throws these promises. #1731 mitigates the trustee with `AppErrorBoundary`, and #1749 removed the trustee's auth navigations altogether; the LP frontend has the same exposure and no app boundary.
- **Impact:** A falsy throw from the router blanks the page until a refresh; in the LP app nothing reports it.
- **Suggested fix:** Still worthwhile, but no longer tied to auth navigation (the trustee no longer navigates on auth changes; #1749). Bump the three packages in both apps, rerun both builds and test suites, then re-evaluate whether the trustee app boundary and `defaultErrorComponent` are still needed.

### TD-159: The Trustee app cannot cancel a scheduled `reverse_repay` or Risk Council operation

- **Date:** 2026-10-28
- **Location:** `packages/trustee/src/api/useRepaymentRecovery.ts`, `packages/trustee/src/api/useRiskCouncil.ts`, `packages/wallet-connect/src/stellar/contracts/accessManager.ts`
- **Gap:** The repayment recovery dialog (#1711) and the Risk Council pages (#1761: `amend_economics`, `adjust_interest`, `write_down`, `close_defaulted`, `cure`, and `set_default` while it is delayed) schedule and execute through `AM.schedule` / `AM.execute` but have no `AM.cancel`. Cancelling is the scheduler, the Guardian or the Admin only.
- **Impact:** A wrongly scheduled reversal or Risk Council operation can only be left to expire (7 days after its ready time) or cancelled outside the app.
- **Suggested fix:** Add a `cancel` mode to the AccessManager relay and a "Cancel scheduled reversal" action gated on the wallet's guardian or admin role, while the delayed path is still in use (it disappears once #1756 makes `reverse_repay` immediate).
### TD-160: EVM vouchers carry no deadline, so the 24-hour voucher validity is unenforced on EVM

- **Date:** 2026-10-29
- **Location:** `packages/api/src/routes/vouchers.rs` (EVM paths set `deadline: None`)
- **Gap:** The user docs say a voucher is valid for 24 hours, but the EVM signature does not cover a deadline, so an EVM voucher never expires. The LP hooks (#1760) already honour a served `deadline`, so nothing changes in the app once the backend serves one.
- **Impact:** The documented 24-hour expiry and fresh-voucher behaviour only exist on Stellar.
- **Suggested fix:** Backend follow-up #1798: add a deadline to the EVM `VerifiedRequests` digest and serve it.

### TD-161: The interim `"passed-staked"` home grid has no staked-balance card and no `Unstake` entry

- **Date:** 2026-11-02
- **Location:** `packages/frontend/src/routes/index.tsx` (`"passed-staked"` branch), `packages/frontend/src/components/StakeCard.tsx` (compact layout)
- **Gap:** #1819 shows the `unlocked` AddUsdCard to every connected `Passed` LP. For sPLUSD holders it uses the compact grid, whose compact `StakeCard` has only the marketing variant; the designed state-5 frame (`6701:97136`) has a compact "Staked PLUSD / value / Stake More / Unstake" card (`6701:97273`) that does not exist in code. The legacy grid's full `StakeCard` used to show the staked value and `Unstake` here.
- **Impact:** A verified, staked LP sees their sPLUSD value only in the hero's Total Balance and reaches `Unstake` via `/stake?tab=unstake`, not from the home grid (user decision 2026-11-02, option (a) on #1819).
- **Suggested fix:** #1425 (home state 5) builds the compact staked-balance card and takes over the `"passed-staked"` composition; #1820 swaps in the `funded` card.

### TD-162: A settlement address with a separate signer is proven only through that signer

- **Date:** 2026-11-02
- **Location:** `packages/api/src/routes/lp_settlement_address.rs` (`verify_link`)
- **Gap:** When `signer_address` differs from the settlement address, the challenge signature proves control of the signer only. This is required for a Stellar `C…` contract, and allowed by user decision (2026-11-02) for any `G…` or `0x…` address, so that Stellar multisig accounts and EVM smart wallets (Safe) can be linked. Nothing checks, on-chain or off, that the signer controls or is authorized for the settlement address.
- **Impact:** An LP can link any well-formed address it does not control, as long as it signs with a key it does hold. A typo is caught by the Strkey or EIP-55 checksum (EIP-55 only for mixed-case input), but a valid address belonging to someone else is not. Only `signer_address = address` proves ownership of the settlement address itself.
- **Suggested fix:** Verify the signer's authority per address type: Stellar account signers via Horizon, `C…` via the contract or an allow-list, EVM smart wallets via EIP-1271. Alternatively, require `signer_address = address` except where such a check exists. Until then the Trustee view (#1826) can flag links whose signer differs from the address.

### TD-163: A settlement address can be relinked at any time on session authority alone

- **Date:** 2026-11-02
- **Location:** `packages/api/src/routes/lp_settlement_address.rs` (`verify_link`), `KybStatus::allows_address_write` in `packages/shared/src/lp_repo.rs`
- **Gap:** By user decision (2026-11-02, #1831) an LP may relink its settlement address at any status except `Failed`, including after `Passed`, with a valid signed challenge for the new address and nothing else. There is no signature by the current address, no Trustee approval and no notification on change.
- **Impact:** A hijacked LP session links an address it controls (with TD-162, even one it does not own) and receives every later mint.
- **Suggested fix:** Any of a signature by the current address, Trustee approval of a change after `Passed`, or an email to the account's verified address on every change. `lp_settlement_address_history` makes changes auditable meanwhile.

### TD-164: Bank deposits carry no chain or matched payment reference

- **Date:** 2026-11-03
- **Location:** `BankDepositResponse` in `packages/api/src/routes/lp_bank_deposits.rs`; `packages/trustee/src/routes/-useLpBankDeposits.ts`
- **Gap:** A bank deposit is not linked to the `lp_requested_bank_details` row (`chain_id`, `receiver_address`) its wire was paid against, and no Trustee endpoint serves that table. The Trustee therefore mints on its signed-in chain (#1826) and cannot show the receiver the LP was given.
- **Impact:** If the LP asked for payment details on one chain and the Trustee is signed in on another, the mint goes to the signed-in chain's receiver. The Trustee sees both of the LP's addresses and the active network on the card, which reduces but does not remove the risk.
- **Suggested fix:** Serve the matched reference's `chain_id` and `receiver_address` on the deposit (with wire matching), then default the mint chain from it and show the recorded receiver next to the current one.
- **Update (#1839):** the deposit now serves `matched_reference` (`chain_id`, `receiver_address`); the console default and receiver display are still open.
- **Update (#1887):** matched deposits now drive the mint chain (a deposit matched to another chain blocks the mint) and show the receiver shown at issue; hand-attributed deposits still carry no chain, so this stays open.

### TD-165: `docs/generated/stellar-protocol-contracts.md` pins pre-#36 testnet ids and WASM interfaces

- **Date:** 2026-11-03
- **Location:** `docs/generated/stellar-protocol-contracts.md`
- **Gap:** The generated reference is a 2026-06-10 snapshot: its contract ids and WASM interfaces predate deployment #36.
- **Impact:** Misleading contract ids for ops and agents.
- **Suggested fix:** Regenerate it from `stellar contract info interface` against the #36 / #37 ids, or delete it in favour of the key map in `docs/references/backend.md#stellar-contract-ids-and-signer-roles`. Found while working on #1794.

### TD-166: The LP app links only the connected wallet, never a `C…` address or a separate signer [RESOLVED 2026-11-05 / #1849]

- **Date:** 2026-11-04
- **Location:** `packages/frontend/src/auth/useSettlementAddressLink.ts`, `packages/frontend/src/components/account/SettlementAddressRow.tsx`
- **Gap:** The signed link flow of #1825 sends the connected wallet as both address and signer and never sends `signer_address`. The API supports a Stellar `C…` contract address and a signer that differs from the address (multisig accounts, Safe), but the LP app has no input for either.
- **Impact:** An LP whose settlement address is a contract or a multisig cannot link it from the LP app; it has to use the API directly.
- **Suggested fix:** Add address and signer inputs to the settlement row, request the challenge with `signer_address`, and sign with the connected wallet as the signer.
- **Resolved by #1849 (PR #1850):** each settlement row has an opt-in `Use a different address` form; the typed address (Stellar `G…`/`C…`, EVM `0x…`) is linked with the connected wallet as `signer_address` when it differs. A signer other than the connected wallet and EIP-1271 signers remain out of scope (see `docs/frontend/account-page.md#settlement-address`).

### TD-167: The minter cash-book fold is recomputed on every request

- **Date:** 2026-11-05
- **Location:** `packages/api/src/minter_cash_book.rs`, `GET /v1/cash-book`, `GET /v1/capital-allocation` (flagged chains)
- **Gap:** Every request reads the minter's full event history from `contract_logs` and folds it in memory. Nothing is materialised.
- **Impact:** Cost grows with the minter's event count; `/v1/capital-allocation` is polled by the Trustee Overview card.
- **Suggested fix:** Materialise the fold per `(chain_id, minter)` from the latest snapshot, or cache it keyed by the indexer cursor, once volume warrants it.

### TD-168: Cash-book completeness depends on an operator-emitted snapshot

- **Date:** 2026-11-05
- **Location:** `packages/api/src/minter_cash_book.rs` (`fold_cash`), `docs/product-specs/minter-cash-book.md`
- **Gap:** The minter emits no event at deploy and `log_collector_state` keeps only the current cursor, so the API cannot prove the indexer covered the minter from its deploy ledger. `complete` is `true` only when a `MinterSnapshot` exists, and someone must call `snapshot()` after each worker rollout. Completeness means no gap since the latest snapshot the indexer stored, not proof that no event was dropped: an event the worker could not decode is skipped while the cursor advances and the fold cannot see it.
- **Impact:** Until `snapshot()` is called on a network, `summary.complete` is `false` and the Capital Allocation switch cannot engage. A snapshot emitted under an older worker is lost.
- **Suggested fix:** Record the first indexed ledger and every dropped event per contract in the indexer so the fold can be complete from genesis, or have the relayer emit `snapshot()` after each rollout. Until then, call `snapshot()` again before setting the Capital Allocation flag and compare it with the fold.

### TD-169: The EVM minter has no cash book

- **Date:** 2026-11-05
- **Location:** `GET /v1/cash-book`, `shared::chains::validate_chain_kind_keys`
- **Gap:** The cash book, the LP `wire_ins` / `wire_outs` lists and the Capital Allocation switch exist only for the Stellar minter. EVM chains have no minter address key on the API and always use the Trustee-entered sources.
- **Impact:** EVM `in_transit` and `trust_account` keep depending on manual Trustee records.
- **Suggested fix:** Fold the EVM minter's events the same way, behind an EVM API key, once the EVM minter is in scope. The EVM `wire_out_escrow` term of `GET /v1/positions/history` (#1313) is served only when `CHAIN_<id>_EVM_API_PLUSD_ADDRESS` is set (#1865), with the minter inferred from the wallet's latest `WireOutRequested` row; a minter redeploy hides earlier minters' requests until an EVM API minter key exists.

### TD-170: Pocket `complete` is not verified against the key having stayed configured

- **Date:** 2026-11-05
- **Location:** `shared::pocket::fold_pocket` in `packages/shared/src/pocket.rs`
- **Gap:** Any indexed `PocketOpened` makes the fold `complete = true` with no check that later pocket events were all indexed. If `CHAIN_<id>_STELLAR_INDEXER_POCKET_ADDRESS` was unset for a period after the open, events in that gap are missing and the fold is silently short.
- **Impact:** The loan-book `pocket` totals can differ from `pocket(loan_id)` while reporting `complete: true`.
- **Suggested fix:** Compare the fold with a fresh `pocket(loan_id)` simulate in the seed loop and re-seed on mismatch, or store the cursor ledger at which the key was set. Documented in `docs/references/backend.md#stellar-pocket-indexing`. Number picked after main's TD-166 and past the #1790 / #1791 branches' TD-165..169; renumber at merge if it collides. Found while working on #1789.

### TD-171: SecurityRegistry valuation and snapshots are current-state reads; pre-key history is view-seeded

- **Date:** 2026-11-06
- **Location:** `packages/worker/src/indexer/security_registry_sync.rs` (shared by Stellar and EVM), `shared::security_registry`
- **Gap:** `simulateTransaction` cannot be pinned to a ledger (TD-19), so `coverage_detail` and `loan_money` are two simulates that can differ by a ledger (a few seconds of interest), and record, inspection and loan snapshots are read at the latest ledger and reconciled with the events after it. On EVM (#1938) pinning is possible but the source deliberately reads at its head, as Stellar does, so the same two-read skew applies to `coverageDetail` and `loanMoney` there (each read is at its own head, a block or two apart). History from before the key was set is view-seeded: the margin-call history and the opening `cure_by`, doc provenance (`view`), consent maturities, past inspection flags and resolution history are lost for rows with `complete = false`.
- **Impact:** `security_loan_valuations` can lag the contract by seconds and its `outstanding` and `debt` can disagree by one ledger of interest; seeded rows have partial history. The API's computed staleness flags (`GET /v1/loan-book/{loan_id}/security`, #1780) use the API clock, not the ledger timestamp, so they can flip a few seconds apart from the contract's.
- **Suggested fix:** Pin reads to a ledger once the RPC supports it (TD-19), or read both views in one invocation. Documented in `docs/references/security-registry-events.md#known-limitations`. Found while working on #1779.

### TD-172: `useDepositFlow` known-id 5 s poll overlaps the activity-expectation store

- **Date:** 2026-11-05
- **Location:** `packages/frontend/src/wallet/useDepositFlow.ts`, `packages/frontend/src/api/activityRefresh.ts`
- **Gap:** `useDepositFlow` polls `/v1/requests` every 5 s while a known request id is unlisted, and the activity-expectation store (#1810) now polls every 3 s for the same condition. `useRequests` takes the shorter of the two.
- **Impact:** Two mechanisms drive one query. The known-id poll also covers reload recovery, which is why #1810 left it in place.
- **Suggested fix:** Register an expectation from the in-flight record on reload and drop the known-id interval.

### TD-173: Per-loan `contract_logs` reads written as `params->>'x' = …` cannot use the GIN index

- **Date:** 2026-11-06
- **Location:** `packages/shared/src/security_registry_repo.rs` (`LOAN_LOG_WATERMARKS_SQL`, `LIST_SALE_REPAYMENTS_SQL`), and the older per-loan reads in `contract_logs_repo.rs`
- **Gap:** `contract_logs.params` has a GIN index, `idx_contract_logs_params` (`20260521000001_contract_logs_jsonb.sql`), but it only serves containment (`params @> jsonb_build_object(…)`). Filters and joins written as `params->>'loan_id' = …` (for example the correlated `v.params->>'loan_id' = r.params->>'loan_id'` in `LIST_SALE_REPAYMENTS_SQL`) cannot use it and scan the scoped contract(s).
- **Impact:** public `GET /v1/loan-book/{loan_id}/security` (polled by #1856–#1859 via `refresh_pending`) and other per-loan reads grow with each contract's log count where they are not written with `@>`.
- **Suggested fix:** rewrite those predicates with `@>` (`LOAN_LOG_WATERMARKS_SQL` already does), and only add an expression index if a correlated join still cannot use the GIN index; measure on pipeline-test first.
- **Also:** the share-price reads in `position_repo.rs` (incl. #1313's closing-price query) filter `LOWER(vault_address) = …`, which keeps `idx_share_prices_latest` from serving the vault column; same cleanup.

### TD-174: Attention counts are recomputed per request over full minter and transfer history

- **Date:** 2026-11-09
- **Location:** `packages/api/src/routes/attention_counts.rs`, `ContractLogsRepo::list_minter_events`, `ContractLogsRepo::list_asset_transfers`, `LpBankDepositRepo::count_pending`
- **Gap:** `GET /v1/attention-counts` re-reads each in-scope chain's whole minter cash-book event history and `AssetTransfer` list, plus an `lp_bank_deposits` / `contract_logs` anti-join, on every call. Nothing is materialised or cached. The pending bank deposit count is also chain-agnostic because `lp_bank_deposits` has no `chain_id` (TD-117).
- **Impact:** The Trustee sidebar polls this on every page (#1350), so the cost grows with history and with open Trustee sessions.
- **Suggested fix:** Materialise the counts (or the folded minter and ramp state) in the indexer or relayer tick, or add a short server-side cache; add `chain_id` to `lp_bank_deposits` and serve the deposit count per chain.

### TD-175: Stellar PLUSD history predates indexing; `plusd_balance` off on 99000001/99000002

- **Date:** 2026-11-09
- **Location:** `packages/worker/src/indexer/stellar/plusd_parsers.rs`, `packages/api/src/routes/pnl.rs` (`plusd_series`), `CHAIN_<id>_STELLAR_API_PLUSD_ADDRESS`
- **Gap:** The Stellar PLUSD SACs (testnet `CDGHLVGY…`, mainnet `CD5CFMJ4…`, deployment #37) predate the `…_STELLAR_INDEXER_PLUSD_ADDRESS` key and Soroban RPC retention (about 7 days). A fold over indexed rows alone starts from a zero balance that is not the wallet's real one, so the API key stays unset on both chains and `GET /v1/positions/history` serves no `plusd_balance` there. The EVM arm is unaffected once the cursor is rewound to the PLUSD deploy block.
- **Impact:** Stellar LPs' Total Balance excludes PLUSD held in the wallet (it still includes sPLUSD and wire-out escrow); the card cannot show the PLUSD part on Stellar.
- **Resolved by #1878:** `plusd_balance_seeds` plus a supervised seed and drift-check loop (`stellar/plusd_seed.rs`); the API folds from the wallet's latest seed, back-computed to the coverage bound (the chain's earliest `PlusdTransfer`), and omits the term for an unseeded wallet. Classic-payment check (manual step 3 of `docs/user-stories/epic-1247/1878-plusd-balance-seed.md`): NOT RUN by the coder (needs a signed classic payment on testnet); until it is run, the drift check is the only guard for classic PLUSD payments after the seed (one read per holder every 6 h) and the pre-seed back-compute cannot see a classic payment between the coverage bound and the seed, see TD-176.
- **Original suggested fix:** #1878 — a one-off per-holder starting balance: Soroban `simulateTransaction` of the SAC `balance(holder)` (the `pocket_seeds` pattern, `simulate_view` plus a supervised loop), stored in `plusd_balance_seeds (chain_id, token_address, holder, as_of_ledger, balance, created_at)` for the chain's whitelisted LP wallets; at read time the balance is the seed plus the deltas with `block_number > as_of_ledger`, so the fold takes the seed as one leading step. Decide the buckets before the seed, the SAC `balance` result for a missing trustline, and candidate refresh for newly whitelisted wallets.
- **Also:** Classic PLUSD payments (CAP-67) reach `getEvents` only when the RPC emits unified classic events (protocol 23+). The testnet RPC reports protocol 30, but the coder did not confirm that a classic payment between two G-accounts produces a `PlusdTransfer` row (it needs a signed classic payment, which was not sent). Confirm it with the Stellar manual step in `docs/user-stories/epic-1247/1865-plusd-balance.md` before relying on the term for a wallet that moved PLUSD classically.

### TD-176: PLUSD balance seed trusts indexed rows between the coverage bound and the seed

- **Date:** 2026-11-10
- **Location:** `packages/shared/src/plusd_seed.rs` (`seeded_plusd`), `packages/worker/src/indexer/stellar/plusd_seed.rs`
- **Gap:** The drift check verifies a holder only after its seed. The pre-seed back-compute (`seed − Σ deltas`) assumes every PLUSD movement between the coverage bound and the seed was indexed. If classic PLUSD payments do not reach `getEvents` (unconfirmed, see TD-175 "Also"), a classic payment in that window silently shifts every back-computed value before it unless a value goes negative. After the seed, the same payments are caught by the drift check (one read per seeded holder every 6 h, 10 per minute) and re-anchored.
- **Impact:** A wrong early part of a Stellar LP's PLUSD history for a wallet that moved PLUSD with classic payments before its seed.
- **Suggested fix:** Run the classic-payment check (manual step 3 of the #1878 user stories). If classic events are visible, close this item. If not, drop the back-compute for chains where it is proven wrong (treat every seed as NoCoverage) or verify the first seed against a Horizon payment history.

### TD-177: Risk Council hub cannot list operations scheduled elsewhere [RESOLVED 2026-11-16 / #1924]

- **Date:** 2026-11-09
- **Location:** `packages/trustee/src/routes/-risk-council-hub.ts`, `packages/trustee/src/api/useRiskCouncil.ts` (`useRiskCouncilHubLookups`)
- **Gap:** Nothing indexes the AccessManager's `OperationScheduled`, `OperationCanceled` or `OperationExecuted` events. Operations with arguments (`amend_economics`, `adjust_interest`, `write_down`, `close_defaulted`, and the SecurityRegistry `set_terms`, `resolve_flag`, `release_with_consent`, `set_inspectors`) scheduled by another session or browser cannot be listed; only `set_default` / `cure` (arguments are just the loan id) and operations this console scheduled in this session are shown. `hash_operation` also covers the caller, so a Trustee-only wallet never sees the Risk Council's operations.
- **Impact:** The "Scheduled operations" table is incomplete after a reload, and a cancelled or executed operation cannot be told apart from an expired one.
- **Suggested fix:** Backend: a worker parser for the three AccessManager events and a `/v1/risk-council/operations` route, then replace the page-local store and the per-loan lookups with it.
- **Status:** Done: indexer #1921 (`access_manager_operations`, see `docs/references/access-manager-events.md`), API #1922 (`pending_operations` on `GET /v1/loan-book` and `/security`), Security page #1923, hub and LoanRegistry / Minter pages #1924 (pending operations from the API with Execute from any session; the page-local store is only a bridge until the indexer catches up).

### TD-178: Escrow bindings carry local copies of the ref-hash helpers

- **Date:** 2026-11-09
- **Location:** `packages/wallet-connect/src/stellar/contracts/wireInEscrow.ts` (`readWireInRefHashSeen`, `wireInReturnRefHash`) — Issue #1763.
- **Gap:** #1874 (#1762) adds `readRefHashSeen` / `bankReferenceRefHash` to `minter.ts` and #1873 (#1761) moves `sha256Hex` into `stellar/contracts/hash.ts`. Neither was on `main` when #1763 was built, so the escrow bindings hold their own `ref_hash_seen` read and sha256-of-trimmed-reference helper.
- **Impact:** Two copies of the same on-chain read and hash rule can drift.
- **Suggested fix:** After #1873 and #1874 merge, drop the local helpers and import `readRefHashSeen` / `bankReferenceRefHash` from `@pipeline/wallet-connect`.

### TD-179: Wire-out bindings duplicate the epic's reader and the date and ref-hash helpers

- **Date:** 2026-11-09
- **Location:** `packages/wallet-connect/src/stellar/contracts/wireOutSettlement.ts` (`readWireOutRecord`), `packages/trustee/src/lib/wireOut.ts` (`valueDateSeconds`, `todayUtcDateInput`), `packages/trustee/src/routes/-wire-outs.ts` (`wireInReturnRefHash` / `readWireInRefHashSeen` for the bank reference), `packages/trustee/src/routes/-conversions.ts` (the same ref-hash helpers, plus `lib/wireOut.ts`'s date helpers) — Issues #1764, #1765.
- **Gap:** `epic/1795-lp-ui` adds `readMinterWireOut` / `MinterWireOut` to `stellar/contracts/minter.ts` (no `ref_hash`). #1761 and #1762 add `dateInputToUnixUtc` / `dateInputToValueDate`, and #1762 adds `bankReferenceRefHash` / `readRefHashSeen`. None was on this branch, so #1764 holds its own wire-out reader and UTC date helpers and reuses #1763's wire-in-named ref-hash helpers for a wire-out reference.
- **Impact:** Several copies of the same on-chain read, date conversion and sha256 rule can drift.
- **Suggested fix:** After #1761, #1762, #1763 and the epic land, add one `minterRefs.ts` (ref-hash read and hash) and one date helper, merge the two wire-out readers, and drop the wire-in names.

### TD-180: The Cash Management pool summary reads `pool_state()` on-chain because `GET /v1/cash-book` does not serve `total_assets`

- **Date:** 2026-11-09
- **Location:** `packages/trustee/src/routes/-conversions.ts` (`summary`), `packages/trustee/src/api/useConversions.ts` (`useMinterPoolState`), `packages/api/src/routes/cash_book.rs` (`CashBookSummary`) — Issue #1765.
- **Gap:** `summary` serves `bank_cash` and `in_flight` but not `total_assets` or the snapshot's `read_failed`. So the three summary figures come from one on-chain `pool_state()` read of the app's minter instead of the API.
- **Impact:** The summary needs an RPC read and the app's minter, and it cannot show a figure for a chain the app has no minter for.
- **Suggested fix:** Serve `total_assets` and `read_failed` from the cash book, then switch the summary to the served values and drop `readMinterPoolState`.

### TD-181: The Withdrawal Queue tab still renders the #945 "Top up" MPC co-sign shell

- **Date:** 2026-11-09
- **Location:** `packages/trustee/src/routes/cash-management.tsx` (`WithdrawalTopUpDialog`) — found while fixing #1765.
- **Gap:** The dialog shows a Capital Wallet MPC 3-of-5 co-sign flow, but `trustee-dashboard.md` flow note C now says a top-up is a custody-to-custody transfer under the custody signing policy, which the console does not co-sign.
- **Impact:** The Trustee sees a co-sign shell for an action the console does not perform.
- **Suggested fix:** Retire the dialog and its "Top up" button in a follow-up frontend issue.

### TD-182: LP settlement bank account: plaintext at rest, no change history, no read audit, no post-`Passed` change path

- **Date:** 2026-11-10
- **Location:** `lps.settlement_bank_account` (`packages/shared/migrations/20261110000002_lps_settlement_bank_account.sql`), `packages/api/src/routes/lps.rs`, `packages/api/src/routes/cash_book.rs` — Issue #1812.
- **Gap:** The account number and IBAN are stored as plaintext JSONB, like `legal_name` and `contact_email`. Changes are not recorded, and Trustee reads of the full account (`GET /v1/lps/{id}`, `GET /v1/cash-book`) are not logged. The account freezes with the KYB record, so once KYB is `Passed` nothing in the API can change it, and LPs that passed before this feature have none. Both gaps are closed by ops SQL.
- **Impact:** A database or backup leak exposes every LP's bank account. A change to the account, or a Trustee read of it, leaves no record. A `Passed` LP that wants a different or a first account needs an ops request.
- **Suggested fix:** Encrypt the account number and IBAN at the application level, add an append-only `lp_settlement_bank_account_history` and a Trustee read log, and add a trustee-only write (or a `Passed` to `ChangesRequested` transition) for changes after `Passed`.

### TD-183: Update lifecycle reads `mutable_loan_data` on-chain for the current `metadata_uri`
- **Date:** 2026-11-11
- **Location:** `packages/trustee/src/api/useUpdateLifecycle.ts` (`useLoanMutableState`), `packages/wallet-connect/src/stellar/contracts/riskCouncil.ts` (`readLoanChainState`), `packages/api/src/routes/loan_book.rs:396` — Issue #1893.
- **Gap:** `GET /v1/loan-book` does not serve the loan's current `metadata_uri` (only the submission's `draw_loan` URI, which `update_mutable` can replace) and serves `onchain_status` from the indexer, which can lag.
- **Impact:** The Update lifecycle dialog needs an RPC read of `mutable_loan_data` on every open, and the page holds two status sources that can briefly differ.
- **Suggested fix:** Serve `metadata_uri` on `LoanBookEntry`, then drop the read.

### TD-184: Relinked or KYT-failed Stellar settlement addresses stay PLUSD-authorised on-chain [RESOLVED 2026-11-27 / #2264]

- **Resolved:** `stellar_disallow_candidates_sql` adds, whatever the Elliptic flag, every `on_chain_allowed` profile whose address is in `lp_settlement_address_history` but is not the current `stellar_address` of a KYB `Passed` LP with `address_linked_at` set (#2287) and is not covered by the depositor branch of the allow gate. The TD-31 revoke path deauthorises it. KYT-failed settlement addresses take the TD-31 path. Limit: an address replaced before the history table existed (#1831), if any, has no history row and is not found. The original entry follows.

- **Date:** 2026-11-12
- **Location:** `packages/worker/src/relayer/stellar/whitelist.rs`, `packages/shared/src/kyc_repo.rs` (`stellar_allow_candidates_sql`) — Issue #1889.
- **Gap:** The relayer authorises the linked Stellar settlement address of every KYB `Passed` LP, but the Stellar disallow pass is DB-only. A relink (allowed any time, no Trustee approval; for a `C…` or a separate signer the signature does not prove control, TD-162) or a later KYT failure leaves the old address authorised on-chain.
- **Impact:** Each relink can leave one more PLUSD-authorised address. With Elliptic off, nothing screens them beyond KYB `Passed`.
- **Suggested fix:** Add an on-chain `set_authorized(addr, false)` path for relinked and KYT-failed addresses.

### TD-185: EVM wire-in receivers have the same PLUSD access gap

- **Date:** 2026-11-12
- **Location:** `MinterUpgradeable._stakeFor` (`MinterReceiverNotAllowed`), `packages/worker/src/relayer/evm/` — Issue #1889.
- **Gap:** An EVM wire-only lender's linked `evm_address` is never put on the whitelist, because the EVM relayer only allows depositors. The Stellar fix (Phase 0b) has no EVM counterpart.
- **Impact:** EVM bank-wire mints to a never-depositing lender revert once EVM Mint PLUSD is wired in the Trustee app (#1501).
- **Suggested fix:** A follow-up issue to allow the linked `evm_address` of KYB `Passed` LPs on the EVM relayer, landing with #1501.

### TD-186: Inspector panel page reads the current list on-chain

- **Date:** 2026-11-13
- **Location:** `packages/wallet-connect/src/stellar/contracts/securityRegistry.ts` (`readSecurityInspectors`), `packages/trustee/src/api/useRiskCouncil.ts` (`useSecurityInspectors`) — Issue #1858.
- **Gap:** The backend serves `inspectors` only inside the per-loan `GET /v1/loan-book/{id}/security`, so `/risk-council/inspectors` (contract-wide, no loan) reads the `inspectors()` view with `simulateRead`. Decided with the user on #1858 over reading it from any loan's `/security` or adding an endpoint.
- **Impact:** The panel list is read from the chain directly (not the projection), so it can differ from the `inspectors` a loan's `/security` serves for up to one fold (30 s). One extra RPC read per page load.
- **Suggested fix:** If a contract-wide security-registry state endpoint is ever added, serve `inspectors` and `paused` from `security_registry_state` and drop the RPC read.
- **EVM (#1942):** the same read exists on the RecordNft: `packages/wallet-connect/src/evm/contracts/securityRegistry.ts` (`readEvmSecurityInspectors`), used by `useSecurityInspectors` on EVM.

### TD-187: AccessManager operations whose transaction left RPC retention lose their arguments or stay pending

- **Date:** 2026-11-16
- **Location:** `packages/worker/src/indexer/stellar/access_manager_sync.rs` (`resolve_schedule`, `resolve_execute`) — Issue #1921.
- **Gap:** The sync loop recovers a scheduled call's arguments from `getTransaction`, which shares the RPC retention window (about 7 days). A raw row whose transaction left retention before the loop reached it (worker down for days, or a row stuck in retries) yields a schedule with `args = NULL`, or an execute that leaves its row `pending`.
- **Impact:** A schedule without arguments cannot be executed from the console. A row whose execute was missed reads as `pending` until `expires_at`, then as expired.
- **Known limitation (immediate execute):** If a caller's role delay drops to 0 and it executes the same arguments immediately, `resolve_execute` marks a still-live pending schedule `executed`; on chain it stays cancelable.
- **Known limitation (sub-call execute):** An `AM.execute` of a delayed operation made by a contract as a sub-call without an auth entry yields no candidate, so the row stays `pending` until it reads as expired.
- **Suggested fix:** Reconcile pending rows against the contract's `get_schedule` / `get_nonce` views, and mark them executed or canceled from the on-chain state. This also resolves both limitations above.

### TD-188: Mark suggestions and the API assume 7 dp; EVM marks are 6 dp [RESOLVED 2026-11-18 / #1940]

- **Date:** 2026-11-17
- **Location:** `packages/shared/src/security_marks.rs` and the API's `/security` response builder — Issue #1938.
- **Gap:** The SecurityRegistry indexer stores EVM rows (`security_records.mark_value_per_unit`, `security_loan_valuations` amounts) raw at 6 dp, with the USD par mark at `1000000`. `security_marks.rs` and the API's amount formatting assumed the Stellar 7 dp scale.
- **Resolution (shared and API scope):** `SecurityChainParams.decimals` (7 Stellar, 6 EVM) now drives the amount strings, the per-record value, `agent_release`, the mark suggestions and the report `value_per_unit=` line; Stellar output is unchanged. See `docs/product-specs/loan-security-state-evm.md`.
- **Remaining (#1942):** the Trustee reads the `/security` strings as 7 dp; its EVM writes (`revalue`, inspections) must parse them at the chain's decimals.

### TD-189: Trustee does not show the EVM `default_breach`

- **Date:** 2026-11-18
- **Location:** `packages/trustee/src/routes/-loanSecurity.ts` (Security card) and `-risk-council-security.ts` (security page) — Issue #1942.
- **Gap:** `GET /v1/loan-book/{id}/security` serves `default_breach` for EVM loans (#1940), an EVM-only concept (`defaultBreachAt` in the 15-field `Terms`), and nothing in the Trustee renders it. The Trustee pages mirror Stellar, which has no breach.
- **Impact:** An EVM loan past its default breach threshold shows no signal on the security page or the loan-detail Security card.
- **Suggested fix:** Add a "Default breach" row and notes mirroring the margin-call row on the Security card and the security page.

### TD-190: EVM repayment recovery reads repayments by scanning logs in the browser

- **Date:** 2026-11-18
- **Location:** `packages/wallet-connect/src/evm/contracts/{minter,logs}.ts` (`readEvmRecoveryRepayments`, `readEvmMinterRepayment`, `scanEvmLogs`), `packages/trustee/src/api/useRepaymentRecovery.ts` (`useRecoveryCandidates`) — Issue #1943.
- **Gap:** No EVM view returns a recorded repayment's full `RepaymentData` or its reversed flag (`LoanRegistryStorage.repayments` and `reversedRepayments` are private). The Trustee therefore scans `eth_getLogs` for `PaymentRecorded`, `PaymentUnrecorded` and `CashRepaid` of the loan from `VITE_EVM_START_BLOCK` in 50 000-block chunks (the default publicnode RPC rejects wider ranges), and reads the Minter's stored record through `extsload` at the ERC-7201 slot of `pipeline.storage.Minter` (field 19, `repayments`).
- **Impact:** The cost grows with chain age (about 7 200 blocks a day on Hoodi, so one more call about every week; about 81 calls from block 0, hence `VITE_EVM_START_BLOCK` must be the LoanRegistry deploy block). It depends on the RPC provider's `eth_getLogs` limits, and it is coupled to the Minter storage layout (a layout change breaks the read; the Minter must expose `extsload` where the legacy view is absent). It runs for every EVM loan in `Performing..Default` that opens the loan detail page.
- **Hoodi Minter caveat (#1574), resolved by #2074 (2026-11-19):** the Hoodi Minter (source `f92d719`) has no `extsload`, so `readEvmMinterRepayment` used to revert there and the EVM recovery list failed on Hoodi. It now calls the legacy `repayment(uint256,uint256)` view first and reads `extsload` only when that view reverts with empty data (a `150631a` Minter), the pattern `readEvmMinterBankCash` / `readEvmRefHashSeen` use. The log scan stays (this entry's gap).
- **Suggested fix:** Serve per-repayment rows from the indexed logs on an existing per-loan endpoint (the data is already in `contract_logs`), and read from the API instead of the chain.

### TD-194: BitGo client has no HTTP timeout

- **Location:** `packages/shared/src/bitgo/client.rs` (`reqwest::Client::new()`) — Issue #1739.
- **Gap:** Every other outbound client uses `shared::http_client` (30 s request, 5 s connect). BitGo is left without a timeout because `POST /txrequests` carries no idempotency key: a client-side timeout after BitGo accepted the request would surface a slow success as an error, and a caller that retries could pay out twice.
- **Impact:** A hung BitGo connection blocks the calling task indefinitely.
- **Suggested fix:** Add a timeout together with an idempotency key (or a lookup of the txrequest by our own reference before any retry), then switch the client to `shared::http_client::http_client()`.

### TD-195: EVM indexer commits the requested end, not the node's head

- **Location:** `packages/worker/src/indexer/poller.rs` (`ChainEventPoller::poll` returns `covered_to: to`) — Issue #1739.
- **Gap:** The Stellar poller caps the committed range at the minimum `latestLedger` the RPC reported. On EVM, `eth_getLogs` against a load-balanced node that is behind the head often clamps to its own head without an error, so a range can be committed with its last block unseen. `LOG_CONFIRMATIONS_DELAY` lowers the odds but does not remove them.
- **Impact:** A log in the last block or blocks of a polled range can be skipped silently when the node serving `eth_getLogs` lags the node that served `eth_blockNumber`.
- **Suggested fix:** Read `eth_blockNumber` from the same provider immediately after `eth_getLogs` and report `covered_to = min(to, that head)`.

### TD-193: Standard-goods quote unit is a hard-coded precious-metal table

- **Date:** 2026-11-19
- **Location:** `packages/shared/src/collateral_valuation/mod.rs` (`quote_quantity`, `compute_collateral` StandardGoods arm) — Issue #2125.
- **Gap:** The unit of a standard-goods price is not stored anywhere. `quote_quantity` hard-codes `XAU`, `XAG`, `XPT` and `XPD` as per troy ounce, separate from `security_marks::QuoteUnit`. Every other asset reads unpriced until a per-anchor quote unit exists. Submission does not reject a standard-goods asset with no known unit (follow-up next to TD-55 / #1328).
- **Impact:** Standard-goods loans on non-precious assets (for example `XCU`, `KC`) show `collateral: null` and `missing_inputs: ["quote_unit"]` on `/valuations`.
- **Suggested fix:** Persist a quote unit on the anchor (or reuse `QuoteUnit`), validate it at submission, and drop the table.

### TD-198: EVM inspection writes are not built in the Trustee

- **Date:** 2026-11-20
- **Location:** `packages/trustee/src/routes/-SecurityRecordsCard.tsx`, `packages/wallet-connect/src/evm/contracts/securityRegistry.ts` — Issue #1857.
- **Gap:** Enter inspection and Approve are Stellar only. The EVM `PipelineSecurityRecordNft` has the same pair, `recordInspection(uint256, NewInspection) restricted returns (uint256)` and `approveInspection(uint256) restricted`, both direct calls from `msg.sender` (`SecurityRecordNftSameOperator` / `AlreadyApproved` / `NotInspector`).
- **Impact:** An EVM loan shows the inspections and the panel read-only; operators cannot enter or approve from the Trustee.
- **Suggested fix:** Add an EVM arm with `useChainWallet` and a direct `restricted` call, reusing the form and the four-eyes hide rule.

### TD-199: The inspector panel on the loan page is the served copy and can lag set_inspectors

- **Date:** 2026-11-20
- **Location:** `packages/trustee/src/routes/-loanSecurityRecords.ts` (`panel`), `packages/trustee/src/routes/-InspectionDialog.tsx` — Issue #1857.
- **Gap:** The Enter inspection dialog offers the panel served by `/security` `inspectors` (`security_registry_state`), not the on-chain `inspectors` view.
- **Impact:** A `set_inspectors` executed seconds ago may not be listed for one fold cycle; an inspector just added cannot be picked, and one just removed can be picked and is then rejected with `NotInspector`.
- **Suggested fix:** Read the panel on-chain at submit time (`useSecurityInspectors`), or serve the panel with a freshness marker.

### TD-200: A Stellar request_wire_out builder must reuse the spare-key footprint helper

- **Date:** 2026-12-01
- **Location:** `Minter.request_wire_out` (`NextWireOutId` / `WireOut(id)`), `packages/frontend/src/wallet/stellar/contracts/requestFootprint.ts` — Issue #2330.
- **Gap:** Nothing in this repo builds a Stellar `request_wire_out` transaction. It has the same counter-keyed footprint problem as `request_withdrawal` and `request_deposit`.
- **Impact:** A future builder that uses the simulated footprint as is fails with `Error(Storage, ExceededLimit)` when another wire-out lands first.
- **Suggested fix:** Whoever adds the builder reuses `widenRequestFootprint` with key `WireOut(u32)` and k = 3 (the helper reads `u128` ids today; extend it to `u32`) and the retry loop in `submitRequest.ts`.
