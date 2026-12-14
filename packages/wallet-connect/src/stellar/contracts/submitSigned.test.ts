/** spec: GitHub issue #2746 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { xdr, type Transaction, type rpc } from "@stellar/stellar-sdk";
import { setSelectedStellarWalletIdSource, submitSigned } from "./submitSigned";

function rejectedWith(code: xdr.TransactionResultResult) {
  const result = new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString("100"),
    result: code,
    ext: new xdr.TransactionResultExt(0),
  });
  return xdr.TransactionResult.fromXDR(result.toXDR("base64"), "base64");
}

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

afterEach(() => {
  setSelectedStellarWalletIdSource(() => undefined);
});

describe("submitSigned", () => {
  it("does not resubmit when the selected wallet (Fordefi) broadcast first, and succeeds", async () => {
    setSelectedStellarWalletIdSource(() => "fordefi");
    const server = serverWith(
      () => Promise.resolve({ status: "PENDING", hash: "abcd" }),
      () => Promise.resolve({ status: "SUCCESS" }),
    );
    await expect(
      submitSigned(server, tx, "recordIncome"),
    ).resolves.toMatchObject({ hash: "abcd" });
    expect(server.sendTransaction).not.toHaveBeenCalled();
    expect(server.pollTransaction).toHaveBeenCalledWith("abcd");
  });

  it("never sends for a self-broadcasting wallet, even after a round that did not find the tx", async () => {
    setSelectedStellarWalletIdSource(() => "fordefi");
    const server = serverWith(
      () => Promise.resolve({ status: "PENDING", hash: "abcd" }),
      vi
        .fn()
        .mockResolvedValueOnce({ status: "NOT_FOUND" })
        .mockResolvedValue({ status: "SUCCESS" }),
    );
    await expect(
      submitSigned(server, tx, "recordIncome"),
    ).resolves.toMatchObject({ hash: "abcd" });
    expect(server.sendTransaction).not.toHaveBeenCalled();
    expect(server.pollTransaction).toHaveBeenCalledTimes(2);
  });

  it("resends the same tx when the first send was TRY_AGAIN_LATER and it was not found", async () => {
    setSelectedStellarWalletIdSource(() => "freighter");
    const server = serverWith(
      vi
        .fn()
        .mockResolvedValueOnce({ status: "TRY_AGAIN_LATER", hash: "abcd" })
        .mockResolvedValue({ status: "PENDING", hash: "abcd" }),
      vi
        .fn()
        .mockResolvedValueOnce({ status: "NOT_FOUND" })
        .mockResolvedValue({ status: "SUCCESS" }),
    );
    await expect(
      submitSigned(server, tx, "recordIncome"),
    ).resolves.toMatchObject({ hash: "abcd" });
    expect(server.sendTransaction).toHaveBeenCalledTimes(2);
    expect(server.sendTransaction).toHaveBeenNthCalledWith(2, tx);
  });

  it("submits once for a wallet that does not broadcast", async () => {
    setSelectedStellarWalletIdSource(() => "freighter");
    const server = serverWith(
      () => Promise.resolve({ status: "PENDING", hash: "abcd" }),
      () => Promise.resolve({ status: "SUCCESS" }),
    );
    await submitSigned(server, tx, "recordIncome");
    expect(server.sendTransaction).toHaveBeenCalledTimes(1);
  });

  it("succeeds when the send reports a duplicate ERROR and the tx lands", async () => {
    const server = serverWith(
      () => Promise.resolve({ status: "ERROR", hash: "abcd" }),
      () => Promise.resolve({ status: "SUCCESS" }),
    );
    await expect(
      submitSigned(server, tx, "recordIncome"),
    ).resolves.toMatchObject({ hash: "abcd" });
  });

  it("fails at once on a send rejection that rules out inclusion, without polling", async () => {
    const server = serverWith(
      () =>
        Promise.resolve({
          status: "ERROR",
          hash: "abcd",
          errorResult: rejectedWith(xdr.TransactionResultResult.txBadAuth()),
        }),
      () => Promise.resolve({ status: "NOT_FOUND" }),
    );
    await expect(submitSigned(server, tx, "recordIncome")).rejects.toThrow(
      /rejected: txBadAuth/,
    );
    expect(server.pollTransaction).not.toHaveBeenCalled();
  });

  it("keeps polling on a txBadSeq send rejection, since the tx may already be in", async () => {
    const server = serverWith(
      () =>
        Promise.resolve({
          status: "ERROR",
          hash: "abcd",
          errorResult: rejectedWith(xdr.TransactionResultResult.txBadSeq()),
        }),
      () => Promise.resolve({ status: "SUCCESS" }),
    );
    await expect(
      submitSigned(server, tx, "recordIncome"),
    ).resolves.toMatchObject({ hash: "abcd" });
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
    ).resolves.toMatchObject({ hash: "abcd" });
    expect(server.pollTransaction).toHaveBeenCalledWith("abcd");
  });

  it("keeps polling when a poll request throws, instead of reporting failure", async () => {
    const server = serverWith(
      () => Promise.resolve({ status: "PENDING", hash: "abcd" }),
      vi
        .fn()
        .mockRejectedValueOnce(new Error("rpc 503"))
        .mockResolvedValue({ status: "SUCCESS" }),
    );
    await expect(
      submitSigned(server, tx, "recordIncome", { retryDelayMs: 0 }),
    ).resolves.toMatchObject({ hash: "abcd" });
    expect(server.pollTransaction).toHaveBeenCalledTimes(2);
  });

  it("throws on a definite failed status", async () => {
    const server = serverWith(
      () => Promise.resolve({ status: "PENDING", hash: "abcd" }),
      () => Promise.resolve({ status: "FAILED" }),
    );
    await expect(submitSigned(server, tx, "recordIncome")).rejects.toThrow(
      /failed with status FAILED/,
    );
  });
});
