// spec: docs/frontend/trustee-flows.md#cash-management--conversions-and-bank-charges
import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const walletMock = vi.hoisted(() => ({
  send: vi.fn(),
  readMinterRamp: vi.fn(),
  readMinterPoolState: vi.fn(),
  readMinterPaused: vi.fn(),
}));

vi.mock("@pipeline/wallet-connect", () => ({
  readMinterRamp: (...a: unknown[]) => walletMock.readMinterRamp(...a),
  readMinterPoolState: (...a: unknown[]) =>
    walletMock.readMinterPoolState(...a),
  readMinterPaused: (...a: unknown[]) => walletMock.readMinterPaused(...a),
}));
vi.mock("./useTrusteeActions", () => ({
  sendForApproval: (...a: unknown[]) => walletMock.send(...a),
}));

const envMock = vi.hoisted(() => ({
  STELLAR_RPC_URL: "https://rpc.test",
  STELLAR_NETWORK_PASSPHRASE: "Test",
  STELLAR_YIELD_MINTER_ID: "CMINTER",
  STELLAR_LOAN_REGISTRY_EXECUTOR_ID: "CAM",
}));
vi.mock("@/lib/env", () => ({
  get ENV() {
    return envMock;
  },
}));

import {
  useCloseRamp,
  useMinterPaused,
  useMinterPoolState,
  useMinterRamps,
  useOpenRamp,
  useRecordExpense,
} from "./useConversions";

const HASH = "ab".repeat(32);

let client: QueryClient;
function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  envMock.STELLAR_YIELD_MINTER_ID = "CMINTER";
  envMock.STELLAR_LOAN_REGISTRY_EXECUTOR_ID = "CAM";
  for (const fn of [
    walletMock.send,
    walletMock.readMinterRamp,
    walletMock.readMinterPoolState,
    walletMock.readMinterPaused,
  ]) {
    fn.mockReset();
  }
  walletMock.send.mockResolvedValue({ hash: "", action: { id: "a1" } });
});

describe("chain reads", () => {
  it("reads each ramp id under the minter-ramp key, including id 0", async () => {
    walletMock.readMinterRamp.mockImplementation(
      async ({ id }: { id: number }) => ({ id, closed: false }),
    );
    const { result } = renderHook(() => useMinterRamps([0, 4], true), {
      wrapper,
    });
    await waitFor(() =>
      expect(result.current.every((q) => q.isSuccess)).toBe(true),
    );
    expect(walletMock.readMinterRamp).toHaveBeenCalledWith(
      expect.objectContaining({ minterId: "CMINTER", id: 0 }),
    );
    expect(client.getQueryData(["minter-ramp", "CMINTER", 4])).toEqual({
      id: 4,
      closed: false,
    });
  });

  it("does not read ramps when disabled", () => {
    renderHook(() => useMinterRamps([1], false), { wrapper });
    expect(walletMock.readMinterRamp).not.toHaveBeenCalled();
  });

  it("reads pool_state under the minter-pool-state key", async () => {
    const pool = {
      bankCash: "7341220000000",
      inFlight: "0",
      totalAssets: "7341220000000",
      readFailed: false,
    };
    walletMock.readMinterPoolState.mockResolvedValue(pool);
    const { result } = renderHook(() => useMinterPoolState(true), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual(pool));
    expect(walletMock.readMinterPoolState).toHaveBeenCalledWith(
      expect.objectContaining({ minterId: "CMINTER" }),
    );
    expect(client.getQueryData(["minter-pool-state", "CMINTER"])).toEqual(pool);
  });

  it("reads paused under the minter-paused key and respects enabled", async () => {
    walletMock.readMinterPaused.mockResolvedValue(false);
    renderHook(() => useMinterPaused(false), { wrapper });
    expect(walletMock.readMinterPaused).not.toHaveBeenCalled();
    const { result } = renderHook(() => useMinterPaused(true), { wrapper });
    await waitFor(() => expect(result.current.data).toBe(false));
    expect(client.getQueryData(["minter-paused", "CMINTER"])).toBe(false);
  });
});

describe("mutations", () => {
  it("the config guard runs before any request", async () => {
    envMock.STELLAR_YIELD_MINTER_ID = "";
    const { result } = renderHook(() => useOpenRamp(), { wrapper });
    await act(async () => {
      await expect(
        result.current.mutateAsync({
          direction: "UsdcToBank",
          amountRaw: "10",
          refHash: HASH,
        }),
      ).rejects.toThrow(/not configured for this environment/);
    });
    expect(walletMock.send).not.toHaveBeenCalled();
  });

  it("open: sends the direction and raw amount, then invalidates the book and pool", async () => {
    const spy = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useOpenRamp(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        direction: "BankToUsdc",
        amountRaw: "12345670",
        refHash: HASH,
      });
    });
    expect(walletMock.send).toHaveBeenCalledWith("open_ramp", {
      direction: "BankToUsdc",
      amount: "12345670",
      ref_hash: HASH,
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["cash-book"] });
    expect(spy).toHaveBeenCalledWith({
      queryKey: ["minter-pool-state", "CMINTER"],
    });
    expect(spy).not.toHaveBeenCalledWith({
      queryKey: ["minter-ramp", "CMINTER", expect.anything()],
    });
  });

  it("close: sends id 0 with received 0 and invalidates that ramp", async () => {
    const spy = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useCloseRamp(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        id: 0,
        receivedRaw: "0",
        refHash: HASH,
      });
    });
    expect(walletMock.send).toHaveBeenCalledWith("close_ramp", {
      id: 0,
      received: "0",
      ref_hash: HASH,
    });
    expect(spy).toHaveBeenCalledWith({
      queryKey: ["minter-ramp", "CMINTER", 0],
    });
    expect(spy).toHaveBeenCalledWith({
      queryKey: ["minter-pool-state", "CMINTER"],
    });
  });

  it("expense: sends the raw delta and value date", async () => {
    const { result } = renderHook(() => useRecordExpense(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        deltaRaw: "52500000",
        valueDate: 1_700_000_000,
        refHash: HASH,
      });
    });
    expect(walletMock.send).toHaveBeenCalledWith("record_expense", {
      delta: "52500000",
      value_date: 1_700_000_000,
      ref_hash: HASH,
    });
  });
});
