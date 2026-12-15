import { beforeEach, describe, expect, it } from "vitest";
import {
  chooseInclusionFee,
  setStellarInclusionFeeConfig,
} from "./inclusionFee";

const stats = (p90: string, classicP90 = "100") => ({
  getFeeStats: async () =>
    ({
      sorobanInclusionFee: { p90 },
      inclusionFee: { p90: classicP90 },
    }) as never,
});
const failing = {
  getFeeStats: async () => {
    throw new Error("rpc down");
  },
};

describe("chooseInclusionFee", () => {
  beforeEach(() => setStellarInclusionFeeConfig({}));

  // #2815: Fordefi quorum delay, no cancel on Stellar: bid the flat high maximum.
  it("bids a flat 100000 by default, whatever the stats", async () => {
    expect(await chooseInclusionFee(stats("100"))).toBe("100000");
    expect(await chooseInclusionFee(stats("2000"))).toBe("100000");
    expect(await chooseInclusionFee(stats("1000000"))).toBe("100000");
    expect(await chooseInclusionFee(stats("5000", "4000"), "classic")).toBe(
      "100000",
    );
  });

  it("uses p90 × margin between a lowered floor and a raised cap", async () => {
    setStellarInclusionFeeConfig({ min: "1000", cap: "500000" });
    expect(await chooseInclusionFee(stats("100"))).toBe("1000");
    expect(await chooseInclusionFee(stats("2000"))).toBe("3000");
    expect(await chooseInclusionFee(stats("5000", "4000"), "classic")).toBe(
      "6000",
    );
    expect(await chooseInclusionFee(stats("1000000"))).toBe("500000");
  });

  it("uses the configured fallback when stats fail", async () => {
    expect(await chooseInclusionFee(failing)).toBe("100000");
    setStellarInclusionFeeConfig({ fallback: "2500" });
    expect(await chooseInclusionFee(failing)).toBe("2500");
  });

  it("never bids below BASE_FEE, whatever the config", async () => {
    setStellarInclusionFeeConfig({ cap: "50" });
    expect(await chooseInclusionFee(stats("1000000"))).toBe("100");
  });

  it("falls back to defaults for invalid config values", async () => {
    setStellarInclusionFeeConfig({ min: "abc", margin: "-1", cap: "0" });
    expect(await chooseInclusionFee(stats("2000"))).toBe("100000");
  });
});
