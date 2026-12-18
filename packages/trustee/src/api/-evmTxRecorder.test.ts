// spec: GitHub issue #2915 — trustee's EVM recorder posts the call and passes the API's pending lock through.
import { beforeEach, describe, expect, it, vi } from "vitest";

const apiFetchMock = vi.fn();

vi.mock("@/api/client", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

import { apiEvmTxRecorder } from "@/api/evmTxRecorder";

const CALL = {
  chainId: 42161,
  vault: "0xabcdef0000000000000000000000000000000001",
  target: "0x00000000000000000000000000000000000000aa",
  calldata: "0x5c19a95c" as const,
  value: "0",
};

describe("apiEvmTxRecorder", () => {
  beforeEach(() => apiFetchMock.mockReset());

  it("posts the call to the record endpoint and returns the record id", async () => {
    apiFetchMock.mockResolvedValue({
      pending: false,
      record: { record_id: "rec-1" },
    });
    await expect(apiEvmTxRecorder.record(CALL)).resolves.toEqual({
      pending: false,
      recordId: "rec-1",
    });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/v1/trustee-evm-transactions",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          chain_id: 42161,
          vault_address: CALL.vault,
          target: CALL.target,
          calldata: CALL.calldata,
          value: "0",
        }),
      }),
    );
  });

  it("passes a pending record through so the caller does not send", async () => {
    apiFetchMock.mockResolvedValue({
      pending: true,
      record: { record_id: "rec-0" },
    });
    await expect(apiEvmTxRecorder.record(CALL)).resolves.toEqual({
      pending: true,
      recordId: "rec-0",
    });
  });

  it("reports the wallet hash to the record", async () => {
    apiFetchMock.mockResolvedValue({});
    const hash = `0x${"11".repeat(32)}` as const;
    await apiEvmTxRecorder.reportHash("rec-1", hash);
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/v1/trustee-evm-transactions/rec-1/hash",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ hash }),
      }),
    );
  });

  // #2934: a wallet rejection releases the lock through the abandon endpoint.
  it("abandons the record through the abandon endpoint", async () => {
    apiFetchMock.mockResolvedValue({});
    await apiEvmTxRecorder.abandon("rec-1");
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/v1/trustee-evm-transactions/rec-1/abandon",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
