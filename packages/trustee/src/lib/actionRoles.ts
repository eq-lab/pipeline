// Who sees each dashboard button, any-of: the frontend side of the API policy table.
// spec: docs/frontend/trustee-flows.md#roles-and-menu-by-role-2797
export const ACTION_ROLES = {
  reviewSubmission: ["risk_council"],
  submitLoan: ["originator"],
  decideKyb: ["trustee"],
  recordBankDeposit: ["cash_reporter", "trustee"],
  reviewRampEvent: ["trustee"],
  recordIncome: ["cash_reporter"],
  disburse: ["trustee"],
  revalue: ["trustee"],
  repayment: ["cash_reporter"],
  // "Close loan" opens Record Repayment: the principal `repay` is CASH_REPORTER, `close_loan` TRUSTEE.
  closeLoan: ["cash_reporter", "trustee"],
  // Recovery step 1 `reverse_repay` is RISK_COUNCIL, step 2 `repay` CASH_REPORTER.
  repaymentRecovery: ["cash_reporter", "risk_council"],
  securityRecords: ["security_agent", "inspection_operator"],
  terms: ["risk_council"],
} as const satisfies Record<string, readonly string[]>;

export type UiAction = keyof typeof ACTION_ROLES;

export function canAct(
  roles: readonly string[] | undefined,
  action: UiAction,
): boolean {
  const allowed: readonly string[] = ACTION_ROLES[action];
  return allowed.some((r) => roles?.includes(r) ?? false);
}
