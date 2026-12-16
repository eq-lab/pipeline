// spec: docs/frontend/trustee-flows.md#transactions
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { TrusteeTransaction } from "@/api/useTrusteeTransactions";
import { Route } from "./transactions";

const mockItems = vi.fn<() => TrusteeTransaction[]>();

vi.mock("@/api/useTrusteeTransactions", () => ({
  TX_PAGE_SIZE: 50,
  isPartialHash: () => false,
  useTrusteeTransactions: () => ({
    data: { items: mockItems() },
    isLoading: false,
    error: null,
  }),
}));

const HASH = "ab".repeat(32);

function tx(over: Partial<TrusteeTransaction>): TrusteeTransaction {
  return {
    chain_id: 1,
    hash: HASH,
    unsigned_xdr: "AAAA",
    contract_address: "CCONTRACT",
    function: "disburse",
    args: { loan_id: "7" },
    target: null,
    description: "Disburse loan 7",
    known: true,
    initiator_email: "a@b.c",
    initiator_role: "trustee",
    created_at: "2026-12-16T10:00:00Z",
    valid_until: null,
    status: "not_on_chain",
    ledger: null,
    closed_at: null,
    signed_hash_mismatch: null,
    ...over,
  };
}

function renderPage(items: TrusteeTransaction[]) {
  mockItems.mockReturnValue(items);
  const Page = Route.options.component as React.ComponentType;
  return render(<Page />);
}

describe("Transactions page", () => {
  it.each([
    ["not_on_chain", "Not on chain yet (awaiting approvals or cancelled)"],
    ["executed", "Executed"],
    ["failed", "Failed"],
    ["expired", "Expired"],
    ["unknown", "Unknown"],
  ] as const)("labels status %s", (status, label) => {
    renderPage([tx({ status })]);
    expect(screen.getByTestId("tx-row")).toHaveTextContent(label);
  });

  it("warns about an unknown contract and a signed hash mismatch", () => {
    renderPage([tx({ known: false, signed_hash_mismatch: "cd".repeat(32) })]);
    const alerts = screen.getAllByRole("alert").map((a) => a.textContent);
    expect(alerts[0]).toContain("Unknown contract or undescribed function");
    expect(alerts[1]).toContain("Signed hash mismatch");
  });

  it("shows the nested AccessManager call in the detail card", () => {
    renderPage([
      tx({
        function: "schedule",
        target: {
          contract_address: "CTARGET",
          function: "declare_default",
          args: { loan_id: "9" },
        },
      }),
    ]);
    fireEvent.click(screen.getByText("Disburse loan 7"));
    const card = screen.getByTestId("tx-detail");
    expect(card).toHaveTextContent("Nested call");
    expect(card).toHaveTextContent("CTARGET");
    expect(card).toHaveTextContent("declare_default");
  });
});
