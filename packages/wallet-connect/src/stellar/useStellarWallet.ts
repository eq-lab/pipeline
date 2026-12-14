/**
 * Public Stellar wallet hook.
 *
 * Ported from `packages/frontend/src/wallet/stellar/useStellarWallet.ts`
 * (#791 shared-slice extraction), with two changes:
 *   - The gate coupling now goes through this package's own
 *     `WalletGateContext` (`../WalletGateContext`), which defaults to a
 *     no-op (immediate proceed) when no provider is mounted.
 *   - Added `signMessage` (net-new, #791): SEP-0053 message signing via
 *     `StellarWalletsKit.signMessage`, returning the base64 `signedMessage`
 *     for the backend `/v1/auth/verify` contract.
 *
 * Returns `{ address, isConnected, connect, disconnect, signTransaction,
 * signMessage }` backed by the @creit.tech/stellar-wallets-kit v2.x singleton
 * SDK API.
 *
 * Connection state is shared across all `useStellarWallet()` consumers via a
 * module-level external store (`connectionStore.ts`). Connecting or
 * disconnecting in any component immediately propagates to every other
 * consumer without a page reload.
 *
 * Mock layer: when `pipeline.mock.wallet.stellar.address` is set in
 * localStorage, `connect()` and `disconnect()` are no-ops (dev affordance).
 */
import { useCallback, useEffect } from "react";
import {
  StellarWalletsKit,
  KitEventType,
  LOBSTR_ID,
  FREIGHTER_ID,
  XBULL_ID,
  HANA_ID,
  ALBEDO_ID,
  RABET_ID,
  FORDEFI_ID,
  getStellarE2EWalletId,
} from "./config";
import { getNetworkPassphrase } from "./chain";
import { useMockStellarAddress, useMockStellarIsConnected } from "./mock";
import { useWalletGate } from "../WalletGateContext";
import {
  useStellarConnectionAddress,
  setStellarConnectionAddress,
  isStellarConnectionHydrated,
  markStellarConnectionHydrated,
} from "./connectionStore";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface StellarWalletState {
  /** Stellar public key of the connected wallet, or `undefined` when disconnected. */
  address: string | undefined;
  /** `true` when a wallet is connected (or mocked). */
  isConnected: boolean;
  /**
   * Open the Stellar wallet-picker modal.
   *
   * - When a mock address is set: no-op (dev affordance).
   * - Otherwise: routes through the injected gate (no-op by default — see
   *   `../WalletGateContext`), then calls `StellarWalletsKit.authModal()`.
   *
   * Returns `void` (fire-and-forget; state updates happen asynchronously).
   */
  connect(): void;
  /**
   * Disconnect the Stellar wallet and clear local state.
   *
   * - When a mock address is set: no-op + console warning (dev affordance).
   */
  disconnect(): void;
  /**
   * Sign a transaction XDR with the connected wallet.
   *
   * Delegates to `StellarWalletsKit.signTransaction` using the connected
   * address and the configured network passphrase as defaults. Both can be
   * overridden via `opts`.
   *
   * @param xdrStr - base64 XDR of the transaction envelope to sign.
   * @param opts - optional overrides for `networkPassphrase` and `address`.
   * @returns `{ signedTxXdr, signerAddress? }` on success.
   */
  signTransaction(
    xdrStr: string,
    opts?: { networkPassphrase?: string; address?: string },
  ): Promise<{ signedTxXdr: string; signerAddress?: string }>;
  /**
   * Sign an arbitrary UTF-8 message with SEP-0053 (`StellarWalletsKit.signMessage`)
   * and return the base64 `signedMessage`. Used by the auth challenge/verify
   * flow (#791).
   */
  signMessage(message: string): Promise<{ signature: string }>;
}

/**
 * Thrown by `signTransaction` when the wallet signed with another account than
 * the connected one (#2755). The shared store already holds the new account.
 */
export class StellarAccountChangedError extends Error {
  constructor(
    readonly expected: string,
    readonly signer: string,
  ) {
    super(
      `Wallet account changed: the wallet now uses ${short(signer)}, not ${short(expected)}. ` +
        "The app switched to the new account. Check its role and try again.",
    );
    this.name = "StellarAccountChangedError";
  }
}

function short(address: string): string {
  return address.length <= 12
    ? address
    : `${address.slice(0, 6)}…${address.slice(-4)}`;
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useStellarWallet(): StellarWalletState {
  // Read from the shared module-level store — reactive across all consumers.
  const realAddress = useStellarConnectionAddress();

  const mockAddress = useMockStellarAddress();
  const mockIsConnected = useMockStellarIsConnected();
  const { openGate } = useWalletGate();

  // On mount, try to read the last-known address from kit memory.
  // Guarded by a module-level `hydrated` flag so only one instance fires
  // `getAddress()` per page lifetime (the store is shared; subsequent mounts
  // already have the address in the store).
  useEffect(() => {
    if (isStellarConnectionHydrated()) return;
    markStellarConnectionHydrated();

    // Mirror the kit's active address (#2755). The kit updates it only on its
    // own connect/fetch calls, not when the account is switched inside the
    // extension; that case is caught at signing (StellarAccountChangedError).
    // Page-lifetime subscription, like the hydration flag above.
    StellarWalletsKit.on?.(KitEventType.STATE_UPDATED, ({ payload }) => {
      if (payload.address) setStellarConnectionAddress(payload.address);
    });

    void (async () => {
      try {
        const { address } = await StellarWalletsKit.getAddress();
        if (address) {
          setStellarConnectionAddress(address);
        }
      } catch {
        // No prior connection — leave address undefined.
      }
    })();
  }, []);

  // Resolved values — mock wins over real (same precedence as EVM).
  const address = mockAddress ?? realAddress;
  const isConnected =
    mockIsConnected !== undefined
      ? mockIsConnected
      : mockAddress !== undefined
        ? true
        : realAddress !== undefined;

  /**
   * The actual kit connect flow. Opens the picker modal, waits for the user to
   * select a wallet, and stores the returned public key in the shared store.
   */
  const runConnect = useCallback(async () => {
    try {
      const { address: newAddress } = await StellarWalletsKit.authModal();
      setStellarConnectionAddress(newAddress);
    } catch {
      // User dismissed the picker or the kit rejected — leave state unchanged.
    }
  }, []);

  const connect = useCallback(() => {
    // Mock short-circuit — dev affordance, bypasses the gate.
    if (mockAddress !== undefined) {
      return;
    }

    openGate(() => void runConnect());
  }, [mockAddress, openGate, runConnect]);

  const disconnect = useCallback(() => {
    if (mockAddress !== undefined) {
      console.warn(
        "[stellar mock] To disconnect the mock Stellar wallet, clear the localStorage keys:\n" +
          "  localStorage.removeItem('pipeline.mock.wallet.stellar.address')\n" +
          "  localStorage.removeItem('pipeline.mock.wallet.stellar.isConnected')",
      );
      return;
    }
    setStellarConnectionAddress(undefined);
    void StellarWalletsKit.disconnect();
  }, [mockAddress]);

  const signTransaction = useCallback(
    async (
      xdrStr: string,
      opts?: { networkPassphrase?: string; address?: string },
    ): Promise<{ signedTxXdr: string; signerAddress?: string }> => {
      // Mock path: signing a real Soroban tx is not mockable at the kit layer.
      if (mockAddress !== undefined) {
        return Promise.reject(
          new Error(
            "[stellar mock] signTransaction is not mockable; use the write-hook result mock keys instead",
          ),
        );
      }

      const expected = opts?.address ?? address;
      const result = await StellarWalletsKit.signTransaction(xdrStr, {
        networkPassphrase: opts?.networkPassphrase ?? getNetworkPassphrase(),
        address: expected,
      });
      // #2755: the kit never learns about an account switched inside the
      // extension (e.g. another Fordefi vault), so the signer is the first
      // place a mismatch shows. Follow the wallet's account and refuse this
      // signature: it was made for a transaction built for the old address.
      if (
        result.signerAddress &&
        expected &&
        result.signerAddress !== expected
      ) {
        setStellarConnectionAddress(result.signerAddress);
        throw new StellarAccountChangedError(expected, result.signerAddress);
      }
      return result;
    },
    [mockAddress, address],
  );

  const signMessage = useCallback(
    async (message: string): Promise<{ signature: string }> => {
      if (mockAddress !== undefined) {
        return Promise.reject(
          new Error(
            "[stellar mock] signMessage is not mockable; connect a real wallet to sign in",
          ),
        );
      }

      const { signedMessage, signerAddress } =
        await StellarWalletsKit.signMessage(message, {
          networkPassphrase: getNetworkPassphrase(),
          address,
        });
      // Same check as signTransaction: a challenge signed by another account
      // would only fail later in verify with a generic error.
      if (signerAddress && address && signerAddress !== address) {
        setStellarConnectionAddress(signerAddress);
        throw new StellarAccountChangedError(address, signerAddress);
      }
      return { signature: signedMessage };
    },
    [mockAddress, address],
  );

  return {
    address,
    isConnected,
    connect,
    disconnect,
    signTransaction,
    signMessage,
  };
}

// ── Per-wallet Soroban connect hook ───────────────────────────────────────────

/**
 * Well-known Soroban wallet IDs (the subset the app exposes in the Connect modal).
 */
export type SorobanWalletId =
  | typeof LOBSTR_ID
  | typeof FREIGHTER_ID
  | typeof XBULL_ID
  | typeof HANA_ID
  | typeof ALBEDO_ID
  | typeof RABET_ID;

export interface UseStellarConnectorsResult {
  /**
   * Connect to a specific Soroban wallet by its kit module id.
   *
   * - When a mock address is set: no-op (dev affordance).
   * - Otherwise: calls `StellarWalletsKit.setWallet(id)` then
   *   `StellarWalletsKit.fetchAddress()` and stores the returned address in the
   *   shared connection store so ALL `useStellarWallet()` consumers update.
   *
   * If the wallet is not installed/available, the kit will throw; callers
   * should handle errors (e.g. open the wallet's website in a new tab).
   */
  connectWallet(walletId: string, onUnavailable?: () => void): Promise<void>;
  /** Connects Fordefi with no list; `onMissing` runs when the extension is absent. */
  connectFordefi(onMissing: () => void): Promise<void>;
  /** The e2e test wallet's id when the app registered it (`registerStellarE2EWallet`). */
  e2eWalletId: string | undefined;
}

export function useStellarConnectors(): UseStellarConnectorsResult {
  const mockAddress = useMockStellarAddress();

  const connectWallet = useCallback(
    async (walletId: string, onUnavailable?: () => void): Promise<void> => {
      if (mockAddress !== undefined) {
        return;
      }

      setStellarConnectionAddress(undefined);
      try {
        StellarWalletsKit.setWallet(walletId);
        const { address: newAddress } = await StellarWalletsKit.fetchAddress();
        // Update the shared store so ALL consumers see the new address.
        setStellarConnectionAddress(newAddress);
      } catch {
        // Wallet unavailable — invoke callback so the caller can redirect.
        onUnavailable?.();
      }
    },
    [mockAddress],
  );

  // #2759: Fordefi-only apps skip the wallet list. The kit asks the extension
  // for the vault itself; a missing extension is reported apart from a
  // declined connect, so the caller can show the install link.
  const connectFordefi = useCallback(
    async (onMissing: () => void): Promise<void> => {
      if (mockAddress !== undefined) return;
      StellarWalletsKit.setWallet(FORDEFI_ID);
      if (!(await StellarWalletsKit.selectedModule.isAvailable())) {
        return onMissing();
      }
      await connectWallet(FORDEFI_ID);
    },
    [mockAddress, connectWallet],
  );

  return {
    connectWallet,
    connectFordefi,
    e2eWalletId: getStellarE2EWalletId(),
  };
}
