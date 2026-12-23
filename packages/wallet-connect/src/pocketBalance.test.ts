// spec: docs/product-specs/staking.md#default-pockets
import { describe, expect, it } from "vitest";
import { pocketBalance } from "./pocketBalance";

describe("pocketBalance", () => {
  it("sums held, reserved and released-but-unclaimed PLUSD", () => {
    expect(
      pocketBalance({
        held: 3n,
        reserved: 2n,
        releasedTotal: 10n,
        claimedTotal: 4n,
      }),
    ).toBe(11n);
  });

  it("is zero for a burned pocket and never negative", () => {
    expect(
      pocketBalance({
        held: 0n,
        reserved: 0n,
        releasedTotal: 0n,
        claimedTotal: 0n,
      }),
    ).toBe(0n);
    expect(
      pocketBalance({
        held: 0n,
        reserved: 0n,
        releasedTotal: 1n,
        claimedTotal: 2n,
      }),
    ).toBe(0n);
  });
});
