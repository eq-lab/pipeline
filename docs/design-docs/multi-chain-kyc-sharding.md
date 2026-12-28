# Multi-Chain KYC Sharding: `lp_profiles` and `kyc_outbox`

## Context

Pipeline is expanding from a single-EVM-chain deployment to a multi-chain model (Issue #439). KYC/whitelist state was previously stored in globally-keyed tables (`wallet_address` as the primary key). With multiple chains, a single wallet address can exist independently on each chain, and regulators may require chain-scoped enforcement.

## Decision

Shard `lp_profiles` and `kyc_outbox` by chain. Add `chain_id BIGINT NOT NULL` to both tables and change the primary key of `lp_profiles` to `(chain_id, wallet_address)`. See migration `20260606000001_lp_profiles_kyc_outbox_chain_id.sql`.

## Rationale

1. **Defense-in-depth per chain.** A regulator can order the operator to block a wallet on chain A without affecting that wallet's KYC status on chain B.
2. **Per-chain audit isolation.** Compliance reports can be produced per chain without joining across chains.
3. **Future-proof for Stellar.** Stellar and EVM address formats differ. Two chains may independently authenticate different physical persons who happen to share an address string representation — sharding avoids false matches.
4. **Blast-radius containment.** A KYC database compromise or regulatory action on one chain does not cascade to all chains.

## Consequences

### Code changes (Issue #439)

- `kyc_repo::get_lp_profile(chain_id, wallet)` — primary lookup now scoped.
- `kyc_repo::is_on_chain_allowed(chain_id, wallet)` — Q4=A: strict per-chain. A missing `(chain_id, wallet)` row returns `false`.
- `kyc_repo::populate_profiles_from_deposits(chain_id)` — takes a chain filter and upserts the `(chain_id, wallet)` pairs that appear in `contract_logs.DepositRequested` for that chain. The per-chain relayer task calls this with its own `chain_id` every cycle.
- `kyc_repo::insert_outbox(chain_id, wallet, ...)` — outbox rows are chain-scoped.
- All `lp_profiles` and `kyc_outbox` writes/reads in the relayer are chain-scoped (passed down from `RelayerJobSettings.chain_id`).
- KYC API routes (`/v1/kyc/*`) require a `chain_id` query param validated against `CHAINS` (#1609); there is no `DEFAULT_CHAIN_ID` fallback and no all-chains mode, since the profile is per `(chain, wallet)`.

### Sumsub webhook handling

Sumsub webhooks carry only `external_user_id` (wallet address), not a chain identifier. The webhook handler updates lp_profiles rows for **all chains** that have a profile for that wallet. This means a single Sumsub review propagates KYC status across all chains (wallet identity is Sumsub-scoped). The per-chain `on_chain_allowed` flag is set separately by the relayer per chain.

### Operational consequences

- Existing single-chain installs: migration **derives** the backfill `chain_id` from `contract_logs` (uses the single distinct chain ID present there, falling back to `1` only if `contract_logs` is empty). If `contract_logs` already contains more than one distinct `chain_id`, the migration **aborts** with an explicit error — backfill would be ambiguous and a manual shard is required. No data loss.

### Known limitation: second-chain KYC propagation

Sumsub identity is wallet-scoped, but webhook firings are status-change-driven. This creates a gap when a wallet that's already KYC'd on chain A makes its first deposit on chain B:

1. The chain B relayer's `populate_profiles_from_deposits(B)` creates an `(B, wallet)` row with `sumsub_kyc_status = NULL`.
2. `fetch_profiles_to_allow(B, ...)` filters on `sumsub_kyc_status = Green` — the new row is **not** selected, so the relayer does not whitelist the wallet on chain B.
3. The Sumsub webhook would update the chain B row (the atomic `UPDATE ... WHERE wallet_address = $1` touches every chain's row in one statement), but **Sumsub does not re-fire** for an unchanged identity, so the chain B row stays `NULL` indefinitely.

In effect, a wallet is auto-onboarded for whitelisting only on chains that exist at the moment a Sumsub status change fires. Wallets that touch a new chain *after* their last status change are stuck.

**Workarounds today:** (a) the operator manually re-submits the applicant in Sumsub to trigger a webhook; (b) the cross-chain admin-promote path below (deferred).

### Deferred

- **Cross-chain admin promote path** (Q4 option C): allowing an operator to copy `on_chain_allowed = true` (or, more usefully, the Sumsub status fields) from chain A to chain B for a wallet. This is the proper fix for the "second-chain KYC propagation" gap above. File as a separate Issue **before** the second chain is launched in production — without it, new-chain users will need operator intervention.
- **UX migration**: explaining per-chain KYC to users when a second chain is enabled. Out of scope for Issue #439; file separately before second chain is launched.

## Stellar `chain_id` convention

Stellar chains use sentinel values outside the EIP-155 ID space:

| Sentinel | Network |
|---|---|
| `99000001` | Stellar testnet |
| `99000002` | Stellar mainnet (reserved, not yet deployed) |

The `99_000_000+` range was chosen because it is:
1. Well outside the realistic EVM EIP-155 range (which currently extends to ~9-digit integers but is globally unique across all EVM chains).
2. Obvious on sight — any engineer querying `contract_logs WHERE chain_id > 90000000` will immediately recognise these as non-EVM rows.
3. Does **not** collide with BIP-44 coin type 148 (Stellar's registered coin type), which would place the number in the low-hundreds and risk silent collision with future Coinbase-derivative EVM chains.

The `BIGINT` column in `contract_logs` / `log_collector_state` / `lp_profiles` / `kyc_outbox` accommodates these values without DDL changes. `contract_address` on Stellar rows stores the Strkey C… format as-is (uppercase, CRC-16 checksum intact); EVM rows continue to use EIP-55 checksum encoding.

## Stellar Voucher Signing (Issue #555)

The voucher endpoints (`GET /v1/deposits/{id}/voucher`, `GET /v1/withdrawals/{id}/voucher`) dispatch on chain kind. For Stellar chains they produce a Soroban-compatible ed25519 signature instead of an EVM EIP-712 secp256k1 signature.

### On-chain digest scheme

The `request-queue` Soroban contract (`pipeline-stellar-contracts/contracts/request-queue/src/crypto.rs`) computes:

```
domain_separator = sha256( XDR(Domain { contract_separator: <dm_or_wq_address>, network_id: sha256(passphrase) }) )
voucher_hash     = sha256( XDR(Voucher { request_id: u128, sender: Address, amount: i128, deadline: u64 }) )
digest           = sha256( domain_separator || voucher_hash )
```

`deadline` is part of the signed digest AND is passed to `claim_request` at claim time (sourced from the voucher API's `deadline` field) — see #800.

The XDR encoding mirrors `soroban-sdk`'s `#[contracttype]` `to_xdr(e)` output: a `ScVal::Map` of alphabetically-sorted `(ScSymbol, ScVal)` entries (see `packages/shared/src/stellar_voucher.rs`).

### XDR parity

The `stellar-xdr` crate (v25) is used to reproduce the `to_xdr` output without pulling `soroban-sdk` into the API server (which targets `x86_64-unknown-linux-gnu`, not `wasm32-unknown-unknown`). The parity is validated by determinism and collision-resistance unit tests. The golden-fixture test (`golden_digest_fixture`) is enabled and asserts the on-chain 4-arg `digest` value against the LIVE DepositManager `CBN4P3NYJQKMRQ5EKMYLY26TBOJRT2CRW4SUTHZFQ2HAK3KXHDIZTLCX` byte-for-byte (see `stellar_voucher::tests` in `packages/shared/src/stellar_voucher.rs`).

### Wallet normalisation

EVM wallets are lowercased (existing behaviour). Stellar Strkey `G…` addresses are passed verbatim — the CRC-16 checksum embedded in the Strkey makes the address case-sensitive and the indexer stores them uppercase. The `kyc_repo` lookup uses case-sensitive SQL (`params->>'user' = $3`) for Stellar chains via `get_deposit_request_case_sensitive` / `get_withdrawal_request_case_sensitive`.

### KYT for Stellar

When the chain's `CHAIN_<id>_AML_PROVIDER` / `CHAIN_<id>_KYT_PROVIDER` turn screening on, a Stellar chain runs AML and KYT on Intercepta, `CHAIN_<id>_AML_PROVIDER=intercepta` (#2366) and `CHAIN_<id>_KYT_PROVIDER=intercepta` (#2375) (default off, [provider registry](../superpowers/specs/2026-12-02-aml-kyt-providers-design.md#provider-registry)).

### `/v1/requests` status per chain kind

The feed gates each row on its own chain kind, matching the voucher endpoints: EVM rows are always gated (EVM screening is always on, #2322), Stellar rows follow their chain's screening config (`ScreeningConfig::gate`). Rows from a `chain_id` absent from `CHAINS` are treated as EVM (the `parse_chain_type` default). Mapping for unclaimed Deposit/Withdraw rows (claimed and Stake/Unstake rows are always `Completed`):

| Gate for the row's kind | `kyt_status` | `on_chain_allowed` | Status |
|---|---|---|---|
| off | any | true | `PendingClaim` |
| off | any | false | `PendingVerification` |
| on | `None` | any | `PendingVerification` |
| on | `Some(1)` | true | `PendingClaim` |
| on | `Some(1)` | false | `PendingVerification` |
| on | `Some(other)` | any | `VerificationFailed` |

`PendingClaim` therefore holds exactly when the voucher endpoint would issue. Implemented by `kyc_repo::feed_status` and `kyt_gate_for_kind`.

### `is_on_chain_allowed` for Stellar

The same SQL runs for Stellar as for EVM — no short-circuit. Stellar voucher requests return HTTP 425 (`reason: not_allowed_on_chain`) until an `lp_profiles` row exists for the wallet on the Stellar chain. Populating those rows is handled by the Stellar relayer (see "Stellar Relayer Whitelist" below).

## Stellar Relayer Whitelist (Issue #562)

The relayer's Phase 0 and 0b (profile population) and Phase 3 (whitelist sync) run for Stellar chains in parallel to the EVM path. `RelayerSettings::all_from_env` dispatches on `CHAIN_<id>_TYPE`; Stellar chains run `run_stellar_relayer_job` instead of `run_relayer_job`. Phases 1 (Sumsub) and 4 (yield-mint) are skipped.

### On-chain mechanism

Where EVM calls `WhitelistRegistry.allow(address)`, Stellar invokes `access_manager.execute(target = PLUSD_SAC, function = "set_authorized", args = [Address(user), Bool(true)], caller = relayer G…)`, four positional arguments (`worker/src/relayer/stellar/whitelist.rs`). The caller (the relayer's `G…` account, which doubles as the tx source) must hold `WHITELIST_ADMIN` with execution delay 0, granted by the contracts' `setup-access` or `just grant-role WHITELIST_ADMIN <G-address>` in `pipeline-stellar-contracts/deployments`.

There is no operation struct or salt: an immediate caller executes directly. See [backend.md](../references/backend.md#stellar-contract-ids-and-signer-roles) for the signer-role check.

### Linked settlement addresses (Issue #1889)

Since #3084 EVM chains have the same linked branch over `lps.evm_address` / `evm_address_linked_at`: the EVM relayer seeds the profile (`populate_profiles_from_linked_settlement_addresses_evm`), and `allow_candidates_sql(ChainKind::Evm, …)` admits a KYT-clear linked wallet of a KYB `Passed` LP without wallet Sumsub. `disallow_candidates_sql` calls `disallow` when an allowed wallet that was once linked is no longer the linked address of a `Passed` LP and the deposit branch does not admit it. Unlike Stellar, which matches history rows of the profile's own chain, EVM matches `evm` history of any chain, because one link admits the wallet on every EVM chain. The rest of this section describes Stellar.

A wire-only lender never emits `DepositRequested`, so Phase 0 alone never creates its `lp_profiles` row and the address is never PLUSD-authorised; `record_wire_in` then traps. Phase 0b (`populate_profiles_from_linked_settlement_addresses_stellar`) seeds an `lp_profiles` row, on every Stellar relayer chain, for the `lps.stellar_address` of every LP with `kyb_status = 'Passed'` whose `address_linked_at` is non-null, the same "linked" condition under which the Trustee mints to the address (legacy addresses with `stellar_signer_address IS NULL` included). The chain's AML address screen (Intercepta since #2366) then screens the row like any other.

The candidate rule (`allow_candidates_sql`) admits a profile through either branch:

- **Deposit branch (unchanged).** The wallet has an indexed `DepositRequested` and the three Sumsub statuses at 2 (always required since #2322); with Stellar screening on the deposit log needs `kyt_status = 1`.
- **Linked branch.** The wallet is the `stellar_address` of a KYB `Passed` LP with `address_linked_at` non-null (the Stellar link timestamp; the EVM link has its own `evm_address_linked_at`). KYB `Passed` replaces the wallet Sumsub checks (product decision 2026-11-12), so Sumsub does not apply to this branch.

Because the API's Stellar voucher gate reads only `lp_profiles.on_chain_allowed`, a linked address authorised through this branch also passes the deposit and withdrawal voucher check without wallet Sumsub; see [lp-onboarding.md](../product-specs/lp-onboarding.md) and open decision [#1890](https://github.com/eq-lab/pipeline/issues/1890).

When Stellar screening is on, `p.kyt_status = 1` applies to both branches. The whitelister accepts `G…` accounts and `C…` contracts as holders (`holder_scval`); the SAC creates the balance entry for a `C…` on `set_authorized`. Intercepta, the Stellar AML provider, answers a `C…` contract as `Unavailable` with no call made (#2366), so such a profile never reaches `kyt_status = 1` and is never authorised while screening is on (fails closed).

### Idempotency

Phase 3 calls the SAC's `authorized(holder) -> bool` view via `simulateTransaction` (no signing or submit) before each `set_authorized` call and classifies the result (`classify_authorized_simulate`):

- `true` (`Authorized`): skip the submit and flip `lp_profiles.on_chain_allowed` to keep the DB in sync.
- `false` (`NotAuthorized`): submit.
- `Error(Contract, #13)` (`NoTrustline`): a `G…` with no PLUSD trustline. Only the holder can create one (`changeTrust`), and `set_authorized` would trap the same way, so the candidate is skipped at `debug` level without submitting and does not count against `batch_size`.
- Any other error, or a missing or non-bool result (`Unknown`): fall through to submit. `set_authorized(addr, true)` is idempotent on the SAC, so a duplicate submit is just a wasted fee, not a correctness bug.

`batch_size` counts successful submissions, not candidates or failed submits (#2297), so trustline-less linked addresses and repeatedly failing submits cannot starve deposit-path candidates. A tick also stops after `batch_size` failed submits (#2306), so a run of slow failures cannot stretch it to one confirm timeout per candidate.

### Case sensitivity

`KycRepo::populate_profiles_from_deposits_stellar` and `fetch_profiles_to_allow_stellar` preserve the Strkey `G…` case (no `LOWER(...)` wrap). Lowercasing would corrupt the Strkey CRC-16 checksum and break `stellar_strkey::ed25519::PublicKey::from_string`. Mirrors the `get_deposit_request_case_sensitive` pattern from #555.

### KYC and KYT switches

KYC (Sumsub) and EVM screening (Intercepta) are always on (#2322): there is no `JOB_RELAYER_SUMSUB_ENABLED`, and tests and dev use stubs instead of switching the checks off. Sumsub identity is wallet-scoped, so EVM-side reviews propagate to Stellar `lp_profiles` rows via the existing webhook handler. EVM screening cannot be set `off`. Stellar AML and KYT stay switchable per chain through `CHAIN_<id>_AML_PROVIDER` / `CHAIN_<id>_KYT_PROVIDER` (default `off`, #2363) until #2261 is fixed, because switching it on starts on-chain revocations of KYT-failed Stellar profiles. A chain that switches it on uses Intercepta for both (#2366, #2375); Stellar KYT always asks Intercepta for `chainId=stellar` (mainnet), so a testnet chain is not switched until the vendor confirms testnet support (TD-204, #2421).

## KYT no-downgrade rule

`lp_profiles.kyt_status = 2` (failed) is sticky. The address screen (`set_kyt_address_screening`) writes risk, signals, `kyt_screened_at` and `kyt_status` in one `UPDATE` (`kyt_status = CASE WHEN risky OR kyt_status = 2 THEN 2 ELSE 1 END`), so a clean address verdict never overwrites a failure recorded by event screening and a profile is never left screened without a status. Only the failed-setting path (`set_profile_kyt_failed`) and a manual DB reset can change a failed profile. No automated or API reset path exists. The pure rule is `shared::kyc_repo::next_kyt_status`. Per-request `contract_logs.kyt_status` is written once, only for rows where it is NULL (`fetch_unverified_transfers_for_chain`), so a re-screen cannot overwrite it.
