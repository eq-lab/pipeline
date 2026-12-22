// The e2e test wallets in the Operations Console: a vite dev server and VITE_E2E_WALLET only, Stellar on the standalone passphrase, the Fordefi EVM stand-in on 31337; see packages/frontend/src/wallet/README.md "E2E test wallet".

import {
  FORDEFI_EVM_RDNS,
  registerEvmE2EConnector,
  registerStellarE2EWallet,
} from "@pipeline/wallet-connect";
import type { E2EEvmWalletEnv } from "@pipeline/wallet-connect/e2e-evm-wallet";
import type { E2EWalletEnv } from "@pipeline/wallet-connect/e2e-wallet";
import { ENV } from "@/lib/env";

/* eslint-disable no-restricted-syntax -- the literal import.meta.env.DEV lets a production build drop the import() */
export async function loadE2EWallet(
  env: E2EWalletEnv = import.meta.env,
  passphrase: string = ENV.STELLAR_NETWORK_PASSPHRASE,
): Promise<boolean> {
  if (import.meta.env.DEV && env.VITE_E2E_WALLET) {
    const { e2eWalletModule } =
      await import("@pipeline/wallet-connect/e2e-wallet");
    const module = e2eWalletModule(env, passphrase);
    if (module) registerStellarE2EWallet(module);
    return module !== undefined;
  }
  return false;
}

export async function loadE2EFordefiEvm(
  env: E2EEvmWalletEnv = import.meta.env,
  chainId: number = ENV.EVM_CHAIN_ID,
): Promise<boolean> {
  if (import.meta.env.DEV && env.VITE_E2E_WALLET && env.E2E_EVM_WALLET_KEY) {
    const { e2eEvmConnector } =
      await import("@pipeline/wallet-connect/e2e-evm-wallet");
    const connector = e2eEvmConnector(env, chainId, {
      id: FORDEFI_EVM_RDNS,
      name: "Fordefi (e2e stand-in)",
    });
    if (connector) registerEvmE2EConnector(connector);
    return connector !== undefined;
  }
  return false;
}
/* eslint-enable no-restricted-syntax */
