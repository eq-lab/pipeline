// spec: docs/frontend/trustee-flows.md#close-loan-gating--the-close-checklist-1090-supersedes-the-884-gate
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useRecordPayment } from "./useRecordPayment";

const readNextRepaymentIdMock = vi.fn();
const repaymentRefHashMock = vi.fn();
const sendMock = vi.fn();
const STELLAR_CHAIN = 1000;
const EVM_CHAIN = 560048;

vi.mock("@pipeline/wallet-connect", () => ({
  readNextRepaymentId: (...args: unknown[]) => readNextRepaymentIdMock(...args),
  repaymentRefHash: (...args: unknown[]) => repaymentRefHashMock(...args),
}));
vi.mock("./useTrusteeActions", () => ({
  NOT_SUPPORTED_VIA_BACKEND: "Not supported via backend",
  sendForApproval: (...args: unknown[]) => sendMock(...args),
}));

const envMock = vi.hoisted(() => ({
  STELLAR_CHAIN_ID: 1000,
  EVM_CHAIN_ID: 560048,
  STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
  STELLAR_LOAN_REGISTRY_ID: "CREGISTRY",
  STELLAR_YIELD_MINTER_ID: "CMINTER",
}));

vi.mock("@/lib/env", () => ({ ENV: envMock }));

let queryClient: QueryClient;

function makeWrapper() {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return function wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

const INPUT = {
  loanId: 4488,
  repayment: { offtaker_received: "100" } as never,
  valueDate: 1_793_059_200,
  chainId: STELLAR_CHAIN as number | undefined,
};

function keys(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.map(
    (c) => (c[0] as { queryKey: unknown[] }).queryKey[0],
  );
}

beforeEach(() => {
  sendMock.mockReset();
  sendMock.mockResolvedValue({ hash: "", action: { id: "a1" } });
  readNextRepaymentIdMock.mockReset().mockResolvedValue(3);
  repaymentRefHashMock.mockReset().mockResolvedValue("ab".repeat(32));
  envMock.STELLAR_YIELD_MINTER_ID = "CMINTER";
  envMock.STELLAR_LOAN_REGISTRY_ID = "CREGISTRY";
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function fakeRelayTimers() {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout"],
    shouldAdvanceTime: true,
  });
}

describe("useRecordPayment invalidation", () => {
  it("invalidates loan-book, financials and waterfall immediately on success", async () => {
    fakeRelayTimers();
    const { result } = renderHook(() => useRecordPayment(), {
      wrapper: makeWrapper(),
    });
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    await act(async () => {
      await result.current.mutateAsync(INPUT);
    });
    expect(keys(spy)).toEqual([
      "loan-book",
      "loan-financials",
      "loan-security",
      "loan-waterfall",
    ]);
  });

  it("re-invalidates loan-book and financials at 5 s and 15 s", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useRecordPayment(), {
      wrapper: makeWrapper(),
    });
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    await act(async () => {
      await result.current.mutateAsync(INPUT);
    });
    spy.mockClear();
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(keys(spy)).toEqual([
      "loan-book",
      "loan-financials",
      "loan-security",
    ]);
    spy.mockClear();
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(keys(spy)).toEqual([
      "loan-book",
      "loan-financials",
      "loan-security",
    ]);
  });

  it("invalidates nothing on failure", async () => {
    vi.useFakeTimers();
    sendMock.mockRejectedValue(new Error("boom"));
    const { result } = renderHook(() => useRecordPayment(), {
      wrapper: makeWrapper(),
    });
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    await act(async () => {
      await result.current.mutateAsync(INPUT).catch(() => {});
    });
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("useRecordPayment repay action", () => {
  it("sends repay for approval with the derived ref hash, value date and sale id 0", async () => {
    fakeRelayTimers();
    const { result } = renderHook(() => useRecordPayment(), {
      wrapper: makeWrapper(),
    });
    await act(async () => {
      await result.current.mutateAsync(INPUT);
    });
    expect(readNextRepaymentIdMock).toHaveBeenCalledWith(
      expect.objectContaining({ registryId: "CREGISTRY", loanId: 4488 }),
    );
    expect(repaymentRefHashMock).toHaveBeenCalledWith({
      registryId: "CREGISTRY",
      loanId: 4488,
      nextRepaymentId: 3,
    });
    expect(sendMock).toHaveBeenCalledWith(
      "repay",
      {
        loan_id: 4488,
        repayment: INPUT.repayment,
        value_date: 1_793_059_200,
        ref_hash: "ab".repeat(32),
        sale_id: 0,
      },
      STELLAR_CHAIN,
    );
  });

  it("stays on the Stellar path for a legacy row without a chain id", async () => {
    fakeRelayTimers();
    const { result } = renderHook(() => useRecordPayment(), {
      wrapper: makeWrapper(),
    });
    await act(async () => {
      await result.current.mutateAsync({ ...INPUT, chainId: undefined });
    });
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it.each(["STELLAR_YIELD_MINTER_ID", "STELLAR_LOAN_REGISTRY_ID"] as const)(
    "throws the not-configured error when %s is empty",
    async (key) => {
      envMock[key] = "";
      const { result } = renderHook(() => useRecordPayment(), {
        wrapper: makeWrapper(),
      });
      await act(async () => {
        await expect(result.current.mutateAsync(INPUT)).rejects.toThrow(
          /not configured for this environment/,
        );
      });
      expect(sendMock).not.toHaveBeenCalled();
    },
  );

  it.each([EVM_CHAIN, 1234])(
    "refuses chain %s as not supported via backend before any read",
    async (chainId) => {
      const { result } = renderHook(() => useRecordPayment(), {
        wrapper: makeWrapper(),
      });
      await act(async () => {
        await expect(
          result.current.mutateAsync({ ...INPUT, chainId }),
        ).rejects.toThrow(/not supported via backend/i);
      });
      expect(readNextRepaymentIdMock).not.toHaveBeenCalled();
      expect(sendMock).not.toHaveBeenCalled();
    },
  );
});
