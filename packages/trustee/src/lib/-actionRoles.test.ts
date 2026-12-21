// spec: docs/frontend/trustee-flows.md#roles-and-menu-by-role-2797
import { describe, expect, it } from "vitest";
import { canAct } from "./actionRoles";

describe("canAct", () => {
  it.each([
    ["submitLoan", "originator"],
    ["repayment", "cash_reporter"],
    ["closeLoan", "trustee"],
    ["recoveryReverse", "risk_council"],
    ["recoveryRepay", "cash_reporter"],
    ["recordConsent", "trustee"],
    ["securityAgent", "security_agent"],
    ["enterInspection", "inspection_operator"],
    ["escalate", "risk_council"],
    ["terms", "risk_council"],
    ["mintPlusd", "cash_reporter"],
    ["registerDebtToken", "trustee"],
    ["updateLifecycle", "trustee"],
    ["reviewSubmission", "risk_council"],
  ] as const)("%s is for %s only", (action, role) => {
    const others = [
      "originator",
      "cash_reporter",
      "trustee",
      "risk_council",
      "security_agent",
      "inspection_operator",
    ].filter((r) => r !== role);
    expect(canAct(["staff", role], action)).toBe(true);
    for (const other of others) {
      expect(canAct(["staff", other], action)).toBe(false);
    }
  });

  it("lets only the trustee send the final close_loan call", () => {
    expect(canAct(["staff", "cash_reporter"], "closeLoan")).toBe(false);
    expect(canAct(["staff", "trustee"], "closeLoan")).toBe(true);
  });

  it("needs a listed signing role: staff alone or no session acts on nothing", () => {
    expect(canAct(["staff"], "repayment")).toBe(false);
    expect(canAct(undefined, "reviewSubmission")).toBe(false);
    expect(canAct(["staff", "inspection_operator"], "reviewSubmission")).toBe(
      false,
    );
    expect(canAct(["staff", "risk_council"], "reviewSubmission")).toBe(true);
  });

  it("shows Submit a loan only to the originator", () => {
    expect(canAct(["staff", "originator"], "submitLoan")).toBe(true);
    expect(canAct(["staff", "risk_council"], "submitLoan")).toBe(false);
    expect(canAct(["staff"], "submitLoan")).toBe(false);
  });
});
