// spec: GitHub issue #2845 — trustee's Stellar wallet records before it signs.
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const rawSign = vi.fn();
const apiFetchMock = vi.fn();

vi.mock("@pipeline/wallet-connect", () => ({
  useStellarWallet: () => ({
    address: "GCALLER",
    isConnected: true,
    signTransaction: rawSign,
  }),
}));
vi.mock("@/api/client", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));
vi.mock("@/lib/env", () => ({ ENV: { STELLAR_CHAIN_ID: 99 } }));

import { useStellarWallet } from "@/api/stellarWallet";

const XDR =
  "AAAAAgAAAADqSmxj4pxSCr71UHsTLsX5lUd2rr6+e5JCHuppFEbSLAAAAGQAAAAAAAAAAgAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAACwAAAAAAAAACAAAAAAAAAAA=";

describe("useStellarWallet (trustee)", () => {
  it("posts the unsigned XDR to the record endpoint and keeps the wallet closed when it fails", async () => {
    apiFetchMock.mockRejectedValue(new Error("Service Unavailable"));
    const { result } = renderHook(() => useStellarWallet());
    expect(result.current.address).toBe("GCALLER");
    await expect(
      result.current.signTransaction(XDR, {
        networkPassphrase: "Standalone Network ; February 2017",
      }),
    ).rejects.toThrow(/could not be recorded, so signing is blocked/);
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/v1/trustee-transactions",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ chain_id: 99, xdr: XDR }),
      }),
    );
    expect(rawSign).not.toHaveBeenCalled();
  });
});
