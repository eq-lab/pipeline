// spec: docs/frontend/trustee-flows.md#roles-and-menu-by-role-2797
import { describe, expect, it } from "vitest";
import { canAct } from "./actionRoles";

describe("canAct", () => {
  it("shows Close loan to the role that signs the principal repay and to the one that closes", () => {
    expect(canAct(["staff", "cash_reporter"], "closeLoan")).toBe(true);
    expect(canAct(["staff", "trustee"], "closeLoan")).toBe(true);
    expect(canAct(["staff", "risk_council"], "closeLoan")).toBe(false);
  });

  it("needs a listed signing role: staff alone or no session acts on nothing", () => {
    expect(canAct(["staff"], "repayment")).toBe(false);
    expect(canAct(undefined, "reviewSubmission")).toBe(false);
    expect(canAct(["staff", "inspection_operator"], "reviewSubmission")).toBe(false);
    expect(canAct(["staff", "risk_council"], "reviewSubmission")).toBe(true);
  });

  it("shows Submit a loan only to the originator", () => {
    expect(canAct(["staff", "originator"], "submitLoan")).toBe(true);
    expect(canAct(["staff", "risk_council"], "submitLoan")).toBe(false);
    expect(canAct(["staff"], "submitLoan")).toBe(false);
  });
});
