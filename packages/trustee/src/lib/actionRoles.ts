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
  mintPlusd: ["cash_reporter"],
  repayment: ["cash_reporter"],
  closeLoan: ["trustee"],
  recoveryReverse: ["risk_council"],
  recoveryRepay: ["cash_reporter"],
  registerDebtToken: ["trustee"],
  updateLifecycle: ["trustee"],
  recordConsent: ["trustee"],
  securityAgent: ["security_agent"],
  enterInspection: ["inspection_operator"],
  terms: ["risk_council"],
  escalate: ["risk_council"],
} as const satisfies Record<string, readonly string[]>;

export type UiAction = keyof typeof ACTION_ROLES;

export function canAct(
  roles: readonly string[] | undefined,
  action: UiAction,
): boolean {
  const allowed: readonly string[] = ACTION_ROLES[action];
  return allowed.some((r) => roles?.includes(r) ?? false);
}
