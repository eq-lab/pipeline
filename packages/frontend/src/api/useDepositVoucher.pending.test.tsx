// spec: docs/frontend/wallet-flows.md#request-state-model
// #2471: a 425 (screening pending) keeps the voucher polling past the 20-attempt cap
// until it is ready, exposing the reason meanwhile; a 403 `flagged` stops at once.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { useDepositVoucher } from "./useDepositVoucher";
import { VOUCHER_RETRY_LIMIT } from "./voucherRetry";

const WALLET = "0x1111111111111111111111111111111111111111";

vi.mock("@/lib/env", () => ({
  ENV: { API_BASE_URL: "http://localhost:8080", EVM_CHAIN_ID: 560048 },
}));

vi.mock("@/wallet", () => ({
  useEvmWallet: vi.fn(() => ({ address: WALLET, isConnected: true })),
  subscribeMock: vi.fn(() => () => {}),
}));

const mockApiFetch = vi.fn();
vi.mock("./client", () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));

function apiError(status: number, message: string, reason: string): Error {
  return Object.assign(new Error(message), {
    status,
    payload: { error: message, reason },
  });
}

function makeWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("useDepositVoucher pending vs refused (#2471)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps retrying a 425 past the retry cap and turns ready by itself", async () => {
    const pendingAttempts = VOUCHER_RETRY_LIMIT + 5;
    for (let i = 0; i < pendingAttempts; i++) {
      mockApiFetch.mockRejectedValueOnce(
        apiError(425, "KYT screening pending", "kyt_pending"),
      );
    }
    mockApiFetch.mockResolvedValue({
      request_id: "42",
      amount: "10000000",
      user: WALLET,
      signature: "0xdead",
    });

    const { result } = renderHook(() => useDepositVoucher("42"), {
      wrapper: makeWrapper(),
    });

    await advance(0);
    expect(result.current.status).toBe("pending");
    expect(result.current.reason).toBe("kyt_pending");

    const status = (): string => result.current.status;
    for (let i = 0; i < pendingAttempts + 5; i++) {
      if (status() === "ready") break;
      await advance(15_000);
      if (status() !== "ready") {
        expect(status()).toBe("pending");
        expect(result.current.reason).toBe("kyt_pending");
      }
    }

    expect(status()).toBe("ready");
    expect(result.current.reason).toBeUndefined();
    expect(mockApiFetch).toHaveBeenCalledTimes(pendingAttempts + 1);
  });

  it("stops on a 403 flagged and reports the reason", async () => {
    mockApiFetch.mockRejectedValue(
      apiError(403, "KYT screening not passed", "flagged"),
    );

    const { result } = renderHook(() => useDepositVoucher("42"), {
      wrapper: makeWrapper(),
    });

    await advance(0);
    await advance(60_000);

    expect(result.current.status).toBe("failed");
    expect(result.current.reason).toBe("flagged");
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });
});
