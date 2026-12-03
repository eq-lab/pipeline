# AML and KYT providers — Design

**Date:** 2026-12-02
**Status:** draft
**Related:** epic #2361, #2362, #2363, #2364; [`2026-07-06-elliptic-stellar-kyt-design.md`](./2026-07-06-elliptic-stellar-kyt-design.md), [`../../design-docs/kyt-verdict-defaults.md`](../../design-docs/kyt-verdict-defaults.md)

## Problem

Until #2362 one `KytProvider` trait (#2259) answered both questions: "is this address risky" and "is this deposit's source of funds risky". The epic moves address screening (AML) to Intercepta while transaction screening (KYT) stayed on Crystal (EVM, removed in #2376) and Elliptic (Stellar, removed in #2377). Intercepta screened addresses only at the time (its transaction endpoint followed, #2373), so the two checks must be separable before any provider changes.

## The split

| Check | Trait | Input | Screens |
|-------|-------|-------|---------|
| AML | `shared::kyt::AmlProvider::address_verdict(address)` | an address | LP profiles (including linked Stellar settlement addresses, which are `lp_profiles` rows), the sender of a `WithdrawalRequested` |
| KYT | `shared::kyt::KytProvider::deposit_verdict(tx_hash, sender)` | a transaction | `DepositRequested` source of funds |

Both extend `ScreeningProvider` (`name()`, `profile_address(sender)`): the relayer needs the provider name for logs and the `lp_profiles` key of a sender to mark its profile after a failed transfer. A common supertrait keeps both available when one client implements both traits, without ambiguous calls.

## Verdict

`shared::kyt::Verdict` is the common result of both checks:

- `Clear(Screening)` / `Flagged(Screening)`, where `Screening` holds the score and the signals JSON stored today;
- `Unavailable(error)`: the provider could not answer (HTTP error, provider error code, unparseable response). The adapter maps every error it returned before #2362 to `Unavailable` with the original error untouched, so the relayer's `error_class` log field is unchanged. `Unavailable` is never clean: nothing is written and the row is retried next tick, as before.

`Screening.raw` holds the provider's response body exactly as received (#2363, #2370). The adapters read the body as text and parse it with `serde_json`; the relayer's `error_class` maps a `serde_json` error to `decode`, so a non-JSON body is still classified `decode`. `Verdict::new` leaves `raw` empty (test fakes); adapters attach it with `with_raw`. `Unavailable` carries no body.

## Adapters

Provider-specific rules stay inside each adapter: `InterceptaClient` implements `AmlProvider` and `InterceptaKyt` implements `KytProvider` (see the Intercepta sections below). Crystal was removed in #2376 and Elliptic in #2377.

## Relayer

`packages/worker/src/relayer/kyt_check.rs::phase_check_kyt(aml, kyt, …)` runs per chain tick:

1. **AML, profiles:** unscreened `lp_profiles` of the chain → `profile_verdict` (#2364; `address_verdict` unless the adapter overrides it) → `set_kyt_address_screening`.
2. The chain's unverified transfer batch is fetched once (same query and limit as before) and split by event.
3. **AML, withdrawals:** `WithdrawalRequested` sender → `address_verdict` → sender fields of the log row.
4. **KYT, deposits:** `DepositRequested` → `deposit_verdict` → tx fields of the log row.
5. Backlog report.

A flagged transfer marks the sender's profile (`set_profile_kyt_failed`, keyed by `profile_address`) in either step; the no-downgrade rule, whitelist gates and on-chain revocation read the same columns as before. A transfer without a sender errors before any provider call. `phase_check_kyt` takes the adapters as trait objects from the registry.
## Provider registry

`shared::screening` (#2363) picks each chain's adapters from config the worker and the API both read:

| Key | Values | Default |
|-----|--------|---------|
| `CHAIN_<id>_AML_PROVIDER` | `intercepta` · `off` | EVM `intercepta`, Stellar `off` |
| `CHAIN_<id>_KYT_PROVIDER` | `intercepta` · `off` | EVM `intercepta`, Stellar `off` |

Values are trimmed and lowercased; blank is unset.

- **Defaults.** EVM screens AML and KYT with Intercepta (#2367, #2376); Stellar off, because `ELLIPTIC_ENABLED` defaulted to `false` and Stellar screening stays switchable until #2261: an `intercepta` default would start Stellar revocations in every environment that never switched it on.
- **Removed flags.** `ELLIPTIC_ENABLED` no longer maps to anything since #2368, and Elliptic itself is gone since #2377. A truthy value (`1`/`true`/`yes`) on a Stellar chain that sets neither key still fails startup, because ignoring it would silently turn that chain's screening off; with an explicit key, or falsy, it is ignored.
- **Fail closed at startup** (#2323), in both the worker and the API:
  - an unknown name (`elliptic` included, since #2377);
  - one check `off` and the other on: the whitelist, voucher and feed gates are per chain, not per check, so a chain with one check off would block its LPs for good;
  - `off` on an EVM chain: the EVM allow query, voucher gate and feed gate have no off variant (#2332).
- **One place names vendors.** `Provider::aml`/`Provider::kyt` build the adapter with its settings (`InterceptaSettings::from_env`); the relayer jobs call `ChainScreening::providers(chain_id, kind)` and never name a vendor. A new vendor is an adapter plus one `Provider` variant.
- **Gates.** `ChainScreening::is_on` is the chain's KYT gate. The worker passes it to the Stellar whitelist SQL; the API keeps a `ScreeningConfig` (one entry per configured chain) and asks `gate(chain_id, kind)` for the Stellar voucher gate and the `/v1/requests` feed status. A chain missing from the map falls back to its kind's default (EVM on, Stellar off). EVM vouchers still pass `true` (#2332).

## Intercepta AML adapter

`shared::intercepta::InterceptaClient` (#2364) implements `AmlProvider` for EVM addresses (#2364) and Stellar accounts (#2366) with the Intercepta (Web3 Antivirus) API: base `INTERCEPTA_BASE_URL`, header `X-API-KEY` from `INTERCEPTA_API_KEY` (never logged; error texts carry the status and body only). EVM needs no network parameter and sends none: one call covers Ethereum, Base, Blast, Unichain and Sonic. Ethereum Hoodi is not covered, so test-network addresses score 0. Settings and defaults: [backend reference](../../references/backend.md#amlkyt-provider-config). EVM chains switch to it by config, `CHAIN_<id>_AML_PROVIDER=intercepta` (#2365; the code default since #2367); the e2e stack runs it against a local stand-in ([e2e harness](../../e2e.md#evm-aml-journey)).

**Stellar** (#2366). A Stellar chain switches its AML to it with `CHAIN_<id>_AML_PROVIDER=intercepta` and, since #2375, its KYT with `CHAIN_<id>_KYT_PROVIDER=intercepta` (see [Intercepta KYT adapter](#intercepta-kyt-adapter); AML and KYT are on or off together). Since #2427 it follows the vendor's Stellar guide (Intercepta_Stellar_Scan_Address_Guide_RU, 2026-12-02; verified with the trial key 2026-12-03): Quick `GET /v2/extension/stellar/account/{address}/quick-scan` and Deep `GET /v2/extension/stellar/account/{address}/deep-scan`, header `X-API-KEY`, no body and no network parameter. The #2366 guess (the EVM path with `INTERCEPTA_STELLAR_QUERY`, default `chainId=stellar`) answered 400 "The provided address/ENS is incorrect"; that setting is gone and a non-blank value fails startup. Addresses are case-sensitive Strkeys: a `G…` account and a `C…` contract are sent as is, a muxed `M…` account as its `G…` account (also the profile a failed `M…` withdrawal sender marks, and the cache key); a lowercased Strkey, a liquidity-pool or claimable-balance id, a federated `name*domain` or anything else is `Unavailable` with no call made (the vendor answers them 400). A clear `C…` settlement address is authorized like a `G…` one. Linked Stellar settlement addresses are `lp_profiles` rows and get Deep Scan like any profile. The response is the EVM `toxicScore` + `traits` plus `details` (`address`, `muxedId?`, `type` `account`|`contract`, `exists`, `balances[]`, `lastActivity`, `asset?`), which goes into `signals.details` as received; `exists: false` does not change the verdict (the vendor still checks traits). The Stellar traits `known_scammer` and `blacklist` (the USDC/EURC issuer froze the account) are in the default hard-fail list. 400, 403, 429 and 503 `ADDRESS_LOOKUP_FAILED` / `ADDRESS_SCREENING_FAILED` (`statusCode`, `message`, `code` at the top level) are `Unavailable`, never clear. One client serves both kinds: the registry hands each chain job a clone for its kind, over the same queue and cache.

**Scans.** `AmlProvider::profile_verdict` (default: `address_verdict`) is what the relayer calls for `lp_profiles`; Intercepta answers it with Deep Scan `GET /v2/extension/account/{address}/toxic-score` (Stellar: `…/stellar/account/{address}/deep-scan`). Withdrawal senders get `address_verdict`: Quick Scan `GET …/quick-scan`, repeated as Deep Scan when the Quick result is clear and its `toxicScore >= INTERCEPTA_DEEP_SCAN_SCORE` (default 30). A Quick result that already fails is not repeated. The address is parsed for the chain's kind (an EVM address, or a Stellar account as above) before any call; anything else is `Unavailable` with no call made.

**Verdict.** The response is `{"toxicScore": 0–100 (fractional), "traits": [{"name", "risk", "description", "txsCount"?}]}`. Flagged when `toxicScore >= INTERCEPTA_SCORE_THRESHOLD` (default 70, the vendor's "block" band; `>=` per #2323) or any trait name is in `INTERCEPTA_HARD_FAIL_TRAITS` (default `sanction_address`, `known_scammer`, `blacklist`), whatever its risk. Otherwise clear: background traits such as `non_kyc_transfers` (an ordinary wallet's Deep Scan scores 0.2) only count through the score, and the empty result `{"toxicScore":0,"traits":[]}` of a fresh address is clear (#2323 decision 5). A blank `INTERCEPTA_HARD_FAIL_TRAITS` is the default list (a blank value never switches the hard-fail off); a value with no names, or a configured trait name the adapter does not know, fails startup; the known names are those seen in the trial responses (`known_scammer`, `sanction_address`, `blacklist`, `sanction_address_communication`, `fake_phishing_transfer`, `non_kyc_transfers`) until the vendor publishes its list. `Screening.score` is `toxicScore`, `signals` is `{"scan": "quick"|"deep", "traits": [...]}` plus `details` when the response has it (Stellar), `raw` the body as received. A body without `toxicScore` or `traits`, or a trait without a name, is `Unavailable`.

**Queue, retries, timeout.** Every call is billed, failed ones included, so all calls of a worker process go through one FIFO queue spaced by `INTERCEPTA_REQUESTS_PER_MINUTE` (default 30): the registry builds one client per process and hands each chain job a clone, so the queue and the cache are per key, not per chain. 429 (trial key: after about 4 calls in a row, clear after about 45 s, no rate-limit headers) never sleeps in the call (#2444): the client parks that request (address and scan, or chain and hash) for `Retry-After` seconds, else 15, 30, 60 s (`backoff_429`·2ⁿ), and answers a `shared::kyt::RateLimited` `Unavailable` at once; calls for a parked request answer the same with no vendor call until it passes, and the relayer's next tick after that retries it. The relayer classes it `rate_limited` and logs it at info as `rate limited by the kyt provider`, outside the "KYT provider failing" alert. The 4th 429 in a row for a request (`retries_429` = 3) is a plain `Unavailable` and alerts, as when the retries ran in the call. A request's count resets on any other answer, or when it has not come back within 10 min of its due time. The queue pacing is untouched and other addresses, chains and the other check kind go on meanwhile. Other 4xx (400 bad address, 403 bad key) are not retried in the call. 4xx, 5xx, timeouts (`INTERCEPTA_TIMEOUT_SECS`, default 60; observed up to 34 s) and connection errors are `Unavailable`: nothing is written and the relayer retries the row next tick, as for every adapter.

**Cache.** Clear and flagged results are kept per address (EVM case-insensitive, Stellar by its `G…` account) for `INTERCEPTA_CACHE_SECS` (default 300), so a profile and its withdrawal in the same tick, or a subject repeated across chains, are not screened twice. A cached Deep result answers a Quick request; a cached Quick result does not answer a Deep one. Concurrent screens of one address wait for the call in flight and take its result instead of making their own (#2388). A Quick result that escalates is cached even when its Deep call fails, so the next attempt pays only for the Deep Scan; it never answers on its own. `Unavailable` is never cached. Each cached answer still writes its own `screenings` row with the cached raw body.

**Alert.** An `Unavailable` reaches the relayer's `kyt provider error, will retry next tick` line with `provider=Intercepta`, so the existing "KYT provider failing" rule in [`RELIABILITY.md`](../../RELIABILITY.md#kyt-screening-alerts) (more than 5 in 10 minutes per provider, chain, kind and error class) alerts on repeated `Unavailable`.

**Contract tests.** `packages/shared/tests/intercepta.rs` runs the adapter against the recorded trial responses in `packages/shared/tests/fixtures/intercepta/` (Lazarus Quick and Deep 100, ordinary wallet Quick 0 / Deep 0.2, fresh address, Garantex Deep, 400, 403, 429), the recorded Stellar Quick Scan of the guide's scam address (`stellar-quick-scam.json`, 2026-12-03: `known_scammer`, flagged, `details` kept) the vendor guide's Stellar examples (posted on #2427, not recorded by us: `stellar-guide-account-balances` clear with XLM/USDC/EURC balances, `stellar-guide-scam-deep` flagged on Deep Scan, `stellar-guide-usdc-contract` the USDC `C…` contract with `asset`, `stellar-guide-not-exists` clear with `exists: false`, `stellar-guide-muxed` with `muxedId`, and the 400 and 503 `ADDRESS_LOOKUP_FAILED` bodies `stellar-guide-400`, `stellar-guide-503`, both `Unavailable`, as is 503 `ADDRESS_SCREENING_FAILED`) and synthetic Stellar ones (`synthetic-stellar-flagged`, `synthetic-stellar-clear`) on a local mock server: Stellar calls go to the `stellar/account/` path with no query, EVM calls no query, an `M…` account is screened as its `G…`, a `C…` contract as is, a lowercased Strkey or a federated address makes no call; no test makes a live call.

## Intercepta KYT adapter

`shared::intercepta::InterceptaKyt` (#2373) implements `KytProvider` for EVM chains and Stellar with Intercepta Screen Transaction (vendor guide "Intercepta_KYT_API_Guide_EN", 2026-12-01). The registry builds one per chain around the shared `InterceptaClient`, so KYT calls share the AML queue, 429 retries, timeout and key. Selected by `CHAIN_<id>_KYT_PROVIDER=intercepta`; it is the EVM default since #2376 (Crystal removed, #2374 had switched deployed chains by config); the e2e stack runs it against the local stand-in, which answers by the transaction's sender because anvil hashes are not mainnet ones, and the vendor does not cover Hoodi ([e2e harness](../../e2e.md#evm-aml-journey)). Stellar is #2375. Settings: [backend reference](../../references/backend.md#amlkyt-provider-config).

**Stellar switch** (#2375). A Stellar chain that screens sets both keys to `intercepta`; no code change was needed: the registry already builds `InterceptaKyt` for Stellar, a flagged deposit marks the depositor's profile `kyt_status = 2` (`set_profile_kyt_failed`), which the Stellar revoke step turns into `access_manager.execute(set_authorized(false))`, and an `unavailable` deposit keeps `kyt_status` `NULL`, so the voucher gate (`kyt_status = 1`) never issues its voucher. The e2e stack runs it against the local stand-in, which answers Screen Transaction by the transaction's source account on the local Horizon ([e2e harness](../../e2e.md#stellar-aml-journey)). Testnet: the guide lists only `stellar` mainnet (~60 days of history by hash), and the adapter always sends `chainId=stellar`; until the vendor confirms testnet support (and its `chainId`), a testnet chain must not be switched, because every deposit would be expected to answer 404 (manual review, see Errors below) and none would get a voucher.

**Request.** `POST /v2/extension/kyt/transaction?chainId=<id>` with `{"transactionHash": <hash>, "mode": INTERCEPTA_KYT_MODE}` (default `quick`). `chainId` is the chain's numeric id on EVM and `stellar` on Stellar. The hash is checked before any call: EVM `0x` + 64 hex, Stellar 64 hex without `0x`; anything else is `Unavailable` with no call made. The deposit's sender is not sent: the vendor reads the initiator from the transaction.

**Verdict.** `riskLevel` `High` is flagged, `Low` clear, `Medium` flagged unless `INTERCEPTA_KYT_MEDIUM=clear` (default flagged, i.e. manual review per #2323). Flagged at any level when `scanTransaction.detectors` holds a code from `INTERCEPTA_KYT_DETECTORS` (default all five documented: `POISONING_ATTACK`, `TRANSFER_TO_POISONING_ADDRESS`, `MALICIOUS_ADDRESS`, `WALLET_DRAINER`, `WALLET_DRAINER_APPROVE`) or `initiator.traits` holds a name from `INTERCEPTA_HARD_FAIL_TRAITS` (the AML list). A detector is matched by its `code` (the guide's shape `{"code", "description"}`). Another `riskLevel`, a body without `riskLevel`, `initiator.traits` or `scanTransaction.detectors`, a trait without `name` or a detector without `code` is `Unavailable`. `Screening.score` is the band (`Low` 0, `Medium` 50, `High` 100), `signals` `{"mode", "riskLevel", "traits", "detectors"}`, `raw` the whole body as received.

**Errors.** 409 `TRANSACTION_NOT_INDEXED` is retried with backoff 30, 60, … s (first step `INTERCEPTA_KYT_NOT_INDEXED_BACKOFF_SECS`, default 30, doubling) for as long as the first 409 is younger than `INTERCEPTA_KYT_NOT_INDEXED_SECS` (default 120, the horizon), then `Unavailable`. A 409 seen before the horizon always defers, whatever the relayer tick (at the default 60 s tick: t=0, 60, then 120 s gives the verdict), so a slow tick never turns "not indexed yet" into an ERROR; raise the horizon for vendor indexing delays longer than 2 minutes. The call never sleeps (#2407): the client keeps, per chain and hash, the first 409 and when the next try is due, and answers at once with a `NotIndexedYet` `Unavailable`, with no call made before that try is due. The relayer classes it `not_indexed`, logs it at info as `deposit not indexed by the kyt provider yet` (outside the "KYT provider failing" alert) and retries the deposit next tick, so a batch of fresh deposits no longer stalls whitelist sync and wire-in matching. A 409 after the window is a plain `Unavailable` and starts a new window on the next tick; a worker restart also starts a new window. 503, timeouts and connection errors are `Unavailable`, never clean. 404 `TRANSACTION_NOT_FOUND` (for example a Stellar transaction older than the vendor's ~60 days) and 422 `INITIATOR_NOT_VERIFIED` (the sender is a contract) answer the same on every retry, so they are `Unavailable` marked `shared::kyt::Permanent` (#2404). The status alone is not enough: the body's `code` (`response.code`, or top-level `code`) must be that one, so a 404 or 422 with any other body (a wrong base URL, a proxy, another validation error) stays a plain `Unavailable`, retried and alerted. For a permanent one the relayer records the screening as `unavailable` with `error_class` `permanent`, sets the deposit's `contract_logs.kyt_status = 3` (manual review, `KYT_MANUAL_REVIEW`) and logs `kyt deposit left for manual review` (WARN) instead of the retry error. The deposit leaves the unverified batch and the backlog and is never screened again; the voucher gate (`kyt_status = 1`) stays closed and the feed shows it `VerificationFailed`, like any non-clear status; the sender's profile is not marked failed, so no on-chain revocation follows. Only a manual DB reset of `kyt_status` to `NULL` screens it again (the review and unblock path is #2352). 429 is parked per chain and hash and answered `Unavailable` at once, as for AML. 400 and 403 are not retried; they are `Unavailable` and reach the "KYT provider failing" alert like every other `Unavailable`. KYT results are not cached.

**Contract tests.** `packages/shared/tests/intercepta_kyt.rs` runs on a local mock server against the fixtures posted on #2373: `stellar-kyt-hash-low.json` (the real 2026-12-02 trial-key response, Stellar `Low`, clear) and, from the vendor guide (not recorded by us), `guide-evm-kyt-low.json` (clear), `guide-evm-kyt-high.json` (`High`, detector `MALICIOUS_ADDRESS`, flagged) and `guide-kyt-404.json`; the other error bodies follow the guide's shapes (`code` in `response`; for 503 at the top level) and the 429 body the trial key received. No test makes a live call.

## Screening record

Every provider call the relayer makes writes one `screenings` row (migration `20261202000001_screenings.sql`), before the verdict is applied:

| Column | Value |
|--------|-------|
| `check_kind` | `aml` (profile, withdrawal sender) or `kyt` (deposit) |
| `provider` | `ScreeningProvider::name()` |
| `chain_id`, `subject` | the chain; the screened address (AML) or the deposit's `tx_hash` (KYT) |
| `outcome` | `clear`, `flagged` or `unavailable` |
| `score`, `signals`, `raw_response` | from `Screening`; null when `unavailable` |
| `error_class` | the relayer's `error_class` when `unavailable`; never the error text, which can carry request URLs |
| `screened_at` | insert time |

A transfer without a sender makes no call and writes no row. A failed insert is logged (`failed to write screening record`) and the verdict is still applied, so a record outage never changes gating. An `unavailable` outcome is not written again while the subject's latest row for that check and provider is already `unavailable` of the same kind, permanent (`error_class` `permanent`) or transient (any other class), so an outage adds one row per subject, not one per tick (#2382). A permanent `unavailable` after a transient one is written, so the row behind a deposit's manual review always shows `permanent` (#2436); a change between transient classes (503, then a timeout) is not. The record is the audit trail and the input to the manual review path of #2323; nothing reads it yet.

## Behavior pinned

#2362: no change in DB writes, statuses, verdicts, API responses or env vars. #2363 adds only the `screenings` rows and the new keys; with the default config statuses, verdicts, gates and API responses are unchanged. Pinned by `packages/shared/tests/kyt_characterization.rs`, `kyt_no_downgrade.rs`, `kyt_observability.rs` (all unedited by #2362; the Elliptic cases, and `kyt_relayer_characterization.rs` with them, went with Elliptic in #2377) and the Postgres tier `packages/worker/tests/kyt_check_pg.rs`.
