// spec: docs/frontend/trustee-flows.md#chain-first-approve-ordering-831
import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DrawLoanArgs } from "@pipeline/wallet-connect";
import { useDrawLoan } from "./useDrawLoan";

const sendForApproval = vi.hoisted(() => vi.fn());
vi.mock("./useTrusteeActions", () => ({ sendCouncilCall: sendForApproval }));

const STELLAR_CHAIN = 1000;
const ARGS = {
  metadataUri: "ipfs://meta",
  economics: { borrowerRef: "ab" },
} as unknown as DrawLoanArgs;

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

describe("useDrawLoan", () => {
  it("sends draw_loan to the backend and returns the action without a loan id", async () => {
    const action = { id: "a" };
    sendForApproval.mockResolvedValue({ hash: "", action });
    const { result } = renderHook(() => useDrawLoan(), {
      wrapper: makeWrapper(),
    });
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({
        args: ARGS,
        chainId: STELLAR_CHAIN,
      });
    });
    expect(sendForApproval).toHaveBeenCalledWith(
      "draw_loan",
      { ...ARGS },
      STELLAR_CHAIN,
      expect.any(Function),
      expect.any(Function),
    );
    expect(outcome).toEqual({ hash: "", action, loanId: null });
  });

  it("surfaces the backend refusal for an EVM target", async () => {
    sendForApproval.mockRejectedValue(new Error("Not supported via backend"));
    const { result } = renderHook(() => useDrawLoan(), {
      wrapper: makeWrapper(),
    });
    await expect(
      result.current.mutateAsync({ args: ARGS, chainId: 560048 }),
    ).rejects.toThrow(/Not supported via backend/);
  });
});
