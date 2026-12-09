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
    description:
      "Capital Wallet MPC co-signature flows (Type 2 — T-Bill allocation swap, Withdrawal Queue Wallet top-up). Content lands in a later sub-issue of epic #775.",
  },
  {
    path: "/lp-counterparties",
    navLabel: "LP Counterparties",
    heading: "LP Counterparties",
    description: "Registered LP counterparties and their KYB status.",
  },
  {
    path: "/risk-council",
    navLabel: "Risk Council",
    heading: "Risk Council",
    description:
      "Risk Council actions through the access manager: declare default, amend, write down, close, cure.",
  },
  {
    path: "/actions",
    navLabel: "My Actions",
    heading: "My Actions",
    description:
      "Your on-chain actions sent for approval in Fordefi, with their status.",
  },
  {
    path: "/audit-log",
    navLabel: "Audit Log",
    heading: "Audit Log",
    description:
      "Read-only decision monitoring and audit trail (Type 4). See docs/product-specs/trustee-dashboard.md, 'Type 4 — Decision monitoring'. Content lands in a later sub-issue of epic #775.",
  },
] as const;
