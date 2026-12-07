import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const PLUSD = "0x00000000000000000000000000000000000000a1";
const USDC = "0x00000000000000000000000000000000000000b2";
const CLEAN = "0x00000000000000000000000000000000000000c3";
const ZERO = "0x0000000000000000000000000000000000000000";

const { env, readState, readSpy } = vi.hoisted(() => ({
  env: { EVM_CLEAN_WALLET_ADDRESS: "" },
  readState: {
    totalSupply: undefined as bigint | undefined,
    balanceOf: undefined as bigint | undefined,
    decimals: undefined as number | undefined,
  },
  readSpy: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ ENV: env }));

vi.mock("./useDepositManager", () => ({
  useDepositManagerAddresses: () => ({
    plusd: PLUSD,
    usdc: USDC,
    isLoading: false,
    error: null,
  }),
}));

vi.mock("wagmi", () => ({
  useReadContract: (args: {
    functionName: keyof typeof readState;
    query?: { enabled?: boolean };
  }) => {
    readSpy(args);
    const enabled = args.query?.enabled ?? true;
    if (!enabled) return { data: undefined, isLoading: false, error: null };
    return {
      data: readState[args.functionName],
      isLoading: false,
      error: null,
    };
  },
}));

import {
  useEvmPlusdTotalSupply,
  useEvmUsdcCustodyBalance,
} from "./useEvmFinancialPositionReads";

beforeEach(() => {
  env.EVM_CLEAN_WALLET_ADDRESS = CLEAN;
  readState.totalSupply = 9_000_000_000n;
  readState.balanceOf = 10_000_000_000n;
  readState.decimals = 6;
  readSpy.mockClear();
});

describe("useEvmPlusdTotalSupply", () => {
  it("formats totalSupply at the live decimals", () => {
    const { result } = renderHook(() => useEvmPlusdTotalSupply());
    expect(result.current.data).toBe("9000");
  });

  it("does not read when disabled", () => {
    const { result } = renderHook(() =>
      useEvmPlusdTotalSupply({ enabled: false }),
    );
    expect(result.current.data).toBeUndefined();
    expect(readSpy.mock.calls.every(([a]) => a.query?.enabled === false)).toBe(
      true,
    );
  });
});

describe("useEvmUsdcCustodyBalance", () => {
  it("reads the USDC balance of the clean wallet at the live decimals", () => {
    const { result } = renderHook(() => useEvmUsdcCustodyBalance());
    expect(result.current.data).toBe("10000");
    const balanceCall = readSpy.mock.calls.find(
      ([a]) => a.functionName === "balanceOf",
    )![0];
    expect(balanceCall.args).toEqual([CLEAN]);
  });

  it("never falls back to the zero address when the wallet is missing", () => {
    env.EVM_CLEAN_WALLET_ADDRESS = "";
    renderHook(() => useEvmUsdcCustodyBalance());
    const balanceCall = readSpy.mock.calls.find(
      ([a]) => a.functionName === "balanceOf",
    )![0];
    expect(balanceCall.args).not.toEqual([ZERO]);
    expect(balanceCall.args).toEqual([""]);
    expect(balanceCall.query?.enabled).toBe(true);
  });

  it("returns no data on a failed read", () => {
    readState.balanceOf = undefined;
    const { result } = renderHook(() => useEvmUsdcCustodyBalance());
    expect(result.current.data).toBeUndefined();
  });
});
