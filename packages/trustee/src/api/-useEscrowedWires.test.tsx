import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "./client";

vi.mock("@pipeline/wallet-connect", () => ({
  readMinterWireIn: vi.fn(),
  readMinterPlusdId: vi.fn(),
}));

const envMock = vi.hoisted(() => ({
  STELLAR_RPC_URL: "https://rpc.test",
  STELLAR_NETWORK_PASSPHRASE: "Test",
  STELLAR_YIELD_MINTER_ID: "CMINTER",
  STELLAR_LOAN_REGISTRY_EXECUTOR_ID: "CAM",
  API_BASE_URL: "http://api.test",
  STELLAR_CHAIN_ID: 99_000_001,
}));
vi.mock("@/lib/env", () => ({
  get ENV() {
    return envMock;
  },
}));
vi.mock("@/auth/sessionStore", () => ({ getSessionToken: () => "tok" }));

import { useAssignWireIn, useReturnWireIn } from "./useEscrowedWires";
import { useCashBook } from "./useCashBook";

let client: QueryClient;
function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const fetchMock = vi.fn<typeof fetch>();
vi.stubGlobal("fetch", fetchMock);

beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  envMock.STELLAR_YIELD_MINTER_ID = "CMINTER";
  envMock.STELLAR_LOAN_REGISTRY_EXECUTOR_ID = "CAM";
  fetchMock.mockReset();
});

describe("mutations", () => {
  it("assign: the config guard runs before any request", async () => {
    envMock.STELLAR_YIELD_MINTER_ID = "";
    const { result } = renderHook(() => useAssignWireIn(), { wrapper });
    await act(async () => {
      await expect(
        result.current.mutateAsync({ id: 1, receiver: "GLP" }),
      ).rejects.toThrow(/not configured for this environment/);
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("assign: posts the action and invalidates", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ id: "a1", status: "queued" }), {
        status: 202,
      }),
    );
    const spy = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useAssignWireIn(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ id: 3, receiver: "GLP" });
    });
    expect(
      JSON.parse(fetchMock.mock.calls[0]![1]!.body as string),
    ).toMatchObject({
      type: "assign_wire_in",
      params: { id: 3, receiver: "GLP" },
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["cash-book"] });
    expect(spy).toHaveBeenCalledWith({
      queryKey: ["minter-wire-in", "CMINTER", 3],
    });
  });

  it("return: posts return_wire_in to the API", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ id: "a1", status: "queued" }), {
        status: 202,
      }),
    );
    const { result } = renderHook(() => useReturnWireIn(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ id: 3, refHash: "ab".repeat(32) });
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://api.test/v1/trustee/actions");
    expect(JSON.parse(init!.body as string)).toMatchObject({
      chain_id: 99_000_001,
      type: "return_wire_in",
      params: { id: 3, ref_hash: "ab".repeat(32) },
    });
  });
});

describe("useCashBook", () => {
  it("requests the chain-scoped URL", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ wire_ins: [] }), { status: 200 }),
    );
    const { result } = renderHook(
      () => useCashBook(99_000_001, { enabled: true, refetchMs: 30_000 }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "http://api.test/v1/cash-book?chain_id=99000001",
    );
  });

  it("does not fetch when disabled", () => {
    renderHook(
      () => useCashBook(560048, { enabled: false, refetchMs: 30_000 }),
      { wrapper },
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not retry a 4xx", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "minter_not_configured" }), {
        status: 404,
      }),
    );
    const retryClient = new QueryClient();
    const { result } = renderHook(
      () => useCashBook(99_000_001, { enabled: true, refetchMs: 30_000 }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={retryClient}>
            {children}
          </QueryClientProvider>
        ),
      },
    );
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(ApiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
