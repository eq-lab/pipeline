// @vitest-environment node
// spec: GitHub issue #2845 — record-then-sign, fail closed.
import { describe, expect, it, vi } from "vitest";
import {
  Account,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import {
  PENDING_SAME_VAULT_WARNING,
  recordThenSign,
  SignedHashMismatchError,
  TxNotRecordedError,
  type TxRecorder,
} from "./recordThenSign";

const key = Keypair.random();
const opts = {
  networkPassphrase: Networks.STANDALONE,
  address: key.publicKey(),
};

function build(fee: string, accountSeq = "1") {
  return new TransactionBuilder(new Account(key.publicKey(), accountSeq), {
    fee,
    networkPassphrase: Networks.STANDALONE,
  })
    .addOperation(Operation.bumpSequence({ bumpTo: "2" }))
    .setTimeout(60)
    .build();
}

const tx = build("100");
const xdr = tx.toXDR();
const hash = tx.hash().toString("hex");

function signer(signedTx = tx) {
  return vi.fn(async () => {
    signedTx.sign(key);
    return { signedTxXdr: signedTx.toXDR(), signerAddress: key.publicKey() };
  });
}

function recorder(record: TxRecorder["record"]) {
  return { record: vi.fn(record), reportSignedHash: vi.fn(async () => ({})) };
}

describe("recordThenSign", () => {
  it("records, then signs, and returns the wallet result unchanged", async () => {
    const order: string[] = [];
    const rec = recorder(
      async () => (order.push("record"), hash.toUpperCase()),
    );
    const sign = vi.fn(async () => {
      order.push("sign");
      return { signedTxXdr: xdr, signerAddress: key.publicKey() };
    });
    const result = await recordThenSign(sign, rec)(xdr, opts);
    expect(order).toEqual(["record", "sign"]);
    expect(rec.record).toHaveBeenCalledWith(xdr);
    expect(sign).toHaveBeenCalledWith(xdr, opts);
    expect(result).toEqual({
      signedTxXdr: xdr,
      signerAddress: key.publicKey(),
    });
    expect(rec.reportSignedHash).not.toHaveBeenCalled();
  });

  it("never opens the wallet when the API is down", async () => {
    const sign = signer();
    const call = recordThenSign(
      sign,
      recorder(async () => {
        throw new TypeError("Failed to fetch");
      }),
    )(xdr, opts);
    await expect(call).rejects.toThrow(TxNotRecordedError);
    await expect(call).rejects.toThrow(
      /could not be recorded, so signing is blocked/,
    );
    expect(sign).not.toHaveBeenCalled();
  });

  it("never opens the wallet when the API hash differs from the local hash", async () => {
    const sign = signer();
    const call = recordThenSign(
      sign,
      recorder(async () => "0".repeat(64)),
    )(xdr, opts);
    await expect(call).rejects.toThrow(TxNotRecordedError);
    expect(sign).not.toHaveBeenCalled();
  });

  it("throws and reports when the wallet signed a different transaction", async () => {
    const other = build("200");
    const rec = recorder(async () => hash);
    const call = recordThenSign(signer(other), rec)(xdr, opts);
    await expect(call).rejects.toThrow(SignedHashMismatchError);
    expect(rec.reportSignedHash).toHaveBeenCalledWith(
      hash,
      other.hash().toString("hex"),
    );
  });

  it("still throws the mismatch when the report itself fails", async () => {
    const rec = recorder(async () => hash);
    rec.reportSignedHash.mockRejectedValue(new Error("down"));
    await expect(
      recordThenSign(signer(build("300")), rec)(xdr, opts),
    ).rejects.toThrow(SignedHashMismatchError);
  });

  const pendingRecord = (unsigned_xdr: string) => ({
    hash: "a".repeat(64),
    unsigned_xdr,
    function: "disburse",
    args: { loan_id: "7" },
    target: null,
    created_at: "2026-12-21T10:02:00Z",
  });

  it("does not ask when the pending record's sequence number is already consumed", async () => {
    // `xdr` is built at sequence 2, this one at 1.
    const stale = pendingRecord(build("500", "0").toXDR());
    const confirm = vi.fn(() => false);
    const sign = signer();
    await recordThenSign(sign, {
      ...recorder(async () => hash),
      pendingRecords: async () => [stale],
      confirm,
    })(xdr, opts);
    expect(confirm).not.toHaveBeenCalled();
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("asks before signing, naming the record, when another from the same account is pending", async () => {
    const other = pendingRecord(build("500").toXDR());
    const rec = {
      ...recorder(async () => hash),
      pendingRecords: async () => [other],
    };
    const no = vi.fn(() => false);
    const sign = signer();
    await expect(
      recordThenSign(sign, { ...rec, confirm: no })(xdr, opts),
    ).rejects.toThrow(/cancelled/);
    expect(no).toHaveBeenCalledWith(PENDING_SAME_VAULT_WARNING, [other]);
    expect(sign).not.toHaveBeenCalled();
    const yes = vi.fn(() => true);
    await recordThenSign(sign, { ...rec, confirm: yes })(xdr, opts);
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("throws instead of passing through without a recorder", async () => {
    const sign = signer();
    await expect(
      recordThenSign(sign, undefined as unknown as TxRecorder)(xdr, opts),
    ).rejects.toThrow(TxNotRecordedError);
    expect(sign).not.toHaveBeenCalled();
  });
});
