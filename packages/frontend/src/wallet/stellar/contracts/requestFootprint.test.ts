import { describe, it, expect, vi } from "vitest";
import {
  Address,
  SorobanDataBuilder,
  nativeToScVal,
  xdr,
  rpc,
} from "@stellar/stellar-sdk";
import {
  INSTRUCTIONS_MARGIN_PERCENT,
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
    expect(res.diskReadBytes()).toBe(200);
  });

  it("raises instructions by at least 20% and pays the instruction fee", async () => {
    // Values from the #2345 e2e: deposit simulated 1 310 383, used 1 310 557;
    // withdrawal with 3 competitors needed about +14%.
    const simulated = 1_310_383;
    const widen = (instructions: number) => {
      const input = sim([key(contractId, "Request", 5n)]);
      input.transactionData.setResources(instructions, 200, 300);
      return widenRequestFootprint(failingServer, input, contractId, [
        "Request",
      ]);
    };
    const tiny = await widen(1);
    const real = await widen(simulated);
    const res = real.transactionData.build().resources();
    expect(INSTRUCTIONS_MARGIN_PERCENT).toBeGreaterThanOrEqual(20);
    expect(res.instructions()).toBeGreaterThanOrEqual(
      Math.ceil(simulated * 1.2),
    );
    expect(res.instructions()).toBeGreaterThan(Math.ceil(simulated * 1.14));
    expect(BigInt(real.minResourceFee)).toBeGreaterThan(
      BigInt(tiny.minResourceFee),
    );
    expect(
      BigInt(real.transactionData.build().resourceFee().toString()),
    ).toBeGreaterThan(
      BigInt(tiny.transactionData.build().resourceFee().toString()),
    );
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

describe("widenRequestFootprint with network fee params", () => {
  const entry = (name: string, body: Record<string, unknown>) => ({
    val: { configSetting: () => ({ switch: () => ({ name }), ...body }) },
  });
  const server = {
    getLedgerEntries: vi.fn().mockResolvedValue({
      entries: [
        entry("configSettingContractLedgerCostV0", {
          contractLedgerCost: () => ({
            feeDiskReadLedgerEntry: () => 1000,
            feeWriteLedgerEntry: () => 2000,
          }),
        }),
        entry("configSettingContractLedgerCostExtV0", {
          contractLedgerCostExt: () => ({ feeWrite1Kb: () => 1024 }),
        }),
        entry("configSettingContractBandwidthV0", {
          contractBandwidth: () => ({ feeTxSize1Kb: () => 1024 }),
        }),
        entry("configSettingContractHistoricalDataV0", {
          contractHistoricalData: () => ({ feeHistorical1Kb: () => 0 }),
        }),
        entry("configSettingContractComputeV0", {
          contractCompute: () => ({
            feeRatePerInstructionsIncrement: () => 25,
            txMaxInstructions: () => 1_100_000,
          }),
        }),
      ],
    }),
  } as unknown as rpc.Server;

  it("caps instructions at txMaxInstructions and charges the network instruction rate", async () => {
    vi.resetModules();
    const fresh = await import("./requestFootprint");
    const input = sim([key(contractId, "Request", 5n)]);
    input.transactionData.setResources(1_000_000, 200, 300);
    const result = await fresh.widenRequestFootprint(
      server,
      input,
      contractId,
      ["Request"],
    );
    const built = result.transactionData.build();
    expect(built.resources().instructions()).toBe(1_100_000);
    // per key: (1000 + 2000 + 1024*92/1024 + 1024*512/1024) * 1.5 + 1 = 5407
    // instructions: ceil(100 000 * 25 / 10 000) = 250 → 250 * 1.5 + 1 = 376
    const added = 3n * 5407n + 376n;
    expect(BigInt(built.resourceFee().toString())).toBe(1000n + added);
    expect(BigInt(result.minResourceFee)).toBe(1000n + added);
  });

  it("reloads the network fee params after the cache TTL", async () => {
    vi.useFakeTimers();
    try {
      vi.resetModules();
      const fresh = await import("./requestFootprint");
      const getLedgerEntries = vi.mocked(server.getLedgerEntries);
      getLedgerEntries.mockClear();
      const widen = () =>
        fresh.widenRequestFootprint(
          server,
          sim([key(contractId, "Request", 5n)]),
          contractId,
          ["Request"],
        );
      await widen();
      vi.advanceTimersByTime(5 * 60_000);
      await widen();
      expect(getLedgerEntries).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(6 * 60_000);
      await widen();
      expect(getLedgerEntries).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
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
