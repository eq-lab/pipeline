// spec: docs/frontend/trustee-flows.md#loan-book--tables
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createContext, useContext, useState } from "react";
import { act, render, screen, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { LoanBookResponse } from "@/api/useLoanBook";

// ── Mock the router navigation ─────────────────────────────────────────────────

const mockNavigate = vi.fn();
vi.mock("@tanstack/react-router", async () => {
  const actual = await vi.importActual<typeof import("@tanstack/react-router")>(
    "@tanstack/react-router",
  );
  return { ...actual, useNavigate: () => mockNavigate };
});

// ── Mock the data hook ────────────────────────────────────────────────────────

vi.mock("@/api/useLoanBook", () => ({ useLoanBook: vi.fn() }));
import { useLoanBook } from "@/api/useLoanBook";
vi.mock("@/api/useChains", () => ({ useServedTargetChains: vi.fn() }));
import { useServedTargetChains } from "@/api/useChains";
import { Route } from "./loans.index";
import { lastLoanBookSearch, parseLoanBookSearch } from "./-loanBookSearch";
const mockServed = vi.mocked(useServedTargetChains);
const BOTH_CHAINS = {
  options: [
    { id: 99_000_001, label: "Stellar" },
    { id: 560048, label: "Hoodi" },
  ],
  defaultChainId: 99_000_001,
  isLoading: false,
};
const mockUseLoanBook = vi.mocked(useLoanBook);

// ── Fixtures ──────────────────────────────────────────────────────────────────

const RESPONSE: LoanBookResponse = {
  summary: {
    total_deployed: "100000.000000",
    total_collateral: null,
    senior_debt_coverage: null,
    avg_yield: null,
    avg_duration_days: null,
    deployed_senior: "96000.000000",
    weighted_rate: "0.131000",
    weighted_tenor_days: 148,
    at_risk_wl_and_default_senior: "4850.000000",
    at_risk_wl_and_default_pct: "0.0430",
    top_concentration: { commodity: "Cocoa", share: "0.0720" },
  },
  loans: [
    {
      loan_id: "4488",
      chain_id: 99_000_001,
      originator: "Delta Commodities",
      borrower: "b1",
      commodity: "Coffee",
      principal: "2000.000000",
      senior_outstanding: "1840.000000",
      original_senior_tranche: "1840.000000",
      maturity: 1_785_000_000,
      next_payment_timestamp: 1_785_000_000,
      days_overdue: null,
      duration_days: 180,
      rate: "0.140000",
      protection: null,
      status: "Performing",
      onchain_status: "Performing",
      documents: [],
      repaid_to_date: "0.000000",
      disbursed: true,
      days_on_watchlist: null,
      watchlist_entered_at: null,
    },
    {
      loan_id: "4489",
      chain_id: 99_000_001,
      originator: "Sahel Cocoa",
      borrower: "b2",
      commodity: "Cocoa",
      principal: "1500.000000",
      senior_outstanding: "1260.000000",
      original_senior_tranche: "1260.000000",
      maturity: 1_789_000_000,
      next_payment_timestamp: 1_789_000_000,
      days_overdue: null,
      duration_days: 200,
      rate: "0.130000",
      protection: null,
      status: "WatchList",
      onchain_status: "WatchList",
      documents: [],
      repaid_to_date: "0.000000",
      disbursed: true,
      days_on_watchlist: 18,
      watchlist_entered_at: 1_787_444_800,
    },
  ],
};

const STELLAR_ID = 99_000_001;

function withLtvKeys(
  overrides: Array<Partial<LoanBookResponse["loans"][number]>>,
): LoanBookResponse {
  const base = RESPONSE.loans[0]!;
  return {
    ...RESPONSE,
    loans: overrides.map((o, i) => ({
      ...base,
      loan_id: String(5000 + i),
      originator: `Orig ${i}`,
      ...o,
    })),
  };
}

type LoansSearch = { tab?: string; chain?: number };

const SearchContext = createContext<LoansSearch>({});

// The page reads tab and chain straight from the URL, so the harness keeps the
// search in state and lets a `/loans` navigate replace it, like the router does.
function renderRoute(initial: LoansSearch = {}) {
  vi.spyOn(Route, "useSearch").mockImplementation(
    () => useContext(SearchContext) as never,
  );
  const Page = Route.options.component as React.ComponentType;
  function Harness() {
    const [search, setSearch] = useState(initial);
    mockNavigate.mockImplementation(
      (opts: { to: string; search?: LoansSearch }) => {
        if (opts.to === "/loans") setSearch(opts.search ?? {});
        return Promise.resolve();
      },
    );
    return (
      <SearchContext.Provider value={search}>
        <Page />
      </SearchContext.Provider>
    );
  }
  const view = render(<Harness />);
  const navigateTo = (search: LoansSearch) =>
    act(() => {
      void mockNavigate({ to: "/loans", search });
    });
  return { ...view, navigateTo };
}

function ready(data: LoanBookResponse) {
  mockUseLoanBook.mockReturnValue({
    data,
    isLoading: false,
    error: null,
    refetch: () => {},
  });
}

beforeEach(() => {
  mockServed.mockReturnValue(BOTH_CHAINS);
  mockUseLoanBook.mockReset();
  mockNavigate.mockReset();
});

// ── Ready state ────────────────────────────────────────────────────────────────

describe("Loans list route (ready)", () => {
  beforeEach(() => ready(RESPONSE));

  it("renders the Loans heading", () => {
    renderRoute();
    expect(screen.getByRole("heading", { name: "Loans" })).toBeInTheDocument();
  });

  it("navigates to /loans/$id with the loan_id and the row's chain when a row is clicked", () => {
    renderRoute();
    fireEvent.click(screen.getAllByTestId("loans-row")[0]!);
    expect(mockNavigate).toHaveBeenCalledWith({
      to: "/loans/$id",
      params: { id: "4488" },
      search: { chain: 99_000_001 },
    });
  });

  it("navigates on keyboard activation (Enter)", () => {
    renderRoute();
    fireEvent.keyDown(screen.getAllByTestId("loans-row")[0]!, { key: "Enter" });
    expect(mockNavigate).toHaveBeenCalledWith({
      to: "/loans/$id",
      params: { id: "4488" },
      search: { chain: 99_000_001 },
    });
  });

  it("renders a Chain column after Originator with the row's chain label (#1537)", () => {
    renderRoute();
    const headers = screen
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(headers.slice(0, 3)).toEqual(["Originator", "Chain", "Commodity"]);
    expect(
      screen.getByTestId("loans-chain-cell-99000001:4488"),
    ).toHaveTextContent("Stellar");
  });

  it("fetches every chain by default and one chain when the filter is set (#1537)", async () => {
    renderRoute();
    expect(mockUseLoanBook).toHaveBeenLastCalledWith(null);
    await userEvent.selectOptions(
      screen.getByTestId("loans-chain-filter"),
      "560048",
    );
    expect(mockUseLoanBook).toHaveBeenLastCalledWith(560048);
    await userEvent.selectOptions(
      screen.getByTestId("loans-chain-filter"),
      "all",
    );
    expect(mockUseLoanBook).toHaveBeenLastCalledWith(null);
  });

  it("restores tab and chain from the URL and writes changes back with replace", async () => {
    renderRoute({ tab: "Watchlist", chain: 560048 });
    expect(mockUseLoanBook).toHaveBeenLastCalledWith(560048);
    expect(screen.getByTestId("loans-tab-Watchlist")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await userEvent.selectOptions(
      screen.getByTestId("loans-chain-filter"),
      "all",
    );
    expect(mockNavigate).toHaveBeenLastCalledWith({
      to: "/loans",
      search: { tab: "Watchlist", chain: undefined },
      replace: true,
    });
    expect(lastLoanBookSearch()).toEqual({
      tab: "Watchlist",
      chain: undefined,
    });
  });

  it("follows a same-route navigation to bare /loans while mounted (#2091)", () => {
    const { navigateTo } = renderRoute({ tab: "Watchlist", chain: 560048 });
    expect(mockUseLoanBook).toHaveBeenLastCalledWith(560048);
    navigateTo({});
    expect(mockUseLoanBook).toHaveBeenLastCalledWith(null);
    expect(screen.getByTestId("loans-tab-All")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(lastLoanBookSearch()).toEqual({ tab: "All", chain: undefined });
  });

  it("remembers the restored filter for the detail page's back link", () => {
    renderRoute({ tab: "Watchlist", chain: 560048 });
    expect(lastLoanBookSearch()).toEqual({ tab: "Watchlist", chain: 560048 });
  });

  it("drops unknown tab and non-positive or non-integer chain values in validateSearch", () => {
    expect(parseLoanBookSearch({ tab: "Watchlist", chain: "560048" })).toEqual({
      tab: "Watchlist",
      chain: 560048,
    });
    expect(parseLoanBookSearch({ tab: "Bogus", chain: "abc" })).toEqual({
      tab: undefined,
      chain: undefined,
    });
    expect(parseLoanBookSearch({ chain: 1.5 })).toEqual({
      tab: undefined,
      chain: undefined,
    });
    expect(parseLoanBookSearch({ chain: -1 }).chain).toBeUndefined();
  });

  it("offers only served chains in the filter, with All chains always present (#1667)", () => {
    mockServed.mockReturnValue({
      ...BOTH_CHAINS,
      options: [BOTH_CHAINS.options[0]!],
    });
    renderRoute();
    const select = screen.getByTestId(
      "loans-chain-filter",
    ) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      "All chains",
      "Stellar",
    ]);
  });

  it("disables the filter with only All chains while the served list loads (#1667)", () => {
    mockServed.mockReturnValue({
      options: [],
      defaultChainId: null,
      isLoading: true,
    });
    renderRoute();
    const select = screen.getByTestId(
      "loans-chain-filter",
    ) as HTMLSelectElement;
    expect(select).toBeDisabled();
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      "All chains",
    ]);
  });

  it("renders the five summary cards with the Figma values", () => {
    renderRoute();
    expect(screen.getByText("$96K")).toBeInTheDocument();
    expect(screen.getByText("4.3%")).toBeInTheDocument();
    expect(screen.getByText("$4.85K")).toBeInTheDocument();
    expect(screen.getByText("13.1%")).toBeInTheDocument();
    expect(screen.getByText("148d")).toBeInTheDocument();
    expect(screen.getByText("7.2%")).toBeInTheDocument();
    expect(screen.getByText("Cocoa · limit 10%")).toBeInTheDocument();
  });

  it("renders the tab-bar with per-status counts (Default/Closed empty)", () => {
    renderRoute();
    expect(
      within(screen.getByTestId("loans-tab-All")).getByText("2"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("loans-tab-Active")).getByText("1"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("loans-tab-Watchlist")).getByText("1"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("loans-tab-Default")).getByText("0"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("loans-tab-Closed")).getByText("0"),
    ).toBeInTheDocument();
  });

  it("lands on the All tab showing every loan (#1121)", () => {
    renderRoute();
    expect(screen.getAllByTestId("loans-row")).toHaveLength(2);
    expect(screen.getByText("Delta Commodities")).toBeInTheDocument();
    expect(screen.getByText("Sahel Cocoa")).toBeInTheDocument();
  });

  it("shows the active (Performing) row without Spot, Collateral or CCR columns", () => {
    renderRoute();
    fireEvent.click(screen.getByTestId("loans-tab-Active"));
    const rows = screen.getAllByTestId("loans-row");
    expect(rows).toHaveLength(1);
    expect(screen.getByText("Delta Commodities")).toBeInTheDocument();
    expect(screen.getByText("$1.84K")).toBeInTheDocument();
    const headers = screen
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(headers).toEqual([
      "Originator",
      "Chain",
      "Commodity",
      "Senior outst.",
      "Nearest payment",
      "Stage",
    ]);
    expect(screen.queryByTestId("loans-ccr")).not.toBeInTheDocument();
    expect(screen.queryByText(/7d/)).not.toBeInTheDocument();
    expect(screen.getByTestId("loans-nearest-payment")).toHaveAttribute(
      "data-overdue",
      "false",
    );
  });

  it("renders an overdue loan's Nearest payment as 'N days late' in red (#941)", () => {
    const [firstLoan] = RESPONSE.loans;
    ready({
      ...RESPONSE,
      loans: [{ ...firstLoan!, days_overdue: 3 }],
    });
    renderRoute();
    const nearest = screen.getByTestId("loans-nearest-payment");
    expect(nearest).toHaveTextContent("3 days late");
    expect(nearest).toHaveAttribute("data-overdue", "true");
    expect(nearest).toHaveStyle({ color: "#b20000" });
  });

  it("filters to the Watchlist tab", () => {
    renderRoute();
    fireEvent.click(screen.getByTestId("loans-tab-Watchlist"));
    expect(screen.getByText("Sahel Cocoa")).toBeInTheDocument();
    expect(screen.queryByText("Delta Commodities")).not.toBeInTheDocument();
  });

  it("shows the empty message for the (backend-unpopulated) Default tab", () => {
    renderRoute();
    fireEvent.click(screen.getByTestId("loans-tab-Default"));
    expect(screen.getByTestId("loans-empty")).toHaveTextContent(
      "No defaulted loans.",
    );
  });

  it("hides the LTV column and footnote when the loan-book carries no LTV keys (pre-backend)", () => {
    renderRoute();
    expect(screen.queryByText("LTV")).not.toBeInTheDocument();
    expect(screen.queryByTestId("loans-ltv")).not.toBeInTheDocument();
    expect(screen.queryByTestId("loans-footnote")).not.toBeInTheDocument();
  });

  it("hides the LTV column when every row serves the keys as null", () => {
    ready(
      withLtvKeys([
        { ltv_bps: null, margin_call_open: null, price_stale: null },
        {
          chain_id: 560048,
          ltv_bps: null,
          margin_call_open: null,
          price_stale: null,
        },
      ]),
    );
    renderRoute();
    expect(screen.queryByText("LTV")).not.toBeInTheDocument();
    expect(screen.queryByTestId("loans-footnote")).not.toBeInTheDocument();
  });

  it("shows the LTV column with per-row values, flags and an EVM cell", () => {
    ready(
      withLtvKeys([
        {
          chain_id: STELLAR_ID,
          ltv_bps: 8123,
          margin_call_open: true,
          price_stale: true,
        },
        {
          chain_id: STELLAR_ID,
          ltv_bps: null,
          margin_call_open: null,
          price_stale: null,
        },
        {
          chain_id: STELLAR_ID,
          ltv_bps: null,
          margin_call_open: true,
          price_stale: null,
        },
        {
          chain_id: 560048,
          ltv_bps: null,
          margin_call_open: null,
          price_stale: null,
        },
      ]),
    );
    renderRoute();
    expect(
      screen.getAllByRole("columnheader").map((h) => h.textContent),
    ).toContain("LTV");
    const rows = screen.getAllByTestId("loans-row");
    const first = within(rows[0]!);
    expect(first.getByTestId("loans-ltv")).toHaveTextContent("81.3%");
    expect(first.getByTestId("loans-ltv")).toHaveStyle({ color: "#b20000" });
    expect(first.getByText("Margin call")).toBeInTheDocument();
    expect(first.getByText("Price stale")).toBeInTheDocument();
    expect(within(rows[1]!).getByTestId("loans-ltv")).toHaveTextContent("—");
    expect(within(rows[1]!).queryByText("Margin call")).toBeNull();
    expect(within(rows[2]!).getByTestId("loans-ltv")).toHaveTextContent("—");
    expect(within(rows[2]!).getByText("Margin call")).toBeInTheDocument();
    expect(within(rows[3]!).getByTestId("loans-ltv")).toHaveTextContent("—");
    expect(screen.getByTestId("loans-footnote")).toHaveTextContent(
      "LTV = amount owed",
    );
  });

  it("renders the sentinel as 'No security value', not a percentage", () => {
    ready(withLtvKeys([{ ltv_bps: 4_294_967_295 }]));
    renderRoute();
    expect(screen.getByTestId("loans-ltv")).toHaveTextContent(
      "No security value",
    );
  });

  it("does NOT render the omitted 'Record coupon' action (Open Question 3)", () => {
    renderRoute();
    expect(screen.queryByText("Record coupon")).not.toBeInTheDocument();
    expect(screen.queryByText(/Payments due/)).not.toBeInTheDocument();
  });
});

// ── Empty / loading / error ─────────────────────────────────────────────────────

describe("Loans list route (empty book)", () => {
  it("renders summary + a per-tab empty message when no loans are active", () => {
    ready({ ...RESPONSE, loans: [] });
    renderRoute();
    expect(screen.getByText("$96K")).toBeInTheDocument();
    expect(screen.getByTestId("loans-empty")).toHaveTextContent("No loans.");
  });
});

describe("Loans list route (loading)", () => {
  it("renders the skeleton", () => {
    mockUseLoanBook.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
      refetch: () => {},
    });
    renderRoute();
    expect(screen.getByTestId("loans-loading")).toBeInTheDocument();
  });
});

describe("Loans list route (error)", () => {
  it("renders the friendly error alert, not the raw backend text — raw only reachable via View details (#1037)", async () => {
    const user = userEvent.setup();
    mockUseLoanBook.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error("boom"),
      refetch: () => {},
    });
    renderRoute();
    const alert = screen.getByTestId("loans-error");
    expect(alert).toHaveTextContent("Failed to load the loan book.");
    expect(alert).not.toHaveTextContent("boom");

    await user.click(screen.getByTestId("inline-error-view-details"));
    expect(screen.getByTestId("error-details-raw")).toHaveTextContent("boom");
  });
});
