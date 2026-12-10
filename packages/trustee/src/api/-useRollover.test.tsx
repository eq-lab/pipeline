// spec: docs/frontend/trustee-flows.md#wired-actions
import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useRollover } from "./useRollover";

const sendForApproval = vi.hoisted(() => vi.fn());
vi.mock("./useTrusteeActions", () => ({ sendCouncilCall: sendForApproval }));

const STELLAR_CHAIN = 1000;
const INPUT = {
  loanId: 4488,
  newRateBps: 1450,
  newMaturity: 1_790_000_000,
  chainId: STELLAR_CHAIN,
};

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
  sendForApproval.mockReset();
});

describe("useRollover", () => {
  it("sends rollover to the backend", async () => {
    sendForApproval.mockResolvedValue({ hash: "", action: { id: "a" } });
    const { result } = renderHook(() => useRollover(), {
      wrapper: makeWrapper(),
    });
    await act(async () => {
      await result.current.mutateAsync(INPUT);
    });
    expect(sendForApproval).toHaveBeenCalledWith(
      "rollover",
      { loan_id: 4488, new_rate_bps: 1450, new_maturity: 1_790_000_000 },
      STELLAR_CHAIN,
      expect.any(Function),
      expect.any(Function),
    );
  });

  it("surfaces the backend refusal", async () => {
    sendForApproval.mockRejectedValue(new Error("Not supported via backend"));
    const { result } = renderHook(() => useRollover(), {
      wrapper: makeWrapper(),
    });
    await expect(
      result.current.mutateAsync({ ...INPUT, chainId: 560048 }),
    ).rejects.toThrow(/Not supported via backend/);
  });
});
