// spec: docs/frontend/trustee-flows.md#roles-and-menu-by-role-2797
import { describe, it, expect, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const { mockSession, mockFetch } = vi.hoisted(() => ({
  mockSession: { roles: ["staff", "originator"] as string[] },
  mockFetch: vi.fn(),
}));

vi.mock("@/auth/TrusteeSessionProvider", () => ({
  useTrusteeSession: () => mockSession,
}));
vi.mock("@/api/client", () => ({ apiFetch: mockFetch }));

import { useOwnsSubmission } from "./useOwnsSubmission";

function run(id: number) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useOwnsSubmission(id), { wrapper });
}

describe("useOwnsSubmission (#2825)", () => {
  it("is true only for an originator whose /submissions/mine lists the id", async () => {
    mockFetch.mockResolvedValue([{ id: 7 }]);
    const owner = run(7);
    await waitFor(() => expect(owner.result.current).toBe(true));
    expect(mockFetch).toHaveBeenCalledWith("/v1/loan-book/submissions/mine");
    expect(run(8).result.current).toBe(false);
  });

  it("is false and does not fetch without the originator role", () => {
    mockFetch.mockClear();
    mockSession.roles = ["staff", "risk_council"];
    expect(run(7).result.current).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
