# Staking: sPLUSD Vault

## Overview

sPLUSD is an ERC-4626 yield-bearing vault whose underlying asset is PLUSD. Staking is a pure on-chain interaction between the LP and the vault contract; the relayer service is not involved in deposit or redemption. Yield accretes passively: the relayer service mints fresh PLUSD directly into the vault address as yield events settle, increasing `totalAssets` while `totalSupply` of sPLUSD shares stays constant, which raises the share price for all stakers.

The vault is **open to any PLUSD holder**. There is no whitelist check on sPLUSD deposit, redemption, or transfer. Compliance screening is enforced upstream at the PLUSD level via the transfer whitelist. On the way out of the vault, the PLUSD transfer reverts if the receiver is not whitelisted, re-engaging the compliance boundary at the point of delivery.

---

## Behavior

### Staking (Deposit)

1. The LP calls `PLUSD.approve(sPLUSDvault, amount)` to authorize the vault to pull PLUSD.
2. The LP calls `sPLUSD.deposit(assets, receiver)`. `receiver` is typically the LP's own address.
3. The vault transfers `assets` PLUSD from the caller into itself, computes the shares to issue, and mints sPLUSD shares to `receiver`.

Share calculation on deposit:

```
shares = assets * totalSupply / totalAssets    (if totalSupply > 0)
shares = assets                                 (on first deposit, 1:1)
```

Standard ERC-4626 rounding direction applies (round down on deposit to protect existing shareholders).

### First-Deposit Attack Mitigation

At vault deployment, a small amount of PLUSD ("dead shares") is minted into the vault by the deployer and the corresponding sPLUSD shares are sent to the zero address. This seeds `totalAssets` and `totalSupply` with non-zero values, preventing the inflation attack on the first real deposit.

### Yield Accretion

Yield is delivered to the vault via the YieldMinter mint paths (`mintLoanYield` for loan repayments, `mintTbillYield` for USYC NAV), which mint fresh PLUSD to the vault address. This increases `PLUSD.balanceOf(address(sPLUSDvault))`, which is exactly what `totalAssets()` returns. Because `totalSupply` of sPLUSD shares does not change, the share price (`totalAssets / totalSupply`) increases. All current stakers benefit proportionally without any action on their part.

Two yield sources feed into the vault this way:
- **Loan repayment yield**: the `senior_coupon_net` component of each settled repayment, minted after Trustee approves the split amounts via the Relayer API.
- **USYC NAV yield**: 70% of accrued USYC NAV appreciation, minted lazily on each sPLUSD stake/unstake event when NAV delta > 0.

Both mints require two independent EIP-712 signatures verified on-chain (Relayer ECDSA + custodian EIP-1271), plus the YieldMinter proxy holding the YIELD_MINTER role on PLUSD. Neither Relayer alone nor the custodian alone can mint yield PLUSD.

### Unstaking (Redemption)

1. The LP calls `sPLUSD.redeem(shares, receiver, owner)`. `receiver` and `owner` are typically the LP's own address.
2. The vault burns `shares` sPLUSD from `owner` and transfers the corresponding PLUSD amount — computed at the current exchange rate — to `receiver`.

PLUSD amount on redemption:

```
assets = shares * totalAssets / totalSupply
```

Standard ERC-4626 rounding direction applies (round down on redemption to protect the vault).

Unstaking is always available. There is no lock-up period, no queue, and no minimum hold time.

**WhitelistRegistry re-entry on redemption.** The PLUSD transfer inside `redeem` is subject to the PLUSD contract's `_update` hook. If `receiver` is not currently present on the WhitelistRegistry with a valid `approvedAt` inside the freshness window, the PLUSD transfer reverts and therefore the entire `redeem` call reverts at the PLUSD contract level, not at the vault level. This is by design. The vault itself does not perform a whitelist check. The PLUSD transfer hook enforces the compliance boundary.

### sPLUSD Is Open — No Whitelist Check

The sPLUSD vault does not consult the WhitelistRegistry on deposit, redemption, or transfer of sPLUSD shares. This is deliberate.

**Architectural principle.** Compliance screening is enforced at the point where USDC enters the protocol (deposit-triggered KYT in DepositManager, with a side-effect write to WhitelistRegistry on a clean result), and again at every transfer via PLUSD's `_update` hook. PLUSD can only exist in whitelisted addresses (compliance-screened lender wallets or approved DeFi venues). Any holder of PLUSD has therefore either passed KYT to receive it directly from a deposit-triggered mint, or received it from another whitelisted address through a transfer the PLUSD contract permitted. Staking PLUSD into sPLUSD requires only that the caller already holds PLUSD. The compliance check was performed when that PLUSD entered their address. No second screen is required at the vault.

This design enables DeFi composability. Third parties who acquire PLUSD through approved DeFi venues (specific Curve pools, Uniswap v4 pools, Aave markets added by the foundation multisig) can stake into sPLUSD and earn yield without undergoing Pipeline's direct onboarding. The protection of LP capital is not weakened, because the only way PLUSD enters circulation is through screened deposit mints, and every holder of PLUSD is either whitelisted or an approved venue. sPLUSD inherits this indirect compliance chain without imposing its own additional check.

On the way out, the chain re-engages: `redeem` delivers PLUSD, and PLUSD's transfer hook enforces the whitelist on the receiver. An sPLUSD holder whose redemption address is not whitelisted cannot convert their shares back to PLUSD.

---

## Headline APY

Issue #3046. The `/stake` headline reads `Earn <apy> p.a.`, where `<apy>` is the active chain's `/v1/stats` `apy`: the share-price return over the window, annualised linearly ([yield-apy-semantics.md](./yield-apy-semantics.md#v1stats-apy)). A fall in the share price is never shown as a rate to earn: when `apy` is negative the headline reads `Earn — p.a.` with an info tooltip saying the share price fell recently, for example because of a loan default. When `apy` is absent (under 7 days of price history) it reads `Earn — p.a.` without the tooltip.

A default lowers the share price once, at the carve-out into the Pocket. The write-down burn, the release of recovered funds and the holder's claim do not change it, so a recovered loss stays out of the APY and shows only in [Default pockets](#default-pockets).

---

## Default pockets

Sources: `user-docs/risks/default-management.md` (Recovery mechanics), `lenders/dashboard.md`. Issue #1758, epic #1795. When a loan defaults its outstanding moves out of the vault into a per-loan Pocket held for the sPLUSD holders at that moment; recovered proceeds are released there and each holder claims a share, repeatedly, as more is recovered. The LP app shows the pockets on `/stake` and lets the holder claim.

**Data sources.** Candidate loans: `GET /v1/loan-book?chain_id=<active>` rows with `status` `Default` or `Closed` (the response carries no closure reason, so Closed-by-maturity loans are dropped by the pocket read, not by status). Per candidate, three on-chain reads on the active chain (`useActiveChain()`, Stellar when no wallet is connected): `pocket`, `claimable`, `claimed`; the write is `claim`, signed by the connected wallet. Loan ids are `u32` on Stellar and `uint256` on EVM.

**Contract surface (verified 2026-12-23 against the stage deployments).**

| | EVM `PipelinePocket` (pipeline-contracts@0bbec7b `src/pocket/PocketUpgradeable.sol`, vendored in `packages/shared/vendor/pipeline-contracts`) | Stellar Pocket (pipeline-stellar-contracts `contracts/pocket`) |
|---|---|---|
| Pocket | `pocket(uint256 loanId) -> PocketData` | `pocket(loan_id: u32) -> PocketData` |
| Claimable | `claimable(uint256 loanId, address holder) -> uint256` | `claimable(holder: Address, loan_id: u32) -> i128` |
| Claimed | `claimed(uint256 loanId, address holder) -> uint256` | `claimed(holder: Address, loan_id: u32) -> i128` |
| Claim | `claim(uint256 loanId) -> uint256 paid`, pays `msg.sender`, emits `Claimed(loanId, holder, paid)` | `claim(holder: Address, loan_id: u32) -> i128`, `holder.require_auth()` |
| No pocket | revert `PocketNotOpened(uint256)` (`snapshotBlock == 0`); `claimable` reverts too | `Error(Contract, #2)` (`NoPocket`) |

`PocketData` has the same fields on both chains (`snapshotBlock` / `snapshot_ledger`, `supplyAtSnapshot`, `held`, `reserved`, `releasedTotal`, `releasedPrincipal`, `burnedTotal`, `claimedTotal`): `held` still backs the loan's outstanding, `reserved` is repaid principal not yet released (younger defaults may still need it), `releasedTotal` is everything released to the snapshot holders (principal and recovery interest), `burnedTotal` is what write-downs and `cover` burned, `claimedTotal` what `claim` paid out. Only the EVM pocket reverts on the claimable read of a missing pocket; the Stellar card reads `claimable` / `claimed` only after `pocket` returned one.

**Pocket balance** is the PLUSD the Pocket still holds for the loan: `held + reserved + (releasedTotal − claimedTotal)` (`pocketBalance` in `packages/wallet-connect/src/pocketBalance.ts`). It equals the Pocket's PLUSD `balanceOf` when one pocket is open (stage Arbitrum loan 2: `releasedTotal` 1 000 000, `claimedTotal` 0, `balanceOf` 1 000 000). A burned pocket shows `0.00` (stage Arbitrum loan 1: `burnedTotal` 1 000 000, everything else 0). It is a sum of contract fields, not a share: what the wallet can take is always the contract's `claimable`.

**Rows (decision 2026-11-02, option a).** The Pocket exposes no per-holder share read, so the card lists every pocket that exists on the active chain, with the connected wallet's `claimable` and `claimed`; zeros show as `0.00`, rows are never hidden on zero, and no share or pro-rata is computed in the client. A loan whose `pocket(loan_id)` read fails with the not-found result is dropped; a pending or failed read keeps the row with "—".

**Visibility.** The "Default pockets" card renders below the stake / steps cards only when a wallet is connected on the active chain, the Pocket is configured for it, and at least one pocket row exists. It is absent when the chain is not served.

**Row.** "Loan #<id> · <borrower>", the commodity, then "Pocket balance", "Claimable", "Claimed", and a Claim button. Amounts are the raw on-chain values formatted with PLUSD decimals (7 on Stellar, the token's on EVM); "—" for any unavailable value.

**Claim.** Enabled only when `claimable` is known and greater than zero, no claim is in flight and (Stellar) the account does not need XLM funding. One claim at a time. On success: toast "Claimed <amount> PLUSD" (the returned amount on Stellar, the `Claimed` event's `paid` on EVM, else the pre-claim `claimable` read), then the pocket reads and the PLUSD balance refetch. A failure shows the mapped line with "View details" under the list and a danger toast.

**Config.** `VITE_STELLAR_POCKET_ID` and `VITE_EVM_POCKET_ADDRESS` (`.env.example`, `docker/frontend/entrypoint.sh`, `lib/env.ts`); empty or the zero address hides the card on that chain.

---

## API Contract

### sPLUSD (ERC-4626)

```solidity
function deposit(uint256 assets, address receiver) external returns (uint256 shares);
// Transfers `assets` PLUSD from msg.sender into the vault.
// Mints `shares` sPLUSD to `receiver`.
// shares = assets * totalSupply() / totalAssets()  (1:1 on first deposit)
// No whitelist check. Open to any PLUSD holder.

function redeem(uint256 shares, address receiver, address owner) external returns (uint256 assets);
// Burns `shares` sPLUSD from `owner`.
// Transfers `assets` PLUSD to `receiver`.
// assets = shares * totalAssets() / totalSupply()
// Reverts at the PLUSD level if receiver is not whitelisted (PLUSD._update hook).
// msg.sender must be owner or have sufficient allowance from owner.

function totalAssets() external view returns (uint256);
// Returns PLUSD.balanceOf(address(this)).
// Increases when the relayer mints fresh PLUSD into the vault address.
// Decreases when PLUSD is transferred out on redemption.

function pause() external;   // PAUSER role (GUARDIAN 2/5 Safe)
function unpause() external;  // PAUSER role
// Pause freezes all deposits and redemptions.
```

All other standard ERC-4626 / ERC-20 view functions (`convertToShares`, `convertToAssets`, `maxDeposit`, `previewDeposit`, `previewRedeem`, `balanceOf`, `totalSupply`, etc.) behave per the OpenZeppelin ERC-4626 implementation without modification.

---

## Data Model

The sPLUSD vault holds no custom on-chain state beyond the standard ERC-4626 / ERC-20 state. The economically relevant quantities are:

| Quantity | Derivation |
|---|---|
| Share price | `totalAssets() / totalSupply()` |
| LP's PLUSD value | `sPLUSD.balanceOf(lp) * totalAssets() / totalSupply()` |
| Yield accrued since stake | `currentValue - costBasis` (tracked per stake lot off-chain by the LP dashboard) |

### Vault deployment parameters

| Parameter | Value | Description |
|---|---|---|
| `asset` | PLUSD contract address | Underlying ERC-20 |
| Dead-shares seed | Small PLUSD amount (TBD at deployment) | Minted to vault, shares sent to `address(0)` to seed `totalAssets` and prevent inflation attack |

### Share-price sampling — Stellar/Soroban

On the Stellar chain, share prices are sampled from the `staked_pipeline_usd` (`FungibleVault`) contract at the **current** Soroban ledger every `CHAIN_<id>_STELLAR_PRICE_POLLER_POLL_INTERVAL_SECS` seconds (default 60s) by calling `convert_to_assets(10^decimals)` via `simulateTransaction`. The result is normalized and written to the same `share_prices` table the EVM price-poller uses, partitioned by `chain_id`.

Historical backfill is **not possible** on Soroban: the RPC exposes no historical-state replay. Downtime gaps appear as missing rows in `share_prices`; the existing `get_avg_prices` time-bucket aggregation tolerates sparse rows gracefully.

The vault sampled is the one named by `CHAIN_<id>_<TYPE>_PRICE_POLLER_STAKED_PLUSD_ADDRESS` (required, one sPLUSD vault per chain). At task start the poller reads the vault's and its asset's decimals from chain and upserts the row into `vaults` for the API; a failed bootstrap is retried every poll interval.

### Share-price sampling — EVM

On EVM chains the poller walks from its stored cursor to the chain head in steps of `CHAIN_<id>_EVM_PRICE_POLLER_BLOCK_INTERVAL` blocks (default 300), starting at `CHAIN_<id>_EVM_PRICE_POLLER_START_BLOCK` (falling back to `CHAIN_<id>_EVM_START_BLOCK`, then 0), calling `convertToAssets(10^decimals)` at each grid block and writing the result to `share_prices`. The vault address and decimals bootstrap work as on Stellar.

---

## Security Considerations

- **No custom vault logic.** sPLUSD is the OpenZeppelin ERC-4626 implementation without modification. Yield accretion requires no custom code; it is a natural consequence of minting PLUSD into the vault address. The audit surface is minimal.
- **Compliance re-entry on redemption.** The whitelist check on PLUSD transfer ensures that sPLUSD holders cannot deliver PLUSD to a non-whitelisted receiver. An attacker who obtains sPLUSD shares through an unrelated exploit cannot extract PLUSD to an unapproved address.
- **Two-party yield attestation.** Fresh PLUSD minted into the vault requires Relayer ECDSA + custodian EIP-1271 signatures verified on-chain in YieldMinter. A compromised Relayer yield-attestor key alone cannot mint yield — the custodian co-sig is an independent control. On the loan path the per-loan maturity-capped cap bounds the mint further.
- **Pause capability.** GUARDIAN 2/5 Safe can freeze all sPLUSD deposits and redemptions immediately, independent of the relayer service state.
- **Dead-shares seed.** Prevents the ERC-4626 inflation attack on the first depositor by ensuring `totalAssets` and `totalSupply` are non-zero at deployment.
- **Open transfer of sPLUSD.** Because sPLUSD has no whitelist check, it can be transferred freely between any addresses. This is intentional for DeFi composability. The risk is accepted because the compliance boundary is enforced at the PLUSD level on any conversion back to the underlying asset.
