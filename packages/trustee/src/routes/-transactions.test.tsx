// spec: docs/frontend/trustee-flows.md#transactions
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  TrusteeEvmTransaction,
  TrusteeTransaction,
  TrusteeTransactionItem,
} from "@/api/useTrusteeTransactions";
import { Route } from "./transactions";
import { KeyValueRow } from "@/components/detail/KeyValueRow";

const mockItems = vi.fn<() => TrusteeTransactionItem[]>();
const mockHook = vi.fn();
const mockAbandon = vi.fn();
const showToast = vi.fn();

vi.mock("@/api/useTrusteeTransactions", () => ({
  TX_PAGE_SIZE: 50,
  isPartialHash: () => false,
  isEvmTx: (t: object) => "record_id" in t,
  txKey: (t: { record_id?: string; chain_id: number; hash: string | null }) =>
    t.record_id ?? `${t.chain_id}-${t.hash}`,
  useTrusteeTransactions: (...args: unknown[]) => {
    mockHook(...args);
    return { data: { items: mockItems() }, isLoading: false, error: null };
  },
  useAbandonTransaction: () => ({
    mutate: mockAbandon,
    isPending: false,
    error: null,
  }),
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
    abandoned_by: null,
    abandoned_at: null,
    ...over,
  };
}

function evmTx(over: Partial<TrusteeEvmTransaction>): TrusteeEvmTransaction {
  return {
    record_id: "rec-1",
    chain_id: 42161,
    vault_address: "0x" + "11".repeat(20),
    contract_address: "0x" + "22".repeat(20),
    function: "execute",
    args: { amount: "1.500000 USDC" },
    target: {
      contract_address: "0x" + "33".repeat(20),
      function: "repay",
      args: { amount: "2.000000 USDC" },
    },
    description: "Record a loan repayment",
    known: true,
    initiator_email: "e@b.c",
    initiator_role: "trustee",
    created_at: "2026-12-16T11:00:00Z",
    status: "not_on_chain",
    hash: "0x" + "ef".repeat(32),
    reported_hash: null,
    block: null,
    closed_at: null,
    abandoned_by: null,
    abandoned_at: null,
    ...over,
  };
}

function renderPage(items: TrusteeTransactionItem[]) {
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

  it("wraps long text and links a shortened URL", () => {
    const url = "https://gist.github.com/" + "a".repeat(60) + "/raw";
    renderPage([
      tx({
        description: `${"x".repeat(300)} metadata_uri ${url}, economics {}`,
      }),
    ]);
    const card = screen.getByTestId("tx-row");
    expect(card.querySelector(".break-words")).not.toBeNull();
    const link = screen.getByRole("link");
    expect(link).toHaveAttribute("href", url);
    expect(link.textContent).toContain("…");
  });

  it("describes set_terms readably for Stellar and EVM", () => {
    const stellarTerms = {
      advance_ratio_bps: 7000,
      attestation_interval: "0",
      cure_period: "604800",
      default_breach_at: "0",
      default_rate: 20000,
      default_ratio_bps: 9000,
      grace_period: "259200",
      grade_tolerance_bps: 25,
      inspection_interval: "0",
      margin_call_at: "0",
      margin_call_ratio_bps: 8000,
      originator_fee_rate: 10000,
      payment_term: ["Lc"],
      price_stale_after: "0",
      tolerance_bps: 50,
    };
    const evmTerms = {
      advanceRatioBps: "7000",
      marginCallRatioBps: "8000",
      defaultRatioBps: "9000",
      curePeriod: "604800",
      priceStaleAfter: "0",
      paymentTerm: "0",
      gracePeriod: "259200",
      defaultRate: "20000",
      originatorFeeRate: "10000",
      attestationInterval: "0",
      inspectionInterval: "0",
      toleranceBps: "50",
      gradeToleranceBps: "25",
      marginCallAt: "0",
      defaultBreachAt: "0",
    };
    const evmTuple = Object.entries(evmTerms)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ");
    renderPage([
      tx({
        function: "execute",
        description: `Set security terms on SecurityRegistry — loan_id 0, terms ${JSON.stringify(stellarTerms)}`,
        target: {
          contract_address: "CSEC",
          function: "set_terms",
          args: { loan_id: "0", terms: stellarTerms },
        },
      }),
      evmTx({
        description: `Execute via AccessManager: Set security terms on SecurityRegistry — loanId 0, newTerms (${evmTuple})`,
        target: {
          contract_address: "0x" + "33".repeat(20),
          function: "setTerms",
          args: { loanId: "0", newTerms: evmTerms },
        },
      }),
    ]);
    const expected = [
      "Advance ratio 70%",
      "Margin call ratio 80%",
      "Default ratio 90%",
      "Cure period 7 d",
      "Grace period 3 d",
      "Default rate 2%",
      "Originator fee rate 1%",
      "Attestation interval off",
      "Inspection interval off",
      "Payment term Lc",
    ];
    for (const row of screen.getAllByTestId("tx-row")) {
      expect(row.textContent).not.toContain("{");
      expect(row.textContent).not.toMatch(/advanceRatioBps|advance_ratio_bps/);
      for (const text of expected) expect(row.textContent).toContain(text);
    }
  });

  it("filters by status tab", () => {
    renderPage([tx({})]);
    expect(screen.getAllByRole("tab")).toHaveLength(7);
    fireEvent.click(screen.getByRole("tab", { name: "Executed" }));
    expect(mockHook).toHaveBeenLastCalledWith("", "executed", 0, "");
  });

  it("filters by chain", () => {
    renderPage([tx({})]);
    fireEvent.change(screen.getByLabelText("Chain filter"), {
      target: { value: "42161" },
    });
    expect(mockHook).toHaveBeenLastCalledWith("", "", 0, "42161");
  });

  it("shows an EVM card with its chain badge", () => {
    renderPage([evmTx({}), evmTx({ record_id: "rec-2", hash: null })]);
    const [withHash, noHash] = screen.getAllByTestId("tx-row");
    expect(withHash).toHaveTextContent("Arbitrum One");
    expect(withHash).toHaveTextContent("0xefefef…efefef");
    expect(noHash).toHaveTextContent("No hash yet");
  });

  it("shows the decoded EVM call, nesting and explorer link in the modal", () => {
    renderPage([evmTx({})]);
    fireEvent.click(screen.getByTestId("tx-row"));
    const card = screen.getByTestId("tx-detail");
    expect(card).toHaveTextContent("1.500000 USDC");
    expect(card).toHaveTextContent("Nested call");
    expect(card).toHaveTextContent("2.000000 USDC");
    expect(screen.getByRole("link", { name: "Arbiscan" })).toHaveAttribute(
      "href",
      `https://arbiscan.io/tx/0x${"ef".repeat(32)}`,
    );
  });

  it("stacks every modal field: label above value", () => {
    renderPage([evmTx({})]);
    fireEvent.click(screen.getByTestId("tx-row"));
    const rows = screen
      .getByTestId("tx-detail")
      .querySelectorAll("[data-layout]");
    expect(rows.length).toBeGreaterThan(5);
    for (const row of rows) {
      expect(row).toHaveAttribute("data-layout", "stacked");
      expect(row).toHaveClass("flex-col");
      expect(row.children[0]).toHaveTextContent(/\S/);
      expect(row.children).toHaveLength(2);
    }
  });

  it("keeps the default KeyValueRow side by side", () => {
    const { container } = render(<KeyValueRow label="A">b</KeyValueRow>);
    const row = container.firstElementChild!;
    expect(row).toHaveAttribute("data-layout", "inline");
    expect(row).toHaveClass("justify-between");
    expect(row).not.toHaveClass("flex-col");
  });

  it("abandons a pending EVM record only after the duplicate warning is confirmed", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderPage([evmTx({})]);
    fireEvent.click(screen.getByTestId("tx-row"));
    const button = screen.getByRole("button", {
      name: "Mark as abandoned (rejected or lost in Fordefi)",
    });
    fireEvent.click(button);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("duplicate"));
    expect(mockAbandon).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(button);
    expect(mockAbandon).toHaveBeenCalledWith(
      expect.objectContaining({ record_id: "rec-1" }),
    );
  });

  it("shows who abandoned a record and offers no second abandon", () => {
    renderPage([
      evmTx({
        status: "abandoned",
        abandoned_by: "x@y.z",
        abandoned_at: "2026-12-16T12:00:00Z",
      }),
    ]);
    fireEvent.click(screen.getByTestId("tx-row"));
    expect(screen.getByTestId("tx-detail")).toHaveTextContent("x@y.z");
    expect(screen.queryByText(/Mark as abandoned/)).toBeNull();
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
