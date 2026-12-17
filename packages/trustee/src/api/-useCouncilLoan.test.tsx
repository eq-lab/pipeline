// spec: docs/frontend/trustee-flows.md#risk-council-draw-and-rollover-2713
import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CouncilLoanCall } from "@pipeline/wallet-connect";
import { useCouncilLoan } from "./useCouncilLoan";

const STELLAR = 1;
const EVM = 2;
const CALLER = "GCOUNCIL";

const readCanCall = vi.fn();
const readCouncilLoanSchedule = vi.fn();
const readEvmCanCall = vi.fn();
const readEvmCouncilLoanSchedule = vi.fn();
let address: string | undefined = CALLER;

vi.mock("@pipeline/wallet-connect", () => ({
  readCanCall: (...a: unknown[]) => readCanCall(...a),
  readCouncilLoanSchedule: (...a: unknown[]) => readCouncilLoanSchedule(...a),
  readEvmCanCall: (...a: unknown[]) => readEvmCanCall(...a),
  readEvmCouncilLoanSchedule: (...a: unknown[]) =>
    readEvmCouncilLoanSchedule(...a),
  evmCouncilLoanSelector: (fn: string) =>
    fn === "rollover" ? "0xrollover" : "0xdrawloan",
}));

vi.mock("@/lib/chainWallet", () => ({
  useChainWallet: () => ({ kind: "stellar", address, isConnected: !!address }),
}));

vi.mock("@/lib/targetChains", () => ({
  isStellarTarget: (id: number | null | undefined) => id === STELLAR,
  riskCouncilChainReason: (id: number | null | undefined) =>
    id === STELLAR || id === EVM ? null : "Stellar only",
}));

vi.mock("@/lib/env", () => ({
  ENV: {
    STELLAR_LOAN_REGISTRY_EXECUTOR_ID: "CAM",
    STELLAR_LOAN_REGISTRY_ID: "CREG",
    STELLAR_RPC_URL: "http://rpc",
    STELLAR_NETWORK_PASSPHRASE: "pass",
    EVM_ACCESS_MANAGER_ADDRESS: "0xam",
    EVM_LOAN_REGISTRY_ADDRESS: "0xreg",
  },
}));

const CALL: CouncilLoanCall = {
  fn: "rollover",
  loanId: 7,
  newRateBps: 1450,
  newMaturity: 1_790_000_000,
};

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  readCanCall.mockReset();
  readCouncilLoanSchedule.mockReset();
  readEvmCanCall.mockReset();
  readEvmCouncilLoanSchedule.mockReset();
  address = CALLER;
});

describe("useCouncilLoan (#2713)", () => {
  it("a trustee-only wallet gets no-role and no schedule read", async () => {
    readCanCall.mockResolvedValue({ immediate: false, delay: 0 });
    const { result } = renderHook(
      () => useCouncilLoan(STELLAR, "rollover", CALL),
      { wrapper },
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.action).toBe("no-role");
    expect(readCanCall).toHaveBeenCalledWith(
      expect.objectContaining({
        accessManagerId: "CAM",
        caller: CALLER,
        target: "CREG",
        fn: "rollover",
      }),
    );
    expect(readCouncilLoanSchedule).not.toHaveBeenCalled();
  });

  it("a delayed member finds its pending schedule on chain (after a reload) with the countdown", async () => {
    const readyAt = Math.floor(Date.now() / 1000) + 120;
    readCanCall.mockResolvedValue({ immediate: false, delay: 3600 });
    readCouncilLoanSchedule.mockResolvedValue({ operationId: "ab", readyAt });
    const { result } = renderHook(
      () => useCouncilLoan(STELLAR, "rollover", CALL),
      { wrapper },
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.action).toBe("execute-scheduled");
    expect(result.current.readyAt).toBe(readyAt);
    expect(result.current.remainingSec).toBeGreaterThan(100);
    expect(readCouncilLoanSchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        accessManagerId: "CAM",
        registryId: "CREG",
        caller: CALLER,
        call: CALL,
      }),
    );
  });

  it("a delayed member without a pending schedule gets schedule", async () => {
    readCanCall.mockResolvedValue({ immediate: false, delay: 3600 });
    readCouncilLoanSchedule.mockResolvedValue({
      operationId: "ab",
      readyAt: 0,
    });
    const { result } = renderHook(
      () => useCouncilLoan(STELLAR, "rollover", CALL),
      { wrapper },
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.action).toBe("schedule");
    expect(result.current.readyAt).toBe(0);
  });

  it("an immediate member executes at once", async () => {
    readCanCall.mockResolvedValue({ immediate: true, delay: 0 });
    const { result } = renderHook(
      () => useCouncilLoan(STELLAR, "draw_loan", null),
      { wrapper },
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.action).toBe("execute-now");
    expect(readCouncilLoanSchedule).not.toHaveBeenCalled();
  });

  it("without a wallet no action is offered and nothing is read", () => {
    address = undefined;
    const { result } = renderHook(
      () => useCouncilLoan(STELLAR, "draw_loan", null),
      { wrapper },
    );
    expect(result.current.action).toBeNull();
    expect(result.current.waitingReason).toBe(
      "Connect your Risk Council wallet.",
    );
    expect(readCanCall).not.toHaveBeenCalled();
  });

  it("a failed role read offers no action", async () => {
    readCanCall.mockRejectedValue(new Error("rpc down"));
    const { result } = renderHook(
      () => useCouncilLoan(STELLAR, "draw_loan", null),
      { wrapper },
    );
    await waitFor(() =>
      expect(result.current.waitingReason).toBe(
        "Could not verify this wallet's Risk Council role.",
      ),
    );
    expect(result.current.action).toBeNull();
  });

  it("an expired schedule offers schedule again, never Execute (#2805)", async () => {
    const readyAt = Math.floor(Date.now() / 1000) - 604_801;
    readCanCall.mockResolvedValue({ immediate: false, delay: 3600 });
    readCouncilLoanSchedule.mockResolvedValue({ operationId: "ab", readyAt });
    const { result } = renderHook(
      () => useCouncilLoan(STELLAR, "rollover", CALL),
      { wrapper },
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.action).toBe("schedule");
    expect(result.current.readyAt).toBe(0);
  });

  it("Arbitrum One: canCall and the schedule are read on the EVM AccessManager (#2838)", async () => {
    const readyAt = Math.floor(Date.now() / 1000) + 120;
    readEvmCanCall.mockResolvedValue({ immediate: false, delay: 86_400 });
    readEvmCouncilLoanSchedule.mockResolvedValue({
      operationId: "ab",
      readyAt,
    });
    const { result } = renderHook(() => useCouncilLoan(EVM, "rollover", CALL), {
      wrapper,
    });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.action).toBe("execute-scheduled");
    expect(result.current.remainingSec).toBeGreaterThan(100);
    expect(readEvmCanCall).toHaveBeenCalledWith({
      accessManager: "0xam",
      caller: CALLER,
      target: "0xreg",
      selector: "0xrollover",
    });
    expect(readEvmCouncilLoanSchedule).toHaveBeenCalledWith({
      accessManager: "0xam",
      registry: "0xreg",
      caller: CALLER,
      call: CALL,
    });
    expect(readCanCall).not.toHaveBeenCalled();
  });

  it("Arbitrum One: a vault without the role gets no-role", async () => {
    readEvmCanCall.mockResolvedValue({ immediate: false, delay: 0 });
    const { result } = renderHook(
      () => useCouncilLoan(EVM, "draw_loan", null),
      { wrapper },
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.action).toBe("no-role");
    expect(readEvmCouncilLoanSchedule).not.toHaveBeenCalled();
  });

  it("another chain reads nothing and offers no action", () => {
    const { result } = renderHook(() => useCouncilLoan(3, "draw_loan", null), {
      wrapper,
    });
    expect(result.current.action).toBeNull();
    expect(readEvmCanCall).not.toHaveBeenCalled();
    expect(readCanCall).not.toHaveBeenCalled();
  });
});
