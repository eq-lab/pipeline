# End-to-end harness

A disposable local stack runs the real API, worker, contracts and apps; scripted journeys play on it, and a check runner reports one ✅/❌ per known finding as JSON. It is not part of the pre-commit gate. Agents drive it through the e2e skill ([Claude](../.claude/skills/e2e/SKILL.md) · [Codex](../.codex/skills/e2e/SKILL.md)). The release evidence of the last full run is in [`e2e/release-run.md`](./e2e/release-run.md).

## Local stack

Two chains, Stellar and EVM; `--chains stellar,evm` picks them (default both). Infrastructure runs in docker compose (project `pipeline-e2e`, `scripts/e2e/compose.yml`): Postgres on `54329` (database `pipeline_e2e`), MinIO on `59000` (the `SPACES_*` bucket), `stellar/quickstart --local` (Soroban RPC on `58000/rpc`) and anvil (Foundry 1.9, chain id `31337`, RPC on `58545`). On the host: the fakes on `58090`, `api` on `58080`, `worker`, the LP app on `55173` and the trustee app on `55174` (`vite dev`).

### Prerequisites

- Docker via colima, with Docker Compose (`brew install colima docker docker-compose && colima start`).
- Stellar CLI 30 (`brew install stellar-cli`), `just`, `jq`, `python3` and `curl` (the contracts deploy, `deployments/lib.sh`, uses `python3` for `strkey_to_pubkey` and `curl` for `latest_ledger`; on macOS `python3` comes with Xcode CLT: `xcode-select --install`); `up.sh --prepare` stops at once if `python3 --version` or `curl --version` fails.
- Rust with the wasm target (`rustup target add wasm32v1-none`).
- Node.js and Yarn (`yarn install` in the checkout), Google Chrome for the EVM trustee and Stellar request race journeys.
- Read access to the `eq-lab/pipeline-stellar-contracts` repository over HTTPS (`gh auth setup-git`).
- For EVM: Foundry 1.9 (`foundryup`; `forge` on the host), read access to `eq-lab/pipeline-contracts` and its submodules over HTTPS, and npm registry access (the OpenZeppelin upgrades plugin runs `npx @openzeppelin/upgrades-core` during the deploy).

### Usage

```bash
scripts/e2e/up.sh --prepare                     # once per machine: pull images, clone and build both contract sets
scripts/e2e/up.sh --tag <tag>                   # bring the stack up with both chains; reports every service healthy
scripts/e2e/up.sh --tag <tag> --chains stellar  # one chain only: stellar or evm
scripts/e2e/up.sh --tag <tag> --reclaim         # first tear down the stack of another tag (a killed run)
scripts/e2e/down.sh --tag <tag>                 # remove containers (anvil too), volumes, processes and stacks/<tag>/
```

The `stellar-mainnet` profile (`--chains stellar --network mainnet`) runs the same local stack against Stellar mainnet instead of a quickstart: see [Stellar mainnet profile](#stellar-mainnet-profile).

- `E2E_STELLAR_CONTRACTS_REF` (default `4738187`, the ref deployed on stage, see [Stellar contracts ref](#stellar-contracts-ref)) and `E2E_CONTRACTS_REF` (default `0bbec7b`, `eq-lab/pipeline-contracts`) pick the contracts refs; `E2E_HEALTH_TIMEOUT_MS` (default 180000) the health timeout.
- The EVM chain: anvil runs with a mnemonic generated per run (never anvil's default one); its ten accounts are unlocked, and custody is plain EOAs among them. `up.sh` deploys the contracts' `test/mocks/USDCMock` as USDC, then runs `script/Deploy.s.sol`, `script/RoleSetup.s.sol` and `script/Configure.s.sol` (deployment tag `e2e`) with `forge script --unlocked` in a copy of the cached build under `stacks/<tag>/evm-contracts/`. The pinned scripts hard-code anvil's default-mnemonic accounts and mainnet USDC for chain `31337` (`script/base/ChainValues.sol`); the cache build rewrites each of those addresses to `vm.envAddress("E2E_EVM_<name>")` and stops if the ref's names differ from the expected set (`EVM_ROLES` in `scripts/e2e/stack.ts`: account 0 the admin, whitelist manager and relayer signer, 1 treasury, 2 custodian, 3 verifier and API voucher signer, 4 capital wallet, 5 loan registry manager, 6 mint caller, 7 minter ops, 8 security agent, 9 security valuer; account 0 is also the security risk council and trustee, 2 the security inspection operator). forge runs with only `PATH`, `HOME` and those variables. The indexer reads chain `31337` from block 0 with `CHAIN_31337_EVM_INDEXER_LOG_CONFIRMATIONS_DELAY=0`, the price poller from the last deploy block; `up.sh` returns only once the wall clock has caught up with the latest block (anvil stamps every block at least a second after the last, so a fast deploy runs ahead, and the API hides events dated in the future); the apps get `VITE_EVM_CHAIN_ID=31337`, `VITE_EVM_RPC_URL` and the deployed addresses.
- `up.sh` also generates `lp-browser`, the key of the LP app's [E2E test wallet](../packages/frontend/src/wallet/README.md#e2e-test-wallet): funded by friendbot, a USDC trustline and 1000 USDC from the mock issuer (the app opens the PLUSD trustline itself). Its secret is `E2E_WALLET_SECRET` in `.env.e2e-frontend` only, next to the flag `VITE_E2E_WALLET=1`; `scripts/e2e/assert-prod-wallet.ts` (CI) proves a production build carries neither the module nor the secret. The Operations Console gets the same module with the stack's `trustee` key as its `E2E_WALLET_SECRET` (`.env.e2e-trustee`). With the EVM chain, `up.sh` likewise generates the EVM test wallet's key (`E2E_EVM_WALLET_KEY`, 100 ETH and 1000 USDC by `anvil_setBalance` / `anvil_dealERC20`), written to `.env.e2e-frontend` only.
- `up.sh` deploys every contract with the contracts repository's own `just deploy-all` (network `e2e`, USDC a local SAC, every role granted, including `MINTER` on PLUSD to the deposit manager and the minter), builds `api` and `worker` from the working tree and starts every service. Before `deploy-all` it opens the capital wallet's USDC and PLUSD trustlines (the Minter refuses a custodian without them); after it, the custodian approves the withdrawal queue to spend its USDC (`deploy-all`'s own `approve-usdc` passes `--expiration_ledger`, but the SAC's `approve` takes `live_until_ledger`).
- One stack per machine: `$E2E_HOME/stack.lock` names the tag holding it. `up.sh` of another tag is refused with the `down.sh` command to run.
- `down.sh` finds containers, volumes and networks by the `pipeline-e2e.tag` label and processes by their pid files, so it works from any checkout and after the worktree that started the stack is gone. It is idempotent.
- Exit `2`: a port is taken (named with the process holding it), another tag holds the lock, a service did not become healthy (named with its log path), or a deploy step failed (named with its output, such as `logs/evm-deploy.log` for forge).

### Stellar contracts ref

Stage runs `eq-lab/pipeline-stellar-contracts` at `4738187` (contracts #72) on chain `99000002`, and the local stack pins the same ref. That repository's `deployments/networks/mainnet/addresses.json` does not list the current stage ids, so the ref was determined from the chain on 2026-12-22: the wasm of the nine contracts in the `.env.example` mainnet block (deposit manager, withdrawal queue, sPLUSD, loan registry, Minter, security registry, deal token factory, access manager, Pocket) was fetched with `stellar contract fetch` and compared, section by section, with `stellar contract build` of `4738187` under Rust 1.98.1, the `rsver` that `stellar contract info meta` shows for the stage Minter. Every section is byte-identical except `contractmetav0`, which records the CLI version (27.0.0 on stage, 30.0.1 locally), so the plain wasm hashes differ. The previous commit, `ba950ed`, has another Pocket. When stage is redeployed, repeat the comparison and move the default.

### State

All state lives outside the repository under `$E2E_HOME` (default `~/.cache/pipeline-e2e`):

- `contracts/pipeline-stellar-contracts@<ref>/` and `contracts/pipeline-contracts@<ref>/`: the contracts caches, one directory per ref, each built in a temporary directory and renamed, under `<dir>.lock` (which holds the builder's pid; a lock whose builder is gone, such as a killed run's, is broken by the next invocation).
- `stacks/<tag>/`: `env.json` (the generated env), `.env.e2e-<app>` (the Vite variables), `pids/`, `logs/`, `stellar/` (the CLI config with the stack's keys), `contracts/` (the Stellar deployment and `addresses.json`), `evm-contracts/` (the EVM deployment, `deployments/anvil-e2e.json`) and `state.json`:

```json
{ "tag": "x", "chains": ["stellar", "evm"], "contracts": { "stellar": "4738187", "evm": "3b74e98" }, "durations": { "up": 0 }, "startedAt": "…", "ports": { "postgres": 54329 } }
```

### Clean environment

The developer `.env` never reaches the stack. `api` and `worker` start with only `PATH`, `HOME` and `env.json`, in `stacks/<tag>/run/`, whose empty `.env` is the first one `dotenvy` finds walking up, so neither a worktree `.env` nor an ancestor's (such as `~/.env`) loads. Each app runs its own Vite config through `scripts/e2e/vite.e2e.config.mts`, which moves `envDir` to `stacks/<tag>/`, with only the generated variables. Local Stellar uses chain id `99000001` with the standalone passphrase (`Standalone Network ; February 2017`) set explicitly for every component; local EVM uses chain id `31337` (anvil with the repo's contracts; every EVM test runs there, never on Arbitrum One `42161`). With one chain, the apps still get the other chain's RPC (and Horizon) URLs on its local port, which is then dead, so they never fall back to a public EVM or Stellar testnet node. anvil runs `--silent`: its startup banner would print the run's private keys into a log artifact.

### Fakes

`scripts/e2e/fakes.ts`: an Intercepta stand-in behind `INTERCEPTA_BASE_URL` (`CHAIN_31337_AML_PROVIDER=intercepta`, `CHAIN_31337_KYT_PROVIDER=intercepta`, `INTERCEPTA_TIMEOUT_SECS=2`, a dummy key; no call reaches the vendor) that answers Screen Transaction `POST /v2/extension/kyt/transaction?chainId=31337` by the transaction's sender, which it reads from anvil (`eth_getTransactionByHash`), since anvil hashes are not mainnet ones: the vendor guide's EVM examples by their initiator, `0x1c2f…5a4f` `High` with `MALICIOUS_ADDRESS` (`guide-evm-kyt-high.json`, flagged) and `0x75bb…dfd3` `Low` (`guide-evm-kyt-low.json`, clear), synthetic senders `0xe2e0…0404` with the guide's 404 `TRANSACTION_NOT_FOUND` and `0xe2e0…0503` with 503 `INITIATOR_SCREENING_FAILED`, a hash anvil does not know 404, any other sender `Low` (so every other journey's deposit is clear), another `chainId` or a malformed hash 400, no key 403; and `GET /v2/extension/account/{address}/toxic-score` (Deep Scan only, #2454; `quick-scan` is not served) with the recorded #2364 responses in `packages/shared/tests/fixtures/intercepta/` by address: Lazarus `0x098b…2f96` and Garantex `0xf437…02d4` flagged (100), the ordinary wallet `0xd8dA…6045` clean (Deep 0.2), any other address the fresh address's `{"toxicScore":0,"traits":[]}` (as the vendor answers for test-network addresses); synthetic addresses fail: `0xe2e0…0500` with 502, `0xe2e0…0504` after 10 s (past the timeout), `0xe2e0…0429` with 429 always, `0xe2e0…4291` with 429 once, then the fresh result; no `X-API-KEY` gets the recorded 403, a non-EVM address or an EVM call with a query the recorded 400 (`INTERCEPTA` in `fakes.ts` holds the full addresses); the same stand-in serves Stellar (`CHAIN_<stellar id>_AML_PROVIDER=intercepta`, #2366) on the vendor's Stellar path `GET /v2/extension/stellar/account/{address}/deep-scan` (#2427): a `G…`, `M…` or `C…` Strkey with no query (anything else is the vendor guide's 400 `stellar-guide-400.json`; a Stellar address on the EVM path is the recorded EVM 400) gets the Stellar fixtures by address, for keys derived from fixed seeds (`stellarSubject(name)`, `STELLAR_INTERCEPTA` in `fakes.ts`): `flagged` and `linkedFlagged` the recorded scam scan (`stellar-quick-scam.json`, 100, `known_scammer`, with `details`), `clear`, `linkedClear`, `kytFlagged` and `kytServerError` clear (0.2), `serverError` the vendor guide's 503 `ADDRESS_LOOKUP_FAILED` (`stellar-guide-503.json`), `timeout` after 10 s, any other account the fresh result; Stellar KYT on the same stand-in (`CHAIN_<stellar id>_KYT_PROVIDER=intercepta`, #2375): `POST /v2/extension/kyt/transaction?chainId=stellar` with a 64-hex `transactionHash` looks the transaction up on the local Horizon and answers by its source account (the depositor, who signs `request_deposit`): `kytFlagged` the vendor guide's `High` example (`guide-evm-kyt-high.json`, detector `MALICIOUS_ADDRESS`; no flagged Stellar response is recorded), `kytServerError` 502, any other account the recorded Stellar `Low` response (`stellar-kyt-hash-low.json`), a hash Horizon does not know the guide's 404; a bad hash or body the recorded 400, no key the recorded 403; a Fordefi stand-in behind `FORDEFI_BASE_URL` (`…/fordefi`, #2523) with deposit routing on for both local chains (see [Deposit routing journeys](#deposit-routing-journeys)): the e2e-only API user token and P-256 signing key, vaults, flagged wallets and scripted amounts are derived from fixed seeds in `scripts/e2e/lib/fordefi.ts` (`FORDEFI`); `POST /api/v1/transactions` needs the bearer token and an `x-signature` that verifies against the e2e public key over `/api/v1/transactions|<x-timestamp>|<body>` (else 401), an `x-idempotence-id` (the same id answers the same transaction, as the relayer assumes and real Fordefi does not yet confirm, #2469 / #2483), a known `vault_id` and that vault's transaction type (else 400); it moves the funds for real: on anvil the vault's ERC-20 `transfer` by `anvil_impersonateAccount`, on Stellar the received `xdr_data` signed by the vault key and submitted to Horizon; `GET /api/v1/transactions/{id}` answers `approved` (as the create did, `synthetic-evm-created.json`), then `pushed_to_blockchain`, then `completed` with the hash; by amount on either chain (base units): `1001000000` the policy refusal (`synthetic-policy-blocked.json`, 400 → row `failed`), `1002000000` a 500 on create (→ `unknown`), `1003000000` `aborted` after pending (`synthetic-aborted.json`, → `failed`), nothing moved for any of them; a Sumsub stub behind `SUMSUB_BASE_URL` (create applicant, get applicant, SDK token) and `postSumsubWebhook()` that posts a webhook signed with `SUMSUB_WEBHOOK_SECRET_KEY`; `EMAIL_DEV_LOG=true` (the passcode is in `logs/api.log`); captcha: `TURNSTILE_SECRET_KEY` unset (the API skips the check) and `VITE_E2E_CAPTCHA=1` with no site key, so the LP app's `Turnstile` hands out a stand-in token without loading Cloudflare and signup and OTP resend work in the browser ([Turnstile](./frontend/auth-components.md#turnstile)); `PRICE_PROVIDER_ALLOW_NON_MARKET=true` with static MetalpriceAPI rates (XAU at 2500 USD), which the asset price collector (`JOB_ASSET_PRICE_COLLECTOR_ENABLED=true`, one cycle a minute) stores for the loans' valuation anchors; the IPFS gateways serve `stacks/<tag>/ipfs/<cid>`, else the object `ipfs/<cid>` of the MinIO bucket (that prefix is anonymous-download; `minioPut` in `lib/stellar-world.ts` stores one with `mc pipe`).

The Fordefi stand-in also serves the role sync of #2709 (trustee roles, #2710). **Users and vaults:** `GET /api/v1/users`, `GET /api/v1/vault-groups` and `GET /api/v1/vaults` (bearer checked, everything on page 1, in the live shapes) list one vault group per signing role (`trustee`, `risk_council`, `cash_reporter`, `security_agent`, `inspection_operator`; `ROLE_VAULTS` in `lib/fordefi.ts`), named `pipeline-<role>` with hyphens, permitted to the user group of the same name only and holding that role's vault (fixed UUIDs and a fixed-seed Stellar key; the vault never transacts). Whenever the stand-in runs (either chain), `FORDEFI_ROLES` maps each of these roles to `app_roles: ["staff", "<role>"]` (#2797), each by its vault on `99000001` on a local Stellar stack and by the user group alone on an EVM-only stack; the loan journeys' submission review signs in with the `risk_council` vault (`councilToken`), the rest with the trustee's, and `FORDEFI_ROLE_SYNC_INTERVAL_SECS=5`. **Members:** `POST /fordefi/e2e/members` `{ email, groups }` makes the email an active `person` user in exactly those groups (`[]` removes it); this route is the journeys' hand on the stand-in, as an admin would act in the console; Fordefi has no such API.

### Guard

`scripts/e2e/lib/guard.ts` refuses an env unless every URL is `localhost` / `127.0.0.1` (the database on `54329/pipeline_e2e`), nothing points at `stage.eqlab.net`, the only chains are `99000001` (with the standalone passphrase) and `31337` (so mainnet ids such as Arbitrum One `42161` are refused in `CHAINS`, `DEFAULT_CHAIN_ID`, `CHAIN_<id>_*` and `VITE_EVM_CHAIN_ID`), and every key comes from the tag's generated env. `up.sh` runs it on the generated env before starting anything. The [stellar-mainnet profile](#stellar-mainnet-profile) runs it with the Stellar chain `99000002`, the mainnet passphrase and exactly the hosts of the configured RPC, Horizon and Intercepta URLs; the database, MinIO and the fakes stay on `localhost`. The hook below always guards as local, so it refuses `99000002` and mainnet URLs on a command line.

`scripts/e2e/guard-hook.ts` is a Claude Code PreToolUse hook running the same guard on `scripts/e2e/*` commands (inline variables and URL arguments); it exits `2` on a violation. It is wired in `.claude/settings.json` by:

```json
{ "hooks": { "PreToolUse": [ { "matcher": "Bash", "hooks": [ { "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR\"/node_modules/.bin/tsx \"$CLAUDE_PROJECT_DIR\"/scripts/e2e/guard-hook.ts", "timeout": 30 } ] } ] } }
```

## Run and check

```bash
npx tsx scripts/e2e/run.ts --tag <tag> [--chains stellar,evm] [--journeys lp,loan]
npx tsx scripts/e2e/check.ts --tag <tag> [--json] [--optional <id>] [--require <id>]
```

- `run.ts` plays the selected journeys in registry order and writes what they recorded to `stacks/<tag>/run.json` (commit, timings, journeys, recorded figures, and `error` when a step failed). It does not judge anything. It first removes the tag's earlier `run.json`, so a run that rejects its arguments (exit `2`) leaves `check.ts` with `no run.json` instead of an older result.
- `check.ts` evaluates the checks of the journeys that ran against `run.json`, redacts the files in `logs/`, writes `stacks/<tag>/result.json` and prints it with `--json` (one ✅/❌ line per check otherwise). `--optional` and `--require` may repeat. `down.sh` keeps a copy of `result.json` at `$E2E_HOME/results/<tag>.json`, so the evidence outlives the stack.
- `npx tsx scripts/e2e/passcode.ts --tag <tag> --email <email> [--wait <seconds>]` prints only the latest signup/login passcode the API logged for that email (waits up to 10 s, exits 1 with a message if none). Browser passes use it instead of reading `logs/api.log` or calling the API; run it before `check.ts`, which redacts the log.
- Journeys live in `scripts/e2e/journeys/<chain>-<journey>.ts`, one module per journey exporting its steps and checks, and are registered in order in `scripts/e2e/journeys/index.ts`.
- Unit tests of the runner need no stack: `yarn test:e2e-scripts`.

## Stellar world

`scripts/e2e/lib/stellar-world.ts` sets up what every Stellar journey needs, once per run (`world()`: the journeys of a run share it); chain access is in `scripts/e2e/lib/stellar.ts`.

- **Accounts:** a fresh LP key funded by friendbot, with USDC and PLUSD trustlines and 1000 USDC from the mock issuer; the stack's `deployer` (withdrawal custodian and routing wallet 1; deposits go to the Fordefi stand-in's vault, which routes them on), `capital`, `usdc-issuer` and `trustee` keys from `stacks/<tag>/stellar`.
- **LP:** `POST /v1/auth/signup`, the passcode read from `logs/api.log` (`EMAIL_DEV_LOG=true`; it stays in the process), `POST /v1/auth/verify-otp`, `POST /v1/lps/me`, and the settlement address linked through the SEP-53 wallet challenge (`/v1/lps/me/link-address/challenge` and `/verify`).
- **Operators:** there is no wallet login (`/v1/auth/challenge` and `/v1/auth/verify` are `404`, checked by `stellar.lp.operators`), so the journeys' trustee, Risk Council and originator tokens are email sign-ins without the LP signup: a fresh email put in the stand-in's `pipeline-trustee` group, invited by the role sync, its first password set through `POST /v1/auth/trustee/code` (the passcode from `logs/api.log`) and `POST /v1/auth/trustee/password`, then `POST /v1/auth/login` (`trusteeSession` in `lib/stellar-world.ts`). On-chain actions are still signed by the stack's `trustee` key; the trustee app's e2e test wallet signs as that key.
- **KYC** (`passKyc`, after the LP's first deposit request, from which the relayer creates its profile): the applicant through the Sumsub stub, a signed `GREEN` webhook, then a wait until the relayer has authorized the LP on PLUSD.
- **Contract roles:** granted by `up.sh` (`deploy-all`); the `trustee` key holds `TRUSTEE`, security agent and cash reporter; the generated `risk-council` key (in `stacks/<tag>/stellar`, like `trustee`) holds `RISK_COUNCIL` and `PAUSER`; `risk-council-delayed` holds `RISK_COUNCIL` with a 5 s execution delay, so its calls are scheduled, then executed; the `deployer` holds `PAUSER` and the AccessManager's `ADMIN`.

## Stellar LP journey

`scripts/e2e/journeys/stellar-lp.ts` (`--journeys lp`): world → email sign-ins of the inspection operator, Cash reporter and security agent (the inspection operator then tries a submission review and a KYB decision on unknown ids) → `request_deposit` of 100 USDC → KYC → deposit voucher (`GET /v1/deposits/{id}/voucher`) and `claim_request` → stake 60 PLUSD (`deposit` on sPLUSD) → `redeem` a third of the shares → the custodian moves its USDC out, `request_withdrawal` of all the LP's PLUSD and a claim, which must fail → the custodian funds the queue back and the claim succeeds → reconcile → known bugs. Contract function names are those of the pinned contracts ref.

| Check | What it compares |
|-------|------------------|
| `stellar.lp.onboarding` | email + OTP signup, wallet linked by challenge, Sumsub statuses green, LP authorized on PLUSD |
| `stellar.lp.operators` | `/v1/auth/challenge` and `/v1/auth/verify` are `404`; the trustee, invited from the Fordefi stand-in, sets its first password in the trustee flow and its email sign-in gets the role (`trusteeSession` in `lib/stellar-world.ts`) |
| `stellar.lp.trustee-onboarding` | an address unknown to Fordefi gets `202` and no passcode from `/v1/auth/trustee/code` and `401` from `/v1/auth/trustee/password`; a second invited trustee removed from the stand-in's group loses `trustee` in `/v1/auth/me` within 30 s (sync every 5 s) |
| `stellar.lp.operator-roles` | `/v1/auth/me` has `staff` and `inspection_operator` without `trustee` or `risk_council` for the inspection operator, `staff` and `cash_reporter` for the Cash reporter, `staff` and `security_agent` for the security agent; the inspection operator gets `403 role_required` with `["risk_council"]` from `POST /v1/loan-book/submissions/{id}/review` and with `["trustee"]` from `POST /v1/lps/{id}/kyb` |
| `stellar.lp.deposit-voucher` | the deposit moved the USDC; the voucher's amount and user; deadline in the future and within 24 h |
| `stellar.lp.deposit-claim` | PLUSD minted equals the deposit; the request is claimed on chain |
| `stellar.lp.stake` | shares minted, PLUSD spent, sPLUSD balance |
| `stellar.lp.unstake` | PLUSD returned, shares burned |
| `stellar.lp.withdrawal-too-early` | the unfunded claim fails with `TooEarly` (`Error(Contract, #2)`) |
| `stellar.lp.withdrawal-claim` | USDC paid at the queue rate, PLUSD burned, the request claimed |
| `stellar.reconcile.tvl` | `/v1/dashboard/summary` `tvl` against PLUSD supply on chain (Horizon) plus unclaimed deposit requests, as the TVL ledger defines it |
| `stellar.reconcile.plusd-supply` | PLUSD supply on chain (Horizon: holders and contracts) against the API TVL less unclaimed deposits; no API endpoint serves the supply (`plusd_outstanding` is `null` by design) |
| `stellar.reconcile.positions` | `/v1/pnl` sPLUSD shares against the vault balance; `/v1/requests` statuses against the requests' `claimed` on chain |
| `stellar.reconcile.withdrawal-queue` | `/v1/withdrawal-queue` `total_queued`, `total_claimed`, `rate` against the contract |
| `stellar.reconcile.financial-position` | `/v1/financial-position` secured loans outstanding against the loan registry's `outstanding_total` |
| `stellar.known-bugs.lps-openapi-query` | `payment_details` of `GET /v1/lps` in `/api-docs/openapi.json` is a query parameter |
| `stellar.known-bugs.assay-decimal-bound` | a `1e1000` assay grade is refused with `400`; validation runs before the loan lookup, so `404` on an unknown loan means it passed |

API figures in 6-decimal USD strings are compared with chain amounts divided by 10 (truncated, as the API normalizes them).

### Known-bugs coverage

Open entries of [`known-bugs.md`](./exec-plans/known-bugs.md) that the Stellar journeys do not check:

| Entry | Coverage |
|-------|----------|
| BUG-25 (`effective_at` overflow) | not covered yet: needs a `MetalConcentrate` loan with a valuation anchor (the loan journey's is `StandardGoods`) |
| BUG-14 (documents of old loans) | not observable: only loans indexed before `f73d54d` |
| BUG-9 (`GroupedRequest` amounts) | not observable: no endpoint uses the code |
| BUG-28, BUG-16 (trustee app) | not observable here: UI defects, for the browser pass |
| BUG-19 | not observable: a `tsc` defect |

## Stellar loan journey

`scripts/e2e/journeys/stellar-loan.ts` (`--journeys loan`; in a full run after LP, on the same world). Contract calls are encoded with the apps' encoders from `packages/wallet-connect/src/stellar/contracts/` (`loanRegistry.ts`, `minter.ts`, `securityRegistry.ts`); privileged ones go through the AccessManager's `execute`, signed by the stack's `trustee` key (trustee, security agent and Cash reporter); `set_terms` is the risk council's, signed by the `risk-council` key; `draw_loan` is the delayed `risk-council-delayed` key's, scheduled, then executed.

1. **Submit and approve.** Two documents and the loan metadata JSON are stored in MinIO under `ipfs/<cid>` and served by the IPFS stub. The originator submits a 1000 USDC facility (800 senior, 200 equity, 12 %, offtaker price 1100) with a `StandardGoods` XAU anchor of quantity 1 and no haircut (`POST /v1/loan-book/loan`); the trustee approves it (`/review`).
2. **Draw** (#2713), as the trustee dashboard runs it for a Risk Council member with a delay: `can_call` of the `trustee` and `risk-council-delayed` keys on `draw_loan` and `rollover`; the AccessManager's `schedule` of `draw_loan` with the `draw_loan` args the API serves on the approved submission; the schedule read back with the dashboard's `readCouncilLoanSchedule` (what a reload does); an `execute` before the delay, which must fail; `execute` after it. The API links the submission to the loan id.
3. **Debt token**, as the contracts repo's `just new-deal <id>` does for ops: the trustee (the stack's DEBT issuer) sets `AUTH_REVOCABLE` and `AUTH_CLAWBACK_ENABLED`, the capital wallet opens its `DEBT<nnnn>` trustline, and `register_deal` deploys the SAC and makes the factory its admin; `disburse` and `repay` sync the DEBT balance.
4. **Wire in and disburse.** As Cash reporter, `record_wire_in` of 800 USD into the minter's escrow; `disburse` of the senior tranche; the trustee marks the off-ramp complete.
5. **Collateral and margin call.** `set_terms` (advance 80 %, margin call 85 %, default 120 % LTV), `register` and `perfect` a 1 Mt warehouse pledge carrying the receipt's sha256, `revalue` at the static price (2500), then at 900, which opens a margin call.
6. **Loan book while active**, read once the price collector has priced the loan.
7. **Coupon**: an interest-only `repay` through the minter, as Cash reporter, of the interest accrued so far. The minter mints the interest to itself and releases it into sPLUSD over the next 30-day epoch, so the yield is compared as the vault's `total_assets` plus the minter's `pending_yield`. After this and the next repayment the journey waits up to a minute for the API to show the chain's figures, then records what it serves.
8. **Repay** the same way: the outstanding principal and the interest accrued since the coupon.
9. **Close** (`close_loan`, `EarlyRepayment`) and the **loan book after close**.

The stack grants the `trustee` `SECURITY_AGENT` (`register`, `perfect`) and the `risk-council` key `RISK_COUNCIL` (`set_terms`), so the journey signs the security registry calls with them. Play the journeys once per stack: the loan journey's active loans are not in a second LP reconcile's `stellar.reconcile.financial-position` `outstanding_total`.

| Check | What it compares |
|-------|------------------|
| `stellar.loan.submission` | `InReview` after submit, `Approved` after review; the served `draw_loan` args in 7-decimal units and `rate_bps × 100` |
| `stellar.loan.documents` | each stored document's sha256 against the bytes the IPFS stub serves; the loan book lists the documents |
| `stellar.loan.draw` | the loan is `Approved` on chain with the API's economics; the submission links to its id |
| `stellar.loan.draw-schedule` | the `trustee` key has no role on `draw_loan` and `rollover`, the delayed council key a delayed one; the scheduled draw has a ready time, an early `execute` is refused, and the schedule is gone after the `execute` |
| `stellar.loan.disburse` | the wire booked the cash, `disburse` took it and drew the tranche; the loan is `Performing` |
| `stellar.loan.collateral` | the pledge is `Active` with the receipt's hash and valued at the static price; no margin call yet |
| `stellar.loan.margin-call` | after the mark-down, LTV above 85 % and `margin_call_at` set |
| `stellar.loan.coupon` | interest minted equals the interest repaid and the delta of the vault's `total_assets` plus the minter's `pending_yield`; the outstanding is still the senior tranche |
| `stellar.loan.repay` | the same interest figures; outstanding 0 |
| `stellar.loan.debt-balance` | after each repayment the capital wallet's DEBT balance equals the outstanding |
| `stellar.loan.cash-repaid` | the loan's `CashRepaid` rows in `/v1/audit-log`: exactly one per `repay` call (#2964) |
| `stellar.loan-book.repayments` | after each repayment: `repaid_to_date` against the cumulative offtaker receipts, `/v1/loan-book/{id}/financials` `minted_yield` against Σ `interest_minted`, `senior_outstanding` against the registry |
| `stellar.loan.close` | `Closed` with `EarlyRepayment` |
| `stellar.loan-book.entry` | `/v1/loan-book` `principal`, `original_senior_tranche`, `senior_outstanding` and `rate` against the registry |
| `stellar.loan-book.collateral` | `spot_price` and `collateral` against the static price × quantity, less the haircut |
| `stellar.loan-book.ltv-range` | optional, #765: `ltv` within 0–200 % and equal to `principal / collateral`; `details` always carry the LTV |
| `stellar.loan-book.margin-call` | `margin_call_open` against the security registry's `margin_call_at` |
| `stellar.loan-book.ltv-bps` | `ltv_bps` against `ceil(debt × 10000 / value)` from the security registry, whose debt is the outstanding and accrued interest times facility over senior tranche (the worker reads `coverage_detail`); `price_stale` is non-null and equals `coverage_detail.price_stale` (the journey's `price_stale_after` 0 sets no age limit, so only an unmarked record would make it true) |
| `stellar.loan-book.summary` | while the loan is active: `weighted_rate` and `/v1/dashboard/summary` `loan_book_yield` against the loan's rate; `deployed_senior` against `outstanding_total`; `/v1/financial-position` secured loans and `outstanding_in_loans` against Σ facility of the registry's active loans (the spec's senior + equity, [dashboards.md](./product-specs/dashboards.md)) |
| `stellar.loan-book.closed` | after close: status `Closed`, `repaid_to_date` against the cumulative offtaker receipts, `deployed_senior` and secured loans as above |
| `stellar.loan-book.yield` | `/v1/dashboard/summary` `cumulative_yield_total` against Σ `interest_minted` of the minter's repayments |

## Stellar AML journey

`scripts/e2e/journeys/stellar-aml.ts` (`--chains stellar --journeys aml`; in a full run after the Stellar risk journey): AML and KYT on Intercepta through the stand-in. Every Stellar journey now runs with screening on, so the world LP and its deposits are screened too (a fresh account and the recorded `Low`: clear). Subjects are the stand-in's fixed-seed keys: funded by friendbot, USDC and PLUSD trustlines, 100 USDC; play the journey once per stack (friendbot funds an account once).

1. **Flagged.** The relayer key authorizes `flagged` on PLUSD (`access_manager.execute(set_authorized(true))`, retried if the relayer's own transaction takes the sequence number); `flagged` calls `request_deposit` and gets a Sumsub `GREEN` webhook; the journey waits until the relayer has deauthorized it.
2. **Clear.** `clear` deposits with Sumsub green; the journey waits until it is authorized.
3. **Linked settlement addresses.** `linkedClear` and `linkedFlagged` sign up as LPs and link themselves as the Stellar settlement address by challenge; the journey sets their `kyb_status` to `Passed` in the database (the KYB review is out of scope), so the relayer seeds their profiles without a deposit. It waits until `linkedClear` is authorized and `linkedFlagged` has a `flagged` AML row.
4. **KYT flagged.** The relayer key authorizes `kytFlagged` (AML clear) on PLUSD; it deposits with Sumsub green; the journey waits for a `flagged` KYT row of its deposit and until the relayer has deauthorized it.
5. **Unavailable.** `serverError` and `timeout` deposit with Sumsub green, each until an `unavailable` AML row is recorded; `kytServerError` (AML clear, KYT 502) likewise until an `unavailable` KYT row of its deposit; then two relayer ticks.
6. **Evidence:** per subject PLUSD `authorized`, the profile's `kyt_status`, the HTTP status of its deposit voucher (depositors only), its AML `screenings` rows, its `DepositRequested` rows (`tx_hash`, `kyt_status`) and their KYT `screenings` rows; the `screenings` rows of `99000001` counted by check, provider and outcome; and from `logs/fakes.log` the number of Stellar Intercepta address calls on `stellar/account/{G…}/deep-scan` with no query and of Stellar Intercepta Screen Transaction calls (`chainId=stellar`).

| Check | What it compares |
|-------|------------------|
| `stellar.aml.providers` | every AML and every KYT row on `99000001` is `Intercepta`, at least one of each; Stellar Intercepta address calls go to the `stellar/account/` path with no query, Screen Transaction calls carry `chainId=stellar` |
| `stellar.aml.flagged` | `flagged` was authorized before; `flagged` and `linkedFlagged` are not authorized, `kyt_status = 2`, no voucher, a `flagged` row |
| `stellar.aml.clear` | `clear` and `linkedClear`: authorized, `kyt_status = 1`, a `clear` row and no `flagged` one; `clear`'s deposit has a `clear` KYT row and gets its voucher |
| `stellar.aml.unavailable` | 503 `ADDRESS_LOOKUP_FAILED`, timeout: not authorized, `kyt_status` `NULL`, no voucher, at least one row and only `unavailable` ones |
| `stellar.kyt.flagged` | `kytFlagged` was authorized before; only `clear` AML rows, a `flagged` KYT row, profile `kyt_status = 2`, not authorized (revoked by `set_authorized(false)`), no voucher |
| `stellar.kyt.unavailable` | `kytServerError` (AML-clear): its deposit's `kyt_status` `NULL`, at least one KYT row and only `unavailable` ones, not authorized (the depositor branch of the allow gate needs a KYT-clear deposit), no voucher |

## Deposit routing journeys

`scripts/e2e/journeys/stellar-routing.ts` and `evm-routing.ts` (`--journeys routing`, shared steps and checks in `routing.ts`; in a full run Stellar's after the Stellar AML journey, EVM's after the EVM trustee journey and before EVM AML, whose always-429 subject stalls the relayer): deposit routing (#2466) through the Fordefi stand-in. `up.sh` makes the stand-in's vault the deposit custodian (Stellar `deposit_manager.custodian`, EVM `setCustodian`), wallet 1 the withdrawal custodian (`deployer` on Stellar, account 2 on EVM; also the only `…_CUSTODY_ADDRESSES` entry of the api and the worker and `VITE_*_CLEAN_WALLET_*`) and wallet 2 a fixed-seed account. Both backends ignore a custody list without a `…_RAMP_ADDRESSES` list, so each chain also names a fixed-seed ramp account that no journey funds, and the worker tracks the mock USDC on EVM (`JOB_INDEXER_EVM_31337_ASSET_ADDRESS`); on Stellar the vault and wallet 2 get friendbot funds and a USDC trustline. Routing, Fordefi and AML/KYT screening are required on every chain the relayer serves (#2522), so every local stack runs them; the voucher of a clear deposit is issued only after its routing row is `completed`. The `stellar-mainnet` profile has no local USDC issuer and no stand-in: its worker gets the real Fordefi and routing env from the owner's config (see [Stellar mainnet profile](#stellar-mainnet-profile)). Each step deposits from a fresh account with Sumsub green (the flagged one without), funded with USDC from the mock issuer or `anvil_dealERC20`; the vault, wallet 1 and wallet 2 balances are read before and after.

1. **Clear.** A deposit of 100 USDC (Stellar) or 1000 USDC (EVM); the journey polls the voucher and the `deposit_routings` row until the voucher is 200, recording each change of (voucher status, reason, row status).
2. **Flagged.** A KYT-flagged sender (`stellarSubject("kytFlagged")`; EVM `INTERCEPTA.routingFlagged`, `0xe2e0…4030`, screened `High`) deposits; the journey waits for its routing row to settle and reads its voucher.
3. **Scripted failure.** Stellar `aborted` after pending, EVM a 500 on create: the row settles `failed` or `unknown`, and the journey waits up to 30 s for the relayer's `ERROR` line in `logs/worker.log`.

| Check | What it compares |
|-------|------------------|
| `<chain>.routing.clear` | the voucher answers 425 `kyt_pending` while the row is not `completed` and never 200 before; the row is `completed` to `clean` with a hash; wallet 1 gains the amount, the vault nets 0, wallet 2 is unchanged |
| `<chain>.routing.flagged` | the row is `completed` to `flagged`; voucher 403; wallet 2 gains the amount, wallet 1 is unchanged, the vault nets 0 |
| `<chain>.routing.failure` | the row is `failed` or `unknown`; an `ERROR` routing alert names the request; no voucher; the amount stays on the vault, wallet 1 is unchanged |

## Stellar request race journey

`scripts/e2e/journeys/stellar-race.ts` (`--chains stellar --journeys race`; in a full run after the Stellar routing journey): a request keeps its place when others land between its simulation and its submit (#2345, #2357). Request ids come from a counter, so the storage keys simulated for one id are wrong once another request lands; the LP app's builders add spare keys for the next three ids (`widenRequestFootprint`).

1. **Two accounts.** A and B are fresh, funded with 200 USDC, passed through KYC, each with 40 PLUSD from a claimed deposit.
2. **Deposit races**, k = 1, 2, 3. A's transaction is built by `buildRequestDeposit`, B then lands k `request_deposit` calls, and only then is A's transaction signed and sent, once, with no rebuild.
3. **Withdrawal races**, the same with `buildRequestWithdrawal` and `request_withdrawal`.

The builders run in the LP app itself: headless Chrome opens the stack's LP app and imports the contract modules from its `vite dev` server, so they use the app's own env and dependencies (a production build does not serve them). The page only returns the unsigned XDR; signing, the competing requests and the submit are the harness's. The import is passed to the page as a string, because `tsx` would rewrite it inside a function.

| Check | What it compares |
|-------|------------------|
| `stellar.race.deposit`, `stellar.race.withdrawal` | for each k, A's only submit succeeded and its request id is the simulated id plus k, so exactly k competitors did land in between |

## EVM world

`scripts/e2e/lib/evm-world.ts` sets up what the EVM journeys need on anvil (`31337`), once per run (`evmWorld()`), with viem; addresses come from the stack's `env.json` (`CHAIN_31337_*`, `VITE_*`), USDC and PLUSD from the deposit manager.

- **LP:** a fresh key, 100 ETH by `anvil_setBalance` and 2000 USDC of the mock by `anvil_dealERC20`; signed up as the Stellar LP is (`signupLp` in `lib/stellar-world.ts`), with its EVM address linked through the EIP-191 `personal_sign` challenge. LP calls are signed by its own key.
- **Custody:** the custodian (the queue's asset holder and routing wallet 1) and the capital wallet are unlocked anvil accounts; their calls go out as `eth_sendTransaction`. The deposit manager's `custodian()` is the Fordefi stand-in's vault (`setCustodian` in `up.sh`), which routes each deposit on.
- **KYC** (`passEvmKyc`, after the first deposit request): the Sumsub stub and a `GREEN` webhook (`sumsubGreen`, shared with Stellar), then a wait until the relayer has allowed the LP on the `WhitelistRegistry`.

## EVM LP journey

`scripts/e2e/journeys/evm-lp.ts` (`--chains evm --journeys lp`): world → `approve` and `requestDeposit` of 1000 USDC (the anvil minimum deposit of the pinned contracts) → KYC → deposit voucher and `claimDeposit` → `approve` and `deposit` 600 PLUSD on sPLUSD → `redeem` a third of the shares → the custodian moves its USDC to the capital wallet, `requestWithdrawal` of all the LP's PLUSD and a `claimWithdrawal`, which must revert → the capital wallet sends the USDC back, the custodian approves the queue for it, and the claim succeeds → reconcile for chain `31337`. Writes use the LP app's ABIs (`packages/frontend/src/wallet/evm/abis/`); reads use a small ABI of the pinned contracts.

| Check | What it compares |
|-------|------------------|
| `evm.lp.onboarding` | email + OTP signup, EVM address linked by challenge, Sumsub statuses green, LP allowed on the `WhitelistRegistry` |
| `evm.lp.deposit-voucher` | the deposit moved the USDC; the voucher's amount and user |
| `evm.lp.voucher-deadline` | optional, #1798: the deposit and withdrawal vouchers carry a deadline in the future and within 24 h; `details` always carry what the API returned (EVM vouchers return `deadline: null`) |
| `evm.lp.deposit-claim` | PLUSD minted equals the deposit; the request is claimed on chain |
| `evm.lp.stake` | shares minted, PLUSD spent, sPLUSD balance |
| `evm.lp.unstake` | PLUSD returned, shares burned |
| `evm.lp.withdrawal-too-early` | the unfunded claim reverts with `WithdrawalQueueTooEarly` |
| `evm.lp.withdrawal-claim` | USDC paid equals the queue's `convertToAssets`, PLUSD burned, the request claimed |
| `evm.reconcile.tvl` | `/v1/dashboard/summary` `tvl` against Σ deposit requests on chain less the USDC value of the queue's `totalClaimed` |
| `evm.reconcile.plusd-supply` | PLUSD `totalSupply` against the API TVL less unclaimed deposits |
| `evm.reconcile.positions` | `/v1/pnl` sPLUSD shares against the vault balance; `/v1/requests` statuses against the requests' `claimed` on chain |
| `evm.reconcile.withdrawal-queue` | `/v1/withdrawal-queue` Σ items against `queueMetadata().totalQueued`, Σ completed items against `totalClaimed`, `in_queue_usd` against their difference; the API serves `total_queued`, `total_claimed` and `rate` for Stellar only (#1791), so they are recorded but not compared |
| `evm.reconcile.financial-position` | `/v1/financial-position` secured loans outstanding against the loan registry's `outstandingTotal()` |

EVM amounts have 6 decimals, as the API's USD strings. `/v1/requests` shows the claim before the queue's events and the PLUSD burn are indexed, so the reconcile waits up to 30 s for the queue and TVL to show it, then records what the API serves. The reconcile is chain-wide, so the journey may run again on the same stack.

## EVM KYB LP journey

`scripts/e2e/journeys/evm-lp-kyb.ts` (`--chains evm --journeys lp-kyb`; in a full run after the EVM LP journey): the EVM LP path without Sumsub (#3084). A second fresh LP links its EVM address by challenge, calls `requestDeposit`, and gets `kyb_status = 'Passed'` in the database; the journey waits until the relayer has allowed it on the `WhitelistRegistry`, then takes the deposit voucher and calls `claimDeposit`.

| Check | What it compares |
|-------|------------------|
| `evm.lp-kyb.deposit-claim` | no profile of the wallet has a green Sumsub status; PLUSD minted equals the deposit; the request is claimed on chain |

## EVM loan journey

`scripts/e2e/journeys/evm-loan.ts` (`--chains evm --journeys loan`; in a full run after the EVM LP journey), the Stellar loan journey on anvil. Contract calls go straight to the pinned contracts (AccessManager-`restricted`, no relay), each from the unlocked anvil account holding the role (`EVM_ROLES` in `scripts/e2e/stack.ts`): loan registry manager for `drawLoan`, `registerDeal` and `closeLoan`; mint caller (the Cash reporter) for `recordWireIn` and `repay`, the latter with the LP app's minter ABI (`packages/wallet-connect/src/evm/contracts/minter.ts`); minter ops for `disburse`; security risk council, agent and valuer for the security registry. The API's originator, Risk Council and trustee are email sign-ins in the Fordefi stand-in's groups (`trusteeSession`); there is no wallet login.

1. **Submit and approve**, as on Stellar, with `chain_id=31337`. The API serves no `draw_loan` args for an EVM target, so the journey encodes `drawLoan` from the approved submission's `loan_data`: 6-decimal amounts, the rate in ppm (`bps × 100`).
2. **Draw** and wait until the API links the submission to the loan id.
3. **Deal tokens**: `registerDeal`, which `disburse` and `repay` need for `syncDebt`.
4. **Wire in and disburse.** `recordWireIn` of 800 USD into the minter's escrow, `disburse` of the senior tranche; the trustee marks the off-ramp complete.
5. **Collateral and margin call** on the 0bbec7b `PipelineSecurityRegistry`. The risk council sets the loan's `Terms` (advance 70 %, margin call 85 %, default 120 % LTV, 7-day cure); the loan is disbursed with no counted record yet, so this opens a margin call. The security agent `register`s a 1 Mt gold collateral-management record (collateral-manager control, the receipt's sha256 as its `WarehouseReceipt` doc on the `PipelineSecurityRecordNft`) and `perfect`s it; the security valuer `revalue`s it at the static price (2500, ~40 % LTV, which cures the call), then at 900 (~111 % LTV), which emits `MarginCall`. Values and LTV are read from `PipelineSecurityRegistryReader.coverageDetail`.
6. **Loan book while active**, once the price collector has priced the loan, and the margin call in `/v1/audit-log`.
7. **Repay** through the minter: the outstanding principal and the interest accrued so far. On 0bbec7b `repay` books the principal as cash and mints nothing; yield reaches sPLUSD through `mintYield` (`YieldBooked`), which the journey does not drive.
8. **Close** (`closeLoan`, `EarlyRepayment`) and the **loan book after close**.

The same as on Stellar: play it once per stack, after the EVM LP journey, whose reconcile does not count the PLUSD this journey mints.

| Check | What it compares |
|-------|------------------|
| `evm.loan.submission` | `InReview` after submit, `Approved` after review |
| `evm.loan.documents` | each stored document's sha256 against the bytes the IPFS stub serves; the loan book lists the documents |
| `evm.loan.draw` | the loan is `Approved` on chain with the submission's economics in 6-decimal units and the rate in ppm; the submission links to its id |
| `evm.loan.disburse` | the deal is registered; the wire booked the cash, `disburse` took it and drew the tranche; the loan is `Performing` and the capital wallet's DEBT balance equals the outstanding |
| `evm.loan.collateral` | the record is `Active` with its control and the receipt's hash, is valued at the static price, its LTV is within the advance ratio and the margin call is cured |
| `evm.loan.margin-call` | after the mark-down, LTV above the margin-call ratio (below the default ratio), the margin call open, and one new `MarginCall` with that ratio and LTV |
| `evm.loan.repay` | `CashRepaid.cash` equals the principal repaid with zero `fees`; outstanding and DEBT balance 0 |
| `evm.loan.close` | `Closed` with `EarlyRepayment` |
| `evm.loan-book.entry` | `/v1/loan-book` `principal`, `original_senior_tranche` and `senior_outstanding` against the registry |
| `evm.loan-book.rate` | the rate half of #765 (fixed in #1434): `/v1/loan-book` `rate` against the registry's `currentRate` (ppm) / 10⁶ and the submitted 12 %; `details` always carry both |
| `evm.loan-book.collateral` | `spot_price` and `collateral` against the static price × quantity, less the haircut |
| `evm.loan-book.ltv-range` | optional, #765: `ltv` within 0–200 % and equal to `principal / collateral`; `details` always carry the LTV |
| `evm.loan-book.margin-call` | the `SecurityMarginCall` row of `/v1/audit-log` for the loan against the latest chain `MarginCall`'s `cure_by` |
| `evm.loan-book.summary` | while the loan is active: `weighted_rate` and `loan_book_yield` against the loan's rate; `deployed_senior` against `outstandingTotal()`; `/v1/financial-position` secured loans and `outstanding_in_loans` against Σ facility of the registry's active loans |
| `evm.loan-book.closed` | after close: status `Closed`, `repaid_to_date` against Σ `PaymentRecorded` offtaker receipts, `deployed_senior` and secured loans as above |

## EVM trustee journey

`scripts/e2e/journeys/evm-trustee.ts` (`--chains evm --journeys trustee`; in a full run after the EVM risk journey): the harness's browser journey. It clicks every Arbitrum One row of the trustee inventories (#2838 Risk Council, #2839 Security agent and inspections, #2840 cash) in the trustee app, connected through the Fordefi stand-in, and takes a row as done only when the stand-in's next transaction succeeded on anvil with that row's function.

```bash
bash scripts/e2e/up.sh --tag <tag> --chains evm
npx tsx scripts/e2e/run.ts --tag <tag> --chains evm --journeys trustee
npx tsx scripts/e2e/check.ts --tag <tag>
bash scripts/e2e/down.sh --tag <tag>
```

- **Browser:** `playwright-core` drives the installed Google Chrome, headless (`scripts/e2e/lib/trustee-ui.ts`); no browser is downloaded. When a row fails, the page is saved to `stacks/<tag>/logs/trustee-ui.png` and the error lists the page's alerts.
- **Wallet:** the app's EVM e2e wallet registers under the Fordefi rdns, so **Connect wallet** takes the direct Fordefi path (`FORDEFI_EVM_RDNS`). `up.sh` generates one key per signing role, as production has one vault per role: `E2E_EVM_<vault>_KEY` in `env.json`, all of them in the `E2E_EVM_WALLET_KEY` of `.env.e2e-trustee`. Each vault gets only the AccessManager roles that guard its calls (`EVM_VAULTS` in `scripts/e2e/lib/env.ts`; the calls per role are those of the [on-chain role check](./product-specs/api-authorization-fordefi-sync.md#on-chain-role-check)). The pinned contracts guard calls of both the trustee and the Risk Council with `LOAN_REGISTRY_MANAGER_ADMIN_ROLE` and `MINTER_OPS_ROLE`, so those two vaults share them, and the chain does not refuse the trustee's vault a draw or a reversal. A connection does not survive a page load; the driver connects the vault that signs there on each page.
- **Switching vaults:** the driver picks a vault as the operator does in Fordefi (the stand-in reads the address from `localStorage`, `pipeline.e2e.evm-account`), then **Refresh wallet** in the account menu. The journey opens the Security agent section and the escalate page with the trustee's vault, which must be refused, and switches to the role's own vault on the same page; between the two steps of the repayment recovery it switches from the Risk Council's vault to the Cash reporter's.
- **Session:** one operator in all the signing vault groups of the stand-in. The account chip says "No role for this wallet", because `FORDEFI_ROLES` maps no vault on `31337`; the actions are decided by `canCall`.
- **Submit-once:** the app refuses an identical call while the earlier one is unconfirmed, so the second `setDefault` waits for the first one's record. `TRUSTEE_EVM_TX_STATUS_INTERVAL_SECS=5` keeps that wait short.

Steps: wires (record, assign, return, settle, cancel) → draw, register the debt token, disburse → security terms, inspectors, records, an inspection and its flag → amend, adjust, lifecycle, default, cure, default again, enforce, write down, close as defaulted → a second loan: reverse a repayment, record it again, close → a third loan: let interest accrue, repay it in full with the interest on the Record repayment page, close → a fourth loan: roll over → conversions and an expense → Book income (yield custodians unset, then set and funded by contract calls) → the API's records of all these calls.

Play it once per stack, alone on a fresh stack or in a full run: its rolled-over loan stays active, and LP, loan and risk journeys replayed after it on the same stack had chain-wide checks red (`evm.reconcile.financial-position`, `evm.reconcile.tvl`, `evm.loan-book.summary`, `evm.risk.no-yield`) that are green on a fresh one. In a full run the risk journey's write-down has emptied the sPLUSD vault under the LP's shares, and the contract refuses every stake while the vault is impaired (`StakedPipelineUSDVaultImpaired`), so the journey's LP first sends the vault 100 PLUSD.

Set up by contract calls, not by clicks: the LP's whitelisting, the vault's refill, the escrowed wires, the LP's wire-out requests, the origination of the second, third and fourth loans, the mis-split repayment to reverse, and the short maturity that makes the fourth loan past due. The mis-split repayment is dated at the latest block, before interest accrues, so the second loan closes without interest; the third closes with it (BUG-44, fixed by #3049). anvil mines only on a transaction and the app simulates `repay` in the latest block, so the journey mines one block (`evm_mine`) once the page has priced the interest; otherwise the registry has accrued nothing yet and refuses it. `record_income` has no EVM function.

| Check | What it compares |
|-------|------------------|
| `evm.trustee.risk-council`, `evm.trustee.security-agent`, `evm.trustee.cash` | every row of the inventory was signed by the stand-in with the row's function and succeeded |
| `evm.trustee.vaults` | with the trustee's vault connected, the Security agent's form and the Risk Council's declare default are disabled and the page names the vault; after the switch they are enabled |
| `evm.trustee.chain-state` | the flag is cleared; the first loan is `Closed` for `Default` with the amended rate and adjustment and nothing outstanding; the second is repaid and `Closed`; the fourth has the new rate and a future maturity |
| `evm.trustee.interest-closed` | the third loan's recorded senior interest is above 0 and the same in `PaymentRecorded` and `/v1/loan-book/{id}/financials`; the loan is `Closed` on chain and in the API |
| `evm.trustee.book-income` | **Book income** is disabled with "Yield wallets are not configured." and absent for trustee-only and Risk Council-only logins; once configured it calls `mintYield`, which emits `YieldBooked` (#3048) |
| `evm.trustee.yield-booked` | `cumulative_yield_total` grows by the booked amount; the interest-closed loan's financials show interest and `not_minted_yield` 0 (#3049). The API serves no received / booked / awaiting-reconciliation figures, so none are compared |
| `evm.trustee.recorded` | `/v1/trustee-transactions` holds one record per signed call, from the vault that signed it, `executed` |

## EVM AML journey

`scripts/e2e/journeys/evm-aml.ts` (`--chains evm --journeys aml`; in a full run last, see below): AML and KYT on Intercepta through the stand-in (see [Fakes](#fakes)), with the recorded addresses themselves as depositors: the AML subjects are the recorded #2364 addresses, the KYT subjects the senders the stand-in answers Screen Transaction for (AML clear, so only the deposit's KYT verdict decides). Each subject is impersonated on anvil (`anvil_impersonateAccount`, ETH and 1000 USDC), calls `approve` and `requestDeposit`, and gets a Sumsub `GREEN` webhook (`sumsubGreen`), so only its screening verdicts decide the gates.

1. **Flagged.** The whitelist manager (the relayer's key) first `allow`s Lazarus and the KYT-flagged sender on the `WhitelistRegistry`; Lazarus, Garantex and the KYT-flagged sender deposit; the journey waits until the relayer has revoked Lazarus and the KYT-flagged sender.
2. **Clear.** The ordinary wallet, the fresh address, the 429-once address and the KYT-clear sender deposit, one after the other; the journey waits until each is allowed (the 429 costs the adapter's 15 s backoff).
3. **Unavailable.** The KYT 404 and 503 senders, then the 502 and the timeout address deposit, each until an `unavailable` screening (KYT, resp. AML) is recorded; then the always-429 address, whose exhausted retries (15 + 30 + 60 s of backoff) hold the chain's relayer tick, AML and KYT alike (one queue), for about two minutes on every later tick, which is why the journey runs last and this subject comes last; then two relayer ticks.
4. **Evidence:** per subject `isAllowed`, the profile's `kyt_status` (`NULL` = never screened), the HTTP status of its deposit voucher, its AML `screenings` rows and the KYT rows of its deposits; the `screenings` rows of `31337` counted by check, provider and outcome; and from `logs/fakes.log` the number of Intercepta Screen Transaction calls with `chainId=31337`.

| Check | What it compares |
|-------|------------------|
| `evm.aml.providers` | every AML and every KYT row on `31337` is `Intercepta`, at least one of each; at least one Screen Transaction call reached the stand-in (for the stack's life, so every EVM journey run before counts) |
| `evm.kyt.flagged` | the KYT-flagged sender was allowed before; not allowed, `kyt_status = 2`, no voucher, a `flagged` KYT row |
| `evm.kyt.clear` | the KYT-clear sender: allowed, `kyt_status = 1`, voucher served, a `clear` KYT row and no `flagged` one |
| `evm.kyt.unavailable` | 404, 503: not allowed though AML is clear (the sender's `lp_profiles.kyt_status` is 1; the deposit's own `kyt_status` stays `NULL`), no voucher, at least one KYT row and only `unavailable` ones |
| `evm.aml.flagged` | Lazarus was allowed before; Lazarus and Garantex are not allowed, `kyt_status = 2`, no voucher, a `flagged` row |
| `evm.aml.clear` | ordinary wallet, fresh address, 429-once: allowed, `kyt_status = 1`, voucher served, a `clear` row and no `flagged` one |
| `evm.aml.unavailable` | 502, timeout, always-429: not allowed, `kyt_status` `NULL`, no voucher, at least one row and only `unavailable` ones (repeats of the same class collapse into one row, so the count is not compared) |

**Only chains the vendor covers.** The flagged and clear KYT paths above run on the guide's recorded mainnet transactions. Screening and deposit routing are required on every served chain (#2522), with no exemption, so a deposit on a chain the vendor does not cover can never be screened, routed or vouchered: every screening is expected to come back as an error, i.e. `unavailable` (a 400 for an unknown `chainId` is retried every tick and raises the "KYT provider failing" alert; a 404 `TRANSACTION_NOT_FOUND` parks the deposit in manual review, `kyt_status = 3`, #2404). Not observed against the vendor: the stack has no key and never calls it.

## Risk Council

`scripts/e2e/journeys/stellar-risk.ts` and `evm-risk.ts` (`--journeys risk`; in a full run after the chain's loan journey, which also gives the LP its KYC; the loan journey's steps that reach Performing run again for a second loan, on a scratch record). One generated key holds the role on the local stack (the real 3-of-5 and 2-of-5 Safes and the browser are out of scope).

- **Stack:** Stellar: `up.sh` generates the `risk-council` key and grants it `RISK_COUNCIL` (`set_default`, `write_down`, `close_defaulted`, `set_terms`, …) and `PAUSER`; the `trustee` no longer holds the risk council role, which is what makes the refusal check mean something. EVM: the pinned scripts have no risk council (`setDefault`, `writeDown` and `closeDefaulted` belong to `LoanRegistryManager`; `pause` and `unpause` to the AccessManager admin), so `up.sh` maps those functions, and `pause`/`unpause` of the deposit manager, PLUSD, sPLUSD and the withdrawal queue, to a `RISK_COUNCIL_ROLE` granted to a generated key (`E2E_EVM_RISK_COUNCIL_KEY` in the generated env, 100 ETH; also the trustee app's Risk Council vault); `cast send` from the admin, see the shortcut note in `stack.ts`.
- **Pause:** the LP gets PLUSD (a deposit claim) and an unclaimed withdrawal request; the council pauses the deposit manager, sPLUSD and the withdrawal queue (EVM also PLUSD; the Stellar PLUSD is a classic asset and has no pause: its mint path is the deposit manager). While paused the LP's deposit request, stake, unstake, withdrawal request and withdrawal claim are all rejected; then the same calls succeed after unpause. On Stellar `unpause` is not mapped to `PAUSER` by the pinned `setup-access`, so the deployer (admin) unpauses; on EVM the council does. The API exposes no paused state of these contracts (only the security registry's `paused`), so none is compared.
- **Default:** a second loan is submitted, approved, drawn and disbursed as in the loan journey. The trustee-side key (Stellar `trustee`; EVM: the former `LoanRegistryManager`) and a fresh originator key are refused `set_default` and the loan stays Performing. The council moves it to Default; the loan book, `GET /v1/loan-book/{id}/financials` and `/v1/attention-counts` (`loans.defaulted`) show it; a 15 s wait (on EVM begun once the clock has passed the latest block: anvil runs ahead after a burst of transactions, and the accrued series stops at the server's now) then shows nothing moved in the vault assets, the loan's minted yield, the cumulative yield or the accrued senior interest, and the weighted rate has no active loan. The accrued interest is the last point of `GET /v1/stats/yield` (above zero, or the series does not see the loans); it covers the whole chain's loans, so it is flat only while none of them is active. The council writes the whole outstanding down and `close_defaulted` closes it with reason `Default`; the API shows Closed and the defaulted count drops it. The contract's `accrued_interest` view of a defaulted loan is not compared.

| Check | What it compares |
|-------|------------------|
| `stellar.risk.pause`, `evm.risk.pause` | each contract's `paused()` is true and every LP call is rejected |
| `stellar.risk.unpause`, `evm.risk.unpause` | each `paused()` is false and every LP call succeeds |
| `stellar.risk.default-refused`, `evm.risk.default-refused` | the trustee-side and originator keys are rejected on chain by the AccessManager (EVM `AccessManagedUnauthorized`, Stellar `Error(Contract, #1)`; a call that fails for another reason fails the check) and the loan keeps `Performing`; fails if the role sits on the wrong key (`yarn test:e2e-scripts`) |
| `stellar.risk.default`, `evm.risk.default` | status Default on chain, in the loan book and in the loan detail; the defaulted attention count up by one; `at_risk_wl_and_default_senior` against the outstanding |
| `stellar.risk.no-yield`, `evm.risk.no-yield` | vault assets, minted yield, cumulative yield and the accrued senior interest unchanged after Default; the accrued interest above zero; no active loan in the weighted rate |
| `stellar.risk.close`, `evm.risk.close` | after `write_down` and `close_defaulted`: Closed with reason Default on chain, Closed in the API, the defaulted count back |
| `stellar.risk.written-down-debt`, `evm.risk.written-down-debt` | optional, expected to fail until fixed: after the close the loan's DEBT supply is 0 (`write_down` / `writeDown` does not sync the token) |
| `stellar.risk.stale-record` | a recorded, never submitted trustee transaction raises the pending warning while its sequence number is free, and none once another transaction has used it, through the app's `recordThenSign`; the next transaction goes through (#3041) |
| `stellar.risk.default-repay` | `/v1/loan-book/{id}/waterfall` serves a defaulted loan's `default_max_amount`, split into the outstanding and the accrued interest; 1 USD more is a `400` naming the Default; a `repay` of that split clears the outstanding and `close_defaulted` closes the loan (#3031) |
| `stellar.risk.default-pocket` | through the LP app's contract calls (`contracts/pocket.ts`): pocket balance and claimable are the released amount (the share may round down by one unit); the claim pays the staker, then claimable is 0 and claimed the paid amount; a non-holder has 0 (#1758) |
| `evm.risk.default-repay` | the trustee app's loan page offers **Record repayment**; the amount is editable, prefilled with `default_max_amount`; 1 USD more is refused with the Default message and the button disabled; the Cash reporter records the maximum and `closeDefaulted` closes the loan (#3031) |
| `evm.risk.default-pocket` | the LP app's `/stake` card: Pocket balance and Claimable are the released amount; **Claim** pays the snapshot holder (`Claimed`, PLUSD up), then Claimable is 0 and Claimed the paid amount; the non-holder sees 0 and a disabled button (#1758) |
| `evm.risk.apy-after-loss` | `/v1/stats` serves a negative `apy` and the `/stake` headline shows "—" with the loss tooltip (#3046) |

The EVM recovery runs on its own loan before the refusal and write-down steps (`journeys/evm-default.ts`). The LP app's test wallet holds two keys: the first becomes the only sPLUSD staker at the default (the world LP redeems and stakes again after the snapshot), the second never holds any. `/v1/stats` needs 7 days of share prices, so the journey copies the latest sample 8 days back; the stack's price poller samples every block. The Stellar recovery (`journeys/stellar-default.ts`) also has its own loan before those steps, with the world LP as the only staker; it uses the API and the apps' contract modules without a browser, so the Stellar pages themselves and the APY have no Stellar check.

## Stellar mainnet profile

Intercepta covers Stellar mainnet only (no testnet), so the Stellar AML and KYT path against the real vendor runs on mainnet: the owner deploys the contracts there, and this profile runs the local stack against them (the manual run is #2421). It never deploys, never starts quickstart, and its journey moves only the configured amounts.

```bash
E2E_MAINNET_CONFIRM=yes E2E_MAINNET_ENV_FILE=~/mainnet.env scripts/e2e/up.sh --tag <tag> --chains stellar --network mainnet --dry-run  # readiness only
E2E_MAINNET_CONFIRM=yes E2E_MAINNET_ENV_FILE=~/mainnet.env scripts/e2e/up.sh --tag <tag> --chains stellar --network mainnet
E2E_MAINNET_CONFIRM=yes E2E_MAINNET_ENV_FILE=~/mainnet.env npx tsx scripts/e2e/run.ts --tag <tag> --chains stellar --journeys mainnet
npx tsx scripts/e2e/check.ts --tag <tag>  # the file's secrets are redacted from the api and worker logs by value
scripts/e2e/down.sh --tag <tag>
```

- **Safety.** `up.sh` and the journey refuse to start unless `E2E_MAINNET_CONFIRM=yes` is in the process environment (the env file cannot set it). `--network mainnet` takes `--chains stellar` only; `--dry-run` belongs to it. The withdrawal may not exceed the deposit. `run.ts` plays only `network: "mainnet"` journeys on a stack whose `state.json` says `"network": "mainnet"`, and never them on a local stack (no `network`), so the local journeys (friendbot, mock issuer) cannot touch mainnet and the mainnet journey cannot run locally. Contract calls are not retried: a transaction that does not settle fails the step with its hash.
- **Secrets.** Every value comes from the process environment, else from the dotenv file `E2E_MAINNET_ENV_FILE` (keep the file outside the repository, mode `600`; the guard hook refuses mainnet URLs inline on a command line, so put them in the file). A missing or malformed variable fails at once, every one named, no value echoed. The signer seeds and `INTERCEPTA_API_KEY` reach `api` and `worker` by their environment only: `env.json` leaves them out, and the apps get no test-wallet secret (the e2e wallet runs on the standalone network only; in the browser use a real wallet). `run.json` and the checks record only the LP's public key and amounts.
- **What runs.** Postgres and MinIO in compose, the fakes (Sumsub, MetalpriceAPI, IPFS; not Intercepta), `api`, `worker` and both apps on the usual ports, all pointed at chain `99000002` with the passphrase `Public Global Stellar Network ; September 2015`, the given RPC and Horizon, the given contract ids, `CHAIN_99000002_AML_PROVIDER=intercepta`, `CHAIN_99000002_KYT_PROVIDER=intercepta` and the real Intercepta (AML on `stellar/account/{address}/deep-scan`, KYT `chainId=stellar` with `mode: "deep"`). The indexer starts at the latest mainnet ledger when the stack comes up, so the API knows only what happens from then on. Since #2522 deposit routing is required and the local Fordefi stand-in cannot move mainnet USDC, so the profile takes the real Fordefi and routing settings from the owner's env (table below; no stand-in, no `FORDEFI_BASE_URL`); without them the config check fails, every variable named.
- **Readiness** (every `up.sh --network mainnet`, alone with `--dry-run`), no transaction: the config; Soroban RPC `getHealth` and `getNetwork` on the mainnet passphrase; Horizon's root on the same passphrase; every contract id's instance on the network (`getLedgerEntries`); the LP account holds at least the deposit in the configured USDC, has a PLUSD trustline of `E2E_MAINNET_PLUSD_ISSUER` and 1 XLM above its reserve for fees; one Intercepta Quick Scan of the LP answers `200` (a cheap connectivity and key check, not screening: no verdict is stored or used; screening is Deep Scan only for AML since #2454 and deep mode only for KYT since #2456). Each probe prints ✅ or ❌; any ❌ exits `2`.
- **Costs.** Each readiness (so each `up.sh`) makes one billed Intercepta Quick Scan; the journey's screening adds the relayer's Deep Scan of the LP and one deep-mode Screen Transaction per deposit, more when the vendor has not indexed the transaction yet (`409`, retried on later ticks). On chain: the deposit and withdrawal amounts (USDC out, USDC back at the queue rate) and the fees of four Soroban transactions from the LP; the relayer's `set_authorized` is paid by the relayer key.

| Variable | What |
|----------|------|
| `E2E_MAINNET_CONFIRM` | `yes`, in the process environment only |
| `E2E_MAINNET_ENV_FILE` | optional dotenv file with the variables below |
| `E2E_MAINNET_RPC_URL`, `E2E_MAINNET_HORIZON_URL` | https Soroban RPC and Horizon of mainnet |
| `E2E_MAINNET_USDC_ID`, `E2E_MAINNET_PLUSD_ID` | the USDC and PLUSD SACs (`C…`) |
| `E2E_MAINNET_ACCESS_MANAGER_ID`, `E2E_MAINNET_DEPOSIT_MANAGER_ID`, `E2E_MAINNET_WITHDRAWAL_QUEUE_ID`, `E2E_MAINNET_STAKED_PLUSD_ID`, `E2E_MAINNET_POCKET_ID`, `E2E_MAINNET_LOAN_REGISTRY_ID`, `E2E_MAINNET_SECURITY_REGISTRY_ID`, `E2E_MAINNET_DEAL_TOKEN_FACTORY_ID`, `E2E_MAINNET_MINTER_ID` | the deployed contracts (`C…`) |
| `E2E_MAINNET_PLUSD_ISSUER`, `E2E_MAINNET_DEPOSIT_CUSTODIAN`, `E2E_MAINNET_WITHDRAWAL_CUSTODIAN`, `E2E_MAINNET_CAPITAL_WALLET` | accounts (`G…`): the PLUSD issuer, the custodians and the capital wallet |
| `E2E_MAINNET_VERIFIER_SECRET` | the voucher signer (`S…`): its `G…` must be the deposit manager's and queue's `verifier` |
| `E2E_MAINNET_RELAYER_SECRET` | the relayer's signer (`S…`), holding the whitelist admin role on the access manager |
| `E2E_MAINNET_LP_SECRET` | the funded LP's key (`S…`); its address is derived |
| `INTERCEPTA_API_KEY` | the vendor key; `INTERCEPTA_BASE_URL` optional (default `https://api.web3antivirus.io/api/public`) |
| `FORDEFI_API_USER_TOKEN`, `FORDEFI_API_SIGNING_KEY` | the real Fordefi API user token and PEM signing key (secrets: in no `env.json`; in a dotenv file the PEM in double quotes, multi-line or with `\n` escapes). This row and the next two reach the `worker` only, not `api` |
| `E2E_MAINNET_FORDEFI_VAULT_ID`, `E2E_MAINNET_FORDEFI_VAULT_ADDRESS`, `E2E_MAINNET_FORDEFI_CHAIN` | the Fordefi vault (UUID, its `G…` address, Fordefi chain starting with `stellar_`) that moves the deposits; the deposits land on it, so it is the deposit manager's custodian (`E2E_MAINNET_DEPOSIT_CUSTODIAN`) |
| `E2E_MAINNET_ROUTING_ASSET`, `E2E_MAINNET_ROUTING_CLEAN_WALLET`, `E2E_MAINNET_ROUTING_FLAGGED_WALLET` | deposit routing: the asset (`USDC:<issuer>`) and the clean and flagged destination wallets (`G…`, different); the clean one is also the api's custody address (ignored: the profile has no ramp list) and the apps' `VITE_STELLAR_CLEAN_WALLET_ID` |
| `E2E_MAINNET_DEPOSIT_USDC`, `E2E_MAINNET_WITHDRAWAL_PLUSD` | amounts in whole units, up to 7 decimals; default `1` each; the deposit at least the deposit manager's `min_deposit`, the withdrawal at most the deposit |

### Stellar mainnet journey

`scripts/e2e/journeys/stellar-mainnet.ts` (`--journeys mainnet`): the LP calls `request_deposit` of `E2E_MAINNET_DEPOSIT_USDC`; Sumsub through the stub (`GREEN`); the relayer screens the LP on Intercepta (AML, by address) and the deposit (KYT, by transaction hash) and authorizes the LP on PLUSD (`set_authorized(true)`); the journey waits up to 15 minutes for that and for the voucher (the vendor may need a while to index a fresh transaction, and the voucher comes only after the relayer's Fordefi transfer of the deposit from the vault to the clean wallet completes), claims the deposit, records the screening evidence, then `request_withdrawal` of `E2E_MAINNET_WITHDRAWAL_PLUSD`, its voucher and the claim. The withdrawal claim needs the queue funded by the withdrawal custodian (USDC and its allowance to the queue); otherwise it fails with `TooEarly` and the run stops there (the screening evidence is already recorded). An LP authorized by an earlier run stays authorized (`authorizedBefore` is recorded): use a fresh LP to see the `set_authorized(true)` transition.

| Check | What it compares |
|-------|------------------|
| `stellar.mainnet.screenings` | the LP's AML rows and its deposit's KYT rows on `99000002`: at least one each, every one `Intercepta`, a `clear` one with the raw vendor body kept (`raw_response`), no `flagged`; profile and deposit `kyt_status = 1` |
| `stellar.mainnet.clean-deposit` | USDC moved by the deposit amount, the LP authorized on PLUSD, the voucher's amount and user, PLUSD minted equals the deposit, the request claimed on chain |
| `stellar.mainnet.withdrawal` | PLUSD burned by the withdrawal amount, USDC paid at the queue rate, the request claimed on chain |

Unit tests (`yarn test:e2e-scripts`, `scripts/e2e/mainnet.test.ts`) cover the profile without mainnet: the confirm, the config listing, the mainnet guard, `env.json` without secrets, readiness against a local fake RPC, Horizon and Intercepta, and the network-matched journey selection.

## Result contract

`check.ts --json` (and `result.json`):

```json
{
  "schemaVersion": 1,
  "tag": "2026-11-17-a",
  "commit": "<pipeline sha>",
  "contracts": { "stellar": "4738187", "evm": "3b74e98" },
  "startedAt": "…", "finishedAt": "…",
  "durations": { "up": 0, "run": 0, "check": 0 },
  "ok": true,
  "checks": [
    { "id": "stellar.lp.deposit-claim", "ok": true, "optional": false, "title": "LP deposit → voucher → claim mints PLUSD" },
    { "id": "evm.loan-book.ltv-range", "ok": false, "optional": true, "title": "Loan Book LTV within 0–200%", "details": "LTV 194411%", "issue": 765 }
  ],
  "canBeRequired": ["stellar.loan-book.ltv-range"],
  "artifacts": ["logs/api.log", "logs/worker.log"]
}
```

- `schemaVersion` starts at `1` and changes only on an incompatible change; external callers (including an external LLM service) read this result.
- `commit` is the pipeline commit `run.ts` ran from. `contracts` and `durations.up` come from `state.json`; any value that is missing is `null`, never invented. `startedAt` is the start of `run.ts`, `finishedAt` the end of `check.ts`. Durations are in seconds.
- Check ids are stable across runs: `<chain>.<area>.<name>` (lowercase, `-` inside a part).
- A check carries `details` when it has something to say (a failure always should), `issue` when `checks.json` lists it, and `finding` for a `"pending"` entry.
- `error` is present only when the run itself failed (no `run.json`, a step threw, no check ran); `ok` is then `false`. `run.ts` rejects a selection that matches no journey (exit `2`).
- When `check.ts` itself fails (a bad argument, an unknown check id, a malformed `checks.json`) it exits `2` and replaces `result.json` with only `schemaVersion`, `tag`, `ok: false` and `error`, printed with `--json`. Without a valid `--tag` or an existing stack directory it writes nothing.
- `canBeRequired` lists the optional checks that passed.
- `artifacts` are paths relative to the stack directory.
- No private key, seed or email passcode appears in any field. Log artifacts are redacted in place: Stellar secret seeds, values of `seed`, `mnemonic`, `password`, `passcode`, `otp` and `verification code is …`, values of any name ending in private key, secret key, secret or token (`deployerPrivateKey=`, `"adminSecretKey":`, `private key:`, `accessToken=`, `JWT_SECRET =`), and values of secret-named variables of `check.ts`'s environment, of the stack's `env.json` and, when set, of the `E2E_MAINNET_ENV_FILE` dotenv file become `***`. The mainnet vendor key and signer seeds are in neither `env.json` nor, unless exported, `check.ts`'s environment, so `up.sh --network mainnet` records the absolute path of `E2E_MAINNET_ENV_FILE` (never its values) as `mainnetEnvFile` in `state.json`, and `run.ts` and `check.ts` read that file when the variable is not set. On a mainnet stack they exit `2`, leaving the logs unredacted, when that file cannot be read, or when any of the secret variables of the [profile](#stellar-mainnet-profile) is neither in it nor exported. A secret exported for `up.sh` over a different value in the file cannot be detected: export it for `run.ts` and `check.ts` too. A failed `up.sh` writes no `state.json`, so for its logs set the variable.

## `checks.json`

`scripts/e2e/checks.json` lists the optional checks; it is changed by hand in a commit. Every other registered check is required.

```json
{
  "evm.loan-book.ltv-range": { "issue": 765 },
  "stellar.lp.claim-voucher": { "issue": "pending", "finding": "Claimed voucher stays pending in the API" }
}
```

- An entry carries `issue`: an issue number, or `"pending"` with a one-line `finding` when the defect has no issue yet. A malformed entry fails the check run (exit `2`).
- `--optional <id>` / `--require <id>` override the file for one run; an id that no journey registers fails the run (exit `2`).
- Optional checks run and are reported; they never affect `ok` or the exit code.
- A new finding becomes an optional `"pending"` check; the reviewer files the issue and the number replaces `pending`. When the bug is fixed, the entry is removed and the check is required.

## Exit codes

| Code | Meaning |
|------|---------|
| `0` | every required check passed |
| `1` | a required check failed |
| `2` | the run itself failed: stack, scenario, script error or bad arguments |
