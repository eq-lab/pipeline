import { describe, expect, it } from "vitest";
import type { SecurityRegistryCall } from "@pipeline/wallet-connect";
import { councilCallOf, securityActionOf } from "./securityActions";

describe("councilCallOf", () => {
  it("rebuilds the scheduled call from the stored security params", () => {
    const call: SecurityRegistryCall = {
      fn: "set_inspectors",
      inspectors: ["GA", "GB"],
    };
    const { type, params } = securityActionOf(call, "schedule");
    expect(councilCallOf(type, params)).toEqual(call);
  });

  it("rebuilds a loan-scoped call and ignores unknown types", () => {
    const params = {
      mode: "schedule",
      loan_id: 7,
      delta: "-5",
      reason_hash: "ab",
    };
    expect(councilCallOf("adjust_interest", params)).toEqual({
      fn: "adjust_interest",
      loanId: 7,
      delta: "-5",
      reasonHash: "ab",
    });
    expect(councilCallOf("reverse_repay", params)).toBeNull();
  });
});
