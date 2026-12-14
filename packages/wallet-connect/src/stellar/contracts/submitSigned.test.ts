/** spec: GitHub issue #2746 */
import { describe, expect, it, vi } from "vitest";
import type { Transaction, rpc } from "@stellar/stellar-sdk";
import { submitSigned } from "./submitSigned";

const tx = {
  hash: () => Buffer.from("abcd", "hex"),
  timeBounds: undefined,
} as unknown as Transaction;

function serverWith(
  send: () => Promise<unknown>,
  poll: () => Promise<unknown>,
) {
  return {
    sendTransaction: vi.fn(send),
    pollTransaction: vi.fn(poll),
  } as unknown as rpc.Server & {
    sendTransaction: ReturnType<typeof vi.fn>;
    pollTransaction: ReturnType<typeof vi.fn>;
  };
}

describe("submitSigned", () => {
  it("succeeds when the wallet broadcast first and the resubmit is a duplicate", async () => {
    const server = serverWith(
      () => Promise.resolve({ status: "ERROR", hash: "abcd" }),
      () => Promise.resolve({ status: "SUCCESS" }),
    );
    await expect(
      submitSigned(server, tx, "recordIncome"),
    ).resolves.toMatchObject({
      hash: "abcd",
    });
  });

  it("polls by hash when the send itself throws and the tx then appears", async () => {
    const server = serverWith(
      () => Promise.reject(new Error("network down")),
      vi
        .fn()
        .mockResolvedValueOnce({ status: "NOT_FOUND" })
        .mockResolvedValue({ status: "SUCCESS" }),
    );
    await expect(
      submitSigned(server, tx, "recordIncome"),
    ).resolves.toMatchObject({
      hash: "abcd",
    });
    expect(server.pollTransaction).toHaveBeenCalledWith("abcd");
  });
});
