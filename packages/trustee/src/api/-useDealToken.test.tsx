// spec: docs/frontend/trustee-flows.md#register-debt-token-1766
import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  useDeal,
  useEvmDeal,
  useLoanDeal,
  useRegisterDeal,
} from "./useDealToken";

const mocks = vi.hoisted(() => ({
  readDeal: vi.fn(),
  readEvmDeal: vi.fn(),
  sendForApproval: vi.fn(),
}));

vi.mock("@pipeline/wallet-connect", () => ({
  readDeal: mocks.readDeal,
  readEvmDeal: mocks.readEvmDeal,
}));
vi.mock("./useTrusteeActions", () => ({
  sendForApproval: mocks.sendForApproval,
}));

const ENV_CONFIGURED = {
  STELLAR_CHAIN_ID: 99_000_001,
  EVM_CHAIN_ID: 560_048,
  STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
  STELLAR_DEAL_TOKEN_FACTORY_ID: "CFACTORY",
  STELLAR_LOAN_REGISTRY_EXECUTOR_ID: "CAM",
  EVM_DEAL_TOKEN_FACTORY_ADDRESS: "0xFACTORY",
  EVM_ACCESS_MANAGER_ADDRESS: "0xAM",
};
const envMock = vi.hoisted(() => ({}) as Record<string, string | number>);
vi.mock("@/lib/env", () => ({ ENV: envMock }));

const STELLAR = 99_000_001;
const EVM = 560_048;
let queryClient: QueryClient;

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  Object.assign(envMock, ENV_CONFIGURED);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  for (const key of ["readDeal", "readEvmDeal", "sendForApproval"] as const) {
    mocks[key].mockReset();
  }
});

describe("useDeal", () => {
  it("reads deal() on the configured factory for a Stellar loan", async () => {
    mocks.readDeal.mockResolvedValue({ debt: "CDEBT" });
    const { result } = renderHook(() => useDeal(STELLAR, 7), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual({ debt: "CDEBT" }));
    expect(mocks.readDeal).toHaveBeenCalledWith({
      factoryId: "CFACTORY",
      loanId: 7,
      rpcUrl: ENV_CONFIGURED.STELLAR_RPC_URL,
      networkPassphrase: ENV_CONFIGURED.STELLAR_NETWORK_PASSPHRASE,
    });
  });

  it("is disabled when unconfigured, non-Stellar or without a loan id", () => {
    envMock.STELLAR_DEAL_TOKEN_FACTORY_ID = "";
    renderHook(() => useDeal(STELLAR, 7), { wrapper });
    envMock.STELLAR_DEAL_TOKEN_FACTORY_ID = "CFACTORY";
    renderHook(() => useDeal(EVM, 7), { wrapper });
    renderHook(() => useDeal(STELLAR, null), { wrapper });
    renderHook(() => useDeal(STELLAR, 1.5), { wrapper });
    expect(mocks.readDeal).not.toHaveBeenCalled();
  });
});

describe("useEvmDeal", () => {
  it("keeps its cache apart from useDeal, so invalidation runs only its own reader", async () => {
    mocks.readEvmDeal.mockResolvedValue({ debt: "0xDEBT" });
    const evm = renderHook(
      () => ({ stellar: useDeal(EVM, 7), evm: useEvmDeal(EVM, 7) }),
      { wrapper },
    );
    await waitFor(() =>
      expect(evm.result.current.evm.data).toEqual({ debt: "0xDEBT" }),
    );
    expect(evm.result.current.stellar.data).toBeUndefined();
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["deal-token"] });
      await queryClient.invalidateQueries({ queryKey: ["evm-deal-token"] });
    });
    expect(mocks.readDeal).not.toHaveBeenCalled();
    expect(mocks.readEvmDeal).toHaveBeenCalledTimes(2);
    expect(evm.result.current.stellar.data).toBeUndefined();
  });
});

describe("useLoanDeal", () => {
  it("returns the Stellar query for Stellar and the EVM query for EVM", async () => {
    mocks.readDeal.mockResolvedValue({ debt: "CDEBT" });
    mocks.readEvmDeal.mockResolvedValue({ debt: "0xDEBT" });
    const stellar = renderHook(() => useLoanDeal(STELLAR, 7), { wrapper });
    await waitFor(() =>
      expect(stellar.result.current.data).toEqual({ debt: "CDEBT" }),
    );
    const evm = renderHook(() => useLoanDeal(EVM, 7), { wrapper });
    await waitFor(() =>
      expect(evm.result.current.data).toEqual({ debt: "0xDEBT" }),
    );
    expect(mocks.readDeal).toHaveBeenCalledTimes(1);
    expect(mocks.readEvmDeal).toHaveBeenCalledTimes(1);
  });
});

describe("useRegisterDeal", () => {
  it("sends register_deal to the backend and invalidates the deal queries", async () => {
    mocks.sendForApproval.mockResolvedValue({ hash: "", action: { id: "a" } });
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useRegisterDeal(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ loanId: 7, chainId: STELLAR });
    });
    expect(mocks.sendForApproval).toHaveBeenCalledWith(
      "register_deal",
      { loan_id: 7 },
      STELLAR,
    );
    const keys = invalidate.mock.calls.map((c) => c[0]?.queryKey?.[0]);
    expect(keys).toEqual(expect.arrayContaining(["deal-token"]));
  });

  it("rejects before sending for another chain or an unconfigured environment", async () => {
    const { result } = renderHook(() => useRegisterDeal(), { wrapper });
    await expect(
      act(() => result.current.mutateAsync({ loanId: 7, chainId: 1 })),
    ).rejects.toThrow(/Stellar only/);

    envMock.STELLAR_DEAL_TOKEN_FACTORY_ID = "";
    await expect(
      act(() => result.current.mutateAsync({ loanId: 7, chainId: STELLAR })),
    ).rejects.toThrow(/isn't configured/);
    expect(mocks.sendForApproval).not.toHaveBeenCalled();
  });
});
