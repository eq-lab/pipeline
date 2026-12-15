// Who sees each dashboard button, any-of: the frontend side of the API policy table.
// spec: docs/frontend/trustee-flows.md#roles-and-menu-by-role-2797
export const ACTION_ROLES = {
  reviewSubmission: ["risk_council"],
  decideKyb: ["trustee"],
  recordBankDeposit: ["cash_reporter", "trustee"],
  reviewRampEvent: ["trustee"],
  recordIncome: ["cash_reporter"],
  disburse: ["trustee"],
  revalue: ["trustee"],
  repayment: ["cash_reporter"],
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
