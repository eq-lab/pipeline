/**
 * Tests for `src/api/useLoanSubmissions.ts`.
 *
 * Covers:
 *   - The request URL carries no chain_id (#1536: every target chain).
 *   - The bearer header is attached (via apiFetch/sessionStore).
 *   - Success path returns the parsed SubmissionView[].
 *   - Error path populates `error`.
 *   - refetchInterval is set to 30 s.
 *   - (#892) `normalizeOriginationSubmissionStatus` keeps the Origination
 *     decision vocabulary when the backend returns merged lifecycle statuses.
 *   - (#818) The optional `status` filter appends `&status=<value>` to the
 *     URL and is included in the query key; omitting it preserves the
 *     pre-#818 no-`status` behavior (backwards-compat guard for #813's
 *     `useOriginationTable`).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { setActiveNetwork } from "@/lib/activeNetwork";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  normalizeOriginationSubmissionStatus,
  useLoanSubmissions,
} from "./useLoanSubmissions";
import type { SubmissionView } from "./useLoanSubmissions";
import { ENV } from "@/lib/env";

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

const session = vi.hoisted(() => ({ roles: ["staff", "risk_council"] }));
vi.mock("@/auth/TrusteeSessionProvider", () => ({
  useTrusteeSession: () => ({ roles: session.roles }),
}));

// ── Fixtures ──────────────────────────────────────────────────────────────────

const FIXTURE_SUBMISSIONS: SubmissionView[] = [
  {
    id: 1,
    status: "InReview",
    reason: null,
    target_chain_id: 99_000_001,
    created_at: "2026-06-18T10:00:00Z",
    updated_at: "2026-06-18T10:00:00Z",
    documents: [],
    loan_data: {
      metadata_uri: "ipfs://...",
      originator: "Auric Andes",
      borrower_id: "borrower-1",
      commodity: "Gold pyrite concentrate",
      corridor: "PE → CN",
      governing_law: "England",
      economics: {
        original_facility_size: "3500000.000000",
        original_senior_tranche: "3000000.000000",
        original_equity_tranche: "500000.000000",
        original_offtaker_price: "3500000.000000",
        senior_interest_rate_bps: 1400,
        origination_date: 1750000000,
        original_maturity_date: 1797292800,
      },
    },
  },
];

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

// ── useLoanSubmissions ────────────────────────────────────────────────────────

describe("normalizeOriginationSubmissionStatus", () => {
  it("preserves Origination decision statuses", () => {
    expect(normalizeOriginationSubmissionStatus("InReview")).toBe("InReview");
    expect(normalizeOriginationSubmissionStatus("Approved")).toBe("Approved");
    expect(normalizeOriginationSubmissionStatus("Rejected")).toBe("Rejected");
  });

  it("maps merged loan lifecycle statuses to Approved for Origination surfaces", () => {
    expect(normalizeOriginationSubmissionStatus("Performing")).toBe("Approved");
    expect(normalizeOriginationSubmissionStatus("WatchList")).toBe("Approved");
    expect(normalizeOriginationSubmissionStatus("Past Due")).toBe("Approved");
    expect(normalizeOriginationSubmissionStatus("Default")).toBe("Approved");
    expect(normalizeOriginationSubmissionStatus("Closed")).toBe("Approved");
  });
});

describe("useLoanSubmissions", () => {
  it("calls fetch with /v1/loan-book/submissions and no chain_id (#1536: all target chains)", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(FIXTURE_SUBMISSIONS), { status: 200 }),
    );

    const { result } = renderHook(() => useLoanSubmissions(), {
      wrapper: makeWrapper(),
    });

    await waitFor(() => {
      expect(result.current.data).toEqual(FIXTURE_SUBMISSIONS);
    });

    const url = String(fetchMock.mock.calls[0]?.[0] ?? "");
    expect(url).toBe("http://localhost:8080/v1/loan-book/submissions");
    expect(url).not.toContain("chain_id");
  });

  it("keeps only the active network's submissions (#2837)", async () => {
    const base = FIXTURE_SUBMISSIONS[0]!;
    const evm = { ...base, id: 2, target_chain_id: 560048 };
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify([base, evm]), { status: 200 }),
    );
    const { result } = renderHook(() => useLoanSubmissions(), {
      wrapper: makeWrapper(),
    });
    await waitFor(() => expect(result.current.data).toEqual([base]));
    act(() => setActiveNetwork("evm"));
    await waitFor(() => expect(result.current.data).toEqual([evm]));
    act(() => setActiveNetwork("stellar"));
  });

  it("drops EVM-targeted submissions when EVM is off (#2711)", async () => {
    Object.assign(ENV, { EVM_DISABLED: true });
    try {
      const base = FIXTURE_SUBMISSIONS[0]!;
      const stellar = { ...base, id: 1, target_chain_id: 99_000_001 };
      const evm = { ...base, id: 2, target_chain_id: 560048 };
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify([stellar, evm]), { status: 200 }),
      );

      const { result } = renderHook(() => useLoanSubmissions(), {
        wrapper: makeWrapper(),
      });

      await waitFor(() => {
        expect(result.current.data).toEqual([stellar]);
      });
    } finally {
      Object.assign(ENV, { EVM_DISABLED: false });
    }
  });

  it("attaches the Authorization bearer header", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(FIXTURE_SUBMISSIONS), { status: 200 }),
    );

    const { result } = renderHook(() => useLoanSubmissions(), {
      wrapper: makeWrapper(),
    });

    await waitFor(() => {
      expect(result.current.data).toEqual(FIXTURE_SUBMISSIONS);
    });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer test-token");
  });

  it("returns parsed data on success", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(FIXTURE_SUBMISSIONS), { status: 200 }),
    );

    const { result } = renderHook(() => useLoanSubmissions(), {
      wrapper: makeWrapper(),
    });

    await waitFor(() => {
      expect(result.current.data).toEqual(FIXTURE_SUBMISSIONS);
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

    const { result } = renderHook(() => useLoanSubmissions(), {
      wrapper: makeWrapper(),
    });

    await waitFor(() => {
      expect(result.current.error).not.toBeNull();
    });
    expect(result.current.data).toBeUndefined();
  });

  it("(#818) issues a request with NO status= param when called with no argument (backwards-compat)", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(FIXTURE_SUBMISSIONS), { status: 200 }),
    );

    const { result } = renderHook(() => useLoanSubmissions(), {
      wrapper: makeWrapper(),
    });

    await waitFor(() => {
      expect(result.current.data).toEqual(FIXTURE_SUBMISSIONS);
    });

    const url = String(fetchMock.mock.calls[0]?.[0] ?? "");
    expect(url).not.toContain("status=");
  });

  it("(#818) issues a request with status=InReview and still no chain_id when filtered", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(FIXTURE_SUBMISSIONS), { status: 200 }),
    );

    const { result } = renderHook(
      () => useLoanSubmissions({ status: "InReview" }),
      { wrapper: makeWrapper() },
    );

    await waitFor(() => {
      expect(result.current.data).toEqual(FIXTURE_SUBMISSIONS);
    });

    const url = String(fetchMock.mock.calls[0]?.[0] ?? "");
    expect(url).toBe(
      "http://localhost:8080/v1/loan-book/submissions?status=InReview",
    );
  });

  it("(#2821) an originator-only session reads its own submissions", async () => {
    session.roles = ["staff", "originator"];
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(FIXTURE_SUBMISSIONS), { status: 200 }),
    );

    const { result } = renderHook(() => useLoanSubmissions(), {
      wrapper: makeWrapper(),
    });

    await waitFor(() => {
      expect(result.current.data).toEqual(FIXTURE_SUBMISSIONS);
    });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "http://localhost:8080/v1/loan-book/submissions/mine",
    );
    session.roles = ["staff", "risk_council"];
  });
});
