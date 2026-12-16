// spec: docs/frontend/trustee-flows.md#transactions (hash search is trimmed and case-insensitive)
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useTrusteeTransactions } from "./useTrusteeTransactions";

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
      () => useTrusteeTransactions("  ABCdef12  ", "failed", 0),
      { wrapper },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.get("hash")).toBe("abcdef12");
    expect(url.searchParams.get("status")).toBe("failed");
  });
});
