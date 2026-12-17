// spec: docs/frontend/trustee-flows.md#cash-management--escrowed-wires
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { LpDetail } from "@/api/useLp";
import type { LpSummary } from "@/api/useLps";

vi.mock("@/api/useCashBook", () => ({ useCashBook: vi.fn() }));
vi.mock("@/api/useLps", () => ({ useLps: vi.fn() }));
vi.mock("@/api/useLp", () => ({ fetchLp: vi.fn() }));
vi.mock("@/auth/sessionStore", () => ({ useSessionState: vi.fn() }));
vi.mock("@/api/useEscrowedWires", () => ({
  useMinterWireIns: vi.fn(() => []),
  useMinterPlusdId: vi.fn(),
  useWireEscrowAccess: vi.fn(),
  useAssignWireIn: vi.fn(),
  useReturnWireIn: vi.fn(),
  fetchMinterWireIn: vi.fn(),
  fetchEvmWireIn: vi.fn(),
  useEvmWireInRecords: vi.fn(),
  ensureMinterPlusdId: vi.fn(),
}));
vi.mock("@/api/useWireOuts", () => ({ EVM_PLUSD_DECIMALS: 6 }));
vi.mock("@pipeline/wallet-connect", () => ({
  useStellarWallet: vi.fn(),
  useEvmWallet: vi.fn(),
  readPlusdAuthorization: vi.fn(),
  readWireInRefHashSeen: vi.fn(),
  readEvmRefHashSeen: vi.fn(),
  wireInReturnRefHash: vi.fn(),
}));
const MINTER = "0x00000000000000000000000000000000000000cc";
const env = vi.hoisted(() => ({
  ENV: {
    STELLAR_CHAIN_ID: 99_000_001,
    EVM_CHAIN_ID: 42161,
    STELLAR_YIELD_MINTER_ID: "CMINTER",
    STELLAR_LOAN_REGISTRY_EXECUTOR_ID: "CAM",
    EVM_MINTER_ADDRESS: "0x00000000000000000000000000000000000000cc",
    EVM_ACCESS_MANAGER_ADDRESS: "0x00000000000000000000000000000000000000bb",
  },
}));
vi.mock("@/lib/env", () => env);

import { useCashBook } from "@/api/useCashBook";
import { useLps } from "@/api/useLps";
import { fetchLp } from "@/api/useLp";
import { useSessionState } from "@/auth/sessionStore";
import {
  fetchEvmWireIn,
  fetchMinterWireIn,
  useAssignWireIn,
  useEvmWireInRecords,
  useReturnWireIn,
  useWireEscrowAccess,
} from "@/api/useEscrowedWires";
import {
  readEvmRefHashSeen,
  readPlusdAuthorization,
  readWireInRefHashSeen,
  useEvmWallet,
  useStellarWallet,
  wireInReturnRefHash,
} from "@pipeline/wallet-connect";
import { lpOptions, useEscrowedWiresSection } from "./-escrowed-wires";

const LP_EVM = "0x00000000000000000000000000000000000000dd";
const ESCROWED = {
  id: 2,
  amount: "1234500000",
  receiver: "",
  refHash: "",
  returnRef: "",
  status: "Escrowed",
  valueDate: 0,
};
const LPS = [
  {
    id: 1,
    legal_name: "Stellar Only",
    stellar_address: "GSTELLAR",
    address_linked_at: "2026-10-01T00:00:00Z",
    evm_address: null,
    evm_address_linked_at: null,
  },
  {
    id: 2,
    legal_name: "Arb Fund",
    stellar_address: null,
    address_linked_at: null,
    evm_address: LP_EVM,
    evm_address_linked_at: "2026-10-01T00:00:00Z",
  },
  {
    id: 3,
    legal_name: "Unlinked EVM",
    stellar_address: null,
    address_linked_at: null,
    evm_address: "0x00000000000000000000000000000000000000ee",
    evm_address_linked_at: null,
  },
] as unknown as LpSummary[];

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      {children}
    </QueryClientProvider>
  );
}

function mutation(hash: string) {
  return {
    mutateAsync: vi.fn().mockResolvedValue({ hash }),
    isPending: false,
    error: null,
    stage: null,
    reset: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useSessionState).mockReturnValue({
    chainId: 42161,
  } as unknown as ReturnType<typeof useSessionState>);
  vi.mocked(useCashBook).mockReturnValue({
    data: undefined,
    isPending: true,
    isError: false,
    error: null,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useCashBook>);
  vi.mocked(useStellarWallet).mockReturnValue({
    isConnected: false,
    address: undefined,
  } as unknown as ReturnType<typeof useStellarWallet>);
  vi.mocked(useEvmWallet).mockReturnValue({
    isConnected: true,
    address: "0x00000000000000000000000000000000000000e1",
  } as unknown as ReturnType<typeof useEvmWallet>);
  vi.mocked(useEvmWireInRecords).mockReturnValue({
    data: [ESCROWED, { ...ESCROWED, id: 3, status: "Assigned" }],
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useEvmWireInRecords>);
  vi.mocked(useLps).mockReturnValue({
    data: { lps: LPS },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useLps>);
  vi.mocked(useWireEscrowAccess).mockReturnValue({
    data: { immediate: true, delay: 0 },
    isPending: false,
    isError: false,
  } as unknown as ReturnType<typeof useWireEscrowAccess>);
  vi.mocked(useAssignWireIn).mockReturnValue(mutation("0xa1"));
  vi.mocked(useReturnWireIn).mockReturnValue(mutation("0xr1"));
  vi.mocked(fetchEvmWireIn).mockResolvedValue(
    ESCROWED as Awaited<ReturnType<typeof fetchEvmWireIn>>,
  );
});

describe("lpOptions", () => {
  it("keeps lenders with a linked address on the chain kind", () => {
    expect(lpOptions(LPS).map((lp) => lp.id)).toEqual([1]);
    expect(lpOptions(LPS, "evm").map((lp) => lp.id)).toEqual([2]);
  });
});

describe("useEscrowedWiresSection on Arbitrum One (EVM minter reads)", () => {
  it("lists the minter's escrowed wire-ins in 6-decimal units, not the Stellar cash book", () => {
    const { result } = renderHook(() => useEscrowedWiresSection(), {
      wrapper,
    });
    expect(result.current.state).toBe("ready");
    expect(vi.mocked(useCashBook).mock.calls[0]![1].enabled).toBe(false);
    expect(vi.mocked(useEvmWireInRecords).mock.calls[0]![0]).toBe(true);
    expect(
      result.current.rows.map((r) => [r.id, r.amountRaw, r.chainState]),
    ).toEqual([[2, "1234.5", "confirmed"]]);
    expect(result.current.minterMismatch).toBe(false);
    expect(
      result.current.actionReason(result.current.rows[0]!, "assign_wire_in"),
    ).toBeNull();
    expect(result.current.lps.map((lp) => lp.id)).toEqual([2]);
  });

  it("is unsupported when no EVM minter is configured", () => {
    env.ENV.EVM_MINTER_ADDRESS = "";
    try {
      const { result } = renderHook(() => useEscrowedWiresSection(), {
        wrapper,
      });
      expect(result.current.state).toBe("unsupported");
    } finally {
      env.ENV.EVM_MINTER_ADDRESS = MINTER;
    }
  });

  it("assigns to the lender's linked EVM address after re-reading the wire on the EVM minter", async () => {
    vi.mocked(fetchLp).mockResolvedValue({
      ...LPS[1],
    } as unknown as LpDetail);
    const assign = mutation("0xa1");
    vi.mocked(useAssignWireIn).mockReturnValue(assign);
    const { result } = renderHook(() => useEscrowedWiresSection(), {
      wrapper,
    });
    act(() => result.current.openAssign(result.current.rows[0]!));
    await act(async () => {
      await result.current.selectLp(2);
    });
    expect(result.current.assign?.phase).toBe("authorized");
    expect(result.current.assign?.receiver).toBe(LP_EVM);
    await act(async () => {
      await result.current.confirmAssign();
    });
    expect(readPlusdAuthorization).not.toHaveBeenCalled();
    expect(fetchMinterWireIn).not.toHaveBeenCalled();
    expect(fetchEvmWireIn).toHaveBeenCalledWith(2);
    expect(assign.mutateAsync).toHaveBeenCalledWith({
      id: 2,
      receiver: LP_EVM,
    });
    expect(result.current.lastResult).toMatchObject({
      kind: "assigned",
      receiver: LP_EVM,
    });
  });

  it("refuses the assignment when the lender's EVM link changed", async () => {
    vi.mocked(fetchLp).mockResolvedValue({
      ...LPS[1],
      evm_address_linked_at: null,
    } as unknown as LpDetail);
    const assign = mutation("0xa1");
    vi.mocked(useAssignWireIn).mockReturnValue(assign);
    const { result } = renderHook(() => useEscrowedWiresSection(), {
      wrapper,
    });
    act(() => result.current.openAssign(result.current.rows[0]!));
    await act(async () => {
      await result.current.selectLp(2);
    });
    await act(async () => {
      await result.current.confirmAssign();
    });
    expect(assign.mutateAsync).not.toHaveBeenCalled();
    expect(result.current.assign?.phase).toBe("select");
  });

  it("returns after refHashSeen on the EVM minter is false", async () => {
    const hex = "cd".repeat(32);
    vi.mocked(wireInReturnRefHash).mockResolvedValue(hex);
    vi.mocked(readEvmRefHashSeen).mockResolvedValue(false);
    const ret = mutation("0xr1");
    vi.mocked(useReturnWireIn).mockReturnValue(ret);
    const { result } = renderHook(() => useEscrowedWiresSection(), {
      wrapper,
    });
    act(() => result.current.openReturn(result.current.rows[0]!));
    act(() => result.current.setReference("OUT-REF-1"));
    await act(async () => {
      await result.current.confirmReturn();
    });
    expect(readEvmRefHashSeen).toHaveBeenCalledWith({
      minter: MINTER,
      refHash: `0x${hex}`,
    });
    expect(readWireInRefHashSeen).not.toHaveBeenCalled();
    expect(ret.mutateAsync).toHaveBeenCalledWith({ id: 2, refHash: hex });
  });

  it("blocks a reused reference without signing", async () => {
    vi.mocked(wireInReturnRefHash).mockResolvedValue("cd".repeat(32));
    vi.mocked(readEvmRefHashSeen).mockResolvedValue(true);
    const ret = mutation("0xr1");
    vi.mocked(useReturnWireIn).mockReturnValue(ret);
    const { result } = renderHook(() => useEscrowedWiresSection(), {
      wrapper,
    });
    act(() => result.current.openReturn(result.current.rows[0]!));
    act(() => result.current.setReference("OUT-REF-1"));
    await act(async () => {
      await result.current.confirmReturn();
    });
    expect(ret.mutateAsync).not.toHaveBeenCalled();
    expect(result.current.ret?.error).not.toBeNull();
  });
});
