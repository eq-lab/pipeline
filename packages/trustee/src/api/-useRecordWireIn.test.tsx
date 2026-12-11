// spec: docs/frontend/trustee-flows.md#lp-bank-deposits
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useRecordWireIn, toValueDateSeconds } from "./useRecordWireIn";

const readRefHashSeenMock = vi.fn();
const sendMock = vi.fn();

vi.mock("@pipeline/wallet-connect", () => ({
  readRefHashSeen: (...args: unknown[]) => readRefHashSeenMock(...args),
  parseUsdDollarsToI128: (amount: string) =>
    BigInt(Math.round(Number(amount) * 1e7)),
}));
vi.mock("./useTrusteeActions", () => ({
  sendForApproval: (...args: unknown[]) => sendMock(...args),
}));

const { ENV_CONFIGURED, envState } = vi.hoisted(() => {
  const ENV_CONFIGURED = {
    STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
    STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
    STELLAR_YIELD_MINTER_ID:
      "CAPL5WN3FAUAD3TTUNU7NTEMKCW24D7GM7UXJMNYRS6BHO3WTAJKAIFK",
  };
  return { ENV_CONFIGURED, envState: { current: { ...ENV_CONFIGURED } } };
});

vi.mock("@/lib/env", () => ({
  get ENV() {
    return envState.current;
  },
}));

let queryClient: QueryClient;

function makeWrapper() {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return function wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

const INPUT = {
  lpId: 12,
  depositId: 5,
  receiver: "GRECEIVER000000000000000000000000000000000000000000000000",
  amount: "50000.00",
  occurredAt: "2026-02-03T09:15:00Z",
  refHash: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
};

beforeEach(() => {
  envState.current = { ...ENV_CONFIGURED };
  sendMock.mockReset();
  sendMock.mockResolvedValue({ hash: "", action: { id: "a1" } });
  readRefHashSeenMock.mockReset();
  readRefHashSeenMock.mockResolvedValue(false);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("toValueDateSeconds", () => {
  it("converts an ISO-8601 instant to Unix seconds", () => {
    expect(toValueDateSeconds("2026-02-03T09:15:00Z")).toBe(1_770_110_100);
  });

  it("throws on an unparseable timestamp", () => {
    expect(() => toValueDateSeconds("not-a-date")).toThrow(
      /Could not read the deposit's receipt time/,
    );
  });
});

describe("useRecordWireIn", () => {
  it("sends record_wire_in for approval with the scaled amount and value_date", async () => {
    const { result } = renderHook(() => useRecordWireIn(), {
      wrapper: makeWrapper(),
    });

    await act(async () => {
      await result.current.mutateAsync(INPUT);
    });

    expect(sendMock).toHaveBeenCalledWith("record_wire_in", {
      receiver: INPUT.receiver,
      amount: "500000000000",
      value_date: 1_770_110_100,
      ref_hash: INPUT.refHash,
    });
  });

  it("refuses a consumed ref_hash before anything is sent", async () => {
    readRefHashSeenMock.mockResolvedValueOnce(true);
    const { result } = renderHook(() => useRecordWireIn(), {
      wrapper: makeWrapper(),
    });

    await act(async () => {
      await expect(result.current.mutateAsync(INPUT)).rejects.toThrow(
        /^RefHashSeen/,
      );
    });
    expect(readRefHashSeenMock).toHaveBeenCalledWith(
      expect.objectContaining({
        minterId: ENV_CONFIGURED.STELLAR_YIELD_MINTER_ID,
        refHash: INPUT.refHash,
      }),
    );
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("invalidates the deposits and LP queries on success", async () => {
    const { result } = renderHook(() => useRecordWireIn(), {
      wrapper: makeWrapper(),
    });
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    await act(async () => {
      await result.current.mutateAsync(INPUT);
    });

    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["lp", 12, "bank-deposits"],
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["lp", 12] });
  });

  it("short-circuits when the minter id is unconfigured", async () => {
    envState.current = { ...ENV_CONFIGURED, STELLAR_YIELD_MINTER_ID: "" };

    const { result } = renderHook(() => useRecordWireIn(), {
      wrapper: makeWrapper(),
    });

    await act(async () => {
      await expect(result.current.mutateAsync(INPUT)).rejects.toThrow(
        /not configured for this environment/,
      );
    });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("short-circuits when no receiver could be resolved", async () => {
    const { result } = renderHook(() => useRecordWireIn(), {
      wrapper: makeWrapper(),
    });

    await act(async () => {
      await expect(
        result.current.mutateAsync({ ...INPUT, receiver: "" }),
      ).rejects.toThrow(
        /no linked Stellar wallet and no capital wallet is configured/,
      );
    });
    expect(sendMock).not.toHaveBeenCalled();
  });
});
