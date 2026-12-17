// spec: docs/frontend/trustee-flows.md#cash-management--bank-wire-outs
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { CashBookResponse } from "@/api/useCashBook";

vi.mock("@/api/useCashBook", () => ({ useCashBook: vi.fn() }));
vi.mock("@/auth/sessionStore", () => ({ useSessionState: vi.fn() }));
vi.mock("@/api/useEscrowedWires", () => ({
  useMinterPlusdId: vi.fn(),
  ensureMinterPlusdId: vi.fn(),
}));
vi.mock("@/api/useWireOuts", () => ({
  useWireOutRecords: vi.fn(),
  useWireOutAccess: vi.fn(),
  useSettleWireOut: vi.fn(),
  useCancelWireOut: vi.fn(),
  fetchWireOutRecord: vi.fn(),
  fetchEvmWireOutRecord: vi.fn(),
  useEvmWireOutRecords: vi.fn(),
  EVM_PLUSD_DECIMALS: 6,
}));
vi.mock("@pipeline/wallet-connect", () => ({
  useStellarWallet: vi.fn(),
  useEvmWallet: vi.fn(),
  readPlusdAuthorization: vi.fn(),
  readWireInRefHashSeen: vi.fn(),
  readEvmRefHashSeen: vi.fn(),
  wireInReturnRefHash: vi.fn(),
  parseUsdDollarsToI128: vi.fn(),
}));
const env = vi.hoisted(() => ({
  ENV: {
    STELLAR_CHAIN_ID: 99_000_001,
    EVM_CHAIN_ID: 560048,
    STELLAR_YIELD_MINTER_ID: "CMINTER",
    STELLAR_LOAN_REGISTRY_EXECUTOR_ID: "CAM",
    EVM_MINTER_ADDRESS: "",
    EVM_ACCESS_MANAGER_ADDRESS: "",
  },
}));
vi.mock("@/lib/env", () => env);

import { useCashBook } from "@/api/useCashBook";
import { useSessionState } from "@/auth/sessionStore";
import { useMinterPlusdId } from "@/api/useEscrowedWires";
import {
  fetchEvmWireOutRecord,
  fetchWireOutRecord,
  useCancelWireOut,
  useEvmWireOutRecords,
  useSettleWireOut,
  useWireOutAccess,
  useWireOutRecords,
} from "@/api/useWireOuts";
import {
  readEvmRefHashSeen,
  readPlusdAuthorization,
  readWireInRefHashSeen,
  useEvmWallet,
  useStellarWallet,
  wireInReturnRefHash,
} from "@pipeline/wallet-connect";
import {
  WIRE_OUT_PENDING_REFETCH_MS,
  WIRE_OUT_PENDING_WINDOW_MS,
  WIRE_OUT_REFETCH_MS,
  plusdAmount,
  settleValidation,
  useWireOutsSection,
  wireOutResultMessage,
} from "./-wire-outs";

const mockCashBook = vi.mocked(useCashBook);
const mockSession = vi.mocked(useSessionState);

const BOOK: CashBookResponse = {
  chain_id: 99_000_001,
  minter: "CMINTER",
  summary: { bank_cash: "0", in_flight: "0", complete: true },
  wire_ins: [],
  wire_outs: [
    {
      id: 7,
      status: "Pending",
      lp: "GLP",
      amount: "10.5",
      requested_at: "2026-11-03T10:15:00Z",
    },
  ],
  ramps: [],
};

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      {children}
    </QueryClientProvider>
  );
}

function setChain(status: string) {
  vi.mocked(useWireOutRecords).mockReturnValue([
    {
      data: { id: 7, lp: "GLP", amount: "105000000", requestedAt: 1, status },
      isPending: false,
      isError: false,
    },
  ] as unknown as ReturnType<typeof useWireOutRecords>);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSession.mockReturnValue({
    chainId: 99_000_001,
  } as unknown as ReturnType<typeof useSessionState>);
  mockCashBook.mockReturnValue({
    data: BOOK,
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useCashBook>);
  vi.mocked(useStellarWallet).mockReturnValue({
    isConnected: true,
    address: "GTRUSTEE",
  } as unknown as ReturnType<typeof useStellarWallet>);
  vi.mocked(useEvmWallet).mockReturnValue({
    isConnected: false,
    address: undefined,
  } as unknown as ReturnType<typeof useEvmWallet>);
  vi.mocked(useEvmWireOutRecords).mockReturnValue({
    data: undefined,
    isPending: true,
    isError: false,
    error: null,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useEvmWireOutRecords>);
  env.ENV.EVM_MINTER_ADDRESS = "";
  env.ENV.EVM_ACCESS_MANAGER_ADDRESS = "";
  vi.mocked(useMinterPlusdId).mockReturnValue(
    {} as ReturnType<typeof useMinterPlusdId>,
  );
  vi.mocked(useWireOutAccess).mockReturnValue({
    data: { immediate: true, delay: 0 },
    isPending: false,
    isError: false,
  } as unknown as ReturnType<typeof useWireOutAccess>);
  const mutation = {
    mutateAsync: vi.fn(),
    isPending: false,
    error: null,
    stage: null,
    reset: vi.fn(),
  };
  vi.mocked(useSettleWireOut).mockReturnValue(mutation);
  vi.mocked(useCancelWireOut).mockReturnValue(mutation);
});

afterEach(() => {
  vi.useRealTimers();
});

function lastRefetchMs(): number {
  const calls = mockCashBook.mock.calls;
  return calls[calls.length - 1]![1].refetchMs;
}

describe("useWireOutsSection polling", () => {
  it("polls at the slow rate while the chain agrees with the cash book", () => {
    setChain("Pending");
    renderHook(() => useWireOutsSection(), { wrapper });
    expect(lastRefetchMs()).toBe(WIRE_OUT_REFETCH_MS);
  });

  it("polls fast while pending-index and falls back after the window", () => {
    vi.useFakeTimers();
    setChain("Settled");
    const { result } = renderHook(() => useWireOutsSection(), { wrapper });
    expect(result.current.rows[0]!.chainState).toBe("settled-pending-index");
    expect(lastRefetchMs()).toBe(WIRE_OUT_PENDING_REFETCH_MS);
    act(() => {
      vi.advanceTimersByTime(WIRE_OUT_PENDING_WINDOW_MS + 1);
    });
    expect(lastRefetchMs()).toBe(WIRE_OUT_REFETCH_MS);
  });
});

describe("useWireOutsSection state", () => {
  it("is unsupported on EVM and does not enable the fetch", () => {
    mockSession.mockReturnValue({
      chainId: 560048,
    } as unknown as ReturnType<typeof useSessionState>);
    setChain("Pending");
    const { result } = renderHook(() => useWireOutsSection(), { wrapper });
    expect(result.current.state).toBe("unsupported");
    expect(mockCashBook.mock.calls[0]![1].enabled).toBe(false);
  });
});

describe("useWireOutsSection on Arbitrum One (EVM minter reads)", () => {
  const MINTER = "0x00000000000000000000000000000000000000cc";
  const LP = "0x00000000000000000000000000000000000000dd";
  const PENDING = {
    id: 3,
    lp: LP,
    amount: "10500000",
    requestedAt: 0,
    status: "Pending",
    refHash: "",
  };

  beforeEach(() => {
    env.ENV.EVM_MINTER_ADDRESS = MINTER;
    env.ENV.EVM_ACCESS_MANAGER_ADDRESS =
      "0x00000000000000000000000000000000000000bb";
    mockSession.mockReturnValue({
      chainId: 560048,
    } as unknown as ReturnType<typeof useSessionState>);
    vi.mocked(useEvmWallet).mockReturnValue({
      isConnected: true,
      address: "0xabcdef0000000000000000000000000000000001",
    } as unknown as ReturnType<typeof useEvmWallet>);
    vi.mocked(useEvmWireOutRecords).mockReturnValue({
      data: [
        PENDING,
        { ...PENDING, id: 4, status: "Settled", amount: "1000000" },
      ],
      isPending: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useEvmWireOutRecords>);
  });

  it("lists the minter's wire-outs in 6-decimal PLUSD, not the Stellar cash book", () => {
    const { result } = renderHook(() => useWireOutsSection(), { wrapper });
    expect(result.current.state).toBe("ready");
    expect(mockCashBook.mock.calls[0]![1].enabled).toBe(false);
    expect(vi.mocked(useEvmWireOutRecords).mock.calls[0]![0]).toBe(true);
    expect(
      result.current.rows.map((r) => [r.id, r.status, r.amount, r.chainState]),
    ).toEqual([
      [3, "Pending", "10.5 PLUSD", "confirmed"],
      [4, "Settled", "1 PLUSD", null],
    ]);
    expect(
      result.current.actionReason(result.current.rows[0]!, "settle_wire_out"),
    ).toBeNull();
  });

  it("settles with the EVM id, the 6-dp chain amount and a ref hash checked on the EVM minter", async () => {
    const hex = "ab".repeat(32);
    vi.mocked(wireInReturnRefHash).mockResolvedValue(hex);
    vi.mocked(readEvmRefHashSeen).mockResolvedValue(false);
    vi.mocked(fetchEvmWireOutRecord).mockResolvedValue(
      PENDING as Awaited<ReturnType<typeof fetchEvmWireOutRecord>>,
    );
    const mutation = {
      mutateAsync: vi.fn().mockResolvedValue({ hash: "0x99" }),
      isPending: false,
      error: null,
      stage: null,
      reset: vi.fn(),
    };
    vi.mocked(useSettleWireOut).mockReturnValue(mutation);

    const { result } = renderHook(() => useWireOutsSection(), { wrapper });
    act(() => result.current.openSettle(result.current.rows[0]!));
    expect(result.current.settle?.amountInput).toBe("10.5");
    act(() => result.current.setReference("WIRE-REF-1"));
    await act(async () => {
      await result.current.confirmSettle();
    });

    expect(readEvmRefHashSeen).toHaveBeenCalledWith({
      minter: MINTER,
      refHash: `0x${hex}`,
    });
    expect(readWireInRefHashSeen).not.toHaveBeenCalled();
    expect(fetchWireOutRecord).not.toHaveBeenCalled();
    expect(mutation.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: 3, amountRaw: "10500000", refHash: hex }),
    );
  });

  it("refuses an amount that differs at the 6th decimal", async () => {
    vi.mocked(wireInReturnRefHash).mockResolvedValue("ab".repeat(32));
    const { result } = renderHook(() => useWireOutsSection(), { wrapper });
    act(() => result.current.openSettle(result.current.rows[0]!));
    act(() => result.current.setAmountInput("10.500001"));
    act(() => result.current.setReference("WIRE-REF-1"));
    expect(settleValidation(result.current.settle!)).toMatch(
      /full requested amount \(10\.5 PLUSD\)/,
    );
  });

  it("cancels without a Stellar PLUSD authorisation read", async () => {
    const { result } = renderHook(() => useWireOutsSection(), { wrapper });
    await act(async () => {
      await result.current.openCancel(result.current.rows[0]!);
    });
    expect(result.current.cancel?.phase).toBe("authorized");
    expect(readPlusdAuthorization).not.toHaveBeenCalled();
  });
});

describe("useWireOutsSection bank account", () => {
  const ACCOUNT = {
    account_holder_name: "Zeta Fund SA",
    bank_name: "Example Bank AG",
    bank_address: null,
    iban: "CH9300762011623852957",
    account_number: null,
    swift_bic_code: null,
    routing_number: null,
  };

  it("carries the served account and its state on each row", () => {
    setChain("Pending");
    mockCashBook.mockReturnValue({
      data: {
        ...BOOK,
        wire_outs: [
          { ...BOOK.wire_outs[0]!, lp_id: 3, bank_account: ACCOUNT },
          { ...BOOK.wire_outs[0]!, id: 8, lp_id: 3 },
          { ...BOOK.wire_outs[0]!, id: 9 },
        ],
      },
      isPending: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useCashBook>);
    const { result } = renderHook(() => useWireOutsSection(), { wrapper });
    expect(result.current.rows.map((r) => r.bankAccountState)).toEqual([
      "served",
      "missing",
      "unresolved",
    ]);
    expect(result.current.rows[0]!.bankAccount).toEqual(ACCOUNT);
    expect(result.current.rows[1]!.bankAccount).toBeNull();
  });

  it("toggles the disclosure by wire-out id", () => {
    setChain("Pending");
    const { result } = renderHook(() => useWireOutsSection(), { wrapper });
    expect(result.current.isBankAccountOpen(7)).toBe(false);
    act(() => result.current.toggleBankAccount(7));
    expect(result.current.isBankAccountOpen(7)).toBe(true);
    act(() => result.current.toggleBankAccount(7));
    expect(result.current.isBankAccountOpen(7)).toBe(false);
  });
});

describe("presenters", () => {
  it("formats the served amount with grouping and a PLUSD suffix", () => {
    expect(plusdAmount("1234567.123456")).toBe("1,234,567.123456 PLUSD");
  });

  it("builds the unverified message", () => {
    expect(
      wireOutResultMessage({
        kind: "unverified",
        id: 2,
        hash: "H",
        action: "cancelled",
      }),
    ).toBe(
      "Wire-out #2 cancelled on-chain, but the result could not be re-read. Refresh the list. Transaction H.",
    );
  });
});
