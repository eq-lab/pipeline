import { describe, it, expect, vi, beforeEach } from "vitest";
import { ENV } from "@/lib/env";
import { NOT_SUPPORTED_VIA_BACKEND, sendForApproval } from "./useTrusteeActions";

const mockApiFetch = vi.fn();
vi.mock("./client", () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));

beforeEach(() => {
  mockApiFetch.mockReset();
});

// The trustee app has no wallet: sendForApproval is the only write path, and
// it must refuse anything but a Stellar target before any request.
describe("sendForApproval", () => {
  it.each([ENV.EVM_CHAIN_ID, null, 424242])(
    "refuses chain %s without calling the API",
    async (chainId) => {
      await expect(
        sendForApproval("close_loan", { loan_id: "1" }, chainId),
      ).rejects.toThrow(NOT_SUPPORTED_VIA_BACKEND);
      expect(mockApiFetch).not.toHaveBeenCalled();
    },
  );

  it("posts a Stellar action, defaulting to the Stellar chain", async () => {
    const action = { id: "a1", chain_id: ENV.STELLAR_CHAIN_ID };
    mockApiFetch.mockResolvedValue(action);

    const result = await sendForApproval("close_loan", { loan_id: "1" });

    expect(result).toEqual({ hash: "", action });
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    const [path, init] = mockApiFetch.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/v1/trustee/actions");
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({
      chain_id: ENV.STELLAR_CHAIN_ID,
      type: "close_loan",
      params: { loan_id: "1" },
    });
    expect(typeof body.idempotency_key).toBe("string");
  });
});
