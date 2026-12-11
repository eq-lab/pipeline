// spec: docs/frontend/trustee-flows.md#disburse-1898
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  disburseConfigured,
  useDisburse,
  useEvmMinterBankCash,
  useEvmMinterPaused,
  useLoanDisbursementState,
} from "./useDisburse";
import { useEvmDeal } from "./useDealToken";

const sendMock = vi.fn();
const readRefHashSeenMock = vi.fn();
const fetchMinterPausedMock = vi.fn();
const readEvmMinterPausedMock = vi.fn();
const readEvmMinterBankCashMock = vi.fn();
const readEvmLoanDisbursementStateMock = vi.fn();
const readEvmDealMock = vi.fn();

vi.mock("@pipeline/wallet-connect", () => ({
  readRefHashSeen: (...args: unknown[]) => readRefHashSeenMock(...args),
  bankReferenceRefHash: async (reference: string) => `hash:${reference.trim()}`,
  readCanCall: vi.fn(),
  readDebtTrustline: vi.fn(),
  readLoanDisbursementState: vi.fn(),
  readLoanOwner: vi.fn(),
  readEvmMinterPaused: (...args: unknown[]) => readEvmMinterPausedMock(...args),
  readEvmMinterBankCash: (...args: unknown[]) =>
    readEvmMinterBankCashMock(...args),
  readEvmLoanDisbursementState: (...args: unknown[]) =>
    readEvmLoanDisbursementStateMock(...args),
  readEvmDeal: (...args: unknown[]) => readEvmDealMock(...args),
  readDeal: vi.fn(),
  readOperationSchedule: vi.fn(),
}));
vi.mock("./useConversions", () => ({
  fetchMinterPaused: () => fetchMinterPausedMock(),
  minterPoolStateKey: (id: string) => ["minter-pool-state", id],
}));
vi.mock("./useTrusteeActions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useTrusteeActions")>()),
  sendForApproval: (...args: unknown[]) => sendMock(...args),
}));

const { ENV_CONFIGURED, envMock } = vi.hoisted(() => {
  const configured = {
    STELLAR_CHAIN_ID: 99_000_001,
    EVM_CHAIN_ID: 560_048,
    STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
    STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
    STELLAR_YIELD_MINTER_ID: "CMINTER",
    STELLAR_LOAN_REGISTRY_EXECUTOR_ID: "CEXEC",
    STELLAR_LOAN_REGISTRY_ID: "CREGISTRY",
    STELLAR_DEAL_TOKEN_FACTORY_ID: "CFACTORY",
    EVM_MINTER_ADDRESS: "0x00000000000000000000000000000000000000e1",
    EVM_ACCESS_MANAGER_ADDRESS: "0x00000000000000000000000000000000000000a1",
    EVM_LOAN_REGISTRY_ADDRESS: "0x00000000000000000000000000000000000000b1",
    EVM_DEAL_TOKEN_FACTORY_ADDRESS:
      "0x00000000000000000000000000000000000000d1",
  };
  return { ENV_CONFIGURED: configured, envMock: { ...configured } };
});
vi.mock("@/lib/env", () => ({ ENV: envMock }));

let queryClient: QueryClient;
function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

const INPUT = {
  chainId: 99_000_001,
  loanId: 0,
  amountRaw: "500000000000",
  valueDate: 1_770_000_000,
  reference: " WIRE-1 ",
};

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  sendMock.mockReset();
  readRefHashSeenMock.mockReset();
  readRefHashSeenMock.mockResolvedValue(false);
  fetchMinterPausedMock.mockReset();
  fetchMinterPausedMock.mockResolvedValue(false);
  Object.assign(envMock, ENV_CONFIGURED);
  for (const mock of [
    readEvmMinterPausedMock,
    readEvmMinterBankCashMock,
    readEvmLoanDisbursementStateMock,
    readEvmDealMock,
  ]) {
    mock.mockReset();
  }
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("useDisburse", () => {
  it("refuses an unknown chain before any chain call", async () => {
    const { result } = renderHook(() => useDisburse(), { wrapper });
    await act(async () => {
      await expect(
        result.current.mutateAsync({ ...INPUT, chainId: 1234 }),
      ).rejects.toThrow(/Stellar only/);
    });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("short-circuits when not configured", async () => {
    envMock.STELLAR_DEAL_TOKEN_FACTORY_ID = "";
    const { result } = renderHook(() => useDisburse(), { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync(INPUT)).rejects.toThrow(
        "Disbursement isn't configured for this environment.",
      );
    });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("refuses a consumed reference without sending", async () => {
    readRefHashSeenMock.mockResolvedValue(true);
    const { result } = renderHook(() => useDisburse(), { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync(INPUT)).rejects.toThrow(
        /already recorded on-chain/,
      );
    });
    expect(readRefHashSeenMock).toHaveBeenCalledWith(
      expect.objectContaining({
        minterId: "CMINTER",
        refHash: "hash:WIRE-1",
      }),
    );
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("refuses when the minter is paused", async () => {
    fetchMinterPausedMock.mockResolvedValue(true);
    const { result } = renderHook(() => useDisburse(), { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync(INPUT)).rejects.toThrow(
        /minter is paused/,
      );
    });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("refuses an EVM target as not supported via backend", async () => {
    const { result } = renderHook(() => useDisburse(), { wrapper });
    await act(async () => {
      await expect(
        result.current.mutateAsync({ ...INPUT, chainId: 560_048 }),
      ).rejects.toThrow(/not supported via backend/i);
    });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("sends the trimmed-reference hash to the backend, then invalidates", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
    sendMock.mockResolvedValue({ hash: "", action: { id: "a1" } });
    const { result } = renderHook(() => useDisburse(), { wrapper });
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    await act(async () => {
      await expect(result.current.mutateAsync(INPUT)).resolves.toEqual({
        hash: "",
        action: { id: "a1" },
      });
    });
    expect(sendMock).toHaveBeenCalledWith(
      "disburse",
      {
        loan_id: 0,
        amount: "500000000000",
        value_date: 1_770_000_000,
        ref_hash: "hash:WIRE-1",
      },
      99_000_001,
    );
    for (const key of [
      "loan-disbursement",
      "loan-book",
      "cash-book",
      "audit-log",
      "debt-trustline",
    ]) {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: [key] });
    }
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["minter-pool-state", "CMINTER"],
    });
    const immediate = invalidate.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(invalidate.mock.calls.length).toBe(immediate * 2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(invalidate.mock.calls.length).toBe(immediate * 3);
  });
});

describe("EVM disbursement reads", () => {
  it("disburseConfigured needs all four EVM keys", () => {
    expect(disburseConfigured(560_048)).toBe(true);
    envMock.EVM_DEAL_TOKEN_FACTORY_ADDRESS = "";
    expect(disburseConfigured(560_048)).toBe(false);
    expect(disburseConfigured(99_000_001)).toBe(true);
  });

  it("reads the loan state, deal, bank cash and paused only on the EVM chain", async () => {
    readEvmLoanDisbursementStateMock.mockResolvedValue({ status: "Approved" });
    readEvmDealMock.mockResolvedValue({ debt: "0xdebt" });
    readEvmMinterBankCashMock.mockResolvedValue("5");
    readEvmMinterPausedMock.mockResolvedValue(false);
    const { result } = renderHook(
      () => ({
        loan: useLoanDisbursementState(560_048, 3),
        deal: useEvmDeal(560_048, 3),
        cash: useEvmMinterBankCash(true),
        paused: useEvmMinterPaused(true),
      }),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current.loan.isSuccess).toBe(true);
      expect(result.current.deal.isSuccess).toBe(true);
      expect(result.current.cash.isSuccess).toBe(true);
      expect(result.current.paused.isSuccess).toBe(true);
    });
    expect(readEvmLoanDisbursementStateMock).toHaveBeenCalledWith({
      registry: ENV_CONFIGURED.EVM_LOAN_REGISTRY_ADDRESS,
      loanId: 3,
    });
    expect(readEvmDealMock).toHaveBeenCalledWith({
      factory: ENV_CONFIGURED.EVM_DEAL_TOKEN_FACTORY_ADDRESS,
      loanId: 3,
    });
  });

  it("reads nothing for an unknown chain", () => {
    const { result } = renderHook(
      () => ({
        loan: useLoanDisbursementState(1234, 3),
        deal: useEvmDeal(1234, 3),
      }),
      { wrapper },
    );
    expect(result.current.loan.fetchStatus).toBe("idle");
    expect(result.current.deal.fetchStatus).toBe("idle");
    expect(readEvmLoanDisbursementStateMock).not.toHaveBeenCalled();
    expect(readEvmDealMock).not.toHaveBeenCalled();
  });

  it("the deal read stays idle when the factory is unset", () => {
    envMock.EVM_DEAL_TOKEN_FACTORY_ADDRESS = "";
    const { result } = renderHook(() => useEvmDeal(560_048, 3), { wrapper });
    expect(result.current.fetchStatus).toBe("idle");
  });
});
