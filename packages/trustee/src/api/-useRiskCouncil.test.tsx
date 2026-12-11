// spec: docs/frontend/trustee-flows.md#risk-council-actions
import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  inScope,
  PendingArgsMismatchError,
  PendingTargetMismatchError,
  RegistryPausedError,
  usePendingOperationExecute,
  useRiskCouncilAccess,
  useRiskCouncilLoanState,
  useReverseRepay,
  useRiskCouncilRelay,
  useScheduledCouncilOps,
  useSecurityInspectors,
} from "./useRiskCouncil";

const mocks = vi.hoisted(() => ({
  readCanCall: vi.fn(),
  readRiskCouncilSchedule: vi.fn(),
  readSecurityRegistrySchedule: vi.fn(),
  readSecurityInspectors: vi.fn(),
  readEvmSecurityInspectors: vi.fn(),
  readLoanChainState: vi.fn(),
  readLoanMoney: vi.fn(),
  decodeRiskCouncilCall: vi.fn(),
  decodeReverseRepayArgs: vi.fn(),
  reverseRepayRefHash: vi.fn(),
  submitTrusteeAction: vi.fn(),
  vault: "GVAULT" as string | undefined,
  actions: [] as unknown[],
}));

vi.mock("@pipeline/wallet-connect", () => ({
  readCanCall: mocks.readCanCall,
  readRiskCouncilSchedule: mocks.readRiskCouncilSchedule,
  readSecurityRegistrySchedule: mocks.readSecurityRegistrySchedule,
  readSecurityInspectors: mocks.readSecurityInspectors,
  readEvmSecurityInspectors: mocks.readEvmSecurityInspectors,
  readLoanChainState: mocks.readLoanChainState,
  readLoanMoney: mocks.readLoanMoney,
  decodeRiskCouncilCall: mocks.decodeRiskCouncilCall,
  decodeReverseRepayArgs: mocks.decodeReverseRepayArgs,
  reverseRepayRefHash: mocks.reverseRepayRefHash,
  readEvmLoanChainState: vi.fn(),
  readEvmLoanMoney: vi.fn(),
  readEvmSecurityTermsShape: vi.fn(),
}));

vi.mock("@/api/useTrusteeActions", async (orig) => ({
  ...(await orig<typeof import("@/api/useTrusteeActions")>()),
  submitTrusteeAction: mocks.submitTrusteeAction,
  useTrusteeVaultAddress: () => mocks.vault,
  useTrusteeActions: () => ({ data: mocks.actions }),
  useScheduledActions: () => ({ data: mocks.actions }),
}));

const envMock = vi.hoisted(() => ({
  STELLAR_CHAIN_ID: 99_000_001,
  EVM_CHAIN_ID: 560_048,
  STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
  STELLAR_LOAN_REGISTRY_ID: "CREGISTRY",
  STELLAR_LOAN_REGISTRY_EXECUTOR_ID: "CAM",
  STELLAR_SECURITY_REGISTRY_ID: "CSECURITY",
  STELLAR_YIELD_MINTER_ID: "CMINTER",
  EVM_SECURITY_RECORD_NFT_ADDRESS: "0x00000000000000000000000000000000000000b2",
}));
vi.mock("@/lib/env", () => ({ ENV: envMock }));

const STELLAR = 99_000_001;
const EVM = 560_048;
const SET_DEFAULT = { fn: "set_default", loanId: 4 } as const;
const HASH = "ab".repeat(32);
const REVERSAL = { loanId: 4, repaymentId: 2, refHash: HASH };
const ACTION = { id: "a1", status: "queued" };

function makeWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return function wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

beforeEach(() => {
  Object.values(mocks).forEach((m) => {
    if (typeof m === "function") (m as ReturnType<typeof vi.fn>).mockReset();
  });
  mocks.vault = "GVAULT";
  mocks.actions = [];
  mocks.submitTrusteeAction.mockResolvedValue(ACTION);
});

describe("useRiskCouncilAccess", () => {
  it("reads access as the role vault", async () => {
    mocks.readCanCall.mockResolvedValue({ immediate: true, delay: 0 });
    const { result } = renderHook(
      () => useRiskCouncilAccess(STELLAR, SET_DEFAULT, "set_default"),
      { wrapper: makeWrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mocks.readCanCall).toHaveBeenCalledWith(
      expect.objectContaining({ caller: "GVAULT", fn: "set_default" }),
    );
  });

  it("stays idle without a vault and on EVM", () => {
    mocks.vault = undefined;
    const a = renderHook(
      () => useRiskCouncilAccess(STELLAR, SET_DEFAULT, "set_default"),
      { wrapper: makeWrapper() },
    );
    expect(a.result.current.fetchStatus).toBe("idle");
    mocks.vault = "GVAULT";
    const b = renderHook(
      () => useRiskCouncilAccess(EVM, SET_DEFAULT, "set_default"),
      { wrapper: makeWrapper() },
    );
    expect(b.result.current.fetchStatus).toBe("idle");
    expect(mocks.readCanCall).not.toHaveBeenCalled();
  });

  it("reads the schedule when the call is delayed", async () => {
    mocks.readCanCall.mockResolvedValue({ immediate: false, delay: 86400 });
    mocks.readRiskCouncilSchedule.mockResolvedValue({
      operationId: "op",
      readyAt: 5,
    });
    const { result } = renderHook(
      () => useRiskCouncilAccess(STELLAR, SET_DEFAULT, "set_default"),
      { wrapper: makeWrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.schedule?.operationId).toBe("op");
  });
});

describe("useRiskCouncilRelay", () => {
  it("submits a loan registry call to the backend", async () => {
    const { result } = renderHook(() => useRiskCouncilRelay(), {
      wrapper: makeWrapper(),
    });
    await act(() =>
      result.current.mutateAsync({
        mode: "schedule",
        call: SET_DEFAULT,
        chainId: STELLAR,
      }),
    );
    expect(mocks.submitTrusteeAction).toHaveBeenCalledWith(
      expect.objectContaining({
        chain_id: STELLAR,
        type: "set_default",
        params: expect.objectContaining({ mode: "schedule", loan_id: 4 }),
      }),
    );
    await waitFor(() => expect(result.current.sentAction).toEqual(ACTION));
  });

  it("submits a security registry call to the backend", async () => {
    const { result } = renderHook(() => useRiskCouncilRelay(), {
      wrapper: makeWrapper(),
    });
    await act(() =>
      result.current.mutateAsync({
        mode: "execute",
        call: { fn: "set_inspectors", loanId: 4, inspectors: ["GA"] } as never,
        chainId: STELLAR,
      }),
    );
    expect(mocks.submitTrusteeAction).toHaveBeenCalledWith(
      expect.objectContaining({ chain_id: STELLAR, type: "set_inspectors" }),
    );
  });

  it("refuses an EVM target as not supported via backend", async () => {
    const { result } = renderHook(() => useRiskCouncilRelay(), {
      wrapper: makeWrapper(),
    });
    await act(async () => {
      await expect(
        result.current.mutateAsync({
          mode: "execute",
          call: SET_DEFAULT,
          chainId: EVM,
        }),
      ).rejects.toThrow(/not supported via backend/i);
    });
    expect(mocks.submitTrusteeAction).not.toHaveBeenCalled();
  });
});

describe("usePendingOperationExecute", () => {
  const input = {
    chainId: STELLAR,
    operationId: "op",
    caller: "GVAULT",
    target: "CREGISTRY",
    expectedTarget: "CREGISTRY",
    paused: false,
    fn: "set_default",
    argsXdr: "XDR",
    calldata: null,
    targetKind: "loan_registry",
  } as const;

  function run(over: Record<string, unknown> = {}) {
    const { result } = renderHook(() => usePendingOperationExecute(), {
      wrapper: makeWrapper(),
    });
    return {
      result,
      exec: () => result.current.mutateAsync({ ...input, ...over }),
    };
  }

  it("decodes the served args and submits an execute action", async () => {
    mocks.decodeRiskCouncilCall.mockReturnValue(SET_DEFAULT);
    const { result, exec } = run();
    await act(() => exec());
    expect(mocks.decodeRiskCouncilCall).toHaveBeenCalledWith(
      "set_default",
      "XDR",
    );
    expect(mocks.submitTrusteeAction).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "set_default",
        params: expect.objectContaining({ mode: "execute" }),
      }),
    );
    await waitFor(() => expect(result.current.sentAction).toEqual(ACTION));
  });

  it.each([
    [{ target: "COTHER" }, PendingTargetMismatchError],
    [{ paused: true }, RegistryPausedError],
  ])("blocks %j", async (over, errorClass) => {
    const { exec } = run(over);
    await act(async () => {
      await expect(exec()).rejects.toBeInstanceOf(errorClass);
    });
    expect(mocks.submitTrusteeAction).not.toHaveBeenCalled();
  });

  it("rejects args that do not decode", async () => {
    mocks.decodeRiskCouncilCall.mockImplementation(() => {
      throw new Error("bad");
    });
    const { exec } = run();
    await act(async () => {
      await expect(exec()).rejects.toBeInstanceOf(PendingArgsMismatchError);
    });
  });

  it("executes a ready reverse_repay on the Minter from its decoded args", async () => {
    mocks.decodeReverseRepayArgs.mockReturnValue(REVERSAL);
    const { exec } = run({
      fn: "reverse_repay",
      targetKind: "minter",
      target: "CMINTER",
      expectedTarget: "CMINTER",
    });
    await act(() => exec());
    expect(mocks.submitTrusteeAction).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "reverse_repay",
        params: {
          mode: "execute",
          loan_id: 4,
          repayment_id: 2,
          ref_hash: HASH,
        },
      }),
    );
  });

  it("refuses a non loan-registry target as not supported via backend", async () => {
    const { exec } = run({ targetKind: "minter" } as never);
    await act(async () => {
      await expect(exec()).rejects.toThrow(/not supported via backend/i);
    });
  });
});

describe("useReverseRepay", () => {
  it("submits reverse_repay with the derived ref hash in the chosen mode", async () => {
    mocks.reverseRepayRefHash.mockResolvedValue(HASH);
    const { result } = renderHook(() => useReverseRepay(STELLAR), {
      wrapper: makeWrapper(),
    });
    act(() =>
      result.current.mutate({ mode: "schedule", loanId: 4, repaymentId: 2 }),
    );
    await waitFor(() => expect(result.current.sentAction).toEqual(ACTION));
    expect(mocks.reverseRepayRefHash).toHaveBeenCalledWith({
      minterId: "CMINTER",
      loanId: 4,
      repaymentId: 2,
    });
    expect(mocks.submitTrusteeAction).toHaveBeenCalledWith(
      expect.objectContaining({
        chain_id: STELLAR,
        type: "reverse_repay",
        params: {
          mode: "schedule",
          loan_id: 4,
          repayment_id: 2,
          ref_hash: HASH,
        },
      }),
    );
  });

  it("refuses EVM before any request", async () => {
    const { result } = renderHook(() => useReverseRepay(EVM), {
      wrapper: makeWrapper(),
    });
    act(() =>
      result.current.mutate({ mode: "execute", loanId: 4, repaymentId: 2 }),
    );
    await waitFor(() =>
      expect(result.current.error?.message).toMatch(
        /not supported via backend/i,
      ),
    );
    expect(mocks.submitTrusteeAction).not.toHaveBeenCalled();
  });
});

describe("reads", () => {
  it("reads loan state on Stellar", async () => {
    mocks.readLoanChainState.mockResolvedValue({ status: "Performing" });
    mocks.readLoanMoney.mockResolvedValue({ outstanding: "1" });
    const { result } = renderHook(() => useRiskCouncilLoanState(STELLAR, 4), {
      wrapper: makeWrapper(),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.chain).toEqual({ status: "Performing" });
  });

  it("reads inspectors on Stellar", async () => {
    mocks.readSecurityInspectors.mockResolvedValue(["GA"]);
    const { result } = renderHook(() => useSecurityInspectors(STELLAR), {
      wrapper: makeWrapper(),
    });
    await waitFor(() => expect(result.current.data).toEqual(["GA"]));
  });
});

describe("useScheduledCouncilOps", () => {
  function action(id: string, over: Record<string, unknown>) {
    return {
      id,
      chain_id: STELLAR,
      type: "adjust_interest",
      status: "done",
      params: {
        mode: "schedule",
        loan_id: 4,
        delta: "-5",
        reason_hash: "ab",
      },
      ...over,
    };
  }

  it("rebuilds done schedules of the loan and drops ops no longer scheduled", async () => {
    mocks.actions = [
      action("live", {}),
      action("dup", {}),
      action("gone", {
        params: { mode: "schedule", loan_id: 4, delta: "7", reason_hash: "cd" },
      }),
      action("exec", { params: { mode: "execute", loan_id: 4, delta: "1" } }),
      action("failed", { status: "failed" }),
      action("other-loan", {
        params: { mode: "schedule", loan_id: 9, delta: "2", reason_hash: "ef" },
      }),
      action("other-fn", { type: "write_down" }),
      action("other-chain", { chain_id: EVM }),
    ];
    mocks.readRiskCouncilSchedule.mockImplementation(
      async ({ call }: { call: { delta: string } }) => ({
        operationId: call.delta,
        readyAt: call.delta === "-5" ? 1_800_000_000 : 0,
      }),
    );
    const { result } = renderHook(
      () => useScheduledCouncilOps(STELLAR, "adjust_interest", 4),
      { wrapper: makeWrapper() },
    );
    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(result.current[0]).toEqual({
      call: {
        fn: "adjust_interest",
        loanId: 4,
        delta: "-5",
        reasonHash: "ab",
      },
      readyAt: 1_800_000_000,
    });
    expect(mocks.readRiskCouncilSchedule).toHaveBeenCalledTimes(2);
    expect(mocks.readRiskCouncilSchedule).toHaveBeenCalledWith(
      expect.objectContaining({ caller: "GVAULT", accessManagerId: "CAM" }),
    );
  });

  it("lists a scheduled set_inspectors change from its stored params", async () => {
    mocks.actions = [
      action("insp", {
        type: "set_inspectors",
        params: { mode: "schedule", inspectors: ["GA", "GB"] },
      }),
    ];
    mocks.readSecurityRegistrySchedule.mockResolvedValue({
      operationId: "op",
      readyAt: 1_800_000_000,
    });
    const { result } = renderHook(
      () => useScheduledCouncilOps(STELLAR, "set_inspectors", null),
      { wrapper: makeWrapper() },
    );
    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(result.current[0]!.call).toEqual({
      fn: "set_inspectors",
      inspectors: ["GA", "GB"],
    });
    expect(mocks.readSecurityRegistrySchedule).toHaveBeenCalledWith(
      expect.objectContaining({ registryId: "CSECURITY" }),
    );
  });
});

describe("inScope", () => {
  const flag = {
    fn: "resolve_flag",
    recordId: 4,
    outcome: "Accepted",
    reasonHash: "ab",
  } as const;
  const release = {
    fn: "release_with_consent",
    recordId: 9,
    consentHash: "cd",
  } as const;

  it("keeps a record-scoped schedule only on its own record's loan", () => {
    expect(inScope(flag, 1, [4])).toBe(true);
    expect(inScope(flag, 1, [5])).toBe(false);
    expect(inScope(release, 1, [])).toBe(false);
  });

  it("keeps a loan-scoped schedule only on its own loan", () => {
    const cure = { fn: "cure", loanId: 3 } as const;
    expect(inScope(cure, 3, [])).toBe(true);
    expect(inScope(cure, 2, [])).toBe(false);
    expect(inScope(cure, null, [])).toBe(false);
    expect(inScope({ fn: "set_inspectors", inspectors: [] }, null, [])).toBe(
      true,
    );
  });
});
