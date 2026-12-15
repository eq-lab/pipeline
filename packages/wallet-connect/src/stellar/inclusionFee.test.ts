import { beforeEach, describe, expect, it } from "vitest";
import {
  chooseInclusionFee,
  setStellarInclusionFeeConfig,
} from "./inclusionFee";

const stats = (p90: string) => ({
  getFeeStats: async () =>
    ({
      sorobanInclusionFee: { p90 },
      inclusionFee: { p90: "100" },
    }) as never,
});
const failing = {
  getFeeStats: async () => {
    throw new Error("rpc down");
  },
};

describe("chooseInclusionFee", () => {
  beforeEach(() => setStellarInclusionFeeConfig({}));

  it("applies the margin to p90 above base", async () => {
    expect(await chooseInclusionFee(stats("200"))).toBe("300");
  });

  it("reads the classic inclusionFee stats for classic txs", async () => {
    expect(await chooseInclusionFee(stats("5000"), "classic")).toBe("150");
  });

  it("never bids below BASE_FEE x margin", async () => {
    expect(await chooseInclusionFee(stats("50"))).toBe("150");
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
});
