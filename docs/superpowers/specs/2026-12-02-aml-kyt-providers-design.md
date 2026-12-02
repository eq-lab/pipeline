# AML and KYT providers — Design

**Date:** 2026-12-02
**Status:** draft
**Related:** epic #2361, #2362; [`2026-05-06-crystal-kyt-integration-design.md`](./2026-05-06-crystal-kyt-integration-design.md), [`2026-07-06-elliptic-stellar-kyt-design.md`](./2026-07-06-elliptic-stellar-kyt-design.md), [`../../design-docs/kyt-verdict-defaults.md`](../../design-docs/kyt-verdict-defaults.md)

## Problem

Until #2362 one `KytProvider` trait (#2259) answered both questions: "is this address risky" and "is this deposit's source of funds risky". The epic moves address screening (AML) to Intercepta while transaction screening (KYT) stays on Crystal (EVM) and Elliptic (Stellar). Intercepta screens addresses only, so the two checks must be separable before any provider changes.

## The split

| Check | Trait | Input | Screens |
|-------|-------|-------|---------|
| AML | `shared::kyt::AmlProvider::address_verdict(address)` | an address | LP profiles (including linked Stellar settlement addresses, which are `lp_profiles` rows), the sender of a `WithdrawalRequested` |
| KYT | `shared::kyt::KytProvider::deposit_verdict(tx_hash, sender)` | a transaction | `DepositRequested` source of funds |

Both extend `ScreeningProvider` (`name()`, `profile_address(sender)`): the relayer needs the provider name for logs and the `lp_profiles` key of a sender to mark its profile after a failed transfer. A common supertrait keeps both available when one client implements both traits, without ambiguous calls.

## Verdict

`shared::kyt::Verdict` is the common result of both checks:

- `Clear(Screening)` / `Flagged(Screening)`, where `Screening` holds the score and the signals JSON stored today (Crystal: counterparty or tx signals; Elliptic: `evaluation_detail`);
- `Unavailable(error)`: the provider could not answer (HTTP error, provider error code, incomplete Elliptic analysis, unparseable response). The adapter maps every error it returned before #2362 to `Unavailable` with the original error untouched, so the relayer's `error_class` log field is unchanged. `Unavailable` is never clean: nothing is written and the row is retried next tick, as before.

The raw provider response is not part of `Verdict` yet. Capturing the exact body would change how a non-JSON response is classified (`decode` today), and re-serializing the parsed model is not raw. It is added with the screening record that stores it.

## Adapters

Provider-specific rules stay inside each adapter; both `CrystalClient` and `EllipticClient` implement `AmlProvider` and `KytProvider`:

- **Crystal** (`shared/src/crystal/client.rs`): address check via `type: "address"` with bidirectional counterparty signals (`is_risky_address`); deposit check via `type: "deposit"` with unidirectional tx signals (`is_risky_tx`); hard-fail signals and the strict `>` threshold from `CrystalSettings`; "no data = clear" with score 0 and null signals; profile address lowercased (EVM).
- **Elliptic** (`shared/src/elliptic/client.rs`): address check via wallet exposure, deposit check via source-of-funds analysis with the sender as output address and customer reference; flagged on `score >= threshold` or non-empty `triggered_rules`; null score is 0; Strkey case preserved.

## Relayer

`packages/worker/src/relayer/kyt_check.rs::phase_check_kyt(aml, kyt, …)` runs per chain tick:

1. **AML, profiles:** unscreened `lp_profiles` of the chain → `address_verdict` → `set_kyt_address_screening`.
2. The chain's unverified transfer batch is fetched once (same query and limit as before) and split by event.
3. **AML, withdrawals:** `WithdrawalRequested` sender → `address_verdict` → sender fields of the log row.
4. **KYT, deposits:** `DepositRequested` → `deposit_verdict` → tx fields of the log row.
5. Backlog report.

A flagged transfer marks the sender's profile (`set_profile_kyt_failed`, keyed by `profile_address`) in either step; the no-downgrade rule, whitelist gates and on-chain revocation read the same columns as before. A transfer without a sender errors before any provider call. `crystal_check.rs` and `elliptic_check.rs` pass the same client as both providers; chain-to-provider wiring and `ELLIPTIC_ENABLED` are unchanged (the provider registry is the next child of #2361).

## Behavior pinned

No change in DB writes, statuses, verdicts, API responses or env vars. Pinned by `packages/shared/tests/kyt_characterization.rs`, `kyt_no_downgrade.rs`, `packages/worker/tests/kyt_relayer_characterization.rs`, `kyt_observability.rs` (all unedited by #2362) and the Postgres tier `packages/worker/tests/kyt_check_pg.rs`.
