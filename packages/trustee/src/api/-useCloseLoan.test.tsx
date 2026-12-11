// spec: docs/frontend/trustee-flows.md#close-loan-gating-884-resolved-open-questions-13
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useCloseLoan } from "./useCloseLoan";

const sendForApproval = vi.hoisted(() => vi.fn());
vi.mock("./useTrusteeActions", () => ({ sendForApproval }));

const STELLAR_CHAIN = 1000;
const INPUT = { loanId: 7, reason: "EarlyRepayment", chainId: STELLAR_CHAIN };

let queryClient: QueryClient;
function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  sendForApproval.mockReset();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("useCloseLoan", () => {
  it("sends close_loan to the backend", async () => {
    sendForApproval.mockResolvedValue({ hash: "", action: { id: "a" } });
    const { result } = renderHook(() => useCloseLoan(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync(INPUT);
    });
    expect(sendForApproval).toHaveBeenCalledWith(
      "close_loan",
      { loan_id: 7, reason: "EarlyRepayment" },
      STELLAR_CHAIN,
    );
  });

  it("surfaces the backend refusal", async () => {
    sendForApproval.mockRejectedValue(new Error("Not supported via backend"));
    const { result } = renderHook(() => useCloseLoan(), { wrapper });
    await expect(
      result.current.mutateAsync({ ...INPUT, chainId: 560048 }),
    ).rejects.toThrow(/Not supported via backend/);
  });

  it("invalidates the loan book and financials, again at 5 s and 15 s", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
    sendForApproval.mockResolvedValue({ hash: "", action: { id: "a" } });
    const { result } = renderHook(() => useCloseLoan(), { wrapper });
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    await act(async () => {
      await result.current.mutateAsync(INPUT);
    });
    expect(spy).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(spy).toHaveBeenCalledTimes(4);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(spy).toHaveBeenCalledTimes(6);
  });
});
