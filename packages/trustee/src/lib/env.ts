/**
 * Typed env accessor — the ONLY place in the codebase that reads
 * `import.meta.env` directly. All other modules must import from here.
 *
 * ESLint's `no-restricted-syntax` rule already enforces this: direct
 * `import.meta.env` access is forbidden outside this file.
 *
 * The trustee app's env surface grew with #791 (sign-in flow): beyond the API
 * base URL, it now needs the chain / RPC / WalletConnect vars the
 * `@pipeline/wallet-connect` slice requires, mirroring the LP frontend's
 * `src/lib/env.ts` names (`packages/frontend/src/lib/env.ts`).
 */

function readString(key: string, defaultValue?: string): string {
  // vite-plugin-runtime-env exposes values via window.__ENV__ at runtime,
  // falling back to import.meta.env at build time.
  const raw: unknown =
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (typeof window !== "undefined" && (window as any).__ENV__?.[key]) ||
    import.meta.env[key];

  if (raw !== undefined && raw !== "") return String(raw);
  if (defaultValue !== undefined) return defaultValue;
  throw new Error(
    `Missing required env variable "${key}". Set it in .env or provide it at runtime.`,
  );
}

function readNumber(key: string, defaultValue?: number): number {
  const raw =
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (typeof window !== "undefined" && (window as any).__ENV__?.[key]) ||
    import.meta.env[key];

  if (raw !== undefined && raw !== "") {
    const n = Number(raw);
    if (!Number.isNaN(n)) return n;
    throw new Error(
      `Env variable "${key}" is not a valid number: "${String(raw)}"`,
    );
  }
  if (defaultValue !== undefined) return defaultValue;
  throw new Error(`Missing required env variable "${key}".`);
}

function readBlockNumber(key: string, defaultValue: number): number {
  const n = readNumber(key, defaultValue);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error(
      `Env variable "${key}" must be a non-negative integer block number: "${n}"`,
    );
  }
  return n;
}

export const ARBITRUM_ONE_CHAIN_ID = 42161;

// shortcut: dev builds (local anvil stand, unit tests) accept any EVM chain; production only Arbitrum One.
function evmChainAllowed(chainId: number): boolean {
  return chainId === ARBITRUM_ONE_CHAIN_ID || import.meta.env.DEV === true;
}

export const ENV = Object.freeze({
  /** Base URL for the Pipeline Relayer REST API. Defaults to the API crate's default port. */
  API_BASE_URL: readString("VITE_API_BASE_URL", "http://localhost:8080"),

  /** Inverse of `VITE_EVM_ENABLED` (default off), also on for a chain other than Arbitrum One (#2837). */
  EVM_DISABLED:
    readString("VITE_EVM_ENABLED", "false") !== "true" ||
    !evmChainAllowed(readNumber("VITE_EVM_CHAIN_ID", ARBITRUM_ONE_CHAIN_ID)),

  EVM_CHAIN_ID: readNumber("VITE_EVM_CHAIN_ID", ARBITRUM_ONE_CHAIN_ID),

  EVM_RPC_URL: readString("VITE_EVM_RPC_URL", "https://arb1.arbitrum.io/rpc"),

  /**
   * EVM LoanRegistry contract address. Must equal the backend's
   * `CHAIN_<id>_EVM_API_LOAN_REGISTRY_ADDRESS`. Empty string means
   * unconfigured — callers must short-circuit with a "not configured" error.
   */
  EVM_LOAN_REGISTRY_ADDRESS: readString("VITE_EVM_LOAN_REGISTRY_ADDRESS", ""),

  /**
   * EVM `PipelineLoanRegistryReader` address, which serves `mutableLoanData` and the other registry views. Must equal the backend's
   * `CHAIN_<id>_EVM_INDEXER_LOAN_REGISTRY_READER_ADDRESS`. Empty string means unconfigured.
   */
  EVM_LOAN_REGISTRY_READER_ADDRESS: readString(
    "VITE_EVM_LOAN_REGISTRY_READER_ADDRESS",
    "",
  ),

  /**
   * EVM Minter contract address. Must equal the backend's
   * `CHAIN_<id>_EVM_INDEXER_MINTER_ADDRESS`. Empty string means unconfigured —
   * see `EVM_LOAN_REGISTRY_ADDRESS`.
   */
  EVM_MINTER_ADDRESS: readString("VITE_EVM_MINTER_ADDRESS", ""),

  /**
   * Reown Cloud / WalletConnect v2 project id.
   * Defaults to a placeholder; the AppKit modal will construct successfully
   * but will fail to relay to real wallets until a real id is provided.
   */
  WALLETCONNECT_PROJECT_ID: readString(
    "VITE_WALLETCONNECT_PROJECT_ID",
    "replace-me",
  ),

  /**
   * Stellar network passphrase — identifies the network for wallet signing.
   * Defaults to the Stellar testnet passphrase.
   */
  STELLAR_NETWORK_PASSPHRASE: readString(
    "VITE_STELLAR_NETWORK_PASSPHRASE",
    "Test SDF Network ; September 2015",
  ),

  /**
   * Backend chain id for Stellar auth/API calls. Defaults to the repo's
   * Stellar testnet sentinel; must match the API/worker CHAIN_<id> configuration.
   */
  STELLAR_CHAIN_ID: readNumber("VITE_STELLAR_CHAIN_ID", 99_000_001),

  /**
   * Soroban RPC URL — used for direct on-chain contract reads (issue #805,
   * the Capital-Wallet USDC balance). Distinct from Horizon; defaults to the
   * public testnet Soroban RPC endpoint.
   */
  STELLAR_RPC_URL: readString(
    "VITE_STELLAR_RPC_URL",
    "https://soroban-testnet.stellar.org",
  ),

  /**
   * USDC SAC (Stellar Asset Contract) Soroban contract id. Empty string means
   * unconfigured — callers must render "—" rather than fabricate a value.
   */
  STELLAR_USDC_ID: readString("VITE_STELLAR_USDC_ID", ""),

  /**
   * Pipeline USDC custody account (`G…`) — its `usdc.balance()` is the
   * Capital Wallet bucket's on-chain source (issue #805). Empty string means
   * unconfigured — callers must render "—" rather than fabricate a value. If
   * this account is actually the USDC issuer, `balance()` returns the i64-max
   * sentinel, which the read path guards and also maps to "—".
   */
  STELLAR_USDC_CUSTODY_ID: readString("VITE_STELLAR_USDC_CUSTODY_ID", ""),

  /**
   * Loan-registry Soroban contract id — the `target` of the executor's
   * `execute(target, "draw_loan", args, caller)` call (issue #831, Approve's
   * on-chain mint). Empty string means unconfigured — `useDrawLoan` must
   * short-circuit with a clear "not configured" error rather than attempt an
   * RPC call, same convention as `STELLAR_USDC_ID`/`STELLAR_USDC_CUSTODY_ID`.
   */
  STELLAR_LOAN_REGISTRY_ID: readString("VITE_STELLAR_LOAN_REGISTRY_ID", ""),

  /**
   * Executor / access-control Soroban contract id that `draw_loan` is
   * reached through (issue #831). Empty string means unconfigured — see
   * `STELLAR_LOAN_REGISTRY_ID`.
   */
  STELLAR_LOAN_REGISTRY_EXECUTOR_ID: readString(
    "VITE_STELLAR_LOAN_REGISTRY_EXECUTOR_ID",
    "",
  ),

  STELLAR_SECURITY_REGISTRY_ID: readString(
    "VITE_STELLAR_SECURITY_REGISTRY_ID",
    "",
  ),

  STELLAR_TX_VALIDITY_SECONDS: readString(
    "VITE_STELLAR_TX_VALIDITY_SECONDS",
    "",
  ),

  STELLAR_MIN_INCLUSION_FEE: readString("VITE_STELLAR_MIN_INCLUSION_FEE", ""),
  STELLAR_INCLUSION_FEE_MARGIN: readString(
    "VITE_STELLAR_INCLUSION_FEE_MARGIN",
    "",
  ),
  STELLAR_INCLUSION_FEE_CAP: readString("VITE_STELLAR_INCLUSION_FEE_CAP", ""),
  STELLAR_INCLUSION_FEE_FALLBACK: readString(
    "VITE_STELLAR_INCLUSION_FEE_FALLBACK",
    "",
  ),

  STELLAR_YIELD_MINTER_ID: readString("VITE_STELLAR_YIELD_MINTER_ID", ""),

  STELLAR_DEAL_TOKEN_FACTORY_ID: readString(
    "VITE_STELLAR_DEAL_TOKEN_FACTORY_ID",
    "",
  ),

  STELLAR_CAPITAL_WALLET_ID: readString("VITE_STELLAR_CAPITAL_WALLET_ID", ""),

  EVM_CAPITAL_WALLET_ADDRESS: readString("VITE_EVM_CAPITAL_WALLET_ADDRESS", ""),
  EVM_USDC_ADDRESS: readString("VITE_EVM_USDC_ADDRESS", ""),
  EVM_USDC_CUSTODY_ADDRESS: readString("VITE_EVM_USDC_CUSTODY_ADDRESS", ""),

  EVM_ACCESS_MANAGER_ADDRESS: readString("VITE_EVM_ACCESS_MANAGER_ADDRESS", ""),

  EVM_DEAL_TOKEN_FACTORY_ADDRESS: readString(
    "VITE_EVM_DEAL_TOKEN_FACTORY_ADDRESS",
    "",
  ),

  EVM_START_BLOCK: readBlockNumber("VITE_EVM_START_BLOCK", 0),

  EVM_SECURITY_REGISTRY_ADDRESS: readString(
    "VITE_EVM_SECURITY_REGISTRY_ADDRESS",
    "",
  ),

  EVM_SECURITY_RECORD_NFT_ADDRESS: readString(
    "VITE_EVM_SECURITY_RECORD_NFT_ADDRESS",
    "",
  ),

  /**
   * Sibling-deployment URLs for the cross-deployment network switcher
   * (issue #1032), e.g. `"mainnet=https://dashboard.pipeline.one,testnet=https://dashboard.pipeline.stage.eqlab.net"`.
   * Parsed by `parseNetworkLinks` from `@pipeline/wallet-connect`. Defaults
   * to the empty string — an absent/unset var renders the switcher as a
   * static network label with no menu (see docs/frontend/wallet-flows.md).
   */
  NETWORK_LINKS: readString("VITE_NETWORK_LINKS", ""),
});

/**
 * Test helper — swaps the exported ENV object for the duration of `fn` and
 * restores it afterwards. Only modifiable in test environments.
 */
export function withEnvOverride(
  overrides: Partial<typeof ENV>,
  fn: () => void,
): void {
  const original = { ...ENV };
  Object.assign(ENV, overrides);
  try {
    fn();
  } finally {
    Object.assign(ENV, original);
  }
}
