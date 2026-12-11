---
name: e2e
description: Run the Pipeline end-to-end harness on a local stack — bring it up, run the journeys, check, read the JSON result, tear down, and report passed / ❌ / seen in the browser / not checked.
---

# E2E

Runs the scripted end-to-end harness against a disposable local stack. The contract, `checks.json` format and exit codes are in [`docs/e2e.md`](../../../docs/e2e.md).

## Before you start

- Read `AGENTS.md`, then the product specs of the journeys you run, starting from [`docs/product-specs/index.md`](../../../docs/product-specs/index.md) (docs-first). A ❌ is judged against the spec, not against what the code happens to do.
- Local only: never point anything at `stage.eqlab.net` or a production URL.

## Steps

1. Pick a tag, e.g. `$(date +%F)-a`.
2. Bring the stack up: `scripts/e2e/up.sh --tag <tag>` (see the local stack section of `docs/e2e.md`). A non-zero exit is a stack failure: report it and stop.
3. Run: `npx tsx scripts/e2e/run.ts --tag <tag> [--chains …] [--journeys …]`.
4. Check: `npx tsx scripts/e2e/check.ts --tag <tag> --json`. Exit `0`: every required check passed; `1`: a required check failed; `2`: the run itself failed.
5. Read the JSON: `ok`, every `checks[]` entry (`details`, `issue`, `finding`), `canBeRequired`, `error`. Read the `artifacts` logs (already redacted) for every ❌.
6. Do the browser passes below that apply.
7. Tear down: `scripts/e2e/down.sh --tag <tag>`, also after a failure.

## Journeys

- **Stellar LP** (`--chains stellar --journeys lp`): onboarding (email + OTP, wallet challenge, Sumsub), deposit → voucher → claim → stake → unstake → withdrawal (too early, then claim), and the API ↔ chain reconcile of TVL, PLUSD supply, positions, withdrawal queue and `/v1/financial-position`. Checks `stellar.lp.*` and `stellar.reconcile.*` are required; `stellar.known-bugs.*` are optional (BUG-32). The other open known bugs are listed in `docs/e2e.md` as not covered yet or not observable.
- **Stellar loan** (`--chains stellar --journeys loan`, after LP in a full run, sharing its world): the originator submits through the API with documents in MinIO served by the IPFS stub, the trustee approves, `draw_loan`, `record_wire_in` and `disburse`, a warehouse pledge on the security registry marked at the static price, a mark-down that opens a margin call, `repay` (interest minted to sPLUSD) and `close_loan`, then the reconcile of `/v1/loan-book`, `/v1/dashboard/summary` and `/v1/financial-position` with the chain. Checks `stellar.loan.*` and `stellar.loan-book.*`; `stellar.loan-book.ltv-range` is optional (#765) and always reports the LTV in `details`.
- **Stellar and EVM Risk Council** (`--journeys risk`, after the chain's loan journey): the generated `risk-council` key pauses the deposit manager, sPLUSD and the withdrawal queue (EVM also PLUSD), the LP's deposit request, stake, unstake, withdrawal request and claim are rejected, then succeed after unpause; on a second loan the trustee-side and originator keys are refused `set_default`, the council defaults, writes down and closes it with reason `Default`, and the loan book, loan detail and attention counts follow. Checks `stellar.risk.*` and `evm.risk.*`, all required; a ❌ from `default-refused` means the role is on the wrong key.
- **Stellar AML** (`--chains stellar --journeys aml`, after the Stellar risk journey): AML (`stellar/account/{address}/deep-scan`) and KYT (Screen Transaction, `chainId=stellar`) on Intercepta through the stand-in (no vendor call); fixed-seed Stellar accounts deposit with Sumsub green or link as a KYB LP's settlement address: the flagged depositor and the AML-clear depositor whose deposit KYT flags (both pre-authorized) are deauthorized by `set_authorized(false)` and the flagged linked address never authorized, the clear depositor and clear linked address are authorized, 503 and timeout accounts never, a deposit whose KYT is 502 gets no voucher. Checks `stellar.aml.*` and `stellar.kyt.*`, all required; play once per stack.
- **EVM LP** (`--chains evm --journeys lp`, on anvil `31337`): a fresh LP key with its EVM address linked by `personal_sign` challenge and Sumsub, `approve` + `requestDeposit` → voucher → `claimDeposit` → stake sPLUSD → redeem → `requestWithdrawal` (`WithdrawalQueueTooEarly`, then `claimWithdrawal`), and the reconcile of TVL, PLUSD supply, positions, withdrawal queue and `/v1/financial-position` for chain `31337`. Checks `evm.lp.*` and `evm.reconcile.*` are required; `evm.lp.voucher-deadline` is optional (#1798) and always reports the API's `deadline` in `details`.
- **EVM loan** (`--chains evm --journeys loan`, after EVM LP in a full run): the Stellar loan journey on anvil — submit and approve through the API for `31337`, `drawLoan`, `registerDeal`, `recordWireIn` (as Cash reporter) and `disburse`, a controlled cargo lot on the collateral registry marked at the static price, a mark-down below the coverage floor that emits `MarginCall`, `repay` (interest minted to sPLUSD) and `closeLoan`, then the reconcile of `/v1/loan-book`, `/v1/audit-log`, `/v1/dashboard/summary` and `/v1/financial-position` with the chain. Checks `evm.loan.*` and `evm.loan-book.*`; `evm.loan-book.rate` is the rate half of #765 and always reports the API and chain rates; `evm.loan-book.ltv-range` is optional (#765) and always reports the LTV in `details`.
- **Deposit routing** (`--journeys routing`; Stellar after Stellar AML, EVM after EVM risk): deposits land on the vault of the Fordefi stand-in in `fakes.ts` (no vendor call; it checks the bearer token and the request signature, and moves the USDC for real on anvil and the local network), which routes them to wallet 1 (clean) or wallet 2 (flagged); a clear deposit's voucher is 425 `kyt_pending` until the routing row is `completed`, a flagged one 403, and a scripted Fordefi failure (by amount, see `FORDEFI.failures` in `scripts/e2e/lib/fordefi.ts`) leaves the row `failed` or `unknown` with an `ERROR` alert and no voucher. Checks `<chain>.routing.*`, all required; the vault, wallet 1 and wallet 2 balances are in their `details`.
- **Stellar trustee actions** (`--chains stellar --journeys trustee`; after Stellar routing in a full run): a trustee signs in by email, its roles come from the Fordefi stand-in's user groups; one backend action per area (`draw_loan`, `record_wire_in`, `revalue`, a scheduled then executed `set_default`) goes through the stand-in's role vaults, which hold each for a quorum delay before submitting it; a cash-book collision, a rejection, a `rebuild_needed` and its rebuild, then revocation by group removal. Checks `stellar.trustee.*`, all required; each action's statuses are in `details`.
- **EVM AML** (`--chains evm --journeys aml`, last in a full run): AML and KYT on Intercepta through the stand-in in `fakes.ts` (no vendor call); the recorded addresses deposit by anvil impersonation with Sumsub green: Lazarus (pre-allowed) is revoked and Garantex refused, the ordinary wallet, the fresh address and a 429-once address are allowed, and 502, timeout and always-429 addresses are never allowed; the sender of the vendor guide's High transaction (pre-allowed) is revoked by its flagged deposit, the Low one allowed, and deposits answered 404 or 503 never allow. Checks `evm.aml.*` and `evm.kyt.*`, all required; the always-429 subject holds the relayer tick about two minutes, so later EVM journeys on the same stack time out at KYC: score lp/loan/risk before it.

## Browser pass: LP app

Real Soroban transactions from the LP app at `http://localhost:55173`, signed by the [E2E test wallet](../../../packages/frontend/src/wallet/README.md#e2e-test-wallet) with the stack's `lp-browser` key (1000 USDC; a different LP from the one `run.ts` creates). Run it after `run.ts`, with the Playwright MCP, at desktop width (1440×900) and again at 375 px for the screens below. One pass per stack: the key is fresh on every `up.sh`.

1. **Session.** Sign-up works in the browser (the LP app's `Turnstile` hands out a stand-in token on the local stack, `VITE_E2E_CAPTCHA`); this pass still signs up through the API as `signupLp` in `scripts/e2e/lib/stellar-world.ts` does (`POST /v1/auth/signup` with `captcha_token: "e2e"`, the passcode from `npx tsx scripts/e2e/passcode.ts --tag <tag> --email <email>` (never read `logs/api.log` or curl the API for it), `POST /v1/auth/verify-otp`, `POST /v1/lps/me`), then put the session in the page: `localStorage["pipeline.auth.session"] = JSON.stringify({ token, expiresAt: Date.now() + expires_in * 1000, email })` and reload. Do not link the address through the API.
2. **Connect.** Open the Connect modal → Soroban tab → **E2E test wallet** (first row) → accept the terms gate. The header shows the `lp-browser` address (`stellar keys address lp-browser` with `STELLAR_CONFIG_HOME=$E2E_HOME/stacks/<tag>/stellar`, which wins over an exported `XDG_CONFIG_HOME`). Link the settlement address from the account page: the challenge is signed by the test wallet (SEP-53).
3. **Deposit** 100 USDC (`/deposit`). After the first deposit request, pass KYC as `passKyc` does: the applicant through `POST /v1/kyc/applicants`, then `postSumsubWebhook` from `scripts/e2e/fakes.ts` with a `GREEN` review, and wait until the relayer authorizes the address on PLUSD. Claim the deposit.
4. **Stake** part of the PLUSD (`/stake`), then **withdraw** (`/withdraw`, which opens `/deposit?direction=withdraw`): request, and claim once the queue allows it.
5. **Activity and dashboard.** `/transactions` lists every step with its amount and status; `/dashboard` shows the position. Compare each figure with the API (`/v1/requests`, `/v1/pnl`, `/v1/dashboard/summary`, `/v1/withdrawal-queue`, with the session token) and the chain: API 6-decimal USD strings against chain amounts / 10.
6. **375 px.** Resize to 375×812 and repeat the reads of step 5, plus one deposit: nothing clipped or overlapping, figures equal to desktop.

Report under "Seen in the browser" each step with ✅ or ❌, the figure pairs that differ, and screenshots of any ❌. A UI defect becomes a finding as in "New findings" below; never paste the secret, the passcode or the session token.

## Browser pass: LP app on EVM

The same walk on anvil (`31337`, `--chains evm` or both): real `approve` / `requestDeposit` / `claimDeposit` / stake / `requestWithdrawal` / `claimWithdrawal` transactions from the LP app, signed by the EVM [E2E test wallet](../../../packages/frontend/src/wallet/README.md#e2e-test-wallet) with the stack's fresh key (`E2E_EVM_WALLET_KEY`; 100 ETH and 1000 USDC; a different LP from the one `run.ts` creates). Desktop (1440×900), then 375 px. One pass per stack.

1. **Session.** As in the Stellar pass. After the Stellar pass, sign up a fresh email, so the dashboard and activity show the EVM walk alone.
2. **Connect.** Connect modal → EVM tab → **E2E test wallet** (first row) → accept the terms gate. The header shows the wallet's address: `cast wallet address "$(jq -r .E2E_EVM_WALLET_KEY "$E2E_HOME/stacks/<tag>/env.json")"` (never print the key). Link the address from the account page: the challenge is signed by `personal_sign`. A full page load (`browser_navigate`) drops the connection: navigate inside the app, or connect again.
3. **Deposit** at least the pinned contracts' minimum, 1,000 USDC (`/deposit`: `approve`, then `requestDeposit`); below it «Approve» stays disabled (the missing validation message is #2078). The stack funds the wallet with exactly 1000 USDC, so set it back to 1000 USDC before each pass (desktop and 375 px) with `anvil_dealERC20`, which sets the balance rather than adding to it, as `stack.ts` and `evm-world.ts` do: `cast rpc anvil_dealERC20 <address> "$(cast call "$(jq -r .CHAIN_31337_DM_ADDRESS "$E2E_HOME/stacks/<tag>/env.json")" 'usdc()(address)' --rpc-url http://localhost:58545)" 0x3b9aca00 --rpc-url http://localhost:58545` (`0x3b9aca00` is 1000 USDC at 6 decimals; `<address>` is the wallet's address from step 2). Pass KYC as `passEvmKyc` in `scripts/e2e/lib/evm-world.ts` does: `sumsubGreen` for chain `31337` and the lower-cased address, then wait until `WhitelistRegistry.isAllowed(address)`. Claim the deposit.
4. **Stake** part of the PLUSD (`/stake`), then **withdraw** (`/withdraw`): request, and claim once the queue allows it.
5. **Activity and dashboard.** As in the Stellar pass, with `chain_id=31337` and chain amounts read from anvil (`cast call … --rpc-url http://localhost:58545`).
6. **375 px.** As in the Stellar pass.

Report as in the Stellar pass.

## Browser pass: Operations Console

The operators' view of the loan book at `http://localhost:55174`, read-only, after the Stellar loan journey (`run.ts` with `--journeys lp,loan`; #765's 5000 % yield and 194411 % LTV were seen here). Trustee actions (approve, Mint PLUSD, record repayment) are the journey's, not the walk's; EVM is out of this pass. Desktop (1440×900), then 375 px.

1. **Sign in.** The overlay's sign-in opens the Connect modal → Soroban tab → **E2E test wallet** (first row). It signs the `/v1/auth/challenge` message as the stack's `trustee` key, the operator `run.ts` put in `auth_users` ([E2E test wallet](../../../packages/frontend/src/wallet/README.md#e2e-test-wallet)); the shell shows that address (`stellar keys address trustee` with `STELLAR_CONFIG_HOME=$E2E_HOME/stacks/<tag>/stellar`). For the API reads below, take the session token from the page (`localStorage`), or sign in as `signIn` in `scripts/e2e/lib/stellar-world.ts` does.
2. **Loan book** (`/loans`, chain filter Stellar, then each status tab): the summary cards (deployed senior, at-risk, weighted rate and tenor, top concentration), the tab counts and each row (senior outstanding, LTV when shown, stage) against `GET /v1/loan-book?chain_id=99000001`. The journey's loan is `Closed`; if an earlier step failed and it stayed active, its LTV and rate are the #765 figures to look at.
3. **Loan detail** (`/loans/<id>` from the row): principal, tranches, rate, repaid to date, collateral, LTV, margin call and the security records against `/v1/loan-book` (the loan's entry), `/v1/loan-book/<id>/financials?chain_id=99000001` and `/v1/loan-book/<id>/security?chain_id=99000001`, and the chain reads `run.json` recorded for the loan (`stellar.loan-book.*` details).
4. **Attention counts**: the sidebar badges and the dashboard's Needs attention (`/`) against `GET /v1/attention-counts` (`origination`, `loans`, `cash_management`, per chain). «Needs attention» (`NeedsAttention.tsx`) renders nothing unless there are Origination or Loans rows needing attention (#2081): on an empty world its absence is expected, not a defect.
5. **375 px.** Resize to 375×812 and repeat steps 2–4: nothing clipped or overlapping, figures equal to desktop.

A percentage outside 0–200 % or a figure that differs from the API is a ❌; an API figure that differs from the chain is the run's check, not the walk's. Report under "Seen in the browser" as in the LP pass; never paste the session token.

## New findings

- A defect with no check yet: add a check for it in its journey and an optional entry to `scripts/e2e/checks.json` with `"issue": "pending"` and a one-line `finding`, and describe it in the handoff. The reviewer files it as a follow-up naming the check id; the issue number then replaces `pending`.
- A check in `canBeRequired` whose bug is fixed: remove its entry from `checks.json` so it becomes required.
- Never post secrets (keys, seeds, passcodes) in a report; quote only redacted output.

## Report

```
E2E <tag> — commit <sha>, contracts stellar <ref> / evm <ref>, exit <code>

Passed: <n> required, <n> optional
❌ <check id> — <details> (issue <n> | pending: <finding> | required)
Seen in the browser: <what was looked at and what it showed>
Not checked: <journeys, chains or passes skipped, and why>
```
