// spec: docs/frontend/trustee-flows.md#nav-sections-libnavts

export interface TrusteeNavItem {
  /** TanStack Router path, e.g. "/origination". */
  path: string;
  /** Nav label shown next to the icon. */
  navLabel: string;
  /** Page heading for the placeholder route. */
  heading: string;
  /** One-line placeholder description shown on the route body. */
  description: string;
  /** Any-of app roles that see the item; absent means every staff member. */
  roles?: readonly string[];
}

export const ROLE_LABELS: Record<string, string> = {
  risk_council: "Risk Council",
  trustee: "Trustee",
  cash_reporter: "Cash reporter",
  security_agent: "Security agent",
  inspection_operator: "Inspection operator",
  originator: "Originator",
};

export function currentRole(
  roleVaults: Record<string, string[]>,
  wallet: string | false | undefined,
): string | undefined {
  return wallet
    ? Object.keys(roleVaults).find(
        (r) => ROLE_LABELS[r] && roleVaults[r]?.includes(wallet),
      )
    : undefined;
}

export function isOriginatorOnly(roles: readonly string[] | undefined) {
  return (
    !!roles?.includes("originator") &&
    !Object.keys(ROLE_LABELS).some(
      (r) => r !== "originator" && roles.includes(r),
    )
  );
}

export function navItemsFor(roles: readonly string[] | undefined) {
  const originatorOnly = isOriginatorOnly(roles);
  return TRUSTEE_NAV_ITEMS.filter((item) =>
    item.roles
      ? item.roles.some((r) => roles?.includes(r))
      : !originatorOnly || item.path === "/origination",
  );
}

export const TRUSTEE_NAV_ITEMS: readonly TrusteeNavItem[] = [
  {
    path: "/",
    navLabel: "Overview",
    heading: "Overview",
    description:
      "Portfolio-wide summary of Trustee actions across every flow type. Content lands in a later sub-issue of epic #775.",
  },
  {
    path: "/origination",
    navLabel: "Origination",
    heading: "Origination",
    description:
      "Origination approval flows (Type 1 — direct Trustee-key writes). Calldata build/decode + broadcast UI lands in a later sub-issue of epic #775.",
  },
  {
    path: "/loans",
    navLabel: "Loans",
    heading: "Loans",
    description:
      "Loan disbursement and lifecycle flows (Types 1 and 2). Content lands in a later sub-issue of epic #775.",
  },
  {
    path: "/cash-management",
    navLabel: "Cash Management",
    heading: "Cash Management",
    roles: ["cash_reporter", "trustee"],
    description:
      "Capital Wallet MPC co-signature flows (Type 2 — T-Bill allocation swap, Withdrawal Queue Wallet top-up). Content lands in a later sub-issue of epic #775.",
  },
  {
    path: "/lp-counterparties",
    navLabel: "LP Counterparties",
    heading: "LP Counterparties",
    roles: ["cash_reporter", "trustee"],
    description: "Registered LP counterparties and their KYB status.",
  },
  {
    path: "/risk-council",
    navLabel: "Risk Council",
    heading: "Risk Council",
    roles: ["risk_council"],
    description:
      "Risk Council actions through the access manager: declare default, amend, write down, close, cure.",
  },
  {
    path: "/audit-log",
    navLabel: "Audit Log",
    heading: "Audit Log",
    description:
      "Read-only decision monitoring and audit trail (Type 4). See docs/product-specs/trustee-dashboard.md, 'Type 4 — Decision monitoring'. Content lands in a later sub-issue of epic #775.",
  },
  {
    path: "/transactions",
    navLabel: "Transactions",
    heading: "Transactions",
    description: "Decoded Stellar transactions recorded for signing.",
  },
] as const;
