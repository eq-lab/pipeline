# Yield and APY Semantics — Product Spec

Fixes the definitions of every APY / yield figure served by `/v1/pnl`, `/v1/stats`, the LoanBook financials and the Protocol Dashboard (#1634). Contract facts, Stellar: Minter `repay` mints `interest` into the vault for a non-carved-out loan (raises the share price, LP yield) and into the Pocket for a carved-out (defaulted) loan (no share-price effect). EVM (contracts `0bbec7b`): `repay` mints no interest and its `CashRepaid` has no `interest_minted`; interest reaches LPs only through `Minter.mintYield(amount)`, which mints PLUSD, emits `YieldBooked(epoch, amount)` and vests it into the vault. It has no reversal, and `amount` is per period, not per loan. On both, fees (`mgmt + perf + oet`) are staked for the treasury (no share-price effect). Legacy `YieldMinted` carried `s_plusd_amount` (vault) and `treasury_amount` (fees).

**EVM at `pipeline-contracts@0bbec7b`:** interest does not arrive through `repay`, which mints none. It arrives only through `Minter.mintYield(amount)`, booked by the Cash reporter as one total per period (`YieldBooked`, #3048). The indexer and the yield totals below do not count `YieldBooked` yet.

## /v1/pnl avg_apy

Time-weighted return of the wallet's share-price exposure, `shared::time_weighted_return::time_weighted_apy`:

- Holding intervals come from `position_events` (`PositionRepo::get_balance_events`): an interval opens at the first event with `shares_balance > 0` and closes at the event that takes it to `0` (still open = until now). Partial buys or sells inside an interval do not split it.
- Prices come from `share_prices` (`PositionRepo::get_share_price_series`): the price at a boundary is the latest sample at or before it. `get_share_price_series` is bounded to the wallet's first holding event (samples from then on plus the single latest sample before it). A holding that starts before the first price sample is clipped to start at that sample; an interval that ends before the first sample contributes nothing (neither return nor time).
- `avg_apy = exp(Σ ln(price_end / price_start) × 365 d / total_held_secs) − 1`, i.e. `Π(price_end / price_start)` annualised over the total held time. It is independent of buy timing and time out of the vault is excluded; realised PnL is included implicitly (it is part of the price path).
- Several vaults on a chain are pooled the same way: all intervals multiply and their held seconds add.
- `null` when the usable held time (after clipping) is under **7 days**, the same minimum as `/v1/stats` (`MIN_APY_SPAN_SECS`), or no interval has prices. Event rows with a `NULL` `shares_balance` are ignored, never treated as a zero balance. The year stays 365 days (#1630 owns the year length).

## /v1/stats apy

Linear (simple-interest) annualisation: `(p_latest / p_oldest − 1) × 365 / days`, where `p_oldest` is the oldest price inside the `apy_days` window and `days` the span between it and the latest price. `null` when that span is under **7 days** (a short bump no longer annualises to a huge figure). The year length is #1630's.

**Default losses (#3046).** The served `apy` is the share-price figure above and may be negative. A carve-out lowers the share price; the later write-down burn (from the Pocket) and a release or claim of recovered funds do not move it. A default is not the only cause of a negative figure: the Minter also pulls PLUSD out of the vault to absorb a recorded expense, a ramp loss or a mint correction (`LossAbsorbed`). The LP app never presents a negative `apy` as a rate: the `/stake` headline, the home stake card and the home "Current APY" cell show "—", and `/stake` adds a tooltip saying the share price fell, naming a loan default as an example only. A loss that leaves the windowed figure positive is not flagged.

## Per-loan minted_yield

**EVM.** Booked yield cannot be attributed to a loan, so `minted_yield` is what the registry has recorded for it: `senior_interest + mgmt_fee + perf_fee + oet_alloc` of the loan snapshot's cumulative repayment (net of `PaymentUnrecorded`). `not_minted_yield` is therefore always `"0.000000"`. Booked yield appears only in the chain totals below and in the audit log.

**Stellar.** `/v1/loan-book/{id}/financials` `minted_yield` = legacy `YieldMinted` `s_plusd_amount + treasury_amount` (missing key counts as 0) + Minter `CashRepaid.interest_minted` + the `PaymentRecorded` fee leg, net of reversals. This is consistent with `not_minted_yield = interest + fees + OET − minted_yield`; a legacy 100 + 33 repayment of 100 interest and 33 fees leaves `not_minted_yield = 0`.

## Dashboard cumulative yield

`cumulative_yield_total` and `/v1/dashboard/yield-history` are **LP yield only**:

- legacy `YieldMinted.s_plusd_amount`;
- on EVM, plus `YieldBooked.amount`, counted at booking (not as it vests, `YieldReleased` is not indexed). `CashRepaid.interest_minted` is not a source on EVM, and the rules below about it are Stellar only;
- on Stellar, plus `CashRepaid.interest_minted` of repayments whose loan has no registry `LoanDefaulted` ordered before the repayment by `(block_number, log_index)` (a default in the same block but after the repayment does not carve it out; the contract never resets the carve-out flag, even after a cure). Carved-out interest is minted to the Pocket (claimable by snapshot holders) and is excluded from LP yield, except on a Stellar chain with `CHAIN_<id>_STELLAR_API_POCKET_ADDRESS` set (below);
- net of `CashRepaymentReversed`, normalised per loan by chain kind as before;
- fees (`PaymentRecorded` fee leg, legacy `treasury_amount`) excluded.

It therefore intentionally no longer equals Σ LoanBook `minted_yield`: on Stellar the 100 + 33 example is 100 here and 133 per loan, and a carved-out repayment's interest counts in `minted_yield` but not here; on EVM the two come from different events.

**Stellar with the pocket key (#1789).** When `kind == Stellar` and the chain has `CHAIN_<id>_STELLAR_API_POCKET_ADDRESS`, recovered interest also counts: the `CashRepaid.interest_minted` of carved-out repayments (equal to `PocketReleased.interest`) is booked at release, that is at the `CashRepaid` timestamp, and netted at its `CashRepaymentReversed` (equal to `PocketUnreleased`). Recovered principal is not yield. The key changes nothing on EVM chains or on Stellar chains without it. `cumulative_yield_total` keeps its 6-decimal formatting, so the empty state is still `"0.000000"`.

## /v1/pnl pocket_recovered

`pocket_recovered` (#1789) is the sum of the wallet's `PocketClaimed.paid` (principal plus interest, raw PLUSD, the unit of `total_realized_pnl`) on the requested chain, matched on the wallet's exact `G…` string. `/v1/pnl` accepts only `G…` wallets (`normalise_wallet` rejects a `C…` address with 400), so a `C…` holder's claims are served only by `GET /v1/requests` `pocket_claims`, never in `pocket_recovered`. It is realised at claim time. It is `null` on EVM and on a Stellar chain without `CHAIN_<id>_STELLAR_API_POCKET_ADDRESS`. When non-null:

- `total_realized_pnl = Σ positions.realized_pnl + pocket_recovered`;
- `total_pnl = total_unrealized_pnl + total_realized_pnl`.

`positions[]` and `avg_apy` are unchanged. The unclaimed claimable amount is excluded: the loss is already in the sPLUSD share price at carve-out. Claims emitted before the pocket key was set are not included. `complete` in the loan-book `pocket` assumes the pocket key stayed configured since the `PocketOpened` ledger; if it was unset for a while, rewind the Stellar cursor within RPC retention (see backend.md "Stellar Pocket indexing").

## Conventions

Amounts are `0` ("0.000000") when empty; rates are `null` when there is no book. `outstanding_in_loans` is `"0.000000"` when nothing is active. `current_apy_net_to_splusd` is `null` only when the gross rate is `null`, and `"0.000000"` when the gross rate is `0` over an outstanding book.
