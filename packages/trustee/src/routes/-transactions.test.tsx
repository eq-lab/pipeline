// spec: docs/frontend/trustee-flows.md#transactions
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TrusteeTransaction } from "@/api/useTrusteeTransactions";
import { Route } from "./transactions";

const mockItems = vi.fn<() => TrusteeTransaction[]>();
const mockHook = vi.fn();
const showToast = vi.fn();

vi.mock("@/api/useTrusteeTransactions", () => ({
  TX_PAGE_SIZE: 50,
  isPartialHash: () => false,
  useTrusteeTransactions: (...args: unknown[]) => {
    mockHook(...args);
    return { data: { items: mockItems() }, isLoading: false, error: null };
  },
}));
vi.mock("@/components/ToastProvider", () => ({
  useToast: () => ({ showToast }),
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
    landed_hash: null,
    ...over,
  };
}

function renderPage(items: TrusteeTransaction[]) {
  mockItems.mockReturnValue(items);
  const Page = Route.options.component as React.ComponentType;
  return render(<Page />);
}

describe("Transactions page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  it("filters by status tab", () => {
    renderPage([tx({})]);
    expect(screen.getAllByRole("tab")).toHaveLength(6);
    fireEvent.click(screen.getByRole("tab", { name: "Executed" }));
    expect(mockHook).toHaveBeenLastCalledWith("", "executed", 0);
  });

  it("shows the card content", () => {
    renderPage([tx({ status: "executed" })]);
    const card = screen.getByTestId("tx-row");
    expect(card).toHaveTextContent("Executed");
    expect(card).toHaveTextContent("a@b.c (trustee)");
    expect(card).toHaveTextContent("Disburse loan 7");
    expect(card).toHaveTextContent("abababab…ababab");
  });

  it("copies the hash with a toast and does not open the modal", async () => {
    renderPage([tx({})]);
    fireEvent.click(screen.getByRole("button", { name: "Copy hash" }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(HASH);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith("Hash copied"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("raises no toast when the hash could not be copied", async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValue(
      new Error("denied"),
    );
    renderPage([tx({})]);
    fireEvent.click(screen.getByRole("button", { name: "Copy hash" }));
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(HASH),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(showToast).not.toHaveBeenCalled();
  });

  it("opens the modal on card click and closes by Esc, button and backdrop", () => {
    renderPage([tx({})]);
    const open = () => fireEvent.click(screen.getByTestId("tx-row"));
    open();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    open();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    open();
    fireEvent.click(screen.getByTestId("tx-backdrop"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("warns about an unknown contract and a signed hash mismatch", () => {
    renderPage([tx({ known: false, signed_hash_mismatch: "cd".repeat(32) })]);
    const alerts = screen.getAllByRole("alert").map((a) => a.textContent);
    expect(alerts[0]).toContain("Unknown contract or undescribed function");
    expect(alerts[1]).toContain("Signed hash mismatch");
  });

  it("shows the nested AccessManager call in the modal", () => {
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
    expect(card).toHaveTextContent("declare_default");
    expect(card).toHaveTextContent("ARGET");
  });
});
