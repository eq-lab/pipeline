/**
 * Tests for `src/api/useLoanBook.ts` (issue #843).
 *
 * Covers (mirrors `-useLoanSubmissions.test.tsx`):
 *   - The request URL carries the active network's chain unless a chain filter is given (#2837).
 *   - The bearer header is attached (via apiFetch/sessionStore).
 *   - Success returns the parsed LoanBookResponse.
 *   - Error path populates `error`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ENV } from "@/lib/env";
import { setActiveNetwork } from "@/lib/activeNetwork";
import { useLoanBook } from "./useLoanBook";
import type { LoanBookResponse } from "./useLoanBook";

// ── Mock @/lib/env ────────────────────────────────────────────────────────────

vi.mock("@/lib/env", () => ({
  ENV: {
    API_BASE_URL: "http://localhost:8080",
    EVM_CHAIN_ID: 560048,
    STELLAR_CHAIN_ID: 99_000_001,
    EVM_RPC_URL: "https://ethereum-hoodi-rpc.publicnode.com",
    WALLETCONNECT_PROJECT_ID: "replace-me",
    STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  },
}));

// ── Mock @/auth/sessionStore (apiFetch reads the bearer token from here) ──────

vi.mock("@/auth/sessionStore", () => ({
  getSessionToken: () => "test-token",
}));

// ── Fixtures ──────────────────────────────────────────────────────────────────

const FIXTURE: LoanBookResponse = {
  summary: {
    total_deployed: "100000.000000",
    total_collateral: null,
    senior_debt_coverage: null,
    avg_yield: null,
    avg_duration_days: null,
    deployed_senior: "96000.000000",
    weighted_rate: "0.131000",
    weighted_tenor_days: 148,
    at_risk_wl_and_default_senior: "4850.000000",
    at_risk_wl_and_default_pct: "0.0430",
    top_concentration: { commodity: "Cocoa", share: "0.0720" },
  },
  loans: [],
};

// ── Helpers ───────────────────────────────────────────────────────────────────

const fetchMock = vi.fn<typeof fetch>();
vi.stubGlobal("fetch", fetchMock);

function makeWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  }
  return wrapper;
}

beforeEach(() => {
  fetchMock.mockClear();
});

afterEach(() => {
  vi.clearAllMocks();
});

// ── useLoanBook ────────────────────────────────────────────────────────────────

describe("useLoanBook", () => {
  it("asks for the active network's chain by default (#2837)", async () => {
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify(FIXTURE), { status: 200 }),
    );
    localStorage.clear();

    const { result } = renderHook(() => useLoanBook(), {
      wrapper: makeWrapper(),
    });

    await waitFor(() => {
      expect(result.current.data).toEqual(FIXTURE);
    });
    expect(String(fetchMock.mock.calls[0]?.[0] ?? "")).toContain(
      "/v1/loan-book?chain_id=99000001",
    );

    act(() => setActiveNetwork("evm"));
    await waitFor(() =>
      expect(String(fetchMock.mock.calls.at(-1)?.[0] ?? "")).toContain(
        "/v1/loan-book?chain_id=560048",
      ),
    );
    act(() => setActiveNetwork("stellar"));
  });

  it("sends chain_id when a chain filter is given", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(FIXTURE), { status: 200 }),
    );

    const { result } = renderHook(() => useLoanBook(560048), {
      wrapper: makeWrapper(),
    });

    await waitFor(() => {
      expect(result.current.data).toEqual(FIXTURE);
    });

    const url = String(fetchMock.mock.calls[0]?.[0] ?? "");
    expect(url).toContain("/v1/loan-book?chain_id=560048");
  });

  it("asks for the Stellar chain only when EVM is off (#2711)", async () => {
    Object.assign(ENV, { EVM_DISABLED: true });
    try {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(FIXTURE), { status: 200 }),
      );

      const { result } = renderHook(() => useLoanBook(), {
        wrapper: makeWrapper(),
      });

      await waitFor(() => {
        expect(result.current.data).toEqual(FIXTURE);
      });

      const url = String(fetchMock.mock.calls[0]?.[0] ?? "");
      expect(url).toContain("/v1/loan-book?chain_id=99000001");
    } finally {
      Object.assign(ENV, { EVM_DISABLED: false });
    }
  });

  it("attaches the Authorization bearer header", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(FIXTURE), { status: 200 }),
    );

    const { result } = renderHook(() => useLoanBook(), {
      wrapper: makeWrapper(),
    });

    await waitFor(() => {
      expect(result.current.data).toEqual(FIXTURE);
    });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer test-token");
  });

  it("returns parsed data on success", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(FIXTURE), { status: 200 }),
    );

    const { result } = renderHook(() => useLoanBook(), {
      wrapper: makeWrapper(),
    });

    await waitFor(() => {
      expect(result.current.data).toEqual(FIXTURE);
    });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("sets error when fetch fails with 500", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "server error" }), {
        status: 500,
        statusText: "Internal Server Error",
      }),
    );

    const { result } = renderHook(() => useLoanBook(), {
      wrapper: makeWrapper(),
    });

    await waitFor(() => {
      expect(result.current.error).not.toBeNull();
    });
    expect(result.current.data).toBeUndefined();
  });
});
