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
