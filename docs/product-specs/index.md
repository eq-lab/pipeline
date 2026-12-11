# Product Specs Index

> Looking for user-facing documentation? See the [Pipeline user docs](https://eq-lab.github.io/pipeline/) — plain-English intro for lenders, borrowers, and reviewers. This directory is the technical source of truth those docs are built from.

Use this directory for feature and product requirement documents.

## How to write a product spec

- **Frame as behavior** — describe what the feature does, not what tasks need to be done to build it. Use present tense ("the relayer mints PLUSD", not "implement PLUSD minting").
- **Include implementation details only when they define behavior** — data models, role assignments, threshold values, and interface contracts belong here when they directly determine how the system behaves. Code-level implementation choices (data structures, algorithms, library versions) belong in exec plans.
- **Describe current behavior only** — no change history, no migration notes, no references to previous versions.
- **One spec per feature** — each file covers a single coherent domain. Cross-references are fine; duplication is not.
- **Keep it short** — target under 150 lines; hard limit is 200 lines.
- **No acceptance criteria** — acceptance criteria belong in `user-stories.md` only, not in feature specs.

Typical sections: **Overview** → **Behavior** → **API Contract** → **Data Model** → **Security**

---

## Current entries

| Spec | Domain | Description |
|------|--------|-------------|
| [lp-onboarding.md](./lp-onboarding.md) | LP Onboarding & Compliance | KYT screening, three whitelist enrolment paths, freshness window, manual review |
| [kyb-lp-verification.md](./kyb-lp-verification.md) | LP Onboarding & Compliance | KYB entity registration, document review lifecycle, notifications, settlement address |
| [deposit-routing.md](./deposit-routing.md) | Deposit Routing | Relayer moves screened LP USDC from the temporary vault to wallet 1 (clean) or wallet 2 (flagged) via Fordefi; routing rows, failures and alerts; clean voucher waits for the transfer (#2466) |
| [deposits.md](./deposits.md) | Deposits & PLUSD Minting | EVM `requestDeposit` / `claimDeposit` (voucher-gated, deployed `hoodi-v5`), Stellar mint leg; designed Intake Wallet ticket model marked not deployed; LP funding details (`GET /v1/lps/me/payment-details`); LP pending bank deposits (`pending_bank_deposits` on `GET /v1/lps/me`) |
| [evm-requests-queue.md](./evm-requests-queue.md) | Deposits & PLUSD Minting | Deployed EVM VerifiedRequestsQueue: DepositManager, WithdrawalQueue, `VerifiedRequests` EIP-712 voucher, rate limiter, voucher API |
| [staking.md](./staking.md) | Staking (sPLUSD) | ERC-4626 vault, stake/unstake, open access model |
| [loans.md](./loans.md) | Loan Management | LoanRegistry, origination, lifecycle, location tracking |
| [loans-data.md](./loans-data.md) | Loan Management | API contract, data model, events, security considerations |
| [loan-security-state.md](./loan-security-state.md) | Loan Management | `GET /v1/loan-book/{loan_id}/security`: SecurityRegistry (Stellar and EVM) terms, valuation, margin call, records, inspections and repayments from the indexed projection, plus suggested marks and mark-due flags |
| [loan-security-state-evm.md](./loan-security-state-evm.md) | Loan Management | How the EVM `/security` route and loan-book LTV fields differ from Stellar: config keys, 6 dp strings, facility debt for `agent_release`, `default_breach`, audit-log rows |
| [cash-reporter-bookings.md](./cash-reporter-bookings.md) | Loan Management | Cash reporter role gating (`can_call`), `record_income` bank-income booking, `ref_hash_seen` pre-check, testnet verification |
| [loan-repay-minter.md](./loan-repay-minter.md) | Loan Management | How the Trustee records a repayment: `Minter.repay` signature, roles, `ref_hash`, mint budget, side effects, testnet verification |
| [loan-repayment-recovery.md](./loan-repayment-recovery.md) | Loan Management | Recovery procedure for a mis-split coupon: Minter reverse then corrected repay, roles, effects, limits |
| [yield.md](./yield.md) | Yield Distribution | Repayment waterfall, USYC NAV accrual, weekly distribution |
| [book-rate-weighting.md](./book-rate-weighting.md) | Yield Distribution | Outstanding-senior weighting of book rate and tenor across loan book, dashboard and yield series |
| [yield-apy-semantics.md](./yield-apy-semantics.md) | Yield Distribution | Definitions of `/v1/pnl` avg_apy, `/v1/stats` apy, per-loan minted yield and dashboard cumulative LP yield; amounts-0 / rates-null convention |
| [loan-status-timeline.md](./loan-status-timeline.md) | Loans | One status-timeline rule for active, at-risk and accrual across loan book, dashboard, financial position, capital allocation and yield series |
| [withdrawals.md](./withdrawals.md) | Withdrawals | EVM `requestWithdrawal` / `claimWithdrawal` (voucher-gated, FIFO-funded), Treasury redemption; designed attestation queue marked not deployed |
| [smart-contracts.md](./smart-contracts.md) | Smart Contracts | Overview, governance, contracts table, security considerations, actor glossary |
| [smart-contracts-interfaces.md](./smart-contracts-interfaces.md) | Smart Contracts | PLUSD, YieldMinter, sPLUSD, WhitelistRegistry interfaces; designed (not deployed) DepositManager and WithdrawalQueue |
| [smart-contracts-registry.md](./smart-contracts-registry.md) | Smart Contracts | LoanRegistry, ShutdownController interfaces, Shutdown Mode, data models |
| [smart-contracts-operations.md](./smart-contracts-operations.md) | Smart Contracts | Role assignments, upgradeability, emergency response, deferred features |
| [security.md](./security.md) | Security & Threat Model | Threat model, peer comparison, known properties, accepted trust assumptions, internal rug containment |
| [security-defenses.md](./security-defenses.md) | Security & Threat Model | MVP defence stack, timelock action table, pause cascade, cross-rail sequence integrity |
| [relayer-service.md](./relayer-service.md) | Relayer Service | Event listening, MPC auto-signing, minting, USYC rebalancing, role assignments, security |
| [relayer-service-internals.md](./relayer-service-internals.md) | Relayer Service | Service decomposition architecture, blast radius analysis |
| [api-authorization-email.md](./api-authorization-email.md) | API Authorization | LP self-serve email/password signup, OTP verification, Turnstile bot defense |
| [api-authorization-password-reset.md](./api-authorization-password-reset.md) | API Authorization | Forgot/reset password by single-use emailed link, session cut-off on reset |
| [api-authorization-fordefi-roles.md](./api-authorization-fordefi-roles.md) | API Authorization | Trustee email sign-in with roles from Fordefi user groups, periodic sync, fail-closed staleness, role → page matrix |
| [trustee-actions-cash.md](./trustee-actions-cash.md) | Minter Cash and Wire Trustee Actions | The Minter cash and wire calls as trustee actions: roles, direct and `execute` routes, params, wire-in and ramp counter serialization (#2615) |
| [trustee-actions-security.md](./trustee-actions-security.md) | SecurityRegistry Trustee Actions | The SecurityRegistry calls as trustee actions: roles, routes, params, `resolve_flag` with 4 arguments, no `approve_inspection`, inspection-count serialization (#2618) |
| [trustee-actions.md](./trustee-actions.md) | Trustee Actions | On-chain trustee actions signed by a Fordefi role vault: submit, Fordefi approval, status lifecycle, deployment grants (#2613) |
| [trustee-actions-risk-council.md](./trustee-actions-risk-council.md) | Trustee Actions: Risk Council | Risk Council LoanRegistry calls and scheduled operations as trustee actions: types, params, schedule/execute (#2617) |
| [operations-console.md](./operations-console.md) | Operations Console | Overview, shared operator authentication and account lifecycle |
| [operations-console-team.md](./operations-console-team.md) | Operations Console | Team view, Originator view, security considerations |
| [trustee-dashboard.md](./trustee-dashboard.md) | Operations Console | Trustee dashboard technical-assignment spec: business flows by signing rail, data layer, API contracts |
| [trustee-attention-counts.md](./trustee-attention-counts.md) | Operations Console | Trustee sidebar badge counts: `GET /v1/attention-counts`, per-badge definitions, per-chain and combined scope |
| [trustee-risk-watchlist.md](./trustee-risk-watchlist.md) | Operations Console | Trustee risk/watchlist behavior: CCR color bands, manual Watchlist, Past Due lock + confirm, return to Performing, escalation proposal builder |
| [collateral-valuation.md](./collateral-valuation.md) | Collateral Valuation | Price sources and feed budget, standard-goods and NSR concentrate valuation modes, off-chain valuation record, CCR derivation |
| [price-feed.md](./price-feed.md) | Price Feed & Notifications | CCR monitoring, threshold alerts, notification dispatch |
| [dashboards.md](./dashboards.md) | Dashboards | LP dashboard + 4-panel Protocol dashboard |
| [dashboards-tvl-ledger.md](./dashboards-tvl-ledger.md) | Dashboards | TVL definition: PLUSD supply ledger (mint / burn paths, pending deposits, carve-out), per chain and summed |
| [dashboards-balance-sheet-sources.md](./dashboards-balance-sheet-sources.md) | Dashboards | Protocol Dashboard Panel A on-chain sources: Stellar and EVM PLUSD supply / USDC custody reads |
| [dashboards-yield-history.md](./dashboards-yield-history.md) | Dashboards | Protocol Dashboard Panel D: yield history, T-bill accrual, exchange rate, trailing yield |
| [minter-cash-book.md](./minter-cash-book.md) | Dashboards | Stellar minter cash book folded from indexed events: `GET /v1/cash-book`, LP wire-outs on `/v1/requests`, the Capital Allocation switch |
| [lp-total-balance.md](./lp-total-balance.md) | Dashboards | LP Total Balance series on `GET /v1/positions/history`: sPLUSD value, Stellar wire-out escrow, total |
| [home-screen-states.md](./home-screen-states.md) | Dashboards | LP home route (`/`) state table and precedence rule (epic #1419) |
| [audit-logging.md](./audit-logging.md) | Audit Logging | Append-only log, third-party sink, compliance traceability |
| [api-authorization.md](./api-authorization.md) | API Authorization | Signature-based login (EVM EIP-191 + Stellar SEP-0053), single-use nonce, ES256 JWT, allow-list & roles |
