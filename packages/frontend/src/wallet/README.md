# Wallet module

## Running the dev server

```bash
# From the repo root
yarn workspace @pipeline/frontend dev
```

The app is served at http://localhost:5173.

Copy `.env.example` to `.env` and fill in the values before starting:

```bash
cp .env.example .env
# edit VITE_WALLETCONNECT_PROJECT_ID and VITE_DEPOSIT_MANAGER_ADDRESS as needed
```

If you leave `VITE_DEPOSIT_MANAGER_ADDRESS` at the zero-address default or omit it, USDC
balance reads are skipped and the mock layer is the only way to display a
balance (see below).

---

All blockchain access in the app goes through this module. No other file may
import chain-specific libraries directly — the ESLint `no-restricted-imports`
rule enforces two independent boundaries:

- **EVM boundary**: `wagmi`, `viem`, `@reown/appkit`, and `@tanstack/react-query`
  are only importable from `src/wallet/evm/**` or `src/wallet/stellar/**`.
- **Stellar boundary**: `@creit.tech/stellar-wallets-kit` and
  `@stellar/stellar-sdk` are only importable from `src/wallet/stellar/**`.

## Public API

```ts
import {
  // Shared
  WalletGateProvider,
  // EVM namespace
  EvmWalletProvider,
  useEvmWallet,
  useEvmSignMessage,
  useEvmNetworkGuard,
  useEvmToken,
  useContractRead,
  useApproval,
  useDepositManagerAddresses,
  useDepositManagerMinDeposit,
  useRequestDeposit,
  useClaim,
  useRequestWithdrawal,
  useClaimWithdrawal,
  useStakedPlusdAsset,
  useStakedPlusdConvertToShares,
  useStakedPlusdConvertToAssets,
  useStake,
  useUnstake,
  // Stellar namespace
  StellarWalletProvider,
  useStellarWallet,
  isStellarSettlementAddress,
  useStellarToken,
  // View selection
  WalletViewProvider,
  useWalletView,
  walletPrecedence,
  // Utilities
  isMockKeyPresent,
} from "@/wallet";
```

### Shared terms gate

The `<WalletGateProvider>` renders the `FirstConnectionModal` terms attestation once
on the **first wallet connect of EITHER chain** (EVM or Stellar). Mount it above
both wallet providers in `main.tsx`:

```tsx
<WalletGateProvider>
  <EvmWalletProvider>
    <StellarWalletProvider>
      <RouterProvider router={router} />
    </StellarWalletProvider>
  </EvmWalletProvider>
</WalletGateProvider>
```

The gate persists a single chain-agnostic flag:

| Key                                 | Value    | Notes                                                      |
| ----------------------------------- | -------- | ---------------------------------------------------------- |
| `pipeline.wallet.termsAcknowledged` | `"true"` | Set once after the user clicks Continue in the terms modal |

**Migration from legacy address-scoped keys:** on first read, if the new flat
key is absent but a legacy `pipeline.wallet.termsAcknowledged.pending` or
address-scoped `pipeline.wallet.termsAcknowledged.<addr>` key is `"true"`, the
user is treated as already acknowledged and the flat key is back-filled.

The mock wallet paths (EVM and Stellar) bypass the gate as a dev affordance.

### `<EvmWalletProvider>`

Mount inside `<WalletGateProvider>` in `main.tsx`. Wires
`WagmiProvider` + `QueryClientProvider` and installs the same-tab localStorage
mock bridge (which covers ALL `pipeline.mock.*` keys, including Stellar).
Its wagmi config comes from `evm/config.ts`, which calls `createAppKit` once at
module load (so StrictMode's double mount does not init the modal twice), with
analytics, email, socials, swaps and onramp disabled.

### `useEvmWallet()`

```ts
const { address, isConnected, chainId, connect, disconnect } = useEvmWallet();
```

| Field          | Type                       | Description                                                                         |
| -------------- | -------------------------- | ----------------------------------------------------------------------------------- |
| `address`      | `0x${string} \| undefined` | Connected wallet address, or `undefined`                                            |
| `isConnected`  | `boolean`                  | True when a wallet is connected (or mocked)                                         |
| `chainId`      | `number \| undefined`      | Connected wallet's chain id (`useAccount().chainId`), `undefined` when disconnected |
| `connect()`    | `() => void`               | Opens the AppKit wallet modal                                                       |
| `disconnect()` | `() => void`               | Disconnects the wallet                                                              |

### `useEvmSignMessage()`

```ts
const { signMessage } = useEvmSignMessage();
```

| Field                            | Type                                                                    | Description                                                                                                                                                                    |
| -------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `signMessage(message, address?)` | `(message: string, address?: string) => Promise<{ signature: string }>` | EIP-191 `personal_sign` through wagmi `useSignMessage`; `address` pins the signing account (`account`); rejects on the mock path (`[wallet mock] signMessage is not mockable`) |

It is separate from `useEvmWallet` so the ~27 `useEvmWallet` consumers do not mount a wagmi mutation observer they
never use (#1847); the only consumer is `useSettlementAddressLink`. The Stellar `signMessage` stays on
`useStellarWallet` because the kit call carries no observer.

### `useEvmNetworkGuard()`

```ts
const {
  expectedChain,
  currentChainId,
  isWrongNetwork,
  wrongNetwork,
  switchNetwork,
  isSwitching,
  switchError,
} = useEvmNetworkGuard();
```

`isWrongNetwork` is true in the EVM view with a connected wallet on a chain other than
`VITE_EVM_CHAIN_ID` (`pipeline.mock.wallet.chainId` overrides the wallet's chain).
`switchNetwork()` calls wagmi `switchChain` (a `console.warn` only in mock mode). `wrongNetwork` is
the `{ chainName, switchNetwork, isSwitching, switchError }` view that `useDepositFlow` /
`useStakeFlow` expose to the steps card. `<EvmChainAutoSwitch />` (mounted once in `main.tsx`)
prompts the switch once per connection. Spec:
[`wallet-flows.md#wrong-network`](../../../../docs/frontend/wallet-flows.md#wrong-network).

### `useEvmToken({ token, spender? })`

```ts
const {
  decimals,
  symbol,
  balance,
  formattedBalance,
  refetchBalance,
  allowance,
  isSufficient,
  approve,
  approveData,
  isApprovePending,
  isApproveSuccess,
  refetchAllowance,
  isLoading,
  error,
} = useEvmToken({ token: "0x…", spender: "0x…" /* optional */ });
```

Bundles three ERC-20 reads for the connected wallet into one return value:
metadata (`decimals`, `symbol`), balance (`balanceOf(owner)`), and approval
(composed from `useApproval`). The approval fields are `undefined` / no-op
when `spender` is omitted.

**Parameters:**

| Parameter | Type                       | Description                                          |
| --------- | -------------------------- | ---------------------------------------------------- |
| `token`   | `0x${string}`              | ERC-20 token contract address (required)             |
| `spender` | `0x${string} \| undefined` | Optional — enables the approval branch when provided |

**Return fields:**

| Field              | Type                                         | Description                                                                                                                                       |
| ------------------ | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `decimals`         | `number \| undefined`                        | Token decimals from `decimals()`. Cached forever. `undefined` while loading.                                                                      |
| `symbol`           | `string \| undefined`                        | Token symbol from `symbol()`. Cached forever. `undefined` while loading.                                                                          |
| `balance`          | `bigint \| undefined`                        | Raw `balanceOf(owner)`. `undefined` when disconnected or loading.                                                                                 |
| `formattedBalance` | `string \| undefined`                        | Plain formatted number string (e.g. `"1,000.00"`). `undefined` while balance or decimals load.                                                    |
| `refetchBalance`   | `() => void`                                 | Re-reads `balanceOf(owner)`.                                                                                                                      |
| `allowance`        | `bigint \| undefined`                        | Current ERC-20 allowance. `undefined` when spender is omitted.                                                                                    |
| `isSufficient`     | `((amount: bigint) => boolean) \| undefined` | `allowance >= amount`. `undefined` when spender is omitted.                                                                                       |
| `approve`          | `((amount: bigint) => void) \| undefined`    | Triggers `approve(spender, amount)`. `undefined` when spender is omitted.                                                                         |
| `approveData`      | `{ hash: string } \| undefined`              | Populated after approve tx is broadcast. `undefined` when spender is omitted.                                                                     |
| `isApprovePending` | `boolean`                                    | `true` while approve tx is in flight.                                                                                                             |
| `isApproveSuccess` | `boolean`                                    | `true` once approve tx receipt is mined and status is `success` (receipt-gated, unlike `useRequestDeposit` / `useClaim` which fire on broadcast). |
| `refetchAllowance` | `(() => void) \| undefined`                  | Re-reads current allowance. `undefined` when spender is omitted.                                                                                  |
| `isLoading`        | `boolean`                                    | `true` when any underlying read is in flight.                                                                                                     |
| `error`            | `Error \| null`                              | First non-null error across all reads (approval error masked when spender is omitted).                                                            |
| `approveError`     | `Error \| null`                              | The approval hook's error only (`null` when spender is omitted); never carries balance / metadata read failures (#1658).                          |

### `useContractRead({ address, abi, functionName, args })`

Thin wrapper around wagmi's `useReadContract` that checks the mock layer
before delegating to the real read. Returns `{ data, isLoading, error }`.

### `useActiveChain()`

```ts
const { kind, chainId } = useActiveChain();
```

Chain for protocol-level reads (stats, TVL, APY, Protocol Dashboard, home exchange rate). EVM wallet
connected → `evm` / `ENV.EVM_CHAIN_ID`; Stellar wallet connected → `stellar` /
`ENV.STELLAR_CHAIN_ID`; none connected → `stellar` / `ENV.STELLAR_CHAIN_ID`. Derived from
`useEvmWallet().isConnected` / `useStellarWallet().isConnected`; `useWalletView().kind` only breaks a
both-connected tie. Spec: `docs/frontend/wallet-flows.md#active-chain-for-protocol-reads`.

### `useEvmPlusdTotalSupply()` / `useEvmUsdcCustodyBalance()`

```ts
const { data, isLoading, error } = useEvmPlusdTotalSupply({ enabled });
const { data, isLoading, error } = useEvmUsdcCustodyBalance({ enabled });
```

Protocol reads for the EVM balance sheet (not wallet-gated, polled every 30 s). `data` is a
human-decimal string via `formatUnits(raw, decimals())` with the token's live `decimals()`:
`PLUSD.totalSupply()` and `USDC.balanceOf(VITE_EVM_CLEAN_WALLET_ADDRESS)` (wallet 1, the only
backing; token addresses from `useDepositManagerAddresses()`). `VITE_EVM_CLEAN_WALLET_ADDRESS` is
required and must equal the chain's `CHAIN_<id>_DEPOSIT_ROUTING_CLEAN_WALLET`; a missing value is a
container startup error (dev server: console error), not a `—` row. `data` is `undefined` — never a
throw — for a missing token address or any read error. `enabled: false`
(default `true`) skips every RPC call.

### `useDepositManagerAddresses()`

```ts
const { plusd, usdc, isLoading, error } = useDepositManagerAddresses();
```

Reads `plUsd()` and `usdc()` from the DepositManager contract. Fetches once
per page lifetime (`staleTime: Infinity`). Returns `undefined` data when
`VITE_DEPOSIT_MANAGER_ADDRESS` is the zero address.

| Field       | Type                       | Description                                           |
| ----------- | -------------------------- | ----------------------------------------------------- |
| `plusd`     | `0x${string} \| undefined` | plUSD token address, or `undefined` if not configured |
| `usdc`      | `0x${string} \| undefined` | USDC token address, or `undefined` if not configured  |
| `isLoading` | `boolean`                  |                                                       |
| `error`     | `Error \| null`            |                                                       |

### `useDepositManagerMinDeposit()`

```ts
const { minDeposit, isLoading, error } = useDepositManagerMinDeposit();
```

Reads `minDeposit()` from the DepositManager contract. Fetches once per page
lifetime (`staleTime: Infinity`). Returns `minDeposit: undefined` when
`VITE_DEPOSIT_MANAGER_ADDRESS` is the zero address — no RPC call is made.

| Field        | Type                  | Description                                                   |
| ------------ | --------------------- | ------------------------------------------------------------- |
| `minDeposit` | `bigint \| undefined` | Minimum USDC amount accepted by `requestDeposit` (6 decimals) |
| `isLoading`  | `boolean`             |                                                               |
| `error`      | `Error \| null`       |                                                               |

### `useApproval({ token, spender })`

```ts
const {
  allowance,
  isSufficient,
  approve,
  data,
  isLoading,
  isPending,
  isSuccess,
  error,
  reset,
  refetch,
} = useApproval({ token, spender });
```

Reads `allowance(owner, spender)` on any ERC-20 token contract and exposes
`approve(spender, amount)` for the same pair. Token address and spender address
are parameters — nothing is hard-coded — so the same hook serves any
(token, spender) combination.

**Parameters:**

| Parameter | Type          | Description                      |
| --------- | ------------- | -------------------------------- |
| `token`   | `0x${string}` | ERC-20 token contract address    |
| `spender` | `0x${string}` | Spender address to check/approve |

**Return fields:**

| Field          | Type                            | Description                                                                                                                                                                                                   |
| -------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowance`    | `bigint \| undefined`           | Current allowance for `(owner=connected wallet, spender)`. `undefined` when disconnected, zero address, or loading.                                                                                           |
| `isSufficient` | `(amount: bigint) => boolean`   | Convenience check: `allowance >= amount`. Returns `false` when `allowance` is `undefined` (pessimistic).                                                                                                      |
| `approve`      | `(amount: bigint) => void`      | Triggers `approve(spender, amount)` on the token contract. No-op (sets `error`) when token/spender is zero or disconnected.                                                                                   |
| `data`         | `{ hash: string } \| undefined` | Populated after approve tx is broadcast.                                                                                                                                                                      |
| `isLoading`    | `boolean`                       | `true` while allowance read is in flight.                                                                                                                                                                     |
| `isPending`    | `boolean`                       | `true` from broadcast until the receipt is mined (real path), or while the mocked approve is settling (mock path).                                                                                            |
| `isSuccess`    | `boolean`                       | `true` once the approve tx receipt is mined with status `success` (receipt-gated). Mock path: `true` after mock approve settles. Note: differs from `useRequestDeposit` / `useClaim` which fire on broadcast. |
| `error`        | `Error \| null`                 | Read or write error; cleared by `reset()`.                                                                                                                                                                    |
| `reset`        | `() => void`                    | Clears `data`, `error`, and resets `isPending`/`isSuccess`.                                                                                                                                                   |
| `refetch`      | `() => void`                    | Re-reads current allowance. Called automatically after a successful approve. Note: external allowance changes are NOT auto-detected.                                                                          |

### `useRequestDeposit()`

```ts
const { write, data, isPending, isSuccess, error, reset } = useRequestDeposit();
write(amount); // amount: bigint (USDC, 6 decimals)
```

Write hook for `requestDeposit(uint256 amount)`. Returns a tx hash in `data.hash`
after broadcast and, once the receipt is mined, `data.requestId` decoded from the
`DepositRequested` event (log from the configured contract for the connected wallet); the
request id, amount and tx hash are also persisted as the EVM in-flight record
(`readInflightEvmRequest` / `writeInflightEvmRequest` / `clearInflightEvmRequest`, key
`pipeline.evm.deposit.inflight.<chainId>.<address>`). `useRequestWithdrawal` does the same with
`WithdrawalRequested` (`requestId`, `queued`; key `pipeline.evm.withdraw.inflight…`). When `VITE_DEPOSIT_MANAGER_ADDRESS` is zero, `write()` surfaces
`Error("DepositManager not configured")` without making an RPC call.

### `useClaim()`

```ts
const { write, data, isPending, isSuccess, error, reset } = useClaim();
write(requestId, verifierSignature); // requestId: bigint; verifierSignature: `0x${string}`
```

Write hook for `claim(uint256 requestId, bytes verifierSignature)`. Returns a tx
hash in `data.hash` after success. Same zero-address guard as `useRequestDeposit`.

### `useStakedPlusdAsset()`

```ts
const { plusd, isLoading, error } = useStakedPlusdAsset();
```

Reads the `asset()` view from the StakedPLUSD vault — returns the underlying
PLUSD token address. Immutable per the ERC-4626 spec; cached forever
(`staleTime: Infinity`). Returns `plusd: undefined` when
`VITE_STAKED_PLUSD_ADDRESS` is the zero address.

| Field       | Type                       | Description                                           |
| ----------- | -------------------------- | ----------------------------------------------------- |
| `plusd`     | `0x${string} \| undefined` | PLUSD token address, or `undefined` if not configured |
| `isLoading` | `boolean`                  |                                                       |
| `error`     | `Error \| null`            |                                                       |

### `useStakedPlusdConvertToShares(assets)`

```ts
const { data, isLoading, error } = useStakedPlusdConvertToShares(assets);
// assets: bigint | undefined — pass undefined or 0n to disable the hook
```

Reads `convertToShares(uint256 assets)` — "how many sPLUSD shares do I get for
`assets` PLUSD?" Used for the stake-direction preview. Short cache (`staleTime:
30_000`, `refetchInterval: 30_000`). Disabled when `assets` is `undefined` or
`0n`, or when `VITE_STAKED_PLUSD_ADDRESS` is zero.

| Field       | Type                  | Description                                           |
| ----------- | --------------------- | ----------------------------------------------------- |
| `data`      | `bigint \| undefined` | Projected sPLUSD share count, `undefined` if disabled |
| `isLoading` | `boolean`             |                                                       |
| `error`     | `Error \| null`       |                                                       |

### `useStakedPlusdConvertToAssets(shares)`

```ts
const { data, isLoading, error } = useStakedPlusdConvertToAssets(shares);
// shares: bigint | undefined — pass undefined or 0n to disable the hook
```

Reads `convertToAssets(uint256 shares)` — "how much PLUSD do I get for
`shares` sPLUSD?" Used for the unstake-direction preview. Same caching and
disable semantics as `useStakedPlusdConvertToShares`.

### `useStake()`

```ts
const { write, data, isPending, isSuccess, error, reset } = useStake();
write(amount); // amount: bigint (PLUSD, 18 decimals)
```

Write hook for `deposit(uint256 assets, address receiver)`. `receiver` defaults
to the connected wallet (applied internally). Returns a tx hash in `data.hash`
after success. Error guards: `Error("Wallet not connected")` when no wallet is
connected; `Error("StakedPLUSD not configured")` when the env address is zero.

### `useUnstake()`

```ts
const { write, data, isPending, isSuccess, error, reset } = useUnstake();
write(shares); // shares: bigint (sPLUSD, 18 decimals)
```

Write hook for `redeem(uint256 shares, address receiver, address owner)`. Both
`receiver` and `owner` default to the connected wallet (applied internally). No
verifier signature required — unstaking is a direct ERC-4626 transaction. Same
error guards as `useStake`.

The `/stake` page composes `useToken` + `useStake` / `useUnstake` + `useStakedPlusdConvertToShares` (Stake tab) and `useStakedPlusdConvertToAssets` (Unstake tab); see `packages/frontend/src/routes/stake.tsx`.

### `isMockKeyPresent(key: string): boolean`

Non-reactive helper that returns `true` when a `pipeline.mock.wallet.*` key is
currently set in `localStorage`. Used by the `/test` diagnostic page to render
`MOCKED` badges next to each field whose value is sourced from the mock layer
rather than from a real RPC call. Performs a single `localStorage.getItem` check
per call — not reactive, but because the wallet hooks re-render when mock keys
change, the badge is recomputed automatically in the same cycle as the value.

---

## Simulate pre-flight

Every write hook in this module runs a read-only `eth_call` simulation
(`publicClient.simulateContract`) as the first step of every write — before
gas estimation or the actual `writeContract` call. This pre-flight detects
contract reverts using `eth_call`, which some RPCs (e.g. Hoodi via
`publicnode`) do not strip of revert data — unlike `eth_estimateGas`. When
the simulate rejects, the hook surfaces the (viem-decoded) error on its
`error` field and skips the estimate/write path entirely.

The helper lives in `simulate.ts` alongside `estimateGas.ts`. See
[#350](https://github.com/eq-lab/pipeline/issues/350) for motivation.

## Gas estimation

Every write hook in this module (`useRequestDeposit`, `useClaim`,
`useRequestWithdrawal`, `useClaimWithdrawal`, `useStake`, `useUnstake`,
and `useApproval`) pre-estimates gas before calling `writeContract`. This
prevents viem's hard-coded 21,000,000 fallback from exceeding the Hoodi
chain's per-transaction gas cap of 16,777,215 (`0x1000000 - 1`).

This happens only when the simulate pre-flight (above) succeeds.

### How it works

1. Before calling `writeContract`, the hook calls
   `publicClient.estimateContractGas({ account, abi, address, functionName, args })`.
2. A **+20% buffer** is applied: `estimatedGas * 12n / 10n`.
3. The result is **clamped** to `EVM_TX_GAS_CAP = 16_777_215n` (one below the
   chain cap). The buffer is applied before the clamp so the ceiling is
   respected in all cases.
4. The clamped value is passed as the `gas` field on `writeContract`, which
   prevents viem from falling back to its 21 M default.

### Estimation failures

If `estimateContractGas` throws (revert, network error, or missing RPC),
the hook surfaces the error on its `error` field and **does not** call
`writeContract`. This means the existing "Claim failed" / "Deposit failed"
toasts show the actual revert reason rather than the downstream gas-cap
rejection.

### `isPending` during estimation

The hook's `isPending` field is `true` while estimation is in flight — not
just while the wagmi `writeContract` call is pending. This ensures the
UI's action button shows its pending/spinner state during the full
end-to-end round-trip.

### Mock path bypass

The localStorage mock keys (`pipeline.mock.wallet.contract.*`) bypass
estimation entirely. When a mock key is present, `write()` settles
immediately from the mock data without any RPC call — the same behaviour
as before this change.

### Zero-address / wallet-not-connected guards

The existing pre-estimation guards (zero contract address, disconnected
wallet) still fire first. Estimation is never attempted when those
conditions prevent the write from proceeding.

---

## localStorage mock key schema

> For API mock keys (`pipeline.mock.api.*`) see [`src/api/README.md`](../api/README.md).

> **One wallet at a time (#1512).** Setting both the EVM (`pipeline.mock.wallet.address` /
> `isConnected`) and the Stellar (`pipeline.mock.wallet.stellar.address` / `isConnected`) mocks to a
> connected state is invalid: both mock wallets report disconnected and a one-time `console.warn` is
> logged. Clear one chain's keys. See
> [`wallet-flows.md#single-connected-wallet`](../../../../docs/frontend/wallet-flows.md#single-connected-wallet).

### Quick start — work without a real wallet

Run the dev server, open the browser DevTools console, and paste:

```js
// Replace with the actual USDC address from your deployment
const usdcAddress = "0x2222000000000000000000000000000000000002";

localStorage.setItem(
  "pipeline.mock.wallet.address",
  "0x1234000000000000000000000000000000000000",
);
localStorage.setItem("pipeline.mock.wallet.isConnected", "true");
localStorage.setItem(
  `pipeline.mock.wallet.contract.${usdcAddress.toLowerCase()}.decimals`,
  "6",
);
localStorage.setItem(
  `pipeline.mock.wallet.contract.${usdcAddress.toLowerCase()}.symbol`,
  "USDC",
);
localStorage.setItem(
  `pipeline.mock.wallet.balance.${usdcAddress.toLowerCase()}`,
  "1000000000", // 1,000 USDC
);
```

The UI updates instantly (no reload needed). The TopBar switches to its
connected state and shows the USDC balance. To reset:

```js
const usdcAddress = "0x2222000000000000000000000000000000000002";

[
  "pipeline.mock.wallet.address",
  "pipeline.mock.wallet.isConnected",
  `pipeline.mock.wallet.contract.${usdcAddress.toLowerCase()}.decimals`,
  `pipeline.mock.wallet.contract.${usdcAddress.toLowerCase()}.symbol`,
  `pipeline.mock.wallet.balance.${usdcAddress.toLowerCase()}`,
].forEach((k) => localStorage.removeItem(k));
```

---

When a `pipeline.mock.wallet.*` key is present the wallet module returns the
parsed mock value and skips the real RPC call entirely. No env flag needed —
the absence of a key is its own off-switch.

> Note: the same-tab mock bridge is installed automatically by `EvmWalletProvider`
> on mount. This patches `localStorage.setItem` / `removeItem` so writes from
> the DevTools console dispatch a `pipeline-mock:wallet` custom event that
> causes React to re-render without a page reload.

| Key                                                               | Type                                                            | Notes                                                                                                                                                                                             |
| ----------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pipeline.mock.wallet.address`                                    | `string` (`0x…`)                                                | Sets the connected wallet address                                                                                                                                                                 |
| `pipeline.mock.wallet.isConnected`                                | `"true"` or `"false"`                                           | Defaults to `"true"` when `address` is set                                                                                                                                                        |
| `pipeline.mock.wallet.chainId`                                    | numeric string e.g. `"560048"`                                  | Overrides the connected chain id (`useAccount().chainId`); a value other than `VITE_EVM_CHAIN_ID` triggers the wrong-network state                                                                |
| `pipeline.mock.wallet.contract.<token>.decimals`                  | numeric string e.g. `"6"`                                       | Mock `decimals()` for `useToken`; `<token>` is the token address (lowercased).                                                                                                                    |
| `pipeline.mock.wallet.contract.<token>.symbol`                    | string e.g. `"USDC"`                                            | Mock `symbol()` for `useToken`; `<token>` is the token address (lowercased).                                                                                                                      |
| `pipeline.mock.wallet.balance.<token>`                            | decimal bigint string e.g. `"1000000000"` (= 1000 USDC at 6 dp) | Mock `balanceOf(owner)` for `useToken`; `<token>` is the token address (lowercased). Replaces the removed `pipeline.mock.wallet.balance.usdc`.                                                    |
| `pipeline.mock.wallet.contract.<address>.<fn>`                    | JSON-encoded return value                                       | Overrides `useContractRead` for the given contract+function                                                                                                                                       |
| `pipeline.mock.wallet.contract.depositManager.plusd`              | `string` (`0x…`)                                                | Named alias for `useDepositManagerAddresses` — plUSD address. Takes priority over the generic key.                                                                                                |
| `pipeline.mock.wallet.contract.depositManager.usdc`               | `string` (`0x…`)                                                | Named alias for `useDepositManagerAddresses` — USDC address. Takes priority over the generic key.                                                                                                 |
| `pipeline.mock.wallet.contract.depositManager.minDeposit`         | `string` (decimal bigint, e.g. `"1000000"` = 1 USDC at 6 dp)    | Named alias for `useDepositManagerMinDeposit`. Takes priority over the generic per-address key.                                                                                                   |
| `pipeline.mock.wallet.contract.<address>.minDeposit`              | `string` (decimal bigint, e.g. `"1000000"`)                     | Generic per-address fallback for `useDepositManagerMinDeposit`.                                                                                                                                   |
| `pipeline.mock.wallet.contract.depositManager.requestDeposit`     | JSON `{ hash: "0x…", requestId?: "123" }`                       | Bypasses `useRequestDeposit` wagmi call; `write()` settles immediately with this data.                                                                                                            |
| `pipeline.mock.wallet.contract.depositManager.claim`              | JSON `{ hash: "0x…", amount?: "1000000" }`                      | Bypasses `useClaim` wagmi call; `write()` settles immediately with this data.                                                                                                                     |
| `pipeline.mock.wallet.contract.withdrawalQueue.requestWithdrawal` | JSON `{ hash: "0x…", requestId?: "123", queued?: "1000000" }`   | Bypasses `useRequestWithdrawal` wagmi call; `write()` settles immediately with this data. `requestId` and `queued` are mock-path only.                                                            |
| `pipeline.mock.wallet.contract.withdrawalQueue.claimWithdrawal`   | JSON `{ hash: "0x…", amount?: "1000000" }`                      | Bypasses `useClaimWithdrawal` wagmi call; `write()` settles immediately with this data.                                                                                                           |
| `pipeline.mock.wallet.contract.stakedPlusd.asset`                 | `string` (`0x…`)                                                | Named alias for `useStakedPlusdAsset` — PLUSD token address (maps from `asset()`). Takes priority over the generic key.                                                                           |
| `pipeline.mock.wallet.contract.<address>.asset`                   | `string` (`0x…`)                                                | Generic per-address fallback for `useStakedPlusdAsset`.                                                                                                                                           |
| `pipeline.mock.wallet.contract.stakedPlusd.convertToShares`       | decimal bigint at 18 decimals (rate scalar)                     | Rate mock for `useStakedPlusdConvertToShares`. Hook returns `(assets * rate) / 1e18`. Example: `"959600000000000000"` ⇒ 0.9596 sPLUSD per 1 PLUSD. Named alias; takes priority over generic key.  |
| `pipeline.mock.wallet.contract.<address>.convertToShares`         | decimal bigint at 18 decimals (rate scalar)                     | Generic per-address fallback for `useStakedPlusdConvertToShares`. Same rate-based arithmetic.                                                                                                     |
| `pipeline.mock.wallet.contract.stakedPlusd.convertToAssets`       | decimal bigint at 18 decimals (inverse rate scalar)             | Rate mock for `useStakedPlusdConvertToAssets`. Hook returns `(shares * rate) / 1e18`. Example: `"1042100000000000000"` ⇒ 1.0421 PLUSD per 1 sPLUSD. Named alias; takes priority over generic key. |
| `pipeline.mock.wallet.contract.<address>.convertToAssets`         | decimal bigint at 18 decimals (inverse rate scalar)             | Generic per-address fallback for `useStakedPlusdConvertToAssets`. Same rate-based arithmetic.                                                                                                     |
| `pipeline.mock.wallet.contract.stakedPlusd.stake`                 | JSON `{ hash: "0x…", shares?: "1000000000000000000" }`          | Bypasses `useStake` wagmi call; `write()` settles immediately with this data. `shares` is mock-path only.                                                                                         |
| `pipeline.mock.wallet.contract.stakedPlusd.unstake`               | JSON `{ hash: "0x…", assets?: "1000000000000000000" }`          | Bypasses `useUnstake` wagmi call; `write()` settles immediately with this data. `assets` is mock-path only.                                                                                       |
| `pipeline.mock.wallet.allowance.<token>.<spender>`                | decimal bigint string e.g. `"1000000"` (= 1 USDC at 6 dp)       | Bypasses the real `allowance` read in `useApproval`; token and spender are lowercased.                                                                                                            |
| `pipeline.mock.wallet.contract.<token>.approve`                   | JSON `{ hash: "0x…" }`                                          | Bypasses the real `approve` tx in `useApproval`; token is lowercased. `approve()` settles immediately.                                                                                            |

### DevTools console snippets

**Simulate connected wallet with 1,000 USDC (full `useToken` surface):**

```js
// Replace with actual deployed addresses
const usdcAddress = "0x2222000000000000000000000000000000000002";
const depositManagerAddress = "0x3333000000000000000000000000000000000003";

localStorage.setItem(
  "pipeline.mock.wallet.address",
  "0x1234000000000000000000000000000000000000",
);
localStorage.setItem("pipeline.mock.wallet.isConnected", "true");

// Token metadata (cached forever — not wallet-dependent)
localStorage.setItem(
  `pipeline.mock.wallet.contract.${usdcAddress.toLowerCase()}.decimals`,
  "6",
);
localStorage.setItem(
  `pipeline.mock.wallet.contract.${usdcAddress.toLowerCase()}.symbol`,
  "USDC",
);

// Balance (keyed by token address, not by symbol)
localStorage.setItem(
  `pipeline.mock.wallet.balance.${usdcAddress.toLowerCase()}`,
  "1000000000", // 1,000 USDC at 6 decimals
);

// Allowance + approve (optional — enables the approval branch)
localStorage.setItem(
  `pipeline.mock.wallet.allowance.${usdcAddress.toLowerCase()}.${depositManagerAddress.toLowerCase()}`,
  "500000000", // 500 USDC at 6 decimals
);
localStorage.setItem(
  `pipeline.mock.wallet.contract.${usdcAddress.toLowerCase()}.approve`,
  JSON.stringify({ hash: "0xapprovetxhash" }),
);
```

**Clear mock (simulate disconnect):**

```js
const usdcAddress = "0x2222000000000000000000000000000000000002";
const depositManagerAddress = "0x3333000000000000000000000000000000000003";

[
  "pipeline.mock.wallet.address",
  "pipeline.mock.wallet.isConnected",
  `pipeline.mock.wallet.contract.${usdcAddress.toLowerCase()}.decimals`,
  `pipeline.mock.wallet.contract.${usdcAddress.toLowerCase()}.symbol`,
  `pipeline.mock.wallet.balance.${usdcAddress.toLowerCase()}`,
  `pipeline.mock.wallet.allowance.${usdcAddress.toLowerCase()}.${depositManagerAddress.toLowerCase()}`,
  `pipeline.mock.wallet.contract.${usdcAddress.toLowerCase()}.approve`,
].forEach((k) => localStorage.removeItem(k));
```

**Override a contract read:**

```js
localStorage.setItem(
  "pipeline.mock.wallet.contract.0xabc123.balanceOf",
  JSON.stringify("42"),
);
```

**Mock DepositManager addresses + minDeposit + simulate a successful requestDeposit:**

```js
// 1. Set the contract addresses (named aliases — no need to know the deployed address)
localStorage.setItem(
  "pipeline.mock.wallet.contract.depositManager.plusd",
  "0x1111000000000000000000000000000000000001",
);
localStorage.setItem(
  "pipeline.mock.wallet.contract.depositManager.usdc",
  "0x2222000000000000000000000000000000000002",
);

// 2. Set the minimum deposit (decimal bigint string; 1000000 = 1 USDC at 6 decimals)
localStorage.setItem(
  "pipeline.mock.wallet.contract.depositManager.minDeposit",
  "1000000",
);

// 3. Mock a successful requestDeposit (returns a fake tx hash + requestId)
localStorage.setItem(
  "pipeline.mock.wallet.contract.depositManager.requestDeposit",
  JSON.stringify({ hash: "0xdeadbeefdeadbeef", requestId: "42" }),
);

// 4. Mock a successful claim
localStorage.setItem(
  "pipeline.mock.wallet.contract.depositManager.claim",
  JSON.stringify({ hash: "0xcafecafecafecafe", amount: "1000000" }),
);
```

To reset all DepositManager mocks:

```js
[
  "pipeline.mock.wallet.contract.depositManager.plusd",
  "pipeline.mock.wallet.contract.depositManager.usdc",
  "pipeline.mock.wallet.contract.depositManager.minDeposit",
  "pipeline.mock.wallet.contract.depositManager.requestDeposit",
  "pipeline.mock.wallet.contract.depositManager.claim",
].forEach((k) => localStorage.removeItem(k));
```

> **Deposit / withdraw symmetry:** the merged `/deposit?direction=withdraw` view composes `useRequestWithdrawal` and `useClaimWithdrawal` (from `@/wallet`) with `useWithdrawalVoucher` (from `@/api`) — the same three-step shape as the deposit flow but pointed at the WithdrawalQueue contract and the `/v1/withdrawals/{request_id}/voucher` endpoint. PLUSD and USDC addresses are reused from `useDepositManagerAddresses()` — the deployed WithdrawalQueue does not expose token getter functions. See [`src/api/README.md`](../api/README.md) for the voucher endpoint contract. Navigating to `/withdraw` redirects automatically to `/deposit?direction=withdraw`.

**Mock WithdrawalQueue — simulate a successful requestWithdrawal + claimWithdrawal:**

```js
// 1. Mock a successful requestWithdrawal (returns a fake tx hash + requestId + queued)
//    Note: requestId and queued are mock-path only (wagmi real path only yields a hash)
localStorage.setItem(
  "pipeline.mock.wallet.contract.withdrawalQueue.requestWithdrawal",
  JSON.stringify({
    hash: "0xdeadbeefdeadbeef",
    requestId: "7",
    queued: "5000000",
  }),
);

// 2. Mock a successful claimWithdrawal (returns a fake tx hash + amount)
localStorage.setItem(
  "pipeline.mock.wallet.contract.withdrawalQueue.claimWithdrawal",
  JSON.stringify({ hash: "0xcafecafecafecafe", amount: "5000000" }),
);
```

To reset all WithdrawalQueue mocks:

```js
[
  "pipeline.mock.wallet.contract.withdrawalQueue.requestWithdrawal",
  "pipeline.mock.wallet.contract.withdrawalQueue.claimWithdrawal",
].forEach((k) => localStorage.removeItem(k));
```

**Mock StakedPLUSD vault — asset address + convert rates + stake/unstake:**

```js
// 1. Set the PLUSD underlying asset address (named alias for useStakedPlusdAsset)
localStorage.setItem(
  "pipeline.mock.wallet.contract.stakedPlusd.asset",
  "0x1111000000000000000000000000000000000001",
);

// 2. Mock convertToShares rate: 0.9596 sPLUSD per 1 PLUSD
//    Formula: (assets * rate) / 1e18
//    0.9596 at 1e18 scale = 959600000000000000
localStorage.setItem(
  "pipeline.mock.wallet.contract.stakedPlusd.convertToShares",
  "959600000000000000", // 0.9596 sPLUSD per 1 PLUSD ⇒ rate = 959600000000000000
);

// 3. Mock convertToAssets rate: 1.0421 PLUSD per 1 sPLUSD
//    Formula: (shares * rate) / 1e18
//    1.0421 at 1e18 scale = 1042100000000000000
localStorage.setItem(
  "pipeline.mock.wallet.contract.stakedPlusd.convertToAssets",
  "1042100000000000000", // 1.0421 PLUSD per 1 sPLUSD ⇒ rate = 1042100000000000000
);

// 4. Mock a successful stake (deposit) — returns a fake tx hash + shares
//    Note: shares is mock-path only (wagmi real path only yields a hash)
localStorage.setItem(
  "pipeline.mock.wallet.contract.stakedPlusd.stake",
  JSON.stringify({ hash: "0xdeadbeefdeadbeef", shares: "959600000000000000" }),
);

// 5. Mock a successful unstake (redeem) — returns a fake tx hash + assets
//    Note: assets is mock-path only (wagmi real path only yields a hash)
localStorage.setItem(
  "pipeline.mock.wallet.contract.stakedPlusd.unstake",
  JSON.stringify({ hash: "0xcafecafecafecafe", assets: "1042100000000000000" }),
);
```

To reset all StakedPLUSD mocks:

```js
[
  "pipeline.mock.wallet.contract.stakedPlusd.asset",
  "pipeline.mock.wallet.contract.stakedPlusd.convertToShares",
  "pipeline.mock.wallet.contract.stakedPlusd.convertToAssets",
  "pipeline.mock.wallet.contract.stakedPlusd.stake",
  "pipeline.mock.wallet.contract.stakedPlusd.unstake",
].forEach((k) => localStorage.removeItem(k));
```

**Mock USDC → DepositManager allowance + approve:**

```js
// Replace these with the actual deployed addresses
const usdcAddress = "0x2222000000000000000000000000000000000002";
const depositManagerAddress = "0x3333000000000000000000000000000000000003";

// 1. Mock the current allowance (decimal bigint string; 500000 = 0.5 USDC at 6 decimals)
localStorage.setItem(
  `pipeline.mock.wallet.allowance.${usdcAddress.toLowerCase()}.${depositManagerAddress.toLowerCase()}`,
  "500000",
);

// 2. Mock a successful approve tx (returns a fake tx hash)
localStorage.setItem(
  `pipeline.mock.wallet.contract.${usdcAddress.toLowerCase()}.approve`,
  JSON.stringify({ hash: "0xapprovetxhash" }),
);
```

To reset the allowance + approve mocks:

```js
const usdcAddress = "0x2222000000000000000000000000000000000002";
const depositManagerAddress = "0x3333000000000000000000000000000000000003";

[
  `pipeline.mock.wallet.allowance.${usdcAddress.toLowerCase()}.${depositManagerAddress.toLowerCase()}`,
  `pipeline.mock.wallet.contract.${usdcAddress.toLowerCase()}.approve`,
].forEach((k) => localStorage.removeItem(k));
```

---

## Stellar namespace

### `<StellarWalletProvider>`

Thin mount point for the Stellar wallet. Mount inside `<EvmWalletProvider>` (so
it sits within the shared `QueryClientProvider`) and inside
`<WalletGateProvider>`. Importing this module triggers the singleton
`StellarWalletsKit.init(...)` call at module load time. Does NOT install a
second same-tab mock bridge — the bridge installed by `<EvmWalletProvider>` already
covers all `pipeline.mock.*` keys.

### `useStellarWallet()`

```ts
const {
  address,
  isConnected,
  connect,
  disconnect,
  signTransaction,
  signMessage,
} = useStellarWallet();
```

| Field                            | Type                  | Description                                                      |
| -------------------------------- | --------------------- | ---------------------------------------------------------------- |
| `address`                        | `string \| undefined` | Stellar public key (G… strkey), or `undefined`                   |
| `isConnected`                    | `boolean`             | True when a Stellar wallet is connected (or mocked)              |
| `connect()`                      | `() => void`          | Opens the StellarWalletsKit auth modal (terms-gated)             |
| `disconnect()`                   | `() => void`          | Disconnects the Stellar wallet and clears state                  |
| `signTransaction(xdr, opts?)`    | async function        | Signs a transaction XDR with the connected wallet (see below)    |
| `signMessage(message, address?)` | async function        | Signs a message (SEP-0053) with the connected wallet (see below) |

**Shared connection state.** The real Stellar address is held in a single
module-level external store (`stellar/connectionStore.ts`) backed by
`useSyncExternalStore`. Every `useStellarWallet()` consumer reads from the
same store, so connecting or disconnecting in any component immediately
propagates to all others without a page reload. This mirrors how EVM wallet
state is shared via wagmi's store. The store also subscribes to the kit's
`addressUpdatedEvent` and `disconnectEvent` subjects so extension-initiated
address changes and disconnects propagate automatically. The mock path
(`useMockStellarAddress`) continues to override the real address, preserving
mock precedence.

**Terms gate:** `connect()` checks the shared chain-agnostic
`pipeline.wallet.termsAcknowledged` flag. If absent, the `FirstConnectionModal`
is shown before the kit auth modal opens.

**Mock path:** when `pipeline.mock.wallet.stellar.address` is set, `connect()`
and `disconnect()` are no-ops (dev affordance; gate is bypassed).
`signTransaction()` rejects with a clear error on the mock path — the Stellar
write hooks mock at their own result-level keys instead.

**`signTransaction(xdrStr, opts?)`** delegates to `StellarWalletsKit.signTransaction`
using the connected address and the configured network passphrase as defaults.
Returns `{ signedTxXdr: string, signerAddress?: string }`. Used internally by
the Stellar write hooks (DepositManager / WithdrawalQueue / sPLUSD).

**`signMessage(message)`** delegates to `StellarWalletsKit.signMessage` (SEP-0053)
with the connected address and the configured network passphrase, and returns
`{ signature }` (the kit's `signedMessage`). Used by the LP settlement-address
link flow. Rejects on the mock path (`[stellar mock] signMessage is not mockable`)
and when the wallet does not support SEP-0053 (e.g. Albedo, Rabet).

### E2E test wallet

A Stellar Wallets Kit module (`@pipeline/wallet-connect/e2e-wallet`,
`packages/wallet-connect/src/stellar/e2eWallet.ts`) that signs transactions and
SEP-0053 messages with the e2e run's generated key, so an agent-driven browser
sends real Soroban transactions on the local stack (`docs/e2e.md`). Unlike the
localStorage mock wallet, nothing is mocked: every write goes through
`signTransaction` and the chain.

Guards — the module is registered only when **all** hold:

- `import.meta.env.DEV` (a `vite dev` server). `stellar/config.ts` loads the
  module with a dynamic `import()` inside a branch on the literal
  `import.meta.env.DEV`, so a production build drops it.
- `VITE_E2E_WALLET` is set (the flag).
- The configured passphrase is the local standalone one
  (`Standalone Network ; February 2017`); the module also refuses to sign for
  any other passphrase.

The key is in `E2E_WALLET_SECRET`, not a `VITE_*` variable: a production build
inlines every `VITE_*` value (`lib/env.ts` reads `import.meta.env[key]`), while
`E2E_WALLET_SECRET` is exposed only by `scripts/e2e/vite.e2e.config.mts`, which
`scripts/e2e/up.sh` runs with `envDir` at `$E2E_HOME/stacks/<tag>/`. The
developer `.env` never carries it.

When registered, the Connect modal's Soroban tab lists an **E2E test wallet**
row first (`useStellarConnectors().e2eWalletId`); it connects like any other
Soroban wallet.

**EVM.** A wagmi connector (`@pipeline/wallet-connect/e2e-evm-wallet`,
`packages/wallet-connect/src/evm/e2eConnector.ts`) does the same on anvil: it
signs `personal_sign` and transactions locally with the run's key and sends the
raw transactions to the chain's RPC, so `approve` / `requestDeposit` / `claim`
are real. `evm/config.ts` adds it to the LP app's `WagmiAdapter` config only
when **all** hold: `import.meta.env.DEV` (a dynamic `import()` inside a branch
on the literal, as above), `VITE_E2E_WALLET` is set, and the configured chain id
is `31337`. Its key is `E2E_EVM_WALLET_KEY` (fresh per stack, funded with ETH
and USDC by `up.sh`), exposed the same way as `E2E_WALLET_SECRET`. It is reached
through the existing connect flow, not auto-connected, so the terms gate stays
in the walk: the Connect modal's EVM tab lists an **E2E test wallet** row first
(`useEvmConnectors().e2eWalletId`). Once connected, it is restored after a full
page load until it is disconnected: `evm/config.ts` loads the connector before
`WagmiProvider` mounts, and authorizes it when wagmi's persisted state lists it
as connected.

**Operations Console, EVM.** `loadE2EFordefiEvm`
(`packages/trustee/src/lib/e2eWallet.ts`, called by `main.tsx`) registers the
same connector under the same guards with the Fordefi extension's id
(`FORDEFI_EVM_RDNS`) through `registerEvmE2EConnector`, so **Connect wallet**
reaches it by the direct Fordefi path of `ConnectModalProvider`
(`wallets: "fordefi-only"`), as in production. Its `E2E_EVM_WALLET_KEY` (in
`.env.e2e-trustee`) is a comma-separated list, one key per signing role
(`EVM_VAULTS` in `scripts/e2e/lib/env.ts`). `connect()` takes the key whose
address is in `localStorage` under `pipeline.e2e.evm-account`, else the first, so
a new address plus **Refresh wallet** switches vaults.

**Operations Console, Stellar.** `packages/trustee/src/lib/e2eWallet.ts` also
loads the same Stellar module under the same guards (a dynamic `import()`
inside a branch on the literal `import.meta.env.DEV`, `VITE_E2E_WALLET`, the
standalone passphrase) and hands it to `registerStellarE2EWallet` of
`@pipeline/wallet-connect`, which adds it to the kit; the shared Connect
modal's Soroban tab then lists an **E2E test wallet** row first. Its
`E2E_WALLET_SECRET` (in `.env.e2e-trustee`) is the stack's `trustee` key, which
holds the contract roles, so it signs the console's on-chain actions as in
production. It does not sign anyone in: the console signs in by email (#2710).

`scripts/e2e/assert-prod-wallet.ts` (CI, JS job) builds the LP app and the
Operations Console in production mode with `VITE_E2E_WALLET`,
`VITE_EVM_CHAIN_ID=31337` and dummy `E2E_WALLET_SECRET` / `E2E_EVM_WALLET_KEY`
set and fails if a bundle contains either marker (`pipeline-e2e-wallet`,
`pipeline-e2e-evm-wallet`) or either dummy key.

### `useStellarToken()`

```ts
const { balance, formattedBalance, refetchBalance, isLoading, error } =
  useStellarToken();
```

Reads the connected Stellar account's USDC balance from the Horizon server.
USDC is matched by BOTH `asset_code === "USDC"` AND `asset_issuer === usdcIssuer`
(from `stellar/chain.ts`) to avoid picking up a same-code asset from a different
(fake) issuer.

| Field              | Type                  | Description                                                                         |
| ------------------ | --------------------- | ----------------------------------------------------------------------------------- |
| `balance`          | `string \| undefined` | Raw Horizon decimal string (e.g. `"1234.5678900"`). `undefined` when disconnected.  |
| `formattedBalance` | `string \| undefined` | USD currency string (e.g. `"$1,234.57"`). `undefined` when disconnected or loading. |
| `refetchBalance`   | `() => void`          | Re-triggers the Horizon query. Mirrors `useEvmToken.refetchBalance`.                |
| `isLoading`        | `boolean`             | `true` while the first query is in-flight.                                          |
| `error`            | `Error \| null`       | Error from the Horizon query (network/5xx/parse failures), or `null`.               |

**No-trustline → `$0.00`.** If the account has no USDC trustline, `balance`
is `"0"` and `formattedBalance` is `"$0.00"` — NOT an error.

**Unfunded account → `$0.00`.** A 404 from Horizon (brand-new/unfunded account)
is treated as zero balance, not a hard error.

**Mock key wired.** `pipeline.mock.wallet.stellar.balance.usdc` — set a
human-scaled decimal string (e.g. `"1.5"` = 1.5 USDC). The hook returns the
mock value without constructing a `Horizon.Server` or calling `loadAccount`.

### `useStellarStake()`

```ts
const { write, data, isPending, isSuccess, error, reset } = useStellarStake();
write(10_000_000n); // stake 1 PLUSD (7-decimal; 10_000_000 = 1 PLUSD)
```

Write hook for `deposit(assets, receiver, from, operator) → shares` on the
StakedPLUSD FungibleVault. The sender acts as both `from` and `operator`; a
single Soroban auth entry is sufficient — no separate `approve()` needed.

| Field       | Type                                             | Description                                                 |
| ----------- | ------------------------------------------------ | ----------------------------------------------------------- |
| `write`     | `(assetsRaw: bigint) => void`                    | Trigger stake; amount in raw 7-decimal PLUSD                |
| `data`      | `{ hash: string; shares?: string } \| undefined` | Hash + optional raw sPLUSD shares received (mock-path only) |
| `isPending` | `boolean`                                        | `true` from `write()` until terminal SUCCESS/error          |
| `isSuccess` | `boolean`                                        | `true` once the Soroban tx reaches SUCCESS                  |
| `error`     | `Error \| null`                                  | Error from simulation, signing, or submission               |
| `reset`     | `() => void`                                     | Clear all state                                             |

### `useStellarUnstake()`

```ts
const { write, data, isPending, isSuccess, error, reset } = useStellarUnstake();
write(9_600_000n); // unstake 0.96 sPLUSD (7-decimal)
```

Write hook for `redeem(shares, receiver, owner, operator) → assets` on the vault.
The sender acts as both `owner` and `operator`.

### `useStellarStakedPlusdAsset()`

```ts
const { plusdContractId, isLoading, error } = useStellarStakedPlusdAsset();
```

Reads `query_asset()` from the StakedPLUSD vault. Returns the underlying PLUSD
SAC Soroban contract ID. Cached forever — the underlying asset is immutable.

### `useStellarStakeConvertToShares(assets)` / `useStellarUnstakeConvertToAssets(shares)`

```ts
const { data, isLoading, error } = useStellarStakeConvertToShares(10_000_000n);
const { data: assets } = useStellarUnstakeConvertToAssets(9_600_000n);
```

Read-only conversion previews. Both accept `undefined` to skip the query.
Results are raw bigints at 7-decimal SAC scale.

**Mock-rate convention (SAC 1e7, NOT EVM 1e18):** the mock keys hold a rate
at `1e7` scale. Given rate `r` and input `n`, output = `(n * r) / 1e7`.
Example: rate `"9600000"` (= 0.96) → `convertToShares(10_000_000n)` = `9_600_000n`.
Do NOT copy EVM mock values — those use `1e18` and would produce ~0 output.

### `useStellarStakedPlusdBalance()`

```ts
const { balance, isLoading, error, refetch } = useStellarStakedPlusdBalance();
```

Reads `balance(account)` from the StakedPLUSD vault (which IS the share token).
Returns the LP's raw sPLUSD share balance at 7-decimal scale.

### `useStellarDepositManagerMinDeposit()`

```ts
const { minDeposit, isLoading, error } = useStellarDepositManagerMinDeposit();
```

Reads the Soroban DepositManager's `min_deposit()` (i128, 7 dp) by simulation, cached for the page
lifetime. `minDeposit` is `undefined` while loading, on error, or when the contract id is not
configured (no RPC call). No mock key.

### `useStellarChangeTrustStakedPlusd()`

```ts
const { submit, needsTrustline, data, isPending, isSuccess, error, reset } =
  useStellarChangeTrustStakedPlusd();
```

Builds and submits a classic Horizon `changeTrust` op only when the sPLUSD share
token is backed by a classic asset. Classic deployments encode the share asset
in the vault `name()` as `CODE:ISSUER`; Soroban-native vaults return a plain
token name and require no classic trustline before staking.

`needsTrustline: true` only when a classic share asset is resolved and the
connected account has no sPLUSD trustline.

### `TokenClient` / `createTokenClient`

Generic Soroban read client for any SAC/fungible token contract (PLUSD, USDC).
Modeled on `StakedPlusdClient` — same `simulateReadCall` helper.

```ts
import { createTokenClient } from "@/wallet/stellar/contracts/token";
const client = createTokenClient(contractId); // null when id is empty
await client?.totalSupply(); // → bigint (7-decimal SAC scale)
await client?.balance(account); // → bigint (7-decimal SAC scale)
```

### `useStellarPlusdTotalSupply()`

```ts
const { data, isLoading, error } = useStellarPlusdTotalSupply();
```

Protocol-level read (no wallet gate). Reads PLUSD total supply in circulation
from Horizon: `GET /assets?asset_code=PLUSD&asset_issuer={plusdIssuerId}` →
all `balances` + `contracts_amount` + `claimable_balances_amount` +
`liquidity_pools_amount` (vault-held PLUSD counts). Returns a 7-decimal string (e.g.
`"10000711.9961018"`) — pass directly to `parseFloat()`. No SAC bigint scaling.
Short-circuits to `undefined` when `VITE_STELLAR_PLUSD_ISSUER_ID` is not
configured. Polls every 30 s.

Note: the PLUSD SAC does not expose `total_supply()` via Soroban; Horizon
`/assets` is the only source for the total issued supply.

### `useStellarUsdcCustodyBalance()`

```ts
const { data, isLoading, error } = useStellarUsdcCustodyBalance();
```

Protocol-level read (no wallet gate). Reads the USDC balance of wallet 1 (clean funds, the only
backing; `VITE_STELLAR_CLEAN_WALLET_ID`) via a direct Soroban contract call:
`usdc_SAC.balance(usdcCustodyId)`. Returns a raw i128 bigint at 7-decimal SAC scale. This is NOT
the total USDC supply.

Sentinel guard: if the returned bigint equals i64 max (~9223372036854775807),
the hook throws an error so the panel renders `—` instead of a ~$922B figure
(an issuer account returns that sentinel).

Short-circuits to `undefined` when `VITE_STELLAR_USDC_ID` is not configured.
`VITE_STELLAR_CLEAN_WALLET_ID` is required and must equal the chain's
`CHAIN_<id>_DEPOSIT_ROUTING_CLEAN_WALLET`; a missing value is a container startup error (dev
server: console error), not a `—` row. Polls every 30 s.

### Stellar mock keys

| Key                                                              | Type                                        | Notes                                                                                                                                                               |
| ---------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pipeline.mock.wallet.stellar.address`                           | `string` (G… 56-char strkey)                | Sets the mock Stellar address                                                                                                                                       |
| `pipeline.mock.wallet.stellar.isConnected`                       | `"true"` or `"false"`                       | Defaults to `"true"` when address is set                                                                                                                            |
| `pipeline.mock.wallet.stellar.balance.usdc`                      | human-scaled decimal string                 | USDC balance as returned by Horizon (e.g. `"1.5"` = 1.5 USDC). Consumed by `useStellarToken`.                                                                       |
| `pipeline.mock.wallet.stellar.depositManager.requestDeposit`     | JSON `{ hash: "...", requestId?: "123" }`   | Mocks `useStellarRequestDeposit`.                                                                                                                                   |
| `pipeline.mock.wallet.stellar.depositManager.claim`              | JSON `{ hash: "..." }`                      | Mocks `useStellarClaim`.                                                                                                                                            |
| `pipeline.mock.wallet.stellar.changeTrust`                       | JSON `{ hash: "..." }`                      | Mocks `useChangeTrust`; the hook also exposes `needsTrustline` from the PLUSD SAC trustline check.                                                                  |
| `pipeline.mock.wallet.stellar.withdrawalQueue.requestWithdrawal` | JSON `{ hash: "...", requestId?: "123" }`   | Mocks `useStellarRequestWithdrawal`.                                                                                                                                |
| `pipeline.mock.wallet.stellar.withdrawalQueue.claimWithdrawal`   | JSON `{ hash: "..." }`                      | Mocks `useStellarClaimWithdrawal`.                                                                                                                                  |
| `pipeline.mock.wallet.stellar.stakedPlusd.stake`                 | JSON `{ hash: "...", shares?: "9600000" }`  | Mocks `useStellarStake`. `write()` resolves immediately; `shares` is optional raw 7-dec sPLUSD.                                                                     |
| `pipeline.mock.wallet.stellar.stakedPlusd.unstake`               | JSON `{ hash: "...", assets?: "10400000" }` | Mocks `useStellarUnstake`. `write()` resolves immediately; `assets` is optional raw 7-dec PLUSD.                                                                    |
| `pipeline.mock.wallet.stellar.stakedPlusd.changeTrust`           | JSON `{ hash: "..." }`                      | Mocks `useStellarChangeTrustStakedPlusd`. Falls back to shared `changeTrust` key if not set.                                                                        |
| `pipeline.mock.wallet.stellar.stakedPlusd.convertToShares`       | decimal bigint at SAC 1e7 scale (rate)      | Rate mock for `useStellarStakeConvertToShares`. Output = `(assets * rate) / 1e7`. Example: `"9600000"` = 0.96 sPLUSD per PLUSD. **Uses 1e7 (SAC), not 1e18 (EVM).** |
| `pipeline.mock.wallet.stellar.stakedPlusd.convertToAssets`       | decimal bigint at SAC 1e7 scale (rate)      | Rate mock for `useStellarUnstakeConvertToAssets`. Output = `(shares * rate) / 1e7`. Example: `"10400000"` = 1.04 PLUSD per sPLUSD.                                  |
| `pipeline.mock.wallet.stellar.stakedPlusd.shareBalance`          | decimal bigint string (7-dec raw)           | Mocks `useStellarStakedPlusdBalance` and sPLUSD trustline check. E.g. `"10000000"` = 1 sPLUSD.                                                                      |
| `pipeline.mock.wallet.stellar.plusd.totalSupply`                 | decimal bigint string (7-dec raw)           | (Removed — `useStellarPlusdTotalSupply` uses real Horizon fetch; no mock layer.)                                                                                    |

**DevTools snippet:**

```js
localStorage.setItem(
  "pipeline.mock.wallet.stellar.address",
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
);
localStorage.setItem("pipeline.mock.wallet.stellar.isConnected", "true");
```

To reset Stellar mocks:

```js
[
  "pipeline.mock.wallet.stellar.address",
  "pipeline.mock.wallet.stellar.isConnected",
  "pipeline.mock.wallet.stellar.balance.usdc",
  "pipeline.mock.wallet.stellar.depositManager.requestDeposit",
  "pipeline.mock.wallet.stellar.depositManager.claim",
  "pipeline.mock.wallet.stellar.changeTrust",
  "pipeline.mock.wallet.stellar.withdrawalQueue.requestWithdrawal",
  "pipeline.mock.wallet.stellar.withdrawalQueue.claimWithdrawal",
  "pipeline.mock.wallet.stellar.stakedPlusd.stake",
  "pipeline.mock.wallet.stellar.stakedPlusd.unstake",
  "pipeline.mock.wallet.stellar.stakedPlusd.changeTrust",
  "pipeline.mock.wallet.stellar.stakedPlusd.convertToShares",
  "pipeline.mock.wallet.stellar.stakedPlusd.convertToAssets",
  "pipeline.mock.wallet.stellar.stakedPlusd.shareBalance",
].forEach((k) => localStorage.removeItem(k));
```

### Settlement address format

`isStellarSettlementAddress(value: string): boolean` (`stellar/settlementAddressFormat.ts`, exported from `@/wallet`) is a format-only check: a Strkey `G…` account or `C…` contract (length, alphabet and checksum, no network call). It does not normalise: callers trim and uppercase first. It lives here because `@stellar/stellar-sdk` is importable only from `src/wallet/stellar/**`. Used by `parseSettlementInput` for the `Use a different address` form ([`account-page.md#settlement-address`](../../../../docs/frontend/account-page.md#settlement-address)).

### Stellar ESLint boundary

`@creit.tech/stellar-wallets-kit` and `@stellar/stellar-sdk` may only be
imported from `src/wallet/stellar/**`.
ESLint reports an error for any import of these packages outside that directory.
This is enforced by the flat-config block in `packages/frontend/eslint.config.js`.

---

## Adding to the public surface

To expose a new hook or type:

1. Implement it in a file inside `src/wallet/evm/` (EVM) or `src/wallet/stellar/`
   (Stellar).
2. Export it from `src/wallet/index.ts`.
3. Do not re-export raw `wagmi`/`viem`/`stellar-wallets-kit`/`stellar-sdk` types
   in the barrel — define wrapper types in the chain-specific hook file instead,
   so the call sites stay free of direct library imports.
