import { describe, it, expect, vi } from "vitest";
import {
  Address,
  SorobanDataBuilder,
  nativeToScVal,
  xdr,
  rpc,
} from "@stellar/stellar-sdk";
import {
  SPARE_REQUEST_KEYS,
  widenRequestFootprint,
  builtRequestId,
} from "./requestFootprint";

const contractId = "CC3TWGFXP2XUZJXGLVTM2G4K2PF2YTC6BKDRPZIUPSVETNYAO57GU3Q7";
const otherId = "CAC7JMGRFZBL4IS4WBO5R3AMTK3C53FEOQZSU2WL5C4TWCRFAYWFSIBN";

function key(
  contract: string,
  name: string,
  id: bigint,
  durability = xdr.ContractDataDurability.persistent(),
) {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(),
      key: xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol(name),
        nativeToScVal(id, { type: "u128" }),
      ]),
      durability,
    }),
  );
}

function sim(rw: xdr.LedgerKey[]) {
  const data = new SorobanDataBuilder().setReadWrite(rw).setResourceFee(1000);
  return {
    transactionData: data,
    minResourceFee: "1000",
  } as unknown as rpc.Api.SimulateTransactionSuccessResponse;
}

const failingServer = {
  getLedgerEntries: vi.fn().mockRejectedValue(new Error("rpc down")),
} as unknown as rpc.Server;

describe("widenRequestFootprint", () => {
  it("adds spare keys for this contract's Request/Queued only, raises the fee", async () => {
    const foreign = key(otherId, "Request", 5n);
    const temporary = key(
      contractId,
      "Request",
      9n,
      xdr.ContractDataDurability.temporary(),
    );
    const other = key(contractId, "Other", 5n);
    const rw = [key(contractId, "Request", 5n), key(contractId, "Queued", 5n)];
    const result = await widenRequestFootprint(
      failingServer,
      sim([...rw, foreign, temporary, other]),
      contractId,
      ["Request", "Queued"],
    );

    const out = result.transactionData.getReadWrite();
    const expected = [
      ...rw,
      foreign,
      temporary,
      other,
      ...[6n, 7n, 8n].map((n) => key(contractId, "Request", n)),
      ...[6n, 7n, 8n].map((n) => key(contractId, "Queued", n)),
    ];
    expect(SPARE_REQUEST_KEYS).toBe(3);
    expect(out.map((k) => k.toXDR("base64"))).toEqual(
      expected.map((k) => k.toXDR("base64")),
    );
    expect(BigInt(result.minResourceFee)).toBeGreaterThan(1000n);
    expect(
      BigInt(result.transactionData.build().resourceFee().toString()),
    ).toBeGreaterThan(1000n);
  });

  it("raises writeBytes for every spare key", async () => {
    const rw = [key(contractId, "Request", 5n), key(contractId, "Queued", 5n)];
    const input = sim(rw);
    input.transactionData.setResources(100, 200, 300);
    const result = await widenRequestFootprint(
      failingServer,
      input,
      contractId,
      ["Request", "Queued"],
    );
    const res = result.transactionData.build().resources();
    expect(res.writeBytes()).toBeGreaterThanOrEqual(300 + 6 * 400);
    expect(res.instructions()).toBe(100);
    expect(res.diskReadBytes()).toBe(200);
  });

  it("leaves a footprint without request keys unchanged", async () => {
    const input = sim([key(otherId, "Request", 5n)]);
    expect(
      await widenRequestFootprint(failingServer, input, contractId, [
        "Request",
      ]),
    ).toBe(input);
  });
});

describe("builtRequestId", () => {
  it("reads the lowest Request id from the assembled transaction", () => {
    const data = new SorobanDataBuilder().setReadWrite([
      key(contractId, "Request", 7n),
      key(contractId, "Request", 6n),
    ]);
    const tx = new xdr.Transaction({
      sourceAccount: xdr.MuxedAccount.keyTypeEd25519(Buffer.alloc(32)),
      fee: 100,
      seqNum: xdr.Int64.fromString("1"),
      cond: xdr.Preconditions.precondNone(),
      memo: xdr.Memo.memoNone(),
      operations: [],
      ext: new xdr.TransactionExt(1, data.build()),
    });
    const env = xdr.TransactionEnvelope.envelopeTypeTx(
      new xdr.TransactionV1Envelope({ tx, signatures: [] }),
    );
    expect(builtRequestId(env.toXDR("base64"), contractId)).toBe(6n);
  });
});
