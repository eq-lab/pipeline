// spec: docs/frontend/trustee-flows.md#cash-reporter-bookings
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useRecordIncome } from "./useRecordIncome";

const readRefHashSeenMock = vi.fn();
const sendMock = vi.fn();

vi.mock("@pipeline/wallet-connect", () => ({
  readRefHashSeen: (...args: unknown[]) => readRefHashSeenMock(...args),
  bankReferenceRefHash: async (reference: string) => `hash:${reference.trim()}`,
  parseUsdDollarsToI128: (amount: string) =>
    BigInt(Math.round(Number(amount) * 1e7)),
}));
vi.mock("./useTrusteeActions", () => ({
  sendForApproval: (...args: unknown[]) => sendMock(...args),
}));

const { ENV_CONFIGURED, envState } = vi.hoisted(() => {
  const ENV_CONFIGURED = {
    STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
    STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
    STELLAR_YIELD_MINTER_ID: "CMINTER",
  };
  return { ENV_CONFIGURED, envState: { current: { ...ENV_CONFIGURED } } };
});
vi.mock("@/lib/env", () => ({
  get ENV() {
    return envState.current;
  },
}));

let queryClient: QueryClient;
function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

const INPUT = {
  amount: "1250.50",
  valueDate: 1_770_000_000,
  reference: " BANK-REF-1 ",
};

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  sendMock.mockReset();
  sendMock.mockResolvedValue({ hash: "", action: { id: "a1" } });
  readRefHashSeenMock.mockReset();
  readRefHashSeenMock.mockResolvedValue(false);
  envState.current = { ...ENV_CONFIGURED };
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

function fakeRelayTimers() {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout"],
    shouldAdvanceTime: true,
  });
}

describe("useRecordIncome", () => {
  it("short-circuits when the minter id is unset", async () => {
    envState.current = { ...ENV_CONFIGURED, STELLAR_YIELD_MINTER_ID: "" };
    const { result } = renderHook(() => useRecordIncome(), { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync(INPUT)).rejects.toThrow(
        "On-chain bank income booking is not configured for this environment.",
      );
    });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("throws RefHashSeen and never sends when the reference is consumed", async () => {
    readRefHashSeenMock.mockResolvedValue(true);
    const { result } = renderHook(() => useRecordIncome(), { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync(INPUT)).rejects.toThrow(
        /^RefHashSeen/,
      );
    });
    expect(readRefHashSeenMock).toHaveBeenCalledWith(
      expect.objectContaining({
        minterId: "CMINTER",
        refHash: "hash:BANK-REF-1",
      }),
    );
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("sends record_income for approval and invalidates the caches", async () => {
    fakeRelayTimers();
    const { result } = renderHook(() => useRecordIncome(), { wrapper });
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    await act(async () => {
      await result.current.mutateAsync(INPUT);
    });
    expect(sendMock).toHaveBeenCalledWith("record_income", {
      amount: "12505000000",
      value_date: 1_770_000_000,
      ref_hash: "hash:BANK-REF-1",
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["capital-allocation"],
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["audit-log"] });
  });
});
