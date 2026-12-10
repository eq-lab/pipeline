// spec: docs/frontend/trustee-flows.md#risk-council-actions
import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  decodeRiskCouncilCall: vi.fn(),
}));

vi.mock("@pipeline/wallet-connect", async (orig) => ({
  ...(await orig<typeof import("@pipeline/wallet-connect")>()),
  decodeRiskCouncilCall: mocks.decodeRiskCouncilCall,
  useStellarWallet: () => ({
    address: null,
    isConnected: false,
    signTransaction: vi.fn(),
  }),
  useEvmWallet: () => ({ address: undefined, isConnected: false }),
}));
vi.mock("@/lib/env", async (orig) => {
  const actual = await orig<typeof import("@/lib/env")>();
  return { ENV: { ...actual.ENV, STELLAR_CHAIN_ID: 99_000_001 } };
});
vi.mock("@/auth/sessionStore", () => ({
  getSessionToken: () => "tok",
  isEmailSession: () => true,
}));
vi.mock("@/api/client", async (orig) => ({
  ...(await orig<typeof import("@/api/client")>()),
  apiFetch: mocks.apiFetch,
}));

import {
  usePendingOperationExecute,
  useRiskCouncilRelay,
} from "./useRiskCouncil";
import type { TrusteeAction } from "./useTrusteeActions";

const STELLAR = 99_000_001;

function action(over: Partial<TrusteeAction>): TrusteeAction {
  return {
    id: "a1",
    chain_id: STELLAR,
    type: "write_down",
    params: { mode: "schedule", loan_id: 7 },
    role: "risk_council",
    status: "queued",
    fordefi_tx_id: null,
    tx_hash: null,
    error: null,
    rebuild_of: null,
    created_at: "",
    updated_at: "",
    ...over,
  };
}

let list: TrusteeAction[];
let inFlight: TrusteeAction[];
let client: QueryClient;
function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  list = [];
  inFlight = [];
  mocks.apiFetch.mockReset();
  mocks.apiFetch.mockImplementation(
    (path: string, init?: { method?: string }) =>
      Promise.resolve(
        init?.method === "POST"
          ? action({})
          : path === `/v1/trustee/actions/in-flight?chain_id=${STELLAR}`
            ? inFlight
            : list,
      ),
  );
  mocks.decodeRiskCouncilCall.mockReset();
  mocks.decodeRiskCouncilCall.mockReturnValue({
    fn: "write_down",
    loanId: 7,
    amount: "100",
  });
});

async function refetch() {
  await act(async () => {
    await client.refetchQueries({ queryKey: ["trustee-actions"] });
  });
}

describe("useRiskCouncilRelay email-path in-flight guard", () => {
  it("stays in flight after submit and clears once the action is rejected", async () => {
    const { result } = renderHook(() => useRiskCouncilRelay(STELLAR), {
      wrapper,
    });
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalled());
    expect(result.current.sentInFlight).toBe(false);

    await act(async () => {
      await result.current.mutateAsync({
        mode: "schedule",
        call: { fn: "write_down", loanId: 7, amount: "100" },
        chainId: STELLAR,
      });
    });
    await waitFor(() => expect(result.current.sentAction?.id).toBe("a1"));
    expect(result.current.sentInFlight).toBe(true);

    list = [action({ status: "waiting_approval" })];
    inFlight = list;
    await refetch();
    await waitFor(() =>
      expect(result.current.activeActions.map((a) => a.id)).toEqual(["a1"]),
    );
    expect(result.current.sentInFlight).toBe(true);

    list = [action({ status: "rejected" })];
    inFlight = [];
    await refetch();
    await waitFor(() => expect(result.current.sentInFlight).toBe(false));
    expect(result.current.activeActions).toEqual([]);
    expect(result.current.sentAction?.id).toBe("a1");
  });

  it("lists another member's in-flight action that the own list lacks", async () => {
    inFlight = [action({ id: "other", status: "queued" })];
    const { result } = renderHook(() => useRiskCouncilRelay(STELLAR), {
      wrapper,
    });
    await waitFor(() =>
      expect(result.current.activeActions.map((a) => a.id)).toEqual(["other"]),
    );
    expect(result.current.sentInFlight).toBe(false);
  });
});

describe("usePendingOperationExecute email-path in-flight guard", () => {
  it("lists only in-flight execute actions and clears after confirmation", async () => {
    inFlight = [
      action({ id: "s1", status: "queued" }),
      action({
        id: "e1",
        status: "submitted",
        params: { mode: "execute", loan_id: 7 },
      }),
    ];
    const { result } = renderHook(() => usePendingOperationExecute(STELLAR), {
      wrapper,
    });
    await waitFor(() =>
      expect(result.current.activeActions.map((a) => a.id)).toEqual(["e1"]),
    );

    await act(async () => {
      await result.current.mutateAsync({
        chainId: STELLAR,
        operationId: "op",
        caller: "GRC",
        target: "CREGISTRY",
        expectedTarget: "CREGISTRY",
        paused: false,
        fn: "write_down",
        argsXdr: "XDR",
        calldata: null,
        targetKind: "loan_registry",
      });
    });
    await waitFor(() => expect(result.current.sentInFlight).toBe(true));
    expect(result.current.sentConfirmed).toBe(false);

    const invalidate = vi.spyOn(client, "invalidateQueries");
    list = [action({ status: "confirmed" })];
    await refetch();
    await waitFor(() => expect(result.current.sentInFlight).toBe(false));
    expect(result.current.sentConfirmed).toBe(true);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["loan-book"] });
  });

  it("does not report a failed execute as confirmed", async () => {
    list = [];
    const { result } = renderHook(() => usePendingOperationExecute(STELLAR), {
      wrapper,
    });
    await act(async () => {
      await result.current.mutateAsync({
        chainId: STELLAR,
        operationId: "op",
        caller: "GRC",
        target: "CREGISTRY",
        expectedTarget: "CREGISTRY",
        paused: false,
        fn: "write_down",
        argsXdr: "XDR",
        calldata: null,
        targetKind: "loan_registry",
      });
    });
    await waitFor(() => expect(result.current.sentInFlight).toBe(true));

    list = [action({ status: "failed" })];
    await refetch();
    await waitFor(() => expect(result.current.sentInFlight).toBe(false));
    expect(result.current.sentConfirmed).toBe(false);
  });
});
