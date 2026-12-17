// spec: docs/frontend/trustee-flows.md#arbitrum-one-cash-actions-2840
import { beforeEach, describe, expect, it, vi } from "vitest";

const wc = vi.hoisted(() => ({
  executeEvmMinterCash: vi.fn(),
  readEvmCanCall: vi.fn(),
}));

vi.mock("@pipeline/wallet-connect", () => ({
  executeEvmMinterCash: wc.executeEvmMinterCash,
  readEvmCanCall: wc.readEvmCanCall,
  evmMinterCashSelector: (fn: string) => `sel:${fn}`,
}));

const ENV = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("@/lib/env", () => ({ ENV }));

import { readEvmMinterCashAccess, runEvmMinterCash } from "@/lib/evmMinterCash";

const AM = "0x00000000000000000000000000000000000000bb";
const MINTER = "0x00000000000000000000000000000000000000cc";
const WALLET = {
  kind: "evm" as const,
  address: "0x00000000000000000000000000000000000000aa",
  isConnected: true,
};
const CALL = { fn: "cancelWireOut" as const, id: 4 };

describe("runEvmMinterCash", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(ENV, {
      EVM_DISABLED: false,
      EVM_CHAIN_ID: 42161,
      EVM_ACCESS_MANAGER_ADDRESS: AM,
      EVM_MINTER_ADDRESS: MINTER,
    });
    wc.executeEvmMinterCash.mockResolvedValue({ hash: "0xh" });
  });

  it("signs through the AccessManager on the EVM chain with the connected vault", async () => {
    await expect(runEvmMinterCash(WALLET, CALL, "nc")).resolves.toEqual({
      hash: "0xh",
    });
    expect(wc.executeEvmMinterCash).toHaveBeenCalledWith({
      accessManager: AM,
      minter: MINTER,
      caller: WALLET.address,
      chainId: 42161,
      call: CALL,
      onStageChange: undefined,
    });
  });

  it("refuses unconfigured and disconnected before any RPC call", () => {
    expect(() =>
      runEvmMinterCash({ ...WALLET, isConnected: false }, CALL, "nc"),
    ).toThrow("EVM wallet not connected.");
    Object.assign(ENV, { EVM_MINTER_ADDRESS: "" });
    expect(() => runEvmMinterCash(WALLET, CALL, "nc")).toThrow("nc");
    expect(wc.executeEvmMinterCash).not.toHaveBeenCalled();
  });

  it("reads the role line from canCall on the Arbitrum AccessManager", async () => {
    wc.readEvmCanCall.mockResolvedValue({ immediate: false, delay: 3600 });
    await expect(
      readEvmMinterCashAccess(WALLET.address, "settleWireOut"),
    ).resolves.toEqual({ immediate: false, delay: 3600 });
    expect(wc.readEvmCanCall).toHaveBeenCalledWith({
      accessManager: AM,
      caller: WALLET.address,
      target: MINTER,
      selector: "sel:settleWireOut",
    });
  });
});
