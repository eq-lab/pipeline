// spec: docs/frontend/trustee-flows.md#wired-actions
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLoanMutableState, useUpdateLifecycle } from "./useUpdateLifecycle";

const hoisted = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
const readLoanChainStateMock = vi.fn();
const readEvmLoanChainStateMock = vi.fn();
const sendForApproval = vi.hoisted(() => vi.fn());
const STELLAR_CHAIN = 99_000_001;
const EVM_CHAIN = 560048;

vi.mock("@pipeline/wallet-connect", () => ({
  readLoanChainState: (...args: unknown[]) => readLoanChainStateMock(...args),
  readEvmLoanChainState: (...args: unknown[]) =>
    readEvmLoanChainStateMock(...args),
}));
vi.mock("./useTrusteeActions", () => ({ sendForApproval }));

const ENV_CONFIGURED = {
  STELLAR_CHAIN_ID: STELLAR_CHAIN,
  EVM_CHAIN_ID: EVM_CHAIN,
  EVM_LOAN_REGISTRY_ADDRESS: "0x00000000000000000000000000000000000000b1",
  EVM_ACCESS_MANAGER_ADDRESS: "0x00000000000000000000000000000000000000a1",
  STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
  STELLAR_LOAN_REGISTRY_ID:
    "CDYKALTKVDLXALYAYIOTAWGTI3U7XZAUUXSYYM6QFXMCVTKV7PLD5UFH",
  STELLAR_LOAN_REGISTRY_EXECUTOR_ID:
    "CAGCWDZYWDN6USS3YY7BA2FGRCLOPGHBTSPJ6VRSPAJSMGFPONFIAREF",
};

hoisted.env = { ...ENV_CONFIGURED };

vi.mock("@/lib/env", () => ({
  get ENV() {
    return hoisted.env;
  },
}));

function makeWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  }
  return wrapper;
}

const INPUT = {
  loanId: 4488,
  status: "WatchList",
  metadataUri: "ipfs://cur",
  chainId: STELLAR_CHAIN,
};

beforeEach(() => {
  hoisted.env = { ...ENV_CONFIGURED };
  readLoanChainStateMock.mockReset();
  readEvmLoanChainStateMock.mockReset();
  sendForApproval.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("useUpdateLifecycle", () => {
  it("sends update_mutable to the backend", async () => {
    sendForApproval.mockResolvedValue({ hash: "", action: { id: "a" } });
    const { result } = renderHook(() => useUpdateLifecycle(), {
      wrapper: makeWrapper(),
    });
    await act(async () => {
      await result.current.mutateAsync(INPUT);
    });
    expect(sendForApproval).toHaveBeenCalledWith(
      "update_mutable",
      { loan_id: 4488, status: "WatchList", metadata_uri: "ipfs://cur" },
      STELLAR_CHAIN,
    );
  });

  it("surfaces the backend refusal", async () => {
    sendForApproval.mockRejectedValue(new Error("Not supported via backend"));
    const { result } = renderHook(() => useUpdateLifecycle(), {
      wrapper: makeWrapper(),
    });
    await expect(
      result.current.mutateAsync({ ...INPUT, chainId: EVM_CHAIN }),
    ).rejects.toThrow(/Not supported via backend/);
  });
});

describe("useLoanMutableState", () => {
  it("maps readLoanChainState to { status, metadataUri } verbatim", async () => {
    readLoanChainStateMock.mockResolvedValueOnce({
      status: "Performing",
      metadataUri: " ipfs://cur ",
      currentRate: 1,
    });
    const { result } = renderHook(
      () => useLoanMutableState(STELLAR_CHAIN, 4488, true),
      { wrapper: makeWrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual({
      status: "Performing",
      metadataUri: " ipfs://cur ",
    });
    expect(readLoanChainStateMock.mock.calls[0]?.[0]).toMatchObject({
      registryId: ENV_CONFIGURED.STELLAR_LOAN_REGISTRY_ID,
      loanId: 4488,
    });
  });

  it("is disabled for an unknown chain", () => {
    const { result } = renderHook(() => useLoanMutableState(1, 4488, true), {
      wrapper: makeWrapper(),
    });
    expect(result.current.fetchStatus).toBe("idle");
    expect(readLoanChainStateMock).not.toHaveBeenCalled();
  });

  it("is disabled when enabled is false", () => {
    const { result } = renderHook(
      () => useLoanMutableState(STELLAR_CHAIN, 4488, false),
      { wrapper: makeWrapper() },
    );
    expect(result.current.fetchStatus).toBe("idle");
    expect(readLoanChainStateMock).not.toHaveBeenCalled();
  });
});

describe("useLoanMutableState (EVM)", () => {
  it("reads readEvmLoanChainState and maps it to { status, metadataUri }", async () => {
    readEvmLoanChainStateMock.mockResolvedValueOnce({
      status: "Approved",
      metadataUri: " ipfs://x ",
      currentRate: 1,
    });
    const { result } = renderHook(
      () => useLoanMutableState(EVM_CHAIN, 4488, true),
      { wrapper: makeWrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual({
      status: "Approved",
      metadataUri: " ipfs://x ",
    });
    expect(readEvmLoanChainStateMock.mock.calls[0]?.[0]).toEqual({
      registry: ENV_CONFIGURED.EVM_LOAN_REGISTRY_ADDRESS,
      loanId: 4488,
    });
    expect(readLoanChainStateMock).not.toHaveBeenCalled();
  });

  it("is disabled when the EVM registry is unset", () => {
    hoisted.env = { ...ENV_CONFIGURED, EVM_LOAN_REGISTRY_ADDRESS: "" };
    const { result } = renderHook(
      () => useLoanMutableState(EVM_CHAIN, 4488, true),
      { wrapper: makeWrapper() },
    );
    expect(result.current.fetchStatus).toBe("idle");
    expect(readEvmLoanChainStateMock).not.toHaveBeenCalled();
  });
});
