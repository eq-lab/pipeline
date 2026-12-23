# RELIABILITY

## Performance targets

See [`QUALITY_SCORE.md`](./QUALITY_SCORE.md) for latency and availability targets.

## Scaling path

**MVP (pilot):**
- Single originator (Open Mineral AG), estimated ≤ 10 active loans
- LP pool size: accredited investors, regulated by on-chain rate limits
- Bridge service: single-instance, stateless restart (rebuilds state from finalized on-chain event logs)

**Phase 2 (production):**
- Multiple originators
- Horizontal scaling of API tier
- Worker sharding by event category if throughput requires

## Monitoring strategy

| Signal | Owner | Alert threshold |
|--------|-------|----------------|
| Reconciliation invariant | worker | Amber (0.01% drift) → on-call Slack |
| USDC ratio out of band | worker | Below 10% or above 20% → on-call Slack |
| Mint rate limit hit | worker | Any hit → info log; sustained → amber alert |
| LP payout above $1M | worker | Every occurrence → on-call Slack |
| Yield attestation custodian co-sign timeout | worker | If custodian does not respond within 30 min → red alert |
| Price feed polling gap > 2h | worker | On-call Slack |
| AIS blackout > 12h | worker | Originator + Trustee + Team |
| Bridge auto-sign failure | worker | Immediate on-call page |
| KYT provider errors / unscreened backlog | worker (relayer) | See [KYT screening alerts](#kyt-screening-alerts) |
| Custody (Fordefi) call failing after retries | worker | Every `custody provider error, retries exhausted` (ERROR, `provider=Fordefi`) → on-call Slack ([custody client](./references/backend.md#custody-transfers-fordefi)) |
| Custody (Fordefi) transfer with unknown outcome | worker | Every `custody transfer outcome unknown, not re-sent` (ERROR, `provider=Fordefi`) → on-call Slack; reconcile by the note in the Fordefi console |
| Deposit routing failed, unknown or stuck | worker (relayer) | Every `deposit routing failed`, `deposit routing outcome unknown, not re-sent` or `deposit routing transfer stuck in pending` (ERROR) → on-call Slack; the deposit's voucher stays withheld until the `deposit_routings` row is `completed` ([deposit routing](./product-specs/deposit-routing.md)) |
| Contract references differ from the env | worker | Every `contract reference mismatch` (ERROR) → on-call Slack; see [Contract reference check](#contract-reference-check) |

## Contract reference check

At startup and then every `CONTRACT_REFERENCE_CHECK_INTERVAL_SECS` (default 3600; blank, zero or invalid means the default) the worker compares, on every chain in `CHAINS`, the addresses the configured contracts store with the `CHAIN_<id>_STELLAR_INDEXER_*` / `CHAIN_<id>_EVM_INDEXER_*` addresses (#3001). It runs whichever jobs are enabled, makes only `simulateTransaction` and `eth_call` reads, and never fails startup. Log lines:

- `contract reference mismatch` (ERROR), one per reference per run: `chain_id`, `env_var` and `configured` (the address the services use), `held` (the address the contract stores), `holder_env_var` and `holder` (the contract that was read), `getter`. Either the env or the contract is wrong; until they agree, that contract works with another deployment than the services.
- `contract reference unchecked` (WARN): the same fields with `error` instead of `held`. The RPC call failed, the contract has no such getter or the answer is not an address. `contract references unchecked` (WARN) means a whole chain, or all of them, could not be checked because of the configuration.
- `contract reference check done` (INFO), one per chain per run: `matched`, `mismatched`, `unchecked`.

A pair is skipped when either address is not configured. `getter` → env var (`…_ADDRESS`):

| Contract | Stellar | EVM (pipeline-contracts@0bbec7b) |
|----------|---------|-----|
| `DEAL_TOKEN_FACTORY` | `loan_registry` → `LOAN_REGISTRY` | `loanRegistry` → `LOAN_REGISTRY` |
| `MINTER` | `addresses_config` fields `loan_registry` → `LOAN_REGISTRY`, `factory` → `DEAL_TOKEN_FACTORY`, `pocket` → `POCKET`, `staked_plusd` → `STAKED_PLUSD`, `plusd` → `PLUSD` | `extsload.<n>` (field `n` of the Minter's storage, as `PipelineMinterReader` reads it): 0 → `PLUSD`, 1 → `STAKED_PLUSD`, 2 → `LOAN_REGISTRY`, 6 → `DEAL_TOKEN_FACTORY` |
| `LOAN_REGISTRY` | `minter` → `MINTER`, `pocket` → `POCKET`, `staked_plusd` → `STAKED_PLUSD` | none but `authority` |
| `LOAN_REGISTRY_READER` | n/a | `loanRegistry` → `LOAN_REGISTRY`, `stakedPlUsd` → `STAKED_PLUSD` |
| `SECURITY_REGISTRY` | `loan_registry` → `LOAN_REGISTRY` | `loanRegistry` → `LOAN_REGISTRY`, `recordNft` → `SECURITY_RECORD_NFT` |
| `SECURITY_RECORD_NFT` | n/a | `securityRegistry` → `SECURITY_REGISTRY` |
| `SECURITY_REGISTRY_READER` | n/a | `securityRegistry` → `SECURITY_REGISTRY`, `recordNft` → `SECURITY_RECORD_NFT` |
| `POCKET` | `plusd` → `PLUSD` | n/a |
| `STAKED_PLUSD` | `query_asset` → `PLUSD` | `asset` → `PLUSD`, `minter` → `MINTER` |
| `DEPOSIT_MANAGER` | `share` → `PLUSD` | `plUsd` → `PLUSD` |
| `WITHDRAWAL_QUEUE` | `share` → `PLUSD`, `custodian` → `WITHDRAWAL_QUEUE_WALLET` | `plUsd` → `PLUSD` |
| AccessManager of each contract above and of `PLUSD`, except the EVM readers | `get_owner` (`admin` on the PLUSD SAC) → `ACCESS_MANAGER` | `authority` → `ACCESS_MANAGER` |

## KYT screening alerts

An Intercepta failure (`Unavailable`) never fails or clears a request: the row stays unscreened (`PendingVerification`) and is retried next relayer tick. These two log lines make that visible. There is no metrics stack; the alerts are Loki rules over worker logs (plain text, no ANSI, `key=value` fields).

- `kyt provider error, will retry next tick` (ERROR), one per failed screening: `provider` (`Intercepta`, the adapter's `name()`), `chain_id`, `kind` (`profile`/`transfer`), `error_class` (`provider` = non-2xx, provider error code or incomplete analysis; `timeout`, `connect`, `request`, `decode`, `db`, `no_sender`), then `error` (full text). A 429 within its retry budget (#2444: the first 3 for a request, Intercepta backoff `Retry-After` or 15, 30, 60 s) is not this line: it is `rate limited by the kyt provider, will retry next tick` (INFO) and its screening row has `error_class` `rate_limited`. Only the 4th 429 in a row for a request is a `provider` error and counts toward the alert, as when the retries ran inside the call.
- `kyt deposit left for manual review` (WARN), once per deposit whose KYT answer is permanent (Intercepta 404 `TRANSACTION_NOT_FOUND`, 422 `INITIATOR_NOT_VERIFIED`, #2404): `provider`, `chain_id`, `log_id`, `tx_hash`, `error`. The deposit gets `kyt_status = 3` and is not retried, so it raises neither alert below.
- `kyt backlog` (INFO) every tick per chain, or `kyt backlog over threshold` (WARN) when the oldest unscreened item is older than `JOB_RELAYER_KYT_BACKLOG_WARN_SECS` (default 1800): `provider`, `chain_id`, `unscreened_transfers`, `oldest_transfer_age_secs` (from `block_timestamp`), `unscreened_profiles` (never screened, plus non-failed profiles whose re-screen is overdue by `JOB_RELAYER_KYT_RESCREEN_INTERVAL_SECS`), `oldest_profile_age_secs` (from `created_at` for never-screened, from the moment the re-screen became due for overdue ones).

Replace `<worker>` with the worker container (e.g. `pipeline-worker-test-main`).

| Alert | LogQL | Fire when | Severity |
|-------|-------|-----------|----------|
| KYT provider failing | `sum by (provider, chain_id, kind, error_class) (count_over_time({container="<worker>"} \|= "kyt provider error" \| logfmt provider, chain_id, kind, error_class [10m]))` | `> 5` for 10m | on-call Slack |
| KYT backlog stuck | `max by (provider, chain_id) (max_over_time({container="<worker>"} \|= "kyt backlog" != "failed to read kyt backlog" \| logfmt provider, chain_id, oldest_transfer_age_secs \| unwrap oldest_transfer_age_secs \| __error__="" [5m]))` (repeat with `oldest_profile_age_secs`) | `> 3600` | on-call Slack |
| KYT step silent | `absent_over_time({container="<worker>"} \|= "kyt backlog" != "failed to read kyt backlog" [15m])` | `== 1` while KYT is enabled | on-call Slack |

## Audit log reliability

The append-only audit log is mirrored in near-real-time to a third-party log sink (trustee-managed cloud account or SIEM). Write access to the sink is append-only — the bridge service cannot delete or modify historical entries. Retention: lifetime of the protocol.

## Disaster recovery

| Scenario | Recovery path |
|----------|--------------|
| Bridge service crash | Restart; rebuilds state from finalized on-chain event logs (idempotent handlers) |
| Bridge signing key compromise | Rotate HSM-backed KMS key (2-person operational access); MPC vendor re-keys the Capital Wallet participant |
| Smart contract pause | GUARDIAN 2/5 Safe instant pause on all pausable contracts; resume requires same threshold |
| MPC vendor outage | Trustee + team can co-sign manually via vendor's offline key ceremony path |

## Known scaling limits

- Over-rate-limit deposits revert at contract; LPs retry when window headroom opens. No bridge-side queue — single bridge instance is not a deposit bottleneck.
- LoanRegistry on-chain queries are unbounded in the MVP — a pagination layer is needed at >100 active loans.
- Price feed polling is single-threaded per commodity — parallel polling required at >20 active loan commodities.

## DB-backed integration tests

SQL predicates that duplicate a pure function (KYB transitions, document review, address link) are exercised against a real Postgres by `packages/shared/tests/kyb_lifecycle_pg.rs`; the KYT and whitelist queries (allow/disallow candidates, screening reads and writes, backlog) by `packages/shared/tests/kyt_whitelist_pg.rs`, loan resubmit ownership (`RESUBMIT_SQL` against `SubmittedLoanRow::is_owned_by`) by `packages/shared/tests/submitted_loan_ownership_pg.rs`, the relayer's KYT write sequence by `packages/worker/tests/kyt_check_pg.rs`, and deposit routing (verdict → destination, one send per deposit across concurrent workers and restarts, the voucher gate) with a fake custody client by `packages/worker/tests/deposit_routing_pg.rs`, the trustee transaction status job (each status transition, RPC coverage persistence, final records left alone, the `unknown` indexer recheck) with a mock RPC by `packages/worker/tests/trustee_tx_status_pg.rs`, the trustee EVM transaction status job (receipt success and revert, a replaced hash linked by content, including a call whose only indexed event is on its AccessManager target and a reverted one without events found by the vault's nonce in an Arbitrum block that starts with its internal (type 0x6a) transaction, even after that nonce was rejected for the same vault on another chain, the contract_logs match and the horizon still running when the RPC serves no historical state for the nonce search, two candidates and a different call left unlinked, the horizon, a failing RPC never making a record `unknown`, final records left alone, an `unknown` record settled by hash or by content when it lands late, a landing after a later identical record going to that record and not to the old `unknown` one, unless that later record is already settled or abandoned, an `unknown` record past the 30-day content window no longer rechecked and the content log scan ending at the window) with a mock Arbitrum RPC by `packages/worker/tests/trustee_evm_tx_status_pg.rs`, and a `LoanDrawn` whose IPFS metadata cannot be fetched (event recorded, submission linked by the on-chain URI, fetch retried on the next lifecycle event) by `packages/worker/tests/loan_metadata_failure_pg.rs`. The EVM cumulative yield (`YieldBooked` and legacy `YieldMinted` counted, `CashRepaid`, other chains and later rows not) is covered by `packages/api/tests/yield_booked_pg.rs`. These tests assert which rows a query selects or updates, not its text. Each test seeds its own random `chain_id` and unique addresses, so tests never see each other's rows. The tier is opt-in through `PIPELINE_PG_TEST_URL` (deliberately not `DATABASE_URL`/`POSTGRES_URL`, so an ambient dev or prod URL is never used); without it each test returns early and passes. The tests run the migrator and only add rows, so point the variable at a throwaway database. CI sets it in `tests.yml` against a Postgres service. Locally:

```bash
docker run -d --rm --name pipeline-pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:16
PIPELINE_PG_TEST_URL=postgres://postgres:pw@localhost:5432/postgres cargo test -p shared --test kyb_lifecycle_pg --test kyt_whitelist_pg --test submitted_loan_ownership_pg
PIPELINE_PG_TEST_URL=postgres://postgres:pw@localhost:5432/postgres cargo test -p pipeline-worker --test kyt_check_pg --test deposit_routing_pg --test trustee_tx_status_pg --test trustee_evm_tx_status_pg --test loan_metadata_failure_pg
PIPELINE_PG_TEST_URL=postgres://postgres:pw@localhost:5432/postgres cargo test -p pipeline-api --test yield_booked_pg
```

New repo predicates that mirror a pure rule belong in this tier (one `*_pg.rs` file per area, same opt-in).

## Selective verification

`scripts/check-changes.sh` runs only the checks that the changed paths need: the diff since the merge-base with `origin/main` (or `CODING_FLOW_BASE_SHA`), plus staged files when `CODING_FLOW_CHECK_STAGE=commit` (the default). It is the gate for automated runners and can be run by hand. It prints the plan, runs every selected step even after a failure, and exits non-zero if any step failed.

| Changed paths | Checks |
|---------------|--------|
| `docs/**`, `*.md` only (outside `packages/mcp` and `specs/`) | doc lint |
| `packages/api`, `worker`, `shared`, `Cargo.*`, Rust config | `cargo fmt --check`, `cargo clippy --workspace --all-targets -D warnings`, `cargo nextest run --workspace` (falls back to `cargo test --all` with a warning), migration-version check for new migrations |
| `packages/ui` | comment lint, plus everything for `wallet-connect`, `frontend`, `trustee` |
| `packages/wallet-connect` | typecheck (`tsc --noEmit -p .`), `prettier --check .`, tests, plus everything for `frontend`, `trustee` |
| `packages/frontend` | comment lint, build (`tsc -b && vite build`), vitest |
| `packages/trustee` | comment lint, build, vitest |
| `packages/mcp`, `specs/` (Markdown included) | mcp typecheck, lint (ESLint and Prettier), 300-line check, hash guard of the spec tooling, spec run with the ratchet (`specs/README.md`) |
| `scripts/e2e/**` | the e2e scripts tests (`yarn test:e2e-scripts`) only; no app build or other gated check reads these files |
| root config (`package.json`, `yarn.lock`, `.yarnrc.yml`, `tsconfig*`), other `scripts/`, `.github/`, `.husky/`, `Dockerfile`, `docker/`, any other path | everything above (not the e2e scripts tests) |

Doc lint and `yarn install --immutable` always run. With `CODING_FLOW_CHECK_STAGE=setup` the script only installs JS dependencies. `CARGO_TARGET_DIR` is respected, so worktrees can share one build directory. `integration` selects like `commit` but ignores staged files.
