// spec: docs/frontend/trustee-flows.md#cash-management--bank-wire-outs
import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const walletMock = vi.hoisted(() => ({
  send: vi.fn(),
  readWireOutRecord: vi.fn(),
}));

vi.mock("@pipeline/wallet-connect", () => ({
  readWireOutRecord: (...a: unknown[]) => walletMock.readWireOutRecord(...a),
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
  useCancelWireOut,
  useSettleWireOut,
  useWireOutRecords,
} from "./useWireOuts";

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
  walletMock.send.mockReset();
  walletMock.send.mockResolvedValue({ hash: "", action: { id: "a1" } });
  walletMock.readWireOutRecord.mockReset();
});

describe("useWireOutRecords", () => {
  it("reads each id under the minter-wire-out key", async () => {
    walletMock.readWireOutRecord.mockImplementation(
      async ({ id }: { id: number }) => ({ id, status: "Pending" }),
    );
    const { result } = renderHook(() => useWireOutRecords([3, 4], true), {
      wrapper,
    });
    await waitFor(() =>
      expect(result.current.every((q) => q.isSuccess)).toBe(true),
    );
    expect(walletMock.readWireOutRecord).toHaveBeenCalledWith(
      expect.objectContaining({ minterId: "CMINTER", id: 3 }),
    );
    expect(client.getQueryData(["minter-wire-out", "CMINTER", 4])).toEqual({
      id: 4,
      status: "Pending",
    });
  });

  it("does not read when disabled", () => {
    renderHook(() => useWireOutRecords([3], false), { wrapper });
    expect(walletMock.readWireOutRecord).not.toHaveBeenCalled();
  });
});

describe("mutations", () => {
  it("the config guard runs before any request", async () => {
    envMock.STELLAR_YIELD_MINTER_ID = "";
    const { result } = renderHook(() => useSettleWireOut(), { wrapper });
    await act(async () => {
      await expect(
        result.current.mutateAsync({
          id: 1,
          amountRaw: "10",
          valueDate: 1,
          refHash: "ab".repeat(32),
        }),
      ).rejects.toThrow(/not configured for this environment/);
    });
    expect(walletMock.send).not.toHaveBeenCalled();
  });

  it("settle: sends the raw amount and invalidates", async () => {
    const spy = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useSettleWireOut(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        id: 3,
        amountRaw: "12345670",
        valueDate: 1_700_000_000,
        refHash: "ab".repeat(32),
      });
    });
    expect(walletMock.send).toHaveBeenCalledWith("settle_wire_out", {
      id: 3,
      amount: "12345670",
      value_date: 1_700_000_000,
      ref_hash: "ab".repeat(32),
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["cash-book"] });
    expect(spy).toHaveBeenCalledWith({
      queryKey: ["minter-wire-out", "CMINTER", 3],
    });
  });

  it("cancel: sends the id", async () => {
    const { result } = renderHook(() => useCancelWireOut(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ id: 5 });
    });
    expect(walletMock.send).toHaveBeenCalledWith("cancel_wire_out", { id: 5 });
  });
});
