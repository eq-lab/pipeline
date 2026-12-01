# KYT Verdict Defaults (Crystal and Elliptic)

**Status: decided by the owner on 2026-12-01 ([#2323](https://github.com/eq-lab/pipeline/issues/2323)); all recommendations accepted.** Each point lists today's behavior, the options and the recommendation. The "Decision" section records what the owner chose. One implementation issue is filed per change. Each such issue updates the characterization tests named here and names the intentional behavior change.

AML address screening is moving to Intercepta in a separate epic, which will remove the Crystal/Elliptic address-screening code. So points 1, 2 and 5 should stay small on the address path. They still matter for KYT on transactions. Points 3 and 4 do not depend on the provider.

## Context

Epic [#2256](https://github.com/eq-lab/pipeline/issues/2256) (PR #2266) merged the two KYT implementations without changing behavior. It left the verdict defaults to the owner. Since #2264 a profile with `lp_profiles.kyt_status = 2` loses on-chain access: EVM `WhitelistRegistry.disallow`, Stellar `set_authorized(false)`. `KYT_FAILED_DISALLOW_CANDIDATES_SQL` selects every profile with status 2, whatever its `on_chain_allowed` flag. The verdict defaults therefore decide who loses access.

Where the verdict is computed:

- Crystal (EVM): `CrystalSettings::is_risky_address` / `is_risky_tx` in `packages/shared/src/crystal/config.rs`.
- Elliptic (Stellar): `EllipticSettings::is_risky` in `packages/shared/src/elliptic/config.rs`.
- Profile status: `kyt_check::screen_addresses` and `screen_single_event` (`packages/worker/src/relayer/kyt_check.rs`), `next_kyt_status`, `KYT_ADDRESS_SCREENING_SQL` and `PROFILE_KYT_FAILED_SQL` (`packages/shared/src/kyc_repo.rs`).
- Pinned by `packages/shared/tests/kyt_characterization.rs` and `packages/shared/tests/kyt_no_downgrade.rs`; the SQL by `packages/shared/tests/kyt_whitelist_pg.rs` and the relayer write sequence by `packages/worker/tests/kyt_check_pg.rs` (Postgres tier, see `docs/RELIABILITY.md`).

The product spec already describes the target ([lp-onboarding.md](../product-specs/lp-onboarding.md) "Passive Re-Screening and Revocation", "Manual Compliance Review"; [relayer-service.md](../product-specs/relayer-service.md)). Points 3 and 4 are about the gap between that spec and the code.

### Check before releasing #2266

**Dropped (owner, 2026-12-01):** there is no production environment yet. Once one exists and holds KYT data, run these checks before the first release that includes #2264/#2266 behavior:

1. The production value of `CRYSTAL_HARD_FAIL_SIGNALS`. If it is unset, all 25 signals are hard-fail (point 1).
2. The revocations the first relayer tick after release will attempt:

   ```sql
   SELECT chain_id, COUNT(*) AS failed, COUNT(*) FILTER (WHERE on_chain_allowed) AS still_allowed
   FROM lp_profiles WHERE kyt_status = 2 GROUP BY chain_id;
   ```

   On EVM, check the stored signals of those rows against the proposed hard-fail set (point 1) to see how many are failed only by a benign category. A profile can be failed by its address screen (`lp_profiles.kyt_address_signals`) or by one of its requests: a deposit transaction (`contract_logs.kyt_tx_signals`) or a withdrawal sender (`contract_logs.kyt_sender_signals`, rows with `kyt_status = 2`). Check all three, or the count misses profiles failed through a request.

## Points to decide

### 1. Crystal hard-fail signals default

**Today.** If `CRYSTAL_HARD_FAIL_SIGNALS` is unset, all 25 entries of `ALL_SIGNALS` are hard-fail. Any value `> 0` of any of them, received or sent, fails the address or transaction, including `exchange_licensed`, `payment`, `wallet`, `atm`, `marketplace`, `miner` and `liquidity_pools`. Almost every used address has some exposure to a licensed exchange. The sample in `packages/shared/tests/crystal.rs` (`parse_address_check_response`: riskscore 0.12, `exchange_licensed` 0.989 received) fails. It also has `sanctions` 0.003 sent, so it still fails under (b) below with `> 0`, and passes under (c) with a minimum share above 0.003. A name in the env var that is not a Crystal signal (a typo) is silently ignored: that signal then never fails anything. Pinned by `defaults_crystal_threshold_0_7_all_signals_hard_fail_and_elliptic_threshold_0_5`.

**Options.**

- (a) Keep all 25. Almost every active wallet fails, and since #2264 it loses access.
- (b) Default to the illicit categories only: `sanctions`, `terrorism_financing`, `stolen_coins`, `dark_market`, `dark_service`, `scam`, `ransom`, `child_exploitation`, `mixer`, `enforcement_action`, `seized_assets`, `exchange_fraudulent`, `illegal_service`. Leave the rest (`exchange_unlicensed`, `p2p_exchange_unlicensed`, `gambling`, `other` and the benign ones) to the risk score.
- (c) As (b), plus a minimum exposure share for a hard-fail signal (for example fail at `>= 0.01`) instead of `> 0`.

**Recommendation: (b), keeping `> 0` as the default, with the owner's eyes open on (c).** Any traced exposure to sanctions or the other illicit categories is a hard fail. Diffuse exposure is already weighed by the risk score. A minimum share is a second knob nobody has calibrated. But a busy wallet routinely carries a fraction of a percent of indirect illicit exposure (the sample above: 0.3 % sanctions, sent side). So if the pre-release check shows such addresses among the failed profiles, choose (c) with a share the compliance owner sets. Also reject unknown signal names at startup, so that a typo fails closed instead of silently disabling a hard-fail signal.

### 2. Threshold comparison

**Today.** Crystal is risky when `score > threshold` (default 0.7). Elliptic is risky when `score >= threshold` (default 0.5). Pinned by `crystal_tx_verdict_is_score_strictly_above_threshold_or_any_hard_fail_signal_above_zero` and `elliptic_verdict_is_triggered_rules_nonempty_or_score_at_or_above_threshold`, and for Crystal addresses by `exact_threshold_is_not_risky` in `packages/shared/tests/crystal.rs`.

**Options.** (a) `>=` for both. (b) `>` for both.

**Recommendation: (a) `>=`.** The threshold then reads as "this score fails", which is how an operator sets `CRYSTAL_RISK_SCORE_THRESHOLD`. It is the fail-closed choice, and it changes Crystal's verdict only for a score exactly equal to the threshold.

### 3. A failure is irreversible

**Today.** `kyt_status = 2` is sticky: `KYT_ADDRESS_SCREENING_SQL` keeps status 2 whatever the new verdict (`CASE WHEN $6 OR kyt_status = 2 THEN 2 ELSE 1 END`; `next_kyt_status` is the same rule in Rust), nothing re-screens a failed profile, and no API or console path resets it. Only a manual DB update does ([multi-chain-kyc-sharding.md](./multi-chain-kyc-sharding.md) "KYT no-downgrade rule"). A false positive means access is revoked permanently until an engineer edits the database. Even after a reset, the allow gate needs a `DepositRequested` log with `kyt_status = 1`, and the per-request status is written once, so a lender whose only deposit failed stays blocked. Pinned against Postgres by `address_screening_and_event_failure_never_downgrade_a_failed_profile` in `packages/shared/tests/kyt_whitelist_pg.rs`, and in Rust by `packages/shared/tests/kyt_no_downgrade.rs`.

**Options.**

- (a) Keep it irreversible. Unblocking stays a DB edit.
- (b) A manual review and unblock path: a compliance-role operator sees the failed profile with its stored risk and signals and clears it, with an audit record (who, when, evidence, reason). The relayer then re-allows the address on its next tick.
- (c) Automatic downgrade when a later screen is clean.

**Recommendation: (b), with no automatic downgrade.** This is the "Manual Compliance Review" in lp-onboarding.md. An automatic downgrade (c) would let a clean address screen lift a failure that came from a risky transaction, which is exactly what the no-downgrade rule prevents. Until (b) exists, document the manual DB reset as a runbook. The implementation issue must decide what the review does with the failed request rows (`contract_logs.kyt_status = 2`), so that a cleared lender can deposit again.

### 4. No periodic re-screening

**Today.** A profile address is screened once (`UNSCREENED_PROFILES_SQL`: `kyt_screened_at IS NULL`). After that it is checked again only indirectly: the sender address on each withdrawal and the transaction on each deposit. A passive holder that becomes sanctioned later keeps its access. The product spec requires scheduled passive re-screening. Pinned against Postgres by `unverified_transfers_and_unscreened_profiles_are_per_chain_ordered_and_limited` in `packages/shared/tests/kyt_whitelist_pg.rs`.

**Options.** (a) No periodic re-screening. (b) Re-screen each profile whose `kyt_screened_at` is older than an interval, using the existing address-screen pass (a risky result fails the profile; a clean one changes nothing because of point 3).

**Recommendation: (b), with a 30-day interval** (configurable). Sanctions designations do not wait for the 90-day freshness window. The cost is one provider address call per profile per interval. The owner may prefer 90 days to match the freshness window if provider cost matters more. Already-failed profiles need not be re-screened.

### 5. No data counts as clear

**Today.** When Crystal has no data for an address (no on-chain history), the score is 0 with no signals, so the address is clear (`crystal_without_data_scores_zero_and_no_signals_which_is_clear`). The same applies to a Crystal transaction check. Elliptic is the same: a `null` risk score with no triggered rules is clear. A provider *error* is different: nothing is written, and the item is retried next tick.

**Options.** (a) Confirm: no data is clear. (b) No data fails or goes to review.

**Recommendation: (a) for addresses.** A fresh wallet has no history, so (b) would block every new lender. Periodic re-screening (point 4) closes the gap once the address has history. For a *deposit transaction*, no data more likely means the provider has not indexed the block yet. The owner should say whether that case should retry for a bounded time instead of clearing. If the answer is yes, that is a separate issue.

## Decision

Recorded by the owner on 2026-12-01 in [#2323](https://github.com/eq-lab/pipeline/issues/2323).

| # | Point | Decision |
|---|---|---|
| 1 | Crystal hard-fail default and exposure rule | (b): the default hard-fail set is the illicit categories only, failing at `> 0`. Unknown signal names are rejected at startup. |
| 2 | Threshold comparison | (a): `>=` for Crystal and Elliptic. Only Crystal changes. |
| 3 | Review and unblock path | (b): manual compliance review and unblock with an audit record. No automatic downgrade. Until it exists, a manual-reset runbook. |
| 4 | Periodic re-screening and interval | (b): re-screen non-failed profiles every 30 days (`KYT_RESCREEN_INTERVAL`, configurable). |
| 5 | No data counts as clear | (a) for addresses. Deposit transactions with no data: not decided here. They stay as today, with no issue for now. |

## Consequences

Implementation issues, one per change, matching the decisions above. The KYC/KYT enable flags are out of scope ([#2322](https://github.com/eq-lab/pipeline/issues/2322)), and so are retry and backoff limits (#2309, #2311, #2312, #2313).

1. **Crystal default hard-fail set.** Replace the all-signals default with the illicit list and reject unknown names at startup. Update `defaults_crystal_threshold_0_7_all_signals_hard_fail_and_elliptic_threshold_0_5`. Behavior change: benign-category exposure no longer fails an EVM address or deposit.
2. **One threshold rule.** Crystal uses `>=` for addresses and transactions. Update `crystal_tx_verdict_is_score_strictly_above_threshold_or_any_hard_fail_signal_above_zero` and `exact_threshold_is_not_risky` (`packages/shared/tests/crystal.rs`). Behavior change: a Crystal score equal to the threshold now fails.
3. **Compliance review and unblock.** An operator-console action with an audit record that clears a failed profile and settles its failed requests. Add a Postgres-tier test (`packages/shared/tests/kyt_whitelist_pg.rs`, see `docs/RELIABILITY.md`) for the new reset SQL, and update `address_screening_and_event_failure_never_downgrade_a_failed_profile` only if the reset changes those statements; the automatic no-downgrade stays. Interim: a manual-reset runbook.
4. **Periodic re-screening.** Extend `UNSCREENED_PROFILES_SQL` to profiles screened longer ago than `KYT_RESCREEN_INTERVAL` that are not failed. Update `unverified_transfers_and_unscreened_profiles_are_per_chain_ordered_and_limited` (`packages/shared/tests/kyt_whitelist_pg.rs`). Behavior change: profiles are screened again on that interval.
5. **No data** needs no change: the address case is confirmed, and the deposit-transaction case stays as today with no issue for now.

Points 1 and 2 change only the Crystal verdict. The Crystal address path is due to be removed in the Intercepta epic, so these changes stay minimal there. The transaction path keeps them.
