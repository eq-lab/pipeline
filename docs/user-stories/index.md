# User-stories index

Story-based test cases for each implementation issue, grouped by epic. Each doc is
concrete enough for a QA agent to execute against the running app.

See [`docs/ISSUE_PROTOCOL.md` §6](../ISSUE_PROTOCOL.md) for conventions.

Styling-only stories (sizes, spacing, typography, colors) are not kept here — visual
fidelity is verified by the QA agent's Figma comparison, not by story execution.

---

## Epic #463 — Home page

| Issue                                                                                                                                                            | Doc                                                                                                       | Status                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------- |
| [#247 RecentActivityCard connected state shows recent requests](https://github.com/eq-lab/pipeline/issues/247)                                                   | [247-recent-activity-connected.md](./epic-463/247-recent-activity-connected.md)                           | Migrated from `docs/STORIES.md` |
| [#250 Home Connect-Wallet section: wired Connect + Portfolio placeholder](https://github.com/eq-lab/pipeline/issues/250)                                         | [250-home-connect-portfolio-placeholder.md](./epic-463/250-home-connect-portfolio-placeholder.md)         | Migrated from `docs/STORIES.md` |
| [#372 Home: Recent activity "View All" button affordance](https://github.com/eq-lab/pipeline/issues/372)                                                         | [372-recent-activity-view-all.md](./epic-463/372-recent-activity-view-all.md)                             | Migrated from `docs/STORIES.md` |
| [#389 Home Portfolio chart: stacked-bars + hover tooltip](https://github.com/eq-lab/pipeline/issues/389)                                                         | [389-portfolio-stacked-bars-chart.md](./epic-463/389-portfolio-stacked-bars-chart.md)                     | Migrated from `docs/STORIES.md` |
| [#465 Mobile home base layout + wallet-not-connected state](https://github.com/eq-lab/pipeline/issues/465)                                                       | [465-mobile-home-base.md](./epic-463/465-mobile-home-base.md)                                             | Initial                         |
| [#466 Mobile home page balance states (0/0, has PLUSD, has sPLUSD)](https://github.com/eq-lab/pipeline/issues/466)                                               | [466-mobile-home-balance-states.md](./epic-463/466-mobile-home-balance-states.md)                         | Initial                         |
| [#476 StartHereCard Sell button dimmed style](https://github.com/eq-lab/pipeline/issues/476)                                                                     | [476-sell-button-dimmed.md](./epic-463/476-sell-button-dimmed.md)                                         | Initial                         |
| [#478 StakeCard copy fixes (APY p.a. + senior)](https://github.com/eq-lab/pipeline/issues/478)                                                                   | [478-stake-card-copy.md](./epic-463/478-stake-card-copy.md)                                               | Initial                         |
| [#508 Mobile home: Portfolio card period tabs render top-right; Figma places them left-aligned below the balance](https://github.com/eq-lab/pipeline/issues/508) | [508-mobile-portfolio-period-tabs-placement.md](./epic-463/508-mobile-portfolio-period-tabs-placement.md) | Initial                         |
| [#509 Mobile home StartHereCard (connected): missing '$X USDC' sub-line](https://github.com/eq-lab/pipeline/issues/509)                                          | [509-starthere-usdc-subline.md](./epic-463/509-starthere-usdc-subline.md)                                 | Initial                         |
| [#684 [FE] [Stellar] Home page shows "Connect wallet" when only a Stellar wallet is connected](https://github.com/eq-lab/pipeline/issues/684)                    | [684-home-stellar-connection-gate.md](./epic-463/684-home-stellar-connection-gate.md)                     | Initial                         |
| [#688 [FE] [Stellar] Home page Total Balance & Stake-CTA read EVM tokens only (follow-up to #684)](https://github.com/eq-lab/pipeline/issues/688)                | [688-home-stellar-balances.md](./epic-463/688-home-stellar-balances.md)                                   | Initial                         |
| [#1809 LP home: Stake card opens the connect/sign-in flow for an already-connected wallet, then jumps to /stake](https://github.com/eq-lab/pipeline/issues/1809) | [1809-stake-card-reconnect-race.md](./epic-463/1809-stake-card-reconnect-race.md) | Initial |

---

## Epic #522 — Activity page

| Issue                                                                                                                                                      | Doc                                                                                       | Status  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------- |
| [#523 Mobile Activity page: with-data state (responsive layout + rows)](https://github.com/eq-lab/pipeline/issues/523)                                     | [523-mobile-activity-with-data.md](./epic-522/523-mobile-activity-with-data.md)           | Initial |
| [#524 Mobile Activity page: empty state](https://github.com/eq-lab/pipeline/issues/524)                                                                    | [524-mobile-activity-empty-state.md](./epic-522/524-mobile-activity-empty-state.md)       | Initial |
| [#530 Activity header icon: arrow-clock glyph not centered within its HeroIcon circle](https://github.com/eq-lab/pipeline/issues/530)                      | [530-activity-header-icon-centering.md](./epic-522/530-activity-header-icon-centering.md) | Initial |
| [#576 Mobile Activity header: arrow-clock hero circle hidden at mobile width](https://github.com/eq-lab/pipeline/issues/576)                               | [576-activity-mobile-hero-icon.md](./epic-522/576-activity-mobile-hero-icon.md)           | Initial |
| [#644 Activity page + home: chain-aware empty state (Stellar/EVM gating)](https://github.com/eq-lab/pipeline/issues/644)                                   | [644-activity-active-chain-gating.md](./epic-522/644-activity-active-chain-gating.md)     | Initial |
| [#674 [FE] [Stellar] Activity amounts formatted with wrong decimals (EVM 6/18 hardcoded; Stellar SAC is 7)](https://github.com/eq-lab/pipeline/issues/674) | [674-stellar-activity-decimals.md](./epic-522/674-stellar-activity-decimals.md)           | Initial |
| [#676 Deposit activity row labels received amount as PLUSD](https://github.com/eq-lab/pipeline/issues/676)                                                 | [676-deposit-activity-plusd-label.md](./epic-522/676-deposit-activity-plusd-label.md)     | Initial |
| [#1810 LP: activity is stale after a confirmed action](https://github.com/eq-lab/pipeline/issues/1810) | [1810-activity-refresh-after-confirmed-action.md](./epic-522/1810-activity-refresh-after-confirmed-action.md) | Initial |

---

## Epic #531 — Stake/unstake page

| Issue                                                                                                                                           | Doc                                                                                           | Status  |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------- |
| [#533 Stake/unstake page: missing wallet-disconnected state (desktop + mobile)](https://github.com/eq-lab/pipeline/issues/533)                  | [533-stake-wallet-disconnected-banner.md](./epic-531/533-stake-wallet-disconnected-banner.md) | Initial |
| [#534 Stake/unstake page: wrong sPLUSD icon — use the one from Figma](https://github.com/eq-lab/pipeline/issues/534)                            | [534-splusd-icon.md](./epic-531/534-splusd-icon.md)                                           | Initial |
| [#535 Stake/unstake page: PLUSD icon is blurry — replace base64 PNG with SVG](https://github.com/eq-lab/pipeline/issues/535)                    | [535-plusd-icon-quality.md](./epic-531/535-plusd-icon-quality.md)                             | Initial |
| [#540 Stake page: merge input and output/rates into one conversion card](https://github.com/eq-lab/pipeline/issues/540)                         | [540-stake-combined-conversion-card.md](./epic-531/540-stake-combined-conversion-card.md)     | Initial |
| [#541 Stake page exchange-rate decimals fix — 1e12 inflation in rate and output preview](https://github.com/eq-lab/pipeline/issues/541)         | [541-stake-exchange-rate-decimals.md](./epic-531/541-stake-exchange-rate-decimals.md)         | Initial |
| [#542 Stake page: network fee row always renders "—"; Figma shows "~$1.20"](https://github.com/eq-lab/pipeline/issues/542)                      | [542-stake-network-fee-estimate.md](./epic-531/542-stake-network-fee-estimate.md)             | Initial |
| [#610 Stake header icon differs from Figma](https://github.com/eq-lab/pipeline/issues/610)                                                      | [610-stake-header-icon.md](./epic-531/610-stake-header-icon.md)                               | Initial |
| [#611 Stake header heading renders bold; Figma uses regular weight](https://github.com/eq-lab/pipeline/issues/611)                              | [611-stake-header-font-weight.md](./epic-531/611-stake-header-font-weight.md)                 | Initial |
| [#612 Stake header bottom spacing too small vs deposit page](https://github.com/eq-lab/pipeline/issues/612)                                     | [612-stake-header-bottom-spacing.md](./epic-531/612-stake-header-bottom-spacing.md)           | Initial |
| [#613 Stake input section: gap between tabs and input should be 2px](https://github.com/eq-lab/pipeline/issues/613)                             | [613-stake-input-gap.md](./epic-531/613-stake-input-gap.md)                                   | Initial |
| [#614 Token input chips use pill radius; Figma uses 4px (shared with deposit)](https://github.com/eq-lab/pipeline/issues/614)                   | [614-token-input-chip-radius.md](./epic-531/614-token-input-chip-radius.md)                   | Initial |
| [#615 token-amount-display has stray border and asymmetric padding](https://github.com/eq-lab/pipeline/issues/615)                              | [615-stake-output-no-nested-border.md](./epic-531/615-stake-output-no-nested-border.md)       | Initial |
| [#633 [FE] [Stellar] Stake/unstake flow: deposit → redeem vault hooks](https://github.com/eq-lab/pipeline/issues/633)                           | [633-stellar-stake-unstake-hooks.md](./epic-531/633-stellar-stake-unstake-hooks.md)           | Initial |
| [#634 [FE] [Stellar] Stake page: chain-aware wiring (steps, trustline, XLM fee, all states)](https://github.com/eq-lab/pipeline/issues/634)     | [634-stellar-stake-chain-aware-wiring.md](./epic-531/634-stellar-stake-chain-aware-wiring.md) | Initial |
| [#677 [FE] [Stellar] Stake page reads PLUSD balance as 0 — assetIssuer hardcoded to ""](https://github.com/eq-lab/pipeline/issues/677)          | [677-stellar-stake-plusd-issuer.md](./epic-531/677-stellar-stake-plusd-issuer.md)             | Initial |
| [#685 [FE] [Stellar] sPLUSD trustline step shows OK when the user has no trustline (fails open)](https://github.com/eq-lab/pipeline/issues/685) | [685-splusd-trustline-fail-safe.md](./epic-531/685-splusd-trustline-fail-safe.md)             | Initial |

---

## Epic #556 — Connect page

| Issue                                                                                                                                                                         | Doc                                                                                         | Status  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------- |
| [#558 Connect page: network tabs (EVM / Soroban) with styled wallet lists, desktop + mobile](https://github.com/eq-lab/pipeline/issues/558)                                   | [558-connect-wallet-modal.md](./epic-556/558-connect-wallet-modal.md)                       | Initial |
| [#563 Connect Wallet modal: full-viewport two-pane layout](https://github.com/eq-lab/pipeline/issues/563)                                                                     | [563-connect-modal-fullscreen.md](./epic-556/563-connect-modal-fullscreen.md)               | Initial |
| [#564 Connect Wallet modal: right pane uses real wordmark and hero photo](https://github.com/eq-lab/pipeline/issues/564)                                                      | [564-connect-modal-hero-image.md](./epic-556/564-connect-modal-hero-image.md)               | Initial |
| [#579 Connect hero asset fix: text-free photo and white wordmark](https://github.com/eq-lab/pipeline/issues/579)                                                              | [579-connect-hero-asset.md](./epic-556/579-connect-hero-asset.md)                           | Initial |
| [#572 Connect Wallet modal: heading + right-pane headline render at 16px (missing heading-l token)](https://github.com/eq-lab/pipeline/issues/572)                            | [572-heading-l-token.md](./epic-556/572-heading-l-token.md)                                 | Initial |
| [#575 Connect Wallet modal: right-pane headline anchored to bottom instead of top under the logo](https://github.com/eq-lab/pipeline/issues/575)                              | [575-right-pane-headline-top.md](./epic-556/575-right-pane-headline-top.md)                 | Initial |
| [#580 Connect modal right pane: overlay headline size and position](https://github.com/eq-lab/pipeline/issues/580)                                                            | [580-connect-modal-headline.md](./epic-556/580-connect-modal-headline.md)                   | Initial |
| [#638 Connect Wallet modal: every "Connect Wallet" button opens the same modal](https://github.com/eq-lab/pipeline/issues/638)                                                | [638-connect-wallet-modal-everywhere.md](./epic-556/638-connect-wallet-modal-everywhere.md) | Initial |
| [#639 Connect Wallet modal: 'Before you continue' gate should precede the modal](https://github.com/eq-lab/pipeline/issues/639)                                               | [639-wallet-gate-before-modal.md](./epic-556/639-wallet-gate-before-modal.md)               | Initial |
| [#573 Connect Wallet modal: content jumps vertically when switching EVM/Soroban tabs](https://github.com/eq-lab/pipeline/issues/573)                                          | [573-connect-modal-tab-jump.md](./epic-556/573-connect-modal-tab-jump.md)                   | Initial |
| [#675 Stellar header: show PLUSD and sPLUSD balances in AccountDropdown](https://github.com/eq-lab/pipeline/issues/675)                                                       | [675-stellar-header-balances.md](./epic-556/675-stellar-header-balances.md)                 | Initial |
| [#692 [FE] [Stellar] Connecting a Stellar wallet doesn't update the UI — connect buttons persist (no shared connection state)](https://github.com/eq-lab/pipeline/issues/692) | [692-stellar-connection-updates-ui.md](./epic-556/692-stellar-connection-updates-ui.md)     | Initial |

---

## Epic #498 — Deposit/withdraw page

| Issue                                                                                                                                                                          | Doc                                                                                                               | Status  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ------- |
| [#501 Mobile /deposit: heading uses desktop treatment (centered bold + coin icon) instead of left-aligned mobile layout](https://github.com/eq-lab/pipeline/issues/501)        | [501-deposit-header-mobile.md](./epic-498/501-deposit-header-mobile.md)                                           | Initial |
| [#502 Deposit suggestion bar: Min chip reads "$1,000.00 (Min)" and chip row overflows on mobile](https://github.com/eq-lab/pipeline/issues/502)                                | [502-deposit-min-chip.md](./epic-498/502-deposit-min-chip.md)                                                     | Initial |
| [#503 Below-min deposit banner: serif title, wrapped Copy Address, wrong subtitle format](https://github.com/eq-lab/pipeline/issues/503)                                       | [503-below-min-banner.md](./epic-498/503-below-min-banner.md)                                                     | Initial |
| [#504 Below-min deposit state: USDC input card dimmed to 30% opacity; Figma keeps it fully active](https://github.com/eq-lab/pipeline/issues/504)                              | [504-below-min-input-card-opacity.md](./epic-498/504-below-min-input-card-opacity.md)                             | Initial |
| [#505 StepsCard mobile: step labels truncate with ellipsis and buttons are 48px tall; Figma wraps labels and uses 32px buttons](https://github.com/eq-lab/pipeline/issues/505) | [505-stepscard-mobile.md](./epic-498/505-stepscard-mobile.md)                                                     | Initial |
| [#507 Mobile /deposit: 16px page margins vs Figma 8px](https://github.com/eq-lab/pipeline/issues/507)                                                                          | [507-deposit-page-margins.md](./epic-498/507-deposit-page-margins.md)                                             | Initial |
| [#520 Deposit/withdraw page: no wallet-disconnected state — shows disabled step card instead of banner](https://github.com/eq-lab/pipeline/issues/520)                         | [520-deposit-wallet-disconnected-banner.md](./epic-498/520-deposit-wallet-disconnected-banner.md)                 | Initial |
| [#549 [FE] [Stellar] Protocol contract foundation: addresses config, typed Soroban clients, SAC token support](https://github.com/eq-lab/pipeline/issues/549)                  | [549-stellar-protocol-contract-foundation.md](./epic-498/549-stellar-protocol-contract-foundation.md)             | Initial |
| [#550 [FE] [Stellar] Deposit flow: request_deposit → voucher → claim_request hooks](https://github.com/eq-lab/pipeline/issues/550)                                             | [550-stellar-deposit-hooks.md](./epic-498/550-stellar-deposit-hooks.md)                                           | Initial |
| [#551 [FE] [Stellar] Withdraw flow: request_withdrawal → voucher → claim_request hooks](https://github.com/eq-lab/pipeline/issues/551)                                         | [551-stellar-withdraw-hooks.md](./epic-498/551-stellar-withdraw-hooks.md)                                         | Initial |
| [#552 [FE] [Stellar] Deposit/withdraw page: chain-aware wiring (steps, trustline, XLM fee, all states)](https://github.com/eq-lab/pipeline/issues/552)                         | [552-stellar-deposit-withdraw-wiring.md](./epic-498/552-stellar-deposit-withdraw-wiring.md)                       | Initial |
| [#595 Styling fixes for deposit/withdraw page](https://github.com/eq-lab/pipeline/issues/595)                                                                                  | [595-styling-fixes-deposit-withdraw.md](./epic-498/595-styling-fixes-deposit-withdraw.md)                         | Initial |
| [#598 [FE] Set Stellar deposit minimum to 1 USDC](https://github.com/eq-lab/pipeline/issues/598)                                                                               | [598-stellar-min-deposit-one.md](./epic-498/598-stellar-min-deposit-one.md)                                       | Initial |
| [#604 [FE] [Stellar] Show PLUSD + USDC trustline status with per-asset 'Enable' button](https://github.com/eq-lab/pipeline/issues/604)                                         | [604-stellar-trustline-dual-enable.md](./epic-498/604-stellar-trustline-dual-enable.md)                           | Initial |
| [#606 Fix connect-wallet banner background color to #F8FCE9](https://github.com/eq-lab/pipeline/issues/606)                                                                    | [606-connect-wallet-banner-background.md](./epic-498/606-connect-wallet-banner-background.md)                     | Initial |
| [#607 Add card shadow to connect-wallet banner](https://github.com/eq-lab/pipeline/issues/607)                                                                                 | [607-connect-wallet-banner-shadow.md](./epic-498/607-connect-wallet-banner-shadow.md)                             | Initial |
| [#608 Match connect-wallet-banner Connect button to Figma (compact size, 8px radius)](https://github.com/eq-lab/pipeline/issues/608)                                           | [608-banner-connect-button-compact.md](./epic-498/608-banner-connect-button-compact.md)                           | Initial |
| [#631 Persist selected chain (EVM/Stellar) globally across page reloads](https://github.com/eq-lab/pipeline/issues/631)                                                        | [631-persist-selected-chain.md](./epic-498/631-persist-selected-chain.md)                                         | Initial |
| [#636 Stellar deposit: Claim button shows pending state while /voucher is pending (should be Deposit)](https://github.com/eq-lab/pipeline/issues/636)                          | [636-stellar-claim-button-pending-state.md](./epic-498/636-stellar-claim-button-pending-state.md)                 | Initial |
| [#640 Deposit: token-input-chips stay clickable when wallet is not connected](https://github.com/eq-lab/pipeline/issues/640)                                                   | [640-token-input-chips-disabled.md](./epic-498/640-token-input-chips-disabled.md)                                 | Initial |
| [#641 [FE] Set Stellar deposit minimum to 1,000 USDC (reverses #598)](https://github.com/eq-lab/pipeline/issues/641)                                                           | [641-stellar-deposit-min-1000.md](./epic-498/641-stellar-deposit-min-1000.md)                                     | Initial |
| [#656 Deposit/withdraw: hide bottom actions block while chain data / API are loading](https://github.com/eq-lab/pipeline/issues/656)                                           | [656-hide-bottom-block-while-data-pending.md](./epic-498/656-hide-bottom-block-while-data-pending.md)             | Initial |
| [#658 [FE] [Stellar] Deposit: show 'Add USDC trustline' banner when USDC trustline missing](https://github.com/eq-lab/pipeline/issues/658)                                     | [658-stellar-usdc-trustline-banner.md](./epic-498/658-stellar-usdc-trustline-banner.md)                           | Initial |
| [#660 [FE] [Stellar] Withdraw side: network fee not shown; cache estimate for 1 min](https://github.com/eq-lab/pipeline/issues/660)                                            | [660-stellar-withdraw-network-fee.md](./epic-498/660-stellar-withdraw-network-fee.md)                             | Initial |
| [#662 [Stellar] Deposit: trustline status refreshes immediately after Enable](https://github.com/eq-lab/pipeline/issues/662)                                                   | [662-stellar-trustline-refetch-on-enable.md](./epic-498/662-stellar-trustline-refetch-on-enable.md)               | Initial |
| [#663 [FE] Deposit page: top input dims like disabled while typing](https://github.com/eq-lab/pipeline/issues/663)                                                             | [663-deposit-input-dim-fix.md](./epic-498/663-deposit-input-dim-fix.md)                                           | Initial |
| [#666 [FE] Deposit page: step row labels not vertically centered](https://github.com/eq-lab/pipeline/issues/666)                                                               | [666-step-row-label-vertical-center.md](./epic-498/666-step-row-label-vertical-center.md)                         | Initial |
| [#667 [Stellar] Deposit: amount input shows API value (not 0) when Claim is active](https://github.com/eq-lab/pipeline/issues/667)                                             | [667-stellar-claim-locked-amount.md](./epic-498/667-stellar-claim-locked-amount.md)                               | Initial |
| [#672 [FE] [Stellar] Disable the Claim button while the PLUSD trustline is unauthorized](https://github.com/eq-lab/pipeline/issues/672)                                        | [672-stellar-claim-unauthorized-trustline-guard.md](./epic-498/672-stellar-claim-unauthorized-trustline-guard.md) | Initial |
| [#800 Voucher digest drift: shared crate hashes 4 fields (incl. deadline), deployed contract digest is 3-arg](https://github.com/eq-lab/pipeline/issues/800)                   | [800-voucher-digest-deadline.md](./epic-498/800-voucher-digest-deadline.md)                                       | Initial |

---

## Epic #712 — Protocol Dashboard

| Issue                                                                                                                                                                    | Doc                                                                                                   | Status  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ------- |
| [#718 Panel A: Balance Sheet UI](https://github.com/eq-lab/pipeline/issues/718)                                                                                          | [718-balance-sheet-panel.md](./epic-712/718-balance-sheet-panel.md)                                   | Initial |
| [#717 Panel B: Deployment Monitor (loan book) UI](https://github.com/eq-lab/pipeline/issues/717)                                                                         | [717-loan-book-panel.md](./epic-712/717-loan-book-panel.md)                                           | Initial |
| [#726 Loan Book panel: tabs render above summary cards; Figma places cards under heading and tabs inside table container](https://github.com/eq-lab/pipeline/issues/726) | [726-loan-book-section-order.md](./epic-712/726-loan-book-section-order.md)                           | Initial |
| [#727 Loan Book panel — tab labels missing count badges + tab restyle to Figma](https://github.com/eq-lab/pipeline/issues/727)                                           | [727-loan-book-tab-badges-styling.md](./epic-712/727-loan-book-tab-badges-styling.md)                 | Initial |
| [#728 Loan Book panel: render full-width per Figma — 7-column table is clipped in the half-width dashboard grid](https://github.com/eq-lab/pipeline/issues/728)          | [728-loan-book-full-width.md](./epic-712/728-loan-book-full-width.md)                                 | Initial |
| [#729 Loan Book table: column headers missing aggregate subtitles](https://github.com/eq-lab/pipeline/issues/729)                                                        | [729-loan-book-header-aggregate-subtitles.md](./epic-712/729-loan-book-header-aggregate-subtitles.md) | Initial |
| [#730 Loan Book table column widths + borrower truncation](https://github.com/eq-lab/pipeline/issues/730)                                                                | [730-loan-book-table-column-widths.md](./epic-712/730-loan-book-table-column-widths.md)               | Initial |
| [#720 Panel D: Yield History UI (charts)](https://github.com/eq-lab/pipeline/issues/720)                                                                                 | [720-yield-history-panel.md](./epic-712/720-yield-history-panel.md)                                   | Initial |
| [#719 Panel C: Withdrawal Queue UI](https://github.com/eq-lab/pipeline/issues/719)                                                                                       | [719-withdrawal-queue-ui.md](./epic-712/719-withdrawal-queue-ui.md)                                   | Initial |
| [#746 Protocol Dashboard: add page footer (logo, nav links, disclaimer, copyright)](https://github.com/eq-lab/pipeline/issues/746)                                       | [746-dashboard-footer.md](./epic-712/746-dashboard-footer.md)                                         | Initial |
| [#749 Protocol Dashboard: adaptive (mobile) layout does not match Figma](https://github.com/eq-lab/pipeline/issues/749)                                                  | [749-dashboard-adaptive-mobile-layout.md](./epic-712/749-dashboard-adaptive-mobile-layout.md)         | Initial |
| [#754 Protocol Dashboard: layout does not match Figma (spacings, font-sizes)](https://github.com/eq-lab/pipeline/issues/754)                                             | [754-dashboard-figma-spacing-typography.md](./epic-712/754-dashboard-figma-spacing-typography.md)     | Initial |
| [#760 Protocol Dashboard: wire header summary strip + TVL/yield series to /v1/dashboard/\* endpoints](https://github.com/eq-lab/pipeline/issues/760)                     | [760-dashboard-header-tvl-yield.md](./epic-712/760-dashboard-header-tvl-yield.md)                     | Initial |
| [#814 Protocol Dashboard: In-Origination tab — display the Figma field set (frontend-only)](https://github.com/eq-lab/pipeline/issues/814)                              | [814-origination-figma-field-set.md](./epic-712/814-origination-figma-field-set.md)                   | Initial |

---

## Epic #775 — Trustee Admin Panel

| Issue                                                                                                                                                    | Doc                                                                       | Status  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------- |
| [#777 Trustee: scaffold packages/trustee Vite app (port 5174)](https://github.com/eq-lab/pipeline/issues/777)                                            | [777-trustee-app-scaffold.md](./epic-775/777-trustee-app-scaffold.md)     | Initial |
| [#787 Trustee: implement the sign-in section (Figma 4174-31660)](https://github.com/eq-lab/pipeline/issues/787)                                          | [787-trustee-sign-in.md](./epic-775/787-trustee-sign-in.md)               | Initial |
| [#791 Trustee: sign-in flow — wallet-connect wiring + session + route gating](https://github.com/eq-lab/pipeline/issues/791)                             | [791-trustee-sign-in-flow.md](./epic-775/791-trustee-sign-in-flow.md)     | Initial |
| [#786 Trustee: implement the app shell (Figma 4116-8855)](https://github.com/eq-lab/pipeline/issues/786)                                                 | [786-trustee-app-shell.md](./epic-775/786-trustee-app-shell.md)           | Initial |
| [#797 Trustee: implement the Overview page (Figma 4116-8854)](https://github.com/eq-lab/pipeline/issues/797)                                             | [797-trustee-overview-page.md](./epic-775/797-trustee-overview-page.md)   | Initial |
| [#807 Trustee Overview: add reconciliation drift text + provenance chips (mock)](https://github.com/eq-lab/pipeline/issues/807)                          | [807-overview-drift-chips.md](./epic-775/807-overview-drift-chips.md)     | Initial |
| [#805 Trustee Overview: read Capital Wallet balance directly from the Stellar contract + fold into total](https://github.com/eq-lab/pipeline/issues/805) | [805-capital-wallet-onchain.md](./epic-775/805-capital-wallet-onchain.md) | Initial |
| [#813 Trustee: implement the Origination page (Figma 4116-9155)](https://github.com/eq-lab/pipeline/issues/813)                                         | [813-trustee-origination-page.md](./epic-775/813-trustee-origination-page.md) | Initial |
| [#818 Trustee Overview: Needs Attention block — Origination group (in-review submissions)](https://github.com/eq-lab/pipeline/issues/818)               | [818-needs-attention-origination.md](./epic-775/818-needs-attention-origination.md) | Initial |
| [#821 Trustee: Origination details page /origination/:id — Loan Terms + Deal Details (NO collateral valuation)](https://github.com/eq-lab/pipeline/issues/821) | [821-origination-details-page.md](./epic-775/821-origination-details-page.md) | Initial |
| [#823 Trustee Origination: row-click navigation + status-conditional detail footer (Approved/Rejected blocks)](https://github.com/eq-lab/pipeline/issues/823) | [823-origination-rowclick-status-footer.md](./epic-775/823-origination-rowclick-status-footer.md) | Initial |
| [#827 Origination table: show Originator name from loan_data instead of submitter address](https://github.com/eq-lab/pipeline/issues/827) | [827-originator-name-from-loan-data.md](./epic-775/827-originator-name-from-loan-data.md) | Initial |
| [#829 Trustee Origination: wire Approve/Reject submission review (reject-reason dialog + auth)](https://github.com/eq-lab/pipeline/issues/829) | [829-approve-reject-review-wiring.md](./epic-775/829-approve-reject-review-wiring.md) | Initial |
| [#831 Trustee: on-chain draw_loan mint on approval (Option B — trustee wallet-signed)](https://github.com/eq-lab/pipeline/issues/831) | [831-onchain-draw-loan-mint.md](./epic-775/831-onchain-draw-loan-mint.md) | Initial |
| [#838 Trustee Origination: update Approve-mint & Reject dialogs to Figma; drop footer note + Request changes](https://github.com/eq-lab/pipeline/issues/838) | [838-origination-dialogs-figma.md](./epic-775/838-origination-dialogs-figma.md) | Initial |
| [#874 Trustee loan detail: wire summary tiles to real data, audit remaining mocks](https://github.com/eq-lab/pipeline/issues/874) | [874-loan-detail-summary-tiles.md](./epic-775/874-loan-detail-summary-tiles.md) | Initial |
| [#892 Trustee: normalize submission statuses in Origination](https://github.com/eq-lab/pipeline/issues/892) | [892-origination-submission-status-normalization.md](./epic-775/892-origination-submission-status-normalization.md) | Initial |
| [#896 Trustee: show pointer cursor for active buttons](https://github.com/eq-lab/pipeline/issues/896) | [896-trustee-active-button-cursors.md](./epic-775/896-trustee-active-button-cursors.md) | Initial |
| [#1864 Backend: per-section pending counts for the Trustee sidebar badges](https://github.com/eq-lab/pipeline/issues/1864) | [1864-trustee-attention-counts.md](./epic-775/1864-trustee-attention-counts.md) | Initial |
| [#1913 Trustee: Originator amends and resubmits a submission after Request changes](https://github.com/eq-lab/pipeline/issues/1913) | [1913-originator-amend-resubmit.md](./epic-775/1913-originator-amend-resubmit.md) | Initial |
| [#1350 Trustee: populate the sidebar badge counts](https://github.com/eq-lab/pipeline/issues/1350) | [1350-trustee-sidebar-badges.md](./epic-775/1350-trustee-sidebar-badges.md) | Initial |
| [#1684 Trustee: EVM custody balance on the Capital Allocation card](https://github.com/eq-lab/pipeline/issues/1684) | [1684-trustee-evm-custody-balance.md](./epic-775/1684-trustee-evm-custody-balance.md) | Initial |

---

## Epic #1247 — KYB login flow

| Issue | Doc | Status |
| --- | --- | --- |
| [#1887 Trustee: match incoming wires to the LP by the issued payment reference](https://github.com/eq-lab/pipeline/issues/1887) | [1887-trustee-wire-match-by-reference.md](./epic-1247/1887-trustee-wire-match-by-reference.md) | Initial |
| [#1889 Stellar: a wire-only lender's settlement address is never PLUSD-authorised, so record_wire_in traps](https://github.com/eq-lab/pipeline/issues/1889) | [1889-wire-only-lp-plusd-authorization.md](./epic-1247/1889-wire-only-lp-plusd-authorization.md) | Initial |
| [#1248 KYB: Sign-in modal (email + password)](https://github.com/eq-lab/pipeline/issues/1248) | [1248-kyb-signin-modal.md](./epic-1247/1248-kyb-signin-modal.md) | Amended by #1265 |
| [#1249 KYB: Create-account modal](https://github.com/eq-lab/pipeline/issues/1249) | [1249-kyb-create-account.md](./epic-1247/1249-kyb-create-account.md) | Amended by #1281, #1265 |
| [#1250 KYB: OTP email-verification screen](https://github.com/eq-lab/pipeline/issues/1250) | [1250-kyb-otp.md](./epic-1247/1250-kyb-otp.md) | Amended by #1265 |
| [#1251 KYB: Company Docs upload step](https://github.com/eq-lab/pipeline/issues/1251) | [1251-kyb-company-docs.md](./epic-1247/1251-kyb-company-docs.md) | Superseded (V1.0 redesign 2026-09-22, #1278) |
| [#1252 KYB: Owners step](https://github.com/eq-lab/pipeline/issues/1252) | [1252-kyb-owners.md](./epic-1247/1252-kyb-owners.md) | Superseded (retired 2026-09-21, #1279) |
| [#1253 KYB: Account-in-review screen](https://github.com/eq-lab/pipeline/issues/1253) | [1253-kyb-account-in-review.md](./epic-1247/1253-kyb-account-in-review.md) | Initial |
| [#1265 KYB: wire auth screens to backend auth](https://github.com/eq-lab/pipeline/issues/1265) | [1265-wire-kyb-auth.md](./epic-1247/1265-wire-kyb-auth.md) | Initial |
| [#1280 KYB: Forgot Password screen](https://github.com/eq-lab/pipeline/issues/1280) | [1280-kyb-forgot-password.md](./epic-1247/1280-kyb-forgot-password.md) | Amended by #1359 |
| [#1281 KYB: create-account validation-error state](https://github.com/eq-lab/pipeline/issues/1281) | [1281-create-account-error.md](./epic-1247/1281-create-account-error.md) | Initial |
| [#1284 LP: Account page — wallet, corporate email, KYB documents hub](https://github.com/eq-lab/pipeline/issues/1284) | [1284-lp-account-page.md](./epic-1247/1284-lp-account-page.md) | Initial |
| [#1817 LP: Funding details modal — bank details and a fresh payment reference](https://github.com/eq-lab/pipeline/issues/1817) | [1817-funding-details-payment-reference.md](./epic-1247/1817-funding-details-payment-reference.md) | Amends #1283; amended by #1838 |
| [#1283 LP: Add Funds wire-transfer modal + bank-transfer home states](https://github.com/eq-lab/pipeline/issues/1283) | [1283-lp-add-funds.md](./epic-1247/1283-lp-add-funds.md) | Initial |
| [#1278 KYB: Company Docs step V1.0 redesign](https://github.com/eq-lab/pipeline/issues/1278) | [1278-kyb-company-docs-v1.md](./epic-1247/1278-kyb-company-docs-v1.md) | Initial |
| [#1362 LP: header Sign in / Sign up entry + signed-in state](https://github.com/eq-lab/pipeline/issues/1362) | [1362-header-auth-entry.md](./epic-1247/1362-header-auth-entry.md) | Initial |
| [#1408 Remove redundant Account review message](https://github.com/eq-lab/pipeline/issues/1408) | [1408-account-remove-review-message.md](./epic-1247/1408-account-remove-review-message.md) | Initial |
| [#1404 Submit LP for KYB review](https://github.com/eq-lab/pipeline/issues/1404) | [1404-lp-submit-review.md](./epic-1247/1404-lp-submit-review.md) | Initial |
| [#1401 Remove Account setup description](https://github.com/eq-lab/pipeline/issues/1401) | [1401-account-remove-setup-description.md](./epic-1247/1401-account-remove-setup-description.md) | Initial |
| [#1399 Account input borders](https://github.com/eq-lab/pipeline/issues/1399) | [1399-account-input-borders.md](./epic-1247/1399-account-input-borders.md) | Amended by #1715 |
| [#1396 KYB: account setup review confirmation](https://github.com/eq-lab/pipeline/issues/1396) | [1396-account-setup-review-modal.md](./epic-1247/1396-account-setup-review-modal.md) | Initial |
| [#1371 KYB: account setup and documents](https://github.com/eq-lab/pipeline/issues/1371) | [1371-account-setup-flow.md](./epic-1247/1371-account-setup-flow.md) | Initial |
| [#1368 Backend: wire SendGrid as the transactional email provider (OTP delivery)](https://github.com/eq-lab/pipeline/issues/1368) | [1368-sendgrid-email-delivery.md](./epic-1247/1368-sendgrid-email-delivery.md) | Initial |
| [#1572 Account setup modal: uncertain upload never discards the wrong staged file](https://github.com/eq-lab/pipeline/issues/1572) | [1572-company-docs-reconcile.md](./epic-1247/1572-company-docs-reconcile.md) | Initial |
| [#1346 Auth modals: validation reveals on blur only (BUG-20)](https://github.com/eq-lab/pipeline/issues/1346) | [1346-auth-blur-validation.md](./epic-1247/1346-auth-blur-validation.md) | Initial |
| [#1373 LP Account page: load and edit profile and documents from LP API](https://github.com/eq-lab/pipeline/issues/1373) | [1373-account-page-lp-api.md](./epic-1247/1373-account-page-lp-api.md) | Initial |
| [#1313 Backend: composite Total-Balance series for the LP home graph](https://github.com/eq-lab/pipeline/issues/1313) | [1313-composite-total-balance.md](./epic-1247/1313-composite-total-balance.md) | Initial |
| [#1865 Backend: index PLUSD token movements and serve the LP's PLUSD balance history](https://github.com/eq-lab/pipeline/issues/1865) | [1865-plusd-balance.md](./epic-1247/1865-plusd-balance.md) | Amends #1313 |
| [#1314 Backend: LP wire-ins on the activity feed](https://github.com/eq-lab/pipeline/issues/1314) | [1314-lp-wire-ins-activity.md](./epic-1247/1314-lp-wire-ins-activity.md) | Initial |
| [#1839 Backend: match incoming wires to the LP by the issued payment reference](https://github.com/eq-lab/pipeline/issues/1839) | [1839-match-wires-by-payment-reference.md](./epic-1247/1839-match-wires-by-payment-reference.md) | Initial |
| [#1878 Backend: seed per-holder PLUSD balances (Stellar SAC) so plusd_balance can be enabled on testnet / mainnet](https://github.com/eq-lab/pipeline/issues/1878) | [1878-plusd-balance-seed.md](./epic-1247/1878-plusd-balance-seed.md) | Amends #1865 |
| [#1361 KYB auth: surface Turnstile load failures and auto-resend errors](https://github.com/eq-lab/pipeline/issues/1361) | [1361-kyb-auth-captcha-errors.md](./epic-1247/1361-kyb-auth-captcha-errors.md) | Initial |
| [#1442 OTP: a rejected code stays on screen and clears when you edit it](https://github.com/eq-lab/pipeline/issues/1442) | [1442-otp-error-edit.md](./epic-1247/1442-otp-error-edit.md) | Initial |
| [#1473 Session expiry: sign the LP out when the token lapses](https://github.com/eq-lab/pipeline/issues/1473) | [1473-session-expiry.md](./epic-1247/1473-session-expiry.md) | Initial |
| [#1815 Backend: GET /v1/lps/me/payment-details](https://github.com/eq-lab/pipeline/issues/1815) | [1815-lp-payment-details.md](./epic-1247/1815-lp-payment-details.md) | Amended by #1838 |
| [#1285 Backend: serve the LP's pending bank deposits on GET /v1/lps/me](https://github.com/eq-lab/pipeline/issues/1285) | [1285-lp-pending-bank-deposits.md](./epic-1247/1285-lp-pending-bank-deposits.md) | Initial |
| [#1359 KYB: wire Forgot Password screen to backend reset](https://github.com/eq-lab/pipeline/issues/1359) | [1359-forgot-password-wiring.md](./epic-1247/1359-forgot-password-wiring.md) | Initial |
| [#1553 Account: Log Out also disconnects the connected wallet](https://github.com/eq-lab/pipeline/issues/1553) | [1553-logout-disconnects-wallet.md](./epic-1247/1553-logout-disconnects-wallet.md) | Initial |
| [#1813 LP: connecting a wallet links it to the LP record](https://github.com/eq-lab/pipeline/issues/1813) | [1813-link-wallet-address.md](./epic-1247/1813-link-wallet-address.md) | Superseded by #1825 (auto-link removed; linking is signed and user-initiated) |
| [#1824 Backend: signed settlement-address linking (Stellar + EVM) + chain-aware payment-details](https://github.com/eq-lab/pipeline/issues/1824) | [1824-signed-settlement-address.md](./epic-1247/1824-signed-settlement-address.md) | Initial |
| [#1831 Backend: let an LP change its linked settlement address at any time (including after KYB Passed)](https://github.com/eq-lab/pipeline/issues/1831) | [1831-relink-settlement-address.md](./epic-1247/1831-relink-settlement-address.md) | Initial |
| [#1825 LP: link the settlement address by signing a challenge (Stellar + EVM)](https://github.com/eq-lab/pipeline/issues/1825) | [1825-signed-settlement-link-ui.md](./epic-1247/1825-signed-settlement-link-ui.md) | Initial |
| [#1849 LP: link a Stellar C… contract address or a separate signer as the settlement address](https://github.com/eq-lab/pipeline/issues/1849) | [1849-settlement-address-signer.md](./epic-1247/1849-settlement-address-signer.md) | Initial |
| [#1848 LP app: one source of wallet precedence](https://github.com/eq-lab/pipeline/issues/1848) | [1848-wallet-precedence.md](./epic-1247/1848-wallet-precedence.md) | Initial |
| [#1901 LP: Account wallet card — Connect Wallet continues into linking the wallet as the settlement address](https://github.com/eq-lab/pipeline/issues/1901) | [1901-account-connect-then-link.md](./epic-1247/1901-account-connect-then-link.md) | Initial |
| [#1847 LP app: move wagmi useSignMessage out of the shared useEvmWallet into a dedicated useEvmSignMessage](https://github.com/eq-lab/pipeline/issues/1847) | [1847-evm-sign-message-hook.md](./epic-1247/1847-evm-sign-message-hook.md) | Initial |

---

## Epic #1269 — Trustee LP Counterparties

| Issue | Doc | Status |
| --- | --- | --- |
| [#1271 Trustee: LP detail and KYB review](https://github.com/eq-lab/pipeline/issues/1271) | [1271-trustee-lp-review.md](./epic-1269/1271-trustee-lp-review.md) | Initial |
| [#1270 Trustee: LP Counterparties menu item + list table](https://github.com/eq-lab/pipeline/issues/1270) | [1270-trustee-lp-counterparties.md](./epic-1269/1270-trustee-lp-counterparties.md) | Initial |
| [#1413 Backend: per-LP bank deposits](https://github.com/eq-lab/pipeline/issues/1413) | [1413-lp-bank-deposits.md](./epic-1269/1413-lp-bank-deposits.md) | Initial |
| [#1449 Trustee: mint the PLUSD leg of an LP bank deposit](https://github.com/eq-lab/pipeline/issues/1449) | [1449-trustee-mint-bank-deposit.md](./epic-1269/1449-trustee-mint-bank-deposit.md) | Initial |
| [#1453 Trustee: align the LP counterparty detail page with the Loan detail conventions](https://github.com/eq-lab/pipeline/issues/1453) | [1453-lp-detail-loan-conventions.md](./epic-1269/1453-lp-detail-loan-conventions.md) | Initial |
| [#1826 Trustee: show both LP settlement addresses and mint each deposit to the address for its chain](https://github.com/eq-lab/pipeline/issues/1826) | [1826-trustee-settlement-addresses.md](./epic-1269/1826-trustee-settlement-addresses.md) | Initial |

---

## Epic #1376 — KYB review lifecycle

| Issue | Doc | Status |
| --- | --- | --- |
| [#1715 LP: Country as a searchable select with flags](https://github.com/eq-lab/pipeline/issues/1715) | [1715-country-select.md](./epic-1376/1715-country-select.md) | Initial |
| [#1380 Backend: enforce accounts.status = 'Suspended' in authorization](https://github.com/eq-lab/pipeline/issues/1380) | [1380-enforce-account-suspension.md](./epic-1376/1380-enforce-account-suspension.md) | Initial |
| [#1379 Backend: ungate POST /v1/lps/me/link-address from kyb_status](https://github.com/eq-lab/pipeline/issues/1379) | [1379-ungate-link-address.md](./epic-1376/1379-ungate-link-address.md) | Superseded (endpoint removed, #1824) |
| [#1274 Backend: KYB state machine — submit for review + trustee verdict endpoints](https://github.com/eq-lab/pipeline/issues/1274) | [1274-kyb-state-machine.md](./epic-1376/1274-kyb-state-machine.md) | Initial |
| [#1377 Backend: notify_on_review flag on POST /v1/lps/me + narrowed write freeze](https://github.com/eq-lab/pipeline/issues/1377) | [1377-notify-on-review.md](./epic-1376/1377-notify-on-review.md) | Initial |
| [#1378 Backend: KYB decision emails to the LP](https://github.com/eq-lab/pipeline/issues/1378) | [1378-kyb-decision-emails.md](./epic-1376/1378-kyb-decision-emails.md) | Initial |
| [Epic #1376 KYB review lifecycle](https://github.com/eq-lab/pipeline/issues/1376) | [verification-runbook.md](./epic-1376/verification-runbook.md) | Initial |

---

## Epic #1419 — LP home screen states

| Issue | Doc | Status |
| --- | --- | --- |
| [#1421 Home state 1: zero state — not signed in, no account, wallet not connected](https://github.com/eq-lab/pipeline/issues/1421) | [1421-home-zero-state.md](./epic-1419/1421-home-zero-state.md) | Initial |
| [#1422 Home state 2: account created but not verified, wallet not connected](https://github.com/eq-lab/pipeline/issues/1422) | [1422-home-unverified-state.md](./epic-1419/1422-home-unverified-state.md) | Initial |
| [#1423 Home state 3: wallet connected, PLUSD = 0, sPLUSD = 0, KYB verification pending](https://github.com/eq-lab/pipeline/issues/1423) | [1423-home-kyb-pending-state.md](./epic-1419/1423-home-kyb-pending-state.md) | Initial |
| [#1424 Home state 4: wallet connected, PLUSD > 0, sPLUSD = 0, KYB passed, bank transfer unlocked](https://github.com/eq-lab/pipeline/issues/1424) | [1424-home-plusd-held-state.md](./epic-1419/1424-home-plusd-held-state.md) | Initial |
| [#1429 Account-setup modal reopens on every page refresh after the LP dismissed it](https://github.com/eq-lab/pipeline/issues/1429) | [1429-account-setup-dismissal-persistence.md](./epic-1419/1429-account-setup-dismissal-persistence.md) | Initial |
| [#1430 AddUsdCard verify variant: illustration anchoring and card height do not match Figma 6701:97695](https://github.com/eq-lab/pipeline/issues/1430) | [1430-addusdcard-verify-illustration-anchor.md](./epic-1419/1430-addusdcard-verify-illustration-anchor.md) | Initial |
| [#1426 Home state 6: KYB not verified due to a problem](https://github.com/eq-lab/pipeline/issues/1426) | [1426-home-kyb-problem-state.md](./epic-1419/1426-home-kyb-problem-state.md) | Initial |
| [#1458 Header + Account: wallet connected without a session shows the account icon; Account page wallet-only variant with Add email and Disconnect](https://github.com/eq-lab/pipeline/issues/1458) | [1458-wallet-only-account.md](./epic-1419/1458-wallet-only-account.md) | Initial |
| [#1459 Add email screen for a wallet-connected visitor — email + password, then OTP, then session](https://github.com/eq-lab/pipeline/issues/1459) | [1459-add-email-screen.md](./epic-1419/1459-add-email-screen.md) | Initial |
| [#2054 Add email screen: 'Already have an account? Sign in' link for visitors who already have an email account](https://github.com/eq-lab/pipeline/issues/2054) | [2054-add-email-sign-in-link.md](./epic-1419/2054-add-email-sign-in-link.md) | Initial |
| [#1460 Home state 7: wallet connected, not signed in, PLUSD = 0, sPLUSD = 0](https://github.com/eq-lab/pipeline/issues/1460) | [1460-home-wallet-only-state.md](./epic-1419/1460-home-wallet-only-state.md) | Initial |
| [#1475 Account page opens on the connected wallet's tab; LP home heading reads "Welcome back" whenever the header shows the account icon](https://github.com/eq-lab/pipeline/issues/1475) | [1475-account-entry-tab-welcome-back.md](./epic-1419/1475-account-entry-tab-welcome-back.md) | Initial |
| [#1577 Home: collapse the desktop home-grid branches into one shared layout](https://github.com/eq-lab/pipeline/issues/1577) | [1577-home-grid-shared-layout.md](./epic-1419/1577-home-grid-shared-layout.md) | Initial |
| [#1576 Home: loading state while GET /v1/lps/me is in flight](https://github.com/eq-lab/pipeline/issues/1576) | [1576-home-loading-state.md](./epic-1419/1576-home-loading-state.md) | Initial |
| [#1819 Home: show the "Transfers unlocked / Add Funds" card for every signed-in, wallet-connected, KYB-passed LP](https://github.com/eq-lab/pipeline/issues/1819) | [1819-home-passed-unlocked-card.md](./epic-1419/1819-home-passed-unlocked-card.md) | Initial |
| [#2057 Home: Total Balance headline and graph on the served composite total_balance](https://github.com/eq-lab/pipeline/issues/2057) | [2057-home-composite-total-balance.md](./epic-1419/2057-home-composite-total-balance.md) | Initial |
| [#1465 Suspended (KYB-rejected) account: sign-in shows the 403 error; an already signed-in LP is signed out](https://github.com/eq-lab/pipeline/issues/1465) | [1465-suspended-account-signout.md](./epic-1419/1465-suspended-account-signout.md) | Amended by #1473 |
| [#1837 AddEmailModal async-submit test is deterministic](https://github.com/eq-lab/pipeline/issues/1837) | [1837-add-email-modal-flaky-test.md](./epic-1419/1837-add-email-modal-flaky-test.md) | Initial |

---

## Epic #1431 — Realign the indexer to the reworked LoanRegistry contracts

| Issue | Doc | Status |
| --- | --- | --- |
| [#1432 Indexer: realign the shared loan-data model to the reworked contracts](https://github.com/eq-lab/pipeline/issues/1432) | [1432-shared-loan-data-model.md](./epic-1431/1432-shared-loan-data-model.md) | Initial |
| [#1433 Stellar indexer: realign parsers to the reworked LoanRegistry contracts](https://github.com/eq-lab/pipeline/issues/1433) | [1433-stellar-loan-parsers-realignment.md](./epic-1431/1433-stellar-loan-parsers-realignment.md) | Initial |
| [#1434 EVM indexer: realign parsers and reader to post-rework pipeline-contracts, add the Minter group](https://github.com/eq-lab/pipeline/issues/1434) | [1434-evm-loan-parsers-realignment.md](./epic-1431/1434-evm-loan-parsers-realignment.md) | Initial |

---

## Epic #1494 — EVM support for the LP app

| Issue | Doc | Status |
| --- | --- | --- |
| [#1332 Delete dead evm/WalletGateContext.ts legacy no-arg openGate variant](https://github.com/eq-lab/pipeline/issues/1332) | [1332-delete-dead-evm-wallet-gate-context.md](./epic-1494/1332-delete-dead-evm-wallet-gate-context.md) | Initial |
| [#1496 EVM claim vouchers: send chain_id from useDepositVoucher and useWithdrawalVoucher](https://github.com/eq-lab/pipeline/issues/1496) | [1496-evm-voucher-chain-id.md](./epic-1494/1496-evm-voucher-chain-id.md) | Initial |
| [#1498 Stats, home strip, dashboard and withdrawal-queue hooks follow the active chain](https://github.com/eq-lab/pipeline/issues/1498) | [1498-stats-follow-active-chain.md](./epic-1494/1498-stats-follow-active-chain.md) | Initial |
| [#1512 Account: single connected wallet — remove the Ethereum/Stellar tabs](https://github.com/eq-lab/pipeline/issues/1512) | [1512-single-connected-wallet.md](./epic-1494/1512-single-connected-wallet.md) | Initial |
| [#1605 LP: explicit state when the active chain isn't served by the API](https://github.com/eq-lab/pipeline/issues/1605) | [1605-lp-chain-not-served.md](./epic-1494/1605-lp-chain-not-served.md) | Initial |
| [#1497 EVM chain registry: mainnet + Hoodi, wrong-network switch, EVM identity in the network switcher](https://github.com/eq-lab/pipeline/issues/1497) | [1497-evm-chain-registry.md](./epic-1494/1497-evm-chain-registry.md) | Initial |

---

## Epic #1478 — Index the remaining contract events

| Issue | Doc | Status |
| --- | --- | --- |
| [#1480 Stellar indexer: index the remaining minter cash events](https://github.com/eq-lab/pipeline/issues/1480) | [1480-stellar-minter-cash-events.md](./epic-1478/1480-stellar-minter-cash-events.md) | Initial |
| [#1481 Stellar indexer: index collateral-registry events](https://github.com/eq-lab/pipeline/issues/1481) | [1481-stellar-collateral-registry-events.md](./epic-1478/1481-stellar-collateral-registry-events.md) | Initial |
| [#1482 Stellar indexer: index deal-token-factory events and DEBT/CARGO token movements](https://github.com/eq-lab/pipeline/issues/1482) | [1482-stellar-deal-token-factory-events.md](./epic-1478/1482-stellar-deal-token-factory-events.md) | Initial |
| [#1483 EVM indexer: index the remaining Minter cash events](https://github.com/eq-lab/pipeline/issues/1483) | [1483-evm-minter-cash-events.md](./epic-1478/1483-evm-minter-cash-events.md) | Initial |
| [#1484 EVM indexer: index collateral-registry events](https://github.com/eq-lab/pipeline/issues/1484) | [1484-evm-collateral-registry-events.md](./epic-1478/1484-evm-collateral-registry-events.md) | Initial |
| [#1485 EVM indexer: index DealTokenFactory events and DealToken Transfer](https://github.com/eq-lab/pipeline/issues/1485) | [1485-evm-deal-token-factory-events.md](./epic-1478/1485-evm-deal-token-factory-events.md) | Initial |

---

## Epic #1520 — Loan Book readers follow the indexed params shape

| Issue | Doc | Status |
| --- | --- | --- |
| [#1523 LoanBook readers: read loan-event fields from params.event (watchlist, economics epochs)](https://github.com/eq-lab/pipeline/issues/1523) | [1523-loanbook-readers-params-event.md](./epic-1520/1523-loanbook-readers-params-event.md) | Initial |
| [#1524 LoanBook readers: outstanding = disbursed − repaid − written_down; waterfall honours interest_adjustment](https://github.com/eq-lab/pipeline/issues/1524) | [1524-loanbook-outstanding.md](./epic-1520/1524-loanbook-outstanding.md) | Initial |
| [#1525 LoanBook financials: per-loan minted yield from CashRepaid (YieldMinted is no longer indexed)](https://github.com/eq-lab/pipeline/issues/1525) | [1525-loanbook-minted-yield.md](./epic-1520/1525-loanbook-minted-yield.md) | Initial |
| [#1526 LoanBook readers: scope loan snapshot queries to the configured LoanRegistry address](https://github.com/eq-lab/pipeline/issues/1526) | [1526-loanbook-registry-scope.md](./epic-1520/1526-loanbook-registry-scope.md) | Initial |

---

## Epic #1521 — LoanBook API: multi-chain

| Issue | Doc | Status |
| --- | --- | --- |
| [#1528 LoanBook API: chain parameter foundation](https://github.com/eq-lab/pipeline/issues/1528) | [1528-loanbook-chain-param.md](./epic-1521/1528-loanbook-chain-param.md) | Initial |
| [#1529 LoanBook API: submissions carry a target chain](https://github.com/eq-lab/pipeline/issues/1529) | [1529-submissions-target-chain.md](./epic-1521/1529-submissions-target-chain.md) | Initial |
| [#1530 LoanBook API: GET /v1/loan-book across all chains](https://github.com/eq-lab/pipeline/issues/1530) | [1530-loan-book-all-chains.md](./epic-1521/1530-loan-book-all-chains.md) | Initial |
| [#1531 LoanBook API: per-loan endpoints require chain_id](https://github.com/eq-lab/pipeline/issues/1531) | [1531-per-loan-chain-required.md](./epic-1521/1531-per-loan-chain-required.md) | Initial |
| [#1536 Trustee: loan submission form selects the target chain](https://github.com/eq-lab/pipeline/issues/1536) | [1536-trustee-submission-target-chain.md](./epic-1521/1536-trustee-submission-target-chain.md) | Initial |
| [#1537 Trustee: loan book across all chains; per-loan calls send the loan's own chain_id](https://github.com/eq-lab/pipeline/issues/1537) | [1537-trustee-loan-book-all-chains.md](./epic-1521/1537-trustee-loan-book-all-chains.md) | Initial |
| [#1559 Wallet auth: chain_id is required on challenge and verify](https://github.com/eq-lab/pipeline/issues/1559) | [1559-auth-chain-required.md](./epic-1521/1559-auth-chain-required.md) | Initial |
| [#1563 Vouchers API: deposit/withdrawal vouchers require a configured chain_id](https://github.com/eq-lab/pipeline/issues/1563) | [1563-vouchers-chain-required.md](./epic-1521/1563-vouchers-chain-required.md) | Initial |
| [#1565 Analytics, PnL, Positions API: chain_id handling for multi-chain](https://github.com/eq-lab/pipeline/issues/1565) | [1565-analytics-pnl-positions-chain.md](./epic-1521/1565-analytics-pnl-positions-chain.md) | Initial |
| [#1567 LP: activity feed scoped to the active wallet view's chain](https://github.com/eq-lab/pipeline/issues/1567) | [1567-activity-feed-chain-scope.md](./epic-1521/1567-activity-feed-chain-scope.md) | Initial |
| [#1624 Trustee: Close loan stays disabled after a shortfall repayment](https://github.com/eq-lab/pipeline/issues/1624) | [1624-close-loan-shortfall-gate.md](./epic-1521/1624-close-loan-shortfall-gate.md) | Initial |
| [#1568 Trustee: wallet auth always sends chain_id; clear error for an unsupported network](https://github.com/eq-lab/pipeline/issues/1568) | [1568-trustee-auth-chain-required.md](./epic-1521/1568-trustee-auth-chain-required.md) | Initial |
| [#1583 Stats, Prices, Vaults, Yield API: chain_id handling for multi-chain](https://github.com/eq-lab/pipeline/issues/1583) | [1583-stats-prices-vaults-yield-chain.md](./epic-1521/1583-stats-prices-vaults-yield-chain.md) | Initial |
| [#1599 Trustee: audit log across all chains with a chain column; reference as the loan name](https://github.com/eq-lab/pipeline/issues/1599) | [1599-trustee-audit-log-all-chains.md](./epic-1521/1599-trustee-audit-log-all-chains.md) | Initial |
| [#1600 Trustee: the Withdrawal Queue tab's chain scope is explicit](https://github.com/eq-lab/pipeline/issues/1600) | [1600-trustee-withdrawal-queue-chain-scope.md](./epic-1521/1600-trustee-withdrawal-queue-chain-scope.md) | Initial |
| [#1601 Trustee: the Capital Allocation card follows the signed-in chain](https://github.com/eq-lab/pipeline/issues/1601) | [1601-trustee-capital-allocation-chain-scope.md](./epic-1521/1601-trustee-capital-allocation-chain-scope.md) | Initial |
| [#1669 Trustee: the On/Off-ramp tab follows the signed-in chain](https://github.com/eq-lab/pipeline/issues/1669) | [1669-trustee-ramp-chain-scope.md](./epic-1521/1669-trustee-ramp-chain-scope.md) | Initial |
| [#1602 Trustee: clear copy for unknown/missing chain_id 400s](https://github.com/eq-lab/pipeline/issues/1602) | [1602-trustee-chain-id-400-copy.md](./epic-1521/1602-trustee-chain-id-400-copy.md) | Initial |
| [#1603 Trustee: waterfall preview uses the loan's own chain decimals](https://github.com/eq-lab/pipeline/issues/1603) | [1603-trustee-waterfall-chain-decimals.md](./epic-1521/1603-trustee-waterfall-chain-decimals.md) | Initial |
| [#1604 LP: API types, comments and README for the multi-chain contract](https://github.com/eq-lab/pipeline/issues/1604) | [1604-lp-multichain-api-types.md](./epic-1521/1604-lp-multichain-api-types.md) | Initial |
| [#1620 Loan submission economics are human-unit USDC, converted exactly at draw](https://github.com/eq-lab/pipeline/issues/1620) | [1620-submission-economics-units.md](./epic-1521/1620-submission-economics-units.md) | Initial |
| [#1625 Trustee: rollover rate parsed with parseInt (14.5 → 14 bps)](https://github.com/eq-lab/pipeline/issues/1625) | [1625-rollover-rate-units.md](./epic-1521/1625-rollover-rate-units.md) | Initial |
| [#1629 LP: portfolio chart plots the served sPLUSD value on a timestamp axis](https://github.com/eq-lab/pipeline/issues/1629) | [1629-lp-portfolio-chart-value.md](./epic-1521/1629-lp-portfolio-chart-value.md) | Initial |
| [#1658 LP: approve errors surfaced, requests invalidation + double-deposit guard, Stellar min_deposit from contract](https://github.com/eq-lab/pipeline/issues/1658) | [1658-lp-deposit-flow-fixes.md](./epic-1521/1658-lp-deposit-flow-fixes.md) | Initial |
| [#1628 LP: Max / % chips can exceed the balance; deposit has no balance check](https://github.com/eq-lab/pipeline/issues/1628) | [1628-amount-chips-balance-gate.md](./epic-1521/1628-amount-chips-balance-gate.md) | Initial |
| [#1626 Trustee: dates in local time, waterfall as_of at midnight, CCR trend start, compact formatter and other display fixes](https://github.com/eq-lab/pipeline/issues/1626) | [1626-trustee-display-fixes.md](./epic-1521/1626-trustee-display-fixes.md) | Initial |
| [#1627 LP: EVM PLUSD/sPLUSD assumed 18 decimals (they are 6)](https://github.com/eq-lab/pipeline/issues/1627) | [1627-evm-plusd-decimals.md](./epic-1521/1627-evm-plusd-decimals.md) | Initial |
| [#1623 Trustee: coupon covering principal goes to equity while the screen says it repays senior; loan can't be closed](https://github.com/eq-lab/pipeline/issues/1623) | [1623-coupon-principal-block.md](./epic-1521/1623-coupon-principal-block.md) | Initial |
| [#1622 Trustee: Record Coupon can submit a stale (pre-debounce) amount](https://github.com/eq-lab/pipeline/issues/1622) | [1622-record-coupon-stale-amount.md](./epic-1521/1622-record-coupon-stale-amount.md) | Initial |
| [#1595 Dashboard + AuditLog API: all-chains aggregation, CashRepaid yield, new indexer events in the audit feed](https://github.com/eq-lab/pipeline/issues/1595) | [1595-dashboard-auditlog-chain.md](./epic-1521/1595-dashboard-auditlog-chain.md) | Initial |
| [#1608 API: GET /v1/chains — expose the configured chains and their kind](https://github.com/eq-lab/pipeline/issues/1608) | [1608-chains-endpoint.md](./epic-1521/1608-chains-endpoint.md) | Initial |
| [#1609 Ramp + KYC API: migrate chain_id handling off the DEFAULT_CHAIN_ID fallback](https://github.com/eq-lab/pipeline/issues/1609) | [1609-ramp-kyc-chain.md](./epic-1521/1609-ramp-kyc-chain.md) | Initial |
| [#1621 Trustee: Update lifecycle silently resets a WatchList loan to Performing](https://github.com/eq-lab/pipeline/issues/1621) | [1621-lifecycle-status-default.md](./epic-1521/1621-lifecycle-status-default.md) | Initial |
| [#1661 Trustee: waterfall 422 (incomplete event history) and Default 400 show 'amount too high'](https://github.com/eq-lab/pipeline/issues/1661) | [1661-waterfall-error-mapping.md](./epic-1521/1661-waterfall-error-mapping.md) | Initial |
| [#1712 Trustee records repayments through Minter.repay, not LoanRegistry.record_payment](https://github.com/eq-lab/pipeline/issues/1712) | [1712-trustee-repay-via-minter.md](./epic-1521/1712-trustee-repay-via-minter.md) | Initial |
| [#1711 Trustee + wallet-connect: Minter reverse_repay / repay bindings and loan repayment recovery UI](https://github.com/eq-lab/pipeline/issues/1711) | [1711-repayment-recovery.md](./epic-1521/1711-repayment-recovery.md) | Initial |
| [#1773 Trustee: reversal effects name the capital wallet, not the treasury](https://github.com/eq-lab/pipeline/issues/1773) | [1773-capital-wallet-fee-shares-label.md](./epic-1521/1773-capital-wallet-fee-shares-label.md) | Initial |
| [#1731 Trustee (staging): white screen after wallet sign-in and after logout](https://github.com/eq-lab/pipeline/issues/1731) | [1731-trustee-auth-transition-white-screen.md](./epic-1521/1731-trustee-auth-transition-white-screen.md) | Initial |
| [#1749 Trustee: remove the /sign-in URL layer](https://github.com/eq-lab/pipeline/issues/1749) | [1749-remove-sign-in-url-layer.md](./epic-1521/1749-remove-sign-in-url-layer.md) | Initial |
| [#1667 Trustee: hide target-chain options the API does not serve](https://github.com/eq-lab/pipeline/issues/1667) | [1667-trustee-served-chains.md](./epic-1521/1667-trustee-served-chains.md) | Initial |
| [#1573 Trustee: EVM draw_loan path so Approve works for EVM-targeted submissions](https://github.com/eq-lab/pipeline/issues/1573) | [1573-trustee-evm-draw-loan.md](./epic-1521/1573-trustee-evm-draw-loan.md) | Initial |
| [#1574 Trustee: EVM write paths for rollover / update lifecycle / record payment / close loan (TD-152)](https://github.com/eq-lab/pipeline/issues/1574) | [1574-trustee-evm-lifecycle-writes.md](./epic-1521/1574-trustee-evm-lifecycle-writes.md) | Initial |

---

## Epic #1795 — Align the apps with the user docs

| Issue | Doc | Status |
| --- | --- | --- |
| [#1760 LP: fetch a fresh voucher once the served deadline has passed](https://github.com/eq-lab/pipeline/issues/1760) | [1760-fresh-voucher-after-deadline.md](./epic-1795/1760-fresh-voucher-after-deadline.md) | Initial |
| [#1761 Trustee: Risk Council pages on the AccessManager model](https://github.com/eq-lab/pipeline/issues/1761) | [1761-risk-council-access-manager.md](./epic-1795/1761-risk-council-access-manager.md) | Initial |
| [#1762 Trustee: Cash reporter gating and bank income booking](https://github.com/eq-lab/pipeline/issues/1762) | [1762-cash-reporter-bookings.md](./epic-1795/1762-cash-reporter-bookings.md) | Initial |
| [#1763 Trustee: escrowed incoming wires — list, assign to lender or return](https://github.com/eq-lab/pipeline/issues/1763) | [1763-trustee-escrowed-wires.md](./epic-1795/1763-trustee-escrowed-wires.md) | Initial |
| [#1764 Trustee: settle or cancel lender bank withdrawals with a pending wire-outs list](https://github.com/eq-lab/pipeline/issues/1764) | [1764-trustee-wire-outs.md](./epic-1795/1764-trustee-wire-outs.md) | Initial |
| [#1765 Trustee: book USDC/USD conversions and bank charges on-chain](https://github.com/eq-lab/pipeline/issues/1765) | [1765-trustee-conversions-bank-charges.md](./epic-1795/1765-trustee-conversions-bank-charges.md) | Initial |
| [#1766 Trustee: register the per-loan debt token (DealTokenFactory.register_deal) after loan creation](https://github.com/eq-lab/pipeline/issues/1766) | [1766-register-debt-token.md](./epic-1795/1766-register-debt-token.md) | Initial |
| [#1812 Backend: LP settlement bank account for bank wire-outs](https://github.com/eq-lab/pipeline/issues/1812) | [1812-lp-settlement-bank-account.md](./epic-1795/1812-lp-settlement-bank-account.md) | Initial |
| [#1885 LP: settlement bank account — capture in KYB / Account and masked view](https://github.com/eq-lab/pipeline/issues/1885) | [1885-lp-settlement-bank-account-ui.md](./epic-1795/1885-lp-settlement-bank-account-ui.md) | Initial |
| [#1886 Trustee: show the LP's settlement bank account on pending wire-outs and in LP detail / KYB review](https://github.com/eq-lab/pipeline/issues/1886) | [1886-trustee-settlement-bank-account.md](./epic-1795/1886-trustee-settlement-bank-account.md) | Initial |
| [#1888 Trustee: flaky test useRiskCouncilRelay > relays schedule and execute](https://github.com/eq-lab/pipeline/issues/1888) | [1888-flaky-risk-council-relay-test.md](./epic-1795/1888-flaky-risk-council-relay-test.md) | Initial |
| [#1858 Trustee: Risk Council security actions — set terms, resolve flag, release with consent, inspector panel (SecurityRegistry, scheduled 24 h)](https://github.com/eq-lab/pipeline/issues/1858) | [1858-risk-council-security-actions.md](./epic-1795/1858-risk-council-security-actions.md) | Initial |
| [#1767 Trustee: loan detail security registry card — cure period, margin call, security records and inspections](https://github.com/eq-lab/pipeline/issues/1767) | [1767-trustee-security-registry-card.md](./epic-1795/1767-trustee-security-registry-card.md) | Initial |
| [#1859 Trustee: price marks, extension consent and check coverage (SecurityRegistry revalue / record_extension_consent / check_coverage)](https://github.com/eq-lab/pipeline/issues/1859) | [1859-trustee-security-marks.md](./epic-1795/1859-trustee-security-marks.md) | Initial |
| [#1857 Trustee: inspections — enter, variances and flags (SecurityRegistry)](https://github.com/eq-lab/pipeline/issues/1857) | [1857-trustee-security-inspections.md](./epic-1795/1857-trustee-security-inspections.md) | Initial |
| [#1892 Trustee: EVM arm of debt-token registration (PipelineDealTokenFactory.registerDeal after drawLoan)](https://github.com/eq-lab/pipeline/issues/1892) | [1892-trustee-evm-register-deal.md](./epic-1795/1892-trustee-evm-register-deal.md) | Initial |
| [#1758 LP: default pockets — show each defaulted loan's pocket share and claimable recoveries, and claim them](https://github.com/eq-lab/pipeline/issues/1758) | [1758-default-pockets.md](./epic-1795/1758-default-pockets.md) | Initial |

---

## Epic #1776 — Stellar minter-era read models

| Issue | Doc | Status |
| --- | --- | --- |
| [#1788 Stellar DealTokenFactory: DEBT-only DealRegistered after contracts #38](https://github.com/eq-lab/pipeline/issues/1788) | [1788-stellar-debt-only-deal-registered.md](./epic-1776/1788-stellar-debt-only-deal-registered.md) | Initial |
| [#1789 Index the Stellar Pocket; pocket state in the loan book; recoveries in LP PnL and cumulative yield](https://github.com/eq-lab/pipeline/issues/1789) | [1789-stellar-pocket-indexing.md](./epic-1776/1789-stellar-pocket-indexing.md) | Initial |
| [#1791 Withdrawal queue: index the recovery rate; serve queue offsets, aggregates and rate-scaled USD](https://github.com/eq-lab/pipeline/issues/1791) | [1791-withdrawal-queue-recovery-rate.md](./epic-1776/1791-withdrawal-queue-recovery-rate.md) | Initial |
| [#1793 Delete the Stellar yield-mint relayer (Phase 4); rename yield_minter_id to minter_id](https://github.com/eq-lab/pipeline/issues/1793) | [1793-delete-stellar-yield-mint.md](./epic-1776/1793-delete-stellar-yield-mint.md) | Initial |
| [#1794 Stellar contract ids and signer roles synced with deployments #36 / #37](https://github.com/eq-lab/pipeline/issues/1794) | [1794-stellar-contract-ids-sync.md](./epic-1776/1794-stellar-contract-ids-sync.md) | Initial |
| [#1790 Minter cash book read model: wire-ins, wire-outs, ramps, bank_cash and in_flight from indexed events](https://github.com/eq-lab/pipeline/issues/1790) | [1790-minter-cash-book.md](./epic-1776/1790-minter-cash-book.md) | Initial |
| [#1792 Loan submission: data_room_id → borrower_ref and the HEAD draw_loan inputs](https://github.com/eq-lab/pipeline/issues/1792) | [1792-draw-loan-data-room-id.md](./epic-1776/1792-draw-loan-data-room-id.md) | Initial |
| [#1805 Trustee + wallet-connect: data_room_id field and the 2-arg draw_loan (borrower_ref)](https://github.com/eq-lab/pipeline/issues/1805) | [1805-trustee-draw-loan-borrower-ref.md](./epic-1776/1805-trustee-draw-loan-borrower-ref.md) | Initial |
| [#1893 Trustee: update_mutable sends the 3-arg layout, Update lifecycle works on Stellar](https://github.com/eq-lab/pipeline/issues/1893) | [1893-update-mutable-three-args.md](./epic-1776/1893-update-mutable-three-args.md) | Initial |
| [#1898 Trustee + wallet-connect: on-chain disbursement (Minter.disburse) so a drawn loan moves Approved → Performing](https://github.com/eq-lab/pipeline/issues/1898) | [1898-trustee-minter-disburse.md](./epic-1776/1898-trustee-minter-disburse.md) | Initial |
| [#1896 Trustee: Approve shows no 'View loan' link for loan id 0 (toLoanId drops 0)](https://github.com/eq-lab/pipeline/issues/1896) | [1896-loan-id-zero.md](./epic-1776/1896-loan-id-zero.md) | Initial |

---

## Epic #1775 — Stellar SecurityRegistry

| Issue | Doc | Status |
| --- | --- | --- |
| [#1779 Stellar SecurityRegistry indexer: events, record enrichment, projection tables](https://github.com/eq-lab/pipeline/issues/1779) | [1779-stellar-security-registry-indexer.md](./epic-1775/1779-stellar-security-registry-indexer.md) | Initial |
| [#1780 API: loan security state — terms, collateral value, debt, LTV, margin call, records](https://github.com/eq-lab/pipeline/issues/1780) | [1780-loan-security-state-api.md](./epic-1775/1780-loan-security-state-api.md) | Initial |
| [#1781 Audit log: SecurityRegistry events, legacy CollateralRegistry rows as history](https://github.com/eq-lab/pipeline/issues/1781) | [1781-security-registry-audit-log.md](./epic-1775/1781-security-registry-audit-log.md) | Initial |
| [#1783 Manual marks: suggested per-unit price and mark-due flags for the Trustee's revalue](https://github.com/eq-lab/pipeline/issues/1783) | [1783-manual-marks-suggested-price.md](./epic-1775/1783-manual-marks-suggested-price.md) | Initial |
| [#1786 Retire CCR figures on all chains — Phase 1: loan-book `ltv_bps`, `margin_call_open`, `price_stale`](https://github.com/eq-lab/pipeline/issues/1786) | [1786-retire-ccr.md](./epic-1775/1786-retire-ccr.md) | Initial |
| [#1906 Trustee: stop reading CCR (valuations, ccr-history, ccr_bps, initial_ccr) — use SecurityRegistry LTV on Stellar](https://github.com/eq-lab/pipeline/issues/1906) | [1906-trustee-stop-reading-ccr.md](./epic-1775/1906-trustee-stop-reading-ccr.md) | Initial |

---

## Epic #1920 — Risk Council scheduled operations from the chain

| Issue | Doc | Status |
| --- | --- | --- |
| [#1921 Stellar AccessManager indexer: scheduled / canceled / executed operations with args from the transaction](https://github.com/eq-lab/pipeline/issues/1921) | [1921-access-manager-indexer.md](./epic-1920/1921-access-manager-indexer.md) | Initial |
| [#1922 API: pending AccessManager operations inline in loan-book and loan security responses](https://github.com/eq-lab/pipeline/issues/1922) | [1922-pending-operations-api.md](./epic-1920/1922-pending-operations-api.md) | Initial |
| [#1923 Trustee: Risk Council security page — list pending operations and execute them with the scheduled args](https://github.com/eq-lab/pipeline/issues/1923) | [1923-rc-security-pending-ops.md](./epic-1920/1923-rc-security-pending-ops.md) | Initial |
| [#1924 Trustee: Risk Council hub and loan pages — pending operations from the API, execute from any session](https://github.com/eq-lab/pipeline/issues/1924) | [1924-rc-hub-pending-ops.md](./epic-1920/1924-rc-hub-pending-ops.md) | Initial |

---

## Epic #1937 — EVM parity

| Issue | Doc | Status |
| --- | --- | --- |
| [#1938 EVM SecurityRegistry indexer: records, terms, marks, margin calls, inspections (SecurityRegistry + RecordNft)](https://github.com/eq-lab/pipeline/issues/1938) | [1938-evm-security-registry-indexer.md](./epic-1937/1938-evm-security-registry-indexer.md) | Initial |
| [#1939 EVM AccessManager indexer: scheduled / canceled / executed operations with calldata](https://github.com/eq-lab/pipeline/issues/1939) | [1939-evm-access-manager-indexer.md](./epic-1937/1939-evm-access-manager-indexer.md) | Initial |
| [#1940 API: /security and loan-book LTV fields for EVM chains](https://github.com/eq-lab/pipeline/issues/1940) | [1940-evm-security-api.md](./epic-1937/1940-evm-security-api.md) | Initial |
| [#1941 API: pending_operations for EVM chains (calldata args)](https://github.com/eq-lab/pipeline/issues/1941) | [1941-evm-pending-operations-api.md](./epic-1937/1941-evm-pending-operations-api.md) | Initial |
| [#1942 Trustee: Risk Council security page and inspectors on EVM loans](https://github.com/eq-lab/pipeline/issues/1942) | [1942-trustee-evm-security-page.md](./epic-1937/1942-trustee-evm-security-page.md) | Initial |
| [#1943 Trustee: Risk Council hub, escalate, reterm, writedown and repayment recovery on EVM loans](https://github.com/eq-lab/pipeline/issues/1943) | [1943-trustee-evm-rc-pages.md](./epic-1937/1943-trustee-evm-rc-pages.md) | Initial |
| [#2070 EVM SecurityRegistry: support the deployed f92d719 ABI alongside 150631a (indexer + API)](https://github.com/eq-lab/pipeline/issues/2070) | [2070-evm-sr-dual-abi.md](./epic-1937/2070-evm-sr-dual-abi.md) | Initial |
| [#2074 Trustee: EVM repayment recovery list falls back to the legacy repayment() view](https://github.com/eq-lab/pipeline/issues/2074) | [2074-evm-recovery-legacy-view.md](./epic-1937/2074-evm-recovery-legacy-view.md) | Initial |
| [#2082 Trustee + wallet-connect: EVM setTerms for the deployed f92d719 SecurityRegistry (12-field Terms)](https://github.com/eq-lab/pipeline/issues/2082) | [2082-evm-setterms-f92d719.md](./epic-1937/2082-evm-setterms-f92d719.md) | Initial |

| [#2060 Trustee + wallet-connect: consolidate duplicated EVM preflight and helpers](https://github.com/eq-lab/pipeline/issues/2060) | [2060-evm-preflight-consolidation.md](./epic-1937/2060-evm-preflight-consolidation.md) | Initial |

## Epic #2029 — Frontend tech debt

| Issue | Doc | Status |
| --- | --- | --- |
| [#1329 Add a Foundation/Tokens Storybook story for design-token visual review](https://github.com/eq-lab/pipeline/issues/1329) | [1329-tokens-storybook-story.md](./epic-2029/1329-tokens-storybook-story.md) | Initial |
| [#2049 LP formatCompactUsd renders values just under a unit boundary as $1000.0K](https://github.com/eq-lab/pipeline/issues/2049) | [2049-compact-usd-rounding.md](./epic-2029/2049-compact-usd-rounding.md) | Initial |

## Epic #2129 — Math correctness

| Issue | Doc | Status |
| --- | --- | --- |
| [#1328 Normalize collateral asset and metal names](https://github.com/eq-lab/pipeline/issues/1328) | [1328-normalize-collateral-names.md](./epic-2129/1328-normalize-collateral-names.md) | Initial |
| [#2127 Trustee loan detail: Facility / disbursed and Facility / senior tiles show the wrong second value](https://github.com/eq-lab/pipeline/issues/2127) | [2127-trustee-facility-tiles.md](./epic-2129/2127-trustee-facility-tiles.md) | Initial |
| [#1593 Indexer (EVM): sPLUSD peer-to-peer transfers are not indexed as ShareTransfer](https://github.com/eq-lab/pipeline/issues/1593) | [1593-evm-splusd-share-transfers.md](./epic-2129/1593-evm-splusd-share-transfers.md) | Initial |
| [#1739 Stellar indexer: stalls past RPC retention, can skip a ledger behind a load-balanced RPC, no HTTP timeouts](https://github.com/eq-lab/pipeline/issues/1739) | [1739-stellar-indexer-cursor.md](./epic-2129/1739-stellar-indexer-cursor.md) | Initial |
| [#2128 LP Dashboard: Active Loans counts Closed/Default, Liquid Cover shows 0.0x on null liquid figures](https://github.com/eq-lab/pipeline/issues/2128) | [2128-lp-dashboard-active-loans.md](./epic-2129/2128-lp-dashboard-active-loans.md) | Initial |
| [#2125 Collateral valuation: StandardGoods multiplies a per-troy-oz price by tonnes](https://github.com/eq-lab/pipeline/issues/2125) | [2125-standard-goods-troy-oz.md](./epic-2129/2125-standard-goods-troy-oz.md) | Initial |
| [#2123 Waterfall: reject quotational offtaker overpayment like both contracts (OfftakerExceedsPrice)](https://github.com/eq-lab/pipeline/issues/2123) | [2123-waterfall-quotational-overpay.md](./epic-2129/2123-waterfall-quotational-overpay.md) | Initial |
| [#2124 Waterfall: interest leaks into principal/equity when the fee cap binds](https://github.com/eq-lab/pipeline/issues/2124) | [2124-waterfall-fee-cap-interest.md](./epic-2129/2124-waterfall-fee-cap-interest.md) | Initial |
| [#2145 Waterfall: offtaker ceiling reads the as_of snapshot, contracts check current totals (backdated as_of)](https://github.com/eq-lab/pipeline/issues/2145) | [2145-waterfall-backdated-ceiling.md](./epic-2129/2145-waterfall-backdated-ceiling.md) | Initial |
| [#1547 Waterfall: read max_fee_bps from the LoanRegistry instead of the assumed 5000](https://github.com/eq-lab/pipeline/issues/1547) | [1547-waterfall-max-fee-bps.md](./epic-2129/1547-waterfall-max-fee-bps.md) | Initial |
| [#2126 Loan readers floor 1e6 rates to whole bps, so the API under-proposes interest](https://github.com/eq-lab/pipeline/issues/2126) | [2126-full-precision-rates.md](./epic-2129/2126-full-precision-rates.md) | Initial |
