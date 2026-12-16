import { describe, it, expect, afterEach } from "vitest";
import {
  Account,
  Contract,
  Networks,
  Operation,
  rpc as SorobanRpc,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import {
  assembleWithFeeMargin,
  DEFAULT_TX_VALIDITY_SECONDS,
  setStellarTxValiditySeconds,
  stellarTxValiditySeconds,
} from "./txValidity";

function windowOf(): number {
  const tx = new TransactionBuilder(
    new Account(
      "GAZFDDYKOOHWNMBAQWDURXBV3WNFQIT4UR2NWV5SGTKA4CCV7LIEZH6G",
      "1",
    ),
    { fee: "100", networkPassphrase: Networks.TESTNET },
  )
    .addOperation(Operation.bumpSequence({ bumpTo: "2" }))
    .setTimeout(stellarTxValiditySeconds())
    .build();
  return Number(tx.timeBounds!.maxTime) - Math.floor(Date.now() / 1000);
}

afterEach(() => setStellarTxValiditySeconds(""));

describe("stellar tx validity window", () => {
  it("builds maxTime = now + the configured window", () => {
    setStellarTxValiditySeconds("600");
    expect(Math.abs(windowOf() - 600)).toBeLessThanOrEqual(2);
  });

  it("assembles with the simulated resource fee plus 20 %", () => {
    const source = new Account(
      "GAZFDDYKOOHWNMBAQWDURXBV3WNFQIT4UR2NWV5SGTKA4CCV7LIEZH6G",
      "1",
    );
    const tx = new TransactionBuilder(source, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        new Contract(
          "CDP7TUNBGIKDBGEUZCA6WEDVJ7BTJFXNIPQF6HWEDV7SAAS7VN75WHTW",
        ).call("ping"),
      )
      .setTimeout(stellarTxValiditySeconds())
      .build();
    const sim = {
      _parsed: true,
      id: "1",
      latestLedger: 1,
      events: [],
      minResourceFee: "1000",
      transactionData: new SorobanDataBuilder().setResourceFee(1000n),
      result: { auth: [], retval: xdr.ScVal.scvVoid() },
    } as unknown as SorobanRpc.Api.SimulateTransactionSuccessResponse;

    const assembled = assembleWithFeeMargin(tx, sim).build();
    const data = assembled.toEnvelope().v1().tx().ext().sorobanData();

    expect(data.resourceFee().toBigInt()).toBe(1200n);
    expect(BigInt(assembled.fee)).toBe(1300n);
    expect(sim.transactionData.build().resourceFee().toBigInt()).toBe(1000n);
  });

  it.each(["", undefined, "abc", "-5", "0", "1.5"])(
    "falls back to the 72 h default for %j",
    (raw) => {
      setStellarTxValiditySeconds(raw);
      expect(stellarTxValiditySeconds()).toBe(DEFAULT_TX_VALIDITY_SECONDS);
      expect(Math.abs(windowOf() - 259_200)).toBeLessThanOrEqual(2);
    },
  );
});
