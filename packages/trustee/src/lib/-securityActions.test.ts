// spec: docs/product-specs/trustee-actions-security.md
import { describe, it, expect } from "vitest";
import { securityActionOf } from "./securityActions";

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

  it("sends set_terms as the 11 caller fields of the Stellar Terms", () => {
    expect(
      securityActionOf(
        {
          fn: "set_terms",
          loanId: 7,
          terms: {
            advanceRatioBps: 6000,
            marginCallRatioBps: 7000,
            defaultRatioBps: 8000,
            curePeriod: "86400",
            priceStaleAfter: 0,
            paymentTerm: "Lc",
            gracePeriod: "0",
            defaultRate: 0,
            originatorFeeRate: 0,
            attestationInterval: 0,
            inspectionInterval: "3600",
            toleranceBps: 200,
            gradeToleranceBps: 300,
          },
        },
        "execute",
      ),
    ).toEqual({
      type: "set_terms",
      params: {
        mode: "execute",
        loan_id: 7,
        // Exactly the backend's TERMS minus `margin_call_at` (security_actions.rs);
        // any other key is refused with 400 (#2636).
        terms: {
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
        },
      },
    });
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
