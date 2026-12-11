import { describe, it, expect, afterEach } from "vitest";
import {
  Account,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import {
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

  it.each(["", undefined, "abc", "-5", "0", "1.5"])(
    "falls back to the 72 h default for %j",
    (raw) => {
      setStellarTxValiditySeconds(raw);
      expect(stellarTxValiditySeconds()).toBe(DEFAULT_TX_VALIDITY_SECONDS);
      expect(Math.abs(windowOf() - 259_200)).toBeLessThanOrEqual(2);
    },
  );
});
