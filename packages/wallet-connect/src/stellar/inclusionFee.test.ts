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

  it("applies the margin to p90 above the minimum", async () => {
    expect(await chooseInclusionFee(stats("2000"))).toBe("3000");
  });

  it("bids MIN_INCLUSION_FEE (1000) when stats sit at base", async () => {
    expect(await chooseInclusionFee(stats("100"))).toBe("1000");
  });

  // #2783 incident: p90 200 under surge; 100 lost, the floor must win.
  it("bids the 1000-stroop floor under a mild surge", async () => {
    expect(await chooseInclusionFee(stats("200"))).toBe("1000");
  });

  it("takes the minimum from config", async () => {
    setStellarInclusionFeeConfig({ min: "500" });
    expect(await chooseInclusionFee(stats("100"))).toBe("500");
    expect(await chooseInclusionFee(stats("400"))).toBe("600");
  });

  it("reads the classic inclusionFee stats for classic txs", async () => {
    expect(await chooseInclusionFee(stats("5000", "4000"), "classic")).toBe(
      "6000",
    );
    expect(await chooseInclusionFee(stats("5000"), "classic")).toBe("1000");
  });

  it("uses the configured fallback when stats fail", async () => {
    expect(await chooseInclusionFee(failing)).toBe("10000");
    setStellarInclusionFeeConfig({ fallback: "2500" });
    expect(await chooseInclusionFee(failing)).toBe("2500");
  });

  it("caps the fee", async () => {
    expect(await chooseInclusionFee(stats("1000000"))).toBe("10000");
    setStellarInclusionFeeConfig({ cap: "400" });
    expect(await chooseInclusionFee(stats("1000000"))).toBe("400");
  });

  it("never bids below BASE_FEE, whatever the config", async () => {
    setStellarInclusionFeeConfig({ cap: "50" });
    expect(await chooseInclusionFee(stats("1000000"))).toBe("100");
  });

  it("falls back to defaults for invalid config values", async () => {
    setStellarInclusionFeeConfig({ min: "abc", margin: "-1", cap: "0" });
    expect(await chooseInclusionFee(stats("2000"))).toBe("3000");
  });
});
