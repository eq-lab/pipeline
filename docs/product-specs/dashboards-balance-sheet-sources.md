# Protocol Dashboard — Balance Sheet on-chain sources

Split out of [dashboards.md](./dashboards.md) (size limit). The REST `GET /v1/financial-position`
leaves `plusd_outstanding` and `liquid.cash_stablecoins` as `null`; the frontend fills them with
direct on-chain reads of the dashboard chain (the connected wallet's chain, else Stellar — see
[Chain scope](./dashboards.md#protocol-dashboard--header)).

## Balance sheet sources

**EVM sources (#1498).** Both are protocol reads, not wallet-gated, polled every 30 s, and
formatted with the token's live `decimals()` (never a hard-coded scale):

- **PLUSD outstanding** = `PLUSD.totalSupply()`, PLUSD resolved via `DepositManager.plUsd()`.
- **Cash — stablecoins (USDC)** = `USDC.balanceOf(wallet 1)`, USDC resolved via
  `DepositManager.usdc()`, wallet 1 from `VITE_EVM_CLEAN_WALLET_ADDRESS` (#2467). Backing counts only
  wallet 1 (clean funds, [deposit-routing.md](./deposit-routing.md)); the temporary deposit wallet
  (the `custodian()`) and wallet 2 (flagged) are not backing and are not read.
  `VITE_EVM_CLEAN_WALLET_ADDRESS` is required whenever the chain's DepositManager is set and must
  equal `CHAIN_<id>_DEPOSIT_ROUTING_CLEAN_WALLET`: the frontend container refuses to start without
  it (zero address included) and the dev server logs a console error (#2524). The row shows `—`
  only while loading or on a read failure.

A read that is unavailable (zero-address config, RPC error) renders `—`
for that row and never fails the panel; the row then counts as unsourced for the totals footnote.

**Stellar sources:**

- **PLUSD outstanding** (LIABILITY) — total PLUSD in circulation, read from Horizon:
  `GET /assets?asset_code=PLUSD&asset_issuer={plusdIssuerId}` → the sum of all `balances`,
  `contracts_amount` (e.g. PLUSD staked in the sPLUSD vault), `claimable_balances_amount` and
  `liquidity_pools_amount`.
  The PLUSD SAC has no Soroban `total_supply()` method; Horizon `/assets` is the only
  source. Returns a Horizon human-decimal string (no SAC bigint scaling). The `1:1
redeemable` caption is displayed on the PLUSD row. Configured via
  `VITE_STELLAR_PLUSD_ISSUER_ID`.
- **Cash — stablecoins (USDC)** (ASSET) — ONLY the USDC on wallet 1 (clean funds; the temporary
  deposit wallet and wallet 2 are not backing), read via a direct Soroban contract call:
  `usdc_SAC.balance(usdcCustodyId)`, where `usdcCustodyId` is `VITE_STELLAR_CLEAN_WALLET_ID` (#2467).
  Returns a raw i128 bigint at 7-decimal SAC scale; `sacRawToDisplay` converts to
  a human number before formatting. Sentinel guard: if the call returns i64 max
  (~9.2e18), the row renders `—` (issuer account guard). Configured via
  `VITE_STELLAR_USDC_ID` (SAC contract) and `VITE_STELLAR_CLEAN_WALLET_ID`
  (wallet 1 G-account). A missing wallet 1 is a startup error, not a `—` row (#2524).
- **USYC (Tokenized T-bills)** — the identity seam `convertUsycToUsdc` (1:1 stub)
  is in place; with no USYC holding configured, the row renders `—`.
- **Off-chain USD** — renders `—` (off-chain, no source).

Section totals are client-recomputed from sourced rows only (REST deployed/junior +
on-chain USDC/PLUSD). A muted footnote "Excludes assets pending a data source" is
shown while USYC and off-chain USD remain unsourced.
