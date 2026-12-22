// spec: docs/frontend/trustee-flows.md#transactions (hash search is trimmed and case-insensitive)
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  isPartialHash,
  useAbandonTransaction,
  useTrusteeTransactions,
} from "./useTrusteeTransactions";

vi.mock("@/lib/env", () => ({
  ENV: { API_BASE_URL: "http://localhost:8080" },
}));
vi.mock("@/auth/sessionStore", () => ({ getSessionToken: () => "t" }));

const fetchMock = vi.fn<typeof fetch>();
vi.stubGlobal("fetch", fetchMock);

describe("useTrusteeTransactions", () => {
  it("sends the hash trimmed and lower-cased", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ items: [] }), { status: 200 }),
    );
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={new QueryClient()}>
        {children}
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => useTrusteeTransactions(`  ${"AB".repeat(32)}  `, "failed", 0),
      { wrapper },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.get("hash")).toBe("ab".repeat(32));
    expect(url.searchParams.get("status")).toBe("failed");
  });

  it("does not request while the hash is partial", () => {
    fetchMock.mockClear();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={new QueryClient()}>
        {children}
      </QueryClientProvider>
    );
    renderHook(() => useTrusteeTransactions("abcdef12", "", 0), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("searches by a 0x-prefixed EVM hash (as Fordefi shows it) on a chain", async () => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ items: [] }), { status: 200 }),
    );
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={new QueryClient()}>
        {children}
      </QueryClientProvider>
    );
    const fordefiHash = `0x${"Cd".repeat(32)}`;
    expect(isPartialHash(fordefiHash)).toBe(false);
    const { result } = renderHook(
      () => useTrusteeTransactions(fordefiHash, "", 0, "42161"),
      { wrapper },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.get("hash")).toBe(`0x${"cd".repeat(32)}`);
    expect(url.searchParams.get("chain_id")).toBe("42161");
  });
});

describe("useAbandonTransaction", () => {
  it("posts the abandon for an EVM or Stellar record and refetches the list", async () => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify({ items: [] }), { status: 200 }),
    );
    const client = new QueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        list: useTrusteeTransactions("", "", 0),
        abandon: useAbandonTransaction(),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.list.data).toBeDefined());
    expect(fetchMock).toHaveBeenCalledTimes(1);

    result.current.abandon.mutate({ record_id: "rec-1" } as never);
    await waitFor(() => expect(result.current.abandon.isSuccess).toBe(true));
    const [url, init] = fetchMock.mock.calls[1] ?? [];
    expect(new URL(String(url)).pathname).toBe(
      "/v1/trustee-evm-transactions/rec-1/abandon",
    );
    expect(init?.method).toBe("POST");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(new URL(String(fetchMock.mock.calls[2]?.[0])).pathname).toBe(
      "/v1/trustee-transactions",
    );

    result.current.abandon.mutate({ chain_id: 99, hash: "ab" } as never);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(5));
    expect(new URL(String(fetchMock.mock.calls[3]?.[0])).pathname).toBe(
      "/v1/trustee-transactions/99/ab/abandon",
    );
  });
});
