// spec: docs/product-specs/trustee-actions-security.md
import { describe, it, expect } from "vitest";
import { councilCallOf, securityActionOf } from "./securityActions";

describe("securityActionOf", () => {
  it("sends resolve_flag with the flagging inspection id and the mode", () => {
    expect(
      securityActionOf(
        {
          fn: "resolve_flag",
          recordId: 3,
          inspectionId: 9,
          outcome: "Accepted",
          reasonHash: "ab".repeat(32),
        },
        "schedule",
      ),
    ).toEqual({
      type: "resolve_flag",
      params: {
        mode: "schedule",
        record_id: 3,
        inspection_id: 9,
        outcome: "Accepted",
        reason_hash: "ab".repeat(32),
      },
    });
  });

  it("sends set_terms as the 11 or 13 caller fields of the Stellar Terms and reads them back", () => {
    const short = {
      advanceRatioBps: 6000,
      marginCallRatioBps: 7000,
      curePeriod: "86400",
      priceStaleAfter: 0,
      paymentTerm: "Lc" as const,
      gracePeriod: "0",
      defaultRate: 0,
      attestationInterval: 0,
      inspectionInterval: "3600",
      toleranceBps: 200,
      gradeToleranceBps: 300,
    };
    const shortParams = {
      advance_ratio_bps: 6000,
      margin_call_ratio_bps: 7000,
      cure_period: 86400,
      price_stale_after: 0,
      payment_term: "Lc",
      grace_period: 0,
      default_rate: 0,
      attestation_interval: 0,
      inspection_interval: 3600,
      tolerance_bps: 200,
      grade_tolerance_bps: 300,
    };
    const action = securityActionOf(
      { fn: "set_terms", loanId: 7, terms: short },
      "execute",
    );
    expect(action).toEqual({
      type: "set_terms",
      params: { mode: "execute", loan_id: 7, terms: shortParams },
    });
    const full = { ...short, defaultRatioBps: 8000, originatorFeeRate: 0 };
    const fullAction = securityActionOf(
      { fn: "set_terms", loanId: 7, terms: full },
      "schedule",
    );
    expect(fullAction.params.terms).toEqual({
      ...shortParams,
      default_ratio_bps: 8000,
      originator_fee_rate: 0,
    });
    expect(councilCallOf("set_terms", fullAction.params)).toMatchObject({
      terms: { defaultRatioBps: 8000, originatorFeeRate: 0 },
    });
    expect(
      (councilCallOf("set_terms", action.params) as { terms: object }).terms,
    ).not.toHaveProperty("defaultRatioBps");
  });

  it("refuses a call that is not the Risk Council's", () => {
    expect(() =>
      securityActionOf(
        {
          fn: "revalue",
          recordId: 1,
          valuePerUnit: "1",
          benchmark: "X",
          reportHash: "",
        },
        "execute",
      ),
    ).toThrow();
  });
});
