// @vitest-environment node
// spec: packages/frontend/src/wallet/README.md "E2E test wallet"

import { beforeEach, describe, expect, it, vi } from "vitest";

const { register, registerEvm } = vi.hoisted(() => ({
  register: vi.fn(),
  registerEvm: vi.fn(),
}));
vi.mock("@pipeline/wallet-connect", () => ({
  FORDEFI_EVM_RDNS: "com.fordefi",
  registerStellarE2EWallet: register,
  registerEvmE2EConnector: registerEvm,
}));
vi.mock("@/lib/env", () => ({ ENV: {} }));

// eslint-disable-next-line no-restricted-imports -- a throwaway key and the passphrases, test only
import { Keypair, Networks } from "@stellar/stellar-sdk";
import { loadE2EFordefiEvm, loadE2EWallet } from "./e2eWallet";

describe("loadE2EFordefiEvm", () => {
  const evm = {
    DEV: true,
    VITE_E2E_WALLET: "1",
    E2E_EVM_WALLET_KEY: `0x${"11".repeat(32)}`,
  };
  beforeEach(() => registerEvm.mockClear());

  it("registers the stand-in under the Fordefi rdns on 31337", async () => {
    expect(await loadE2EFordefiEvm(evm, 31337)).toBe(true);
    const connector = registerEvm.mock.calls[0]![0]({
      chains: [{ id: 31337, rpcUrls: { default: { http: ["http://x"] } } }],
    });
    expect(connector.id).toBe("com.fordefi");
  });

  it("is absent on Arbitrum One, without the flag, the key or a dev build", async () => {
    expect(await loadE2EFordefiEvm(evm, 42161)).toBe(false);
    for (const off of [
      { VITE_E2E_WALLET: "" },
      { E2E_EVM_WALLET_KEY: undefined },
      { DEV: false },
    ])
      expect(await loadE2EFordefiEvm({ ...evm, ...off }, 31337)).toBe(false);
    expect(registerEvm).not.toHaveBeenCalled();
  });
});

const STANDALONE = Networks.STANDALONE;
const on = {
  DEV: true,
  VITE_E2E_WALLET: "1",
  E2E_WALLET_SECRET: Keypair.random().secret(),
};

describe("loadE2EWallet (trustee)", () => {
  beforeEach(() => register.mockClear());

  it("registers the test wallet with the flag on the standalone network in dev", async () => {
    expect(await loadE2EWallet(on, STANDALONE)).toBe(true);
    expect(register).toHaveBeenCalledWith(
      expect.objectContaining({ productId: "pipeline-e2e-wallet" }),
    );
  });

  it("is absent without the flag", async () => {
    expect(
      await loadE2EWallet({ ...on, VITE_E2E_WALLET: undefined }, STANDALONE),
    ).toBe(false);
    expect(
      await loadE2EWallet({ ...on, VITE_E2E_WALLET: "" }, STANDALONE),
    ).toBe(false);
    expect(register).not.toHaveBeenCalled();
  });

  it("is absent outside a dev build", async () => {
    expect(await loadE2EWallet({ ...on, DEV: false }, STANDALONE)).toBe(false);
    expect(register).not.toHaveBeenCalled();
  });

  it("is absent with a foreign passphrase", async () => {
    for (const p of [Networks.TESTNET, Networks.PUBLIC, ""])
      expect(await loadE2EWallet(on, p)).toBe(false);
    expect(register).not.toHaveBeenCalled();
  });
});
