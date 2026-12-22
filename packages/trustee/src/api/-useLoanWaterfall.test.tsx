// spec: docs/frontend/trustee-flows.md#default-loans-3030
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/api/client", () => ({ apiFetch }));

import { useLoanWaterfall } from "./useLoanWaterfall";

function makeWrapper() {
  const client = new QueryClient();
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

afterEach(() => {
  apiFetch.mockReset();
});

describe("useLoanWaterfall — Default limit (#3030)", () => {
  it("does not serve the previous limit when the page is reopened after a partial recovery", async () => {
    const wrapper = makeWrapper();
    const open = () =>
      renderHook(() => useLoanWaterfall(42161, "2", "0", null, true), {
        wrapper,
      });

    apiFetch.mockResolvedValueOnce({ default_max_amount: "1000014" });
    const first = open();
    await waitFor(() =>
      expect(first.result.current.data?.default_max_amount).toBe("1000014"),
    );
    first.unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));

    apiFetch.mockResolvedValueOnce({ default_max_amount: "500014" });
    const second = open();
    expect(second.result.current.data).toBeUndefined();
    await waitFor(() =>
      expect(second.result.current.data?.default_max_amount).toBe("500014"),
    );
  });

  it("keeps a zero amount disabled unless the limit is asked for", () => {
    renderHook(() => useLoanWaterfall(42161, "2", "0", null), {
      wrapper: makeWrapper(),
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
