/** Render tests for origination.new.tsx (#1100). */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const { mockNavigate, mockSubmit, mockSession } = vi.hoisted(() => ({
  mockNavigate: vi.fn(),
  mockSession: {
    roles: ["staff", "originator"] as string[] | undefined,
    rolesUnavailable: false,
  },
  mockSubmit: {
    mutate: vi.fn(),
    mutateAsync: vi.fn<(input: unknown) => Promise<{ id: number }>>(() =>
      Promise.resolve({ id: 42 }),
    ),
    reset: vi.fn(),
    isPending: false,
    isSuccess: false,
    error: null as Error | null,
  },
}));

vi.mock("@tanstack/react-router", async () => {
  const actual = await vi.importActual<typeof import("@tanstack/react-router")>(
    "@tanstack/react-router",
  );
  return {
    ...actual,
    useNavigate: () => mockNavigate,
    Navigate: ({ to }: { to: string }) => (
      <div data-testid="redirect" data-to={to} />
    ),
    Link: ({
      children,
      to,
      ...rest
    }: { children: React.ReactNode; to: string } & Record<string, unknown>) => (
      <a href={to} {...rest}>
        {children}
      </a>
    ),
  };
});

vi.mock("@/auth/TrusteeSessionProvider", () => ({
  useTrusteeSession: () => mockSession,
}));

vi.mock("@/api/useSubmitLoan", async () => {
  const actual = await vi.importActual<typeof import("@/api/useSubmitLoan")>(
    "@/api/useSubmitLoan",
  );
  return { ...actual, useSubmitLoan: () => mockSubmit };
});

vi.mock("@/api/useChains", () => ({ useServedTargetChains: vi.fn() }));
import { useServedTargetChains } from "@/api/useChains";
import { Route } from "./origination.new";

const mockServed = vi.mocked(useServedTargetChains);
const STELLAR = { id: 99_000_001, label: "Stellar" };
const HOODI = { id: 560048, label: "Hoodi" };
const BOTH = {
  options: [STELLAR, HOODI],
  defaultChainId: 99_000_001,
  isLoading: false,
};

function renderRoute() {
  const Page = Route.options.component as React.ComponentType;
  return render(<Page />);
}

const EXAMPLE_JSON = JSON.stringify({
  metadata_uri: "https://example.com/ipfs/QmeaPY",
  data_room_id: "DR-0001",
  originator: "Alan Walkovitz",
  borrower_id: "Open Mineral",
  commodity: "Jet fuel JET A-1",
  corridor: "South Korea → Mongolia",
  governing_law: "English law, LCIA London",
  protection: "LC at sight",
  documents: [{ name: "Agreement", uri: "https://example.com/ipfs/QmPm7z" }],
  economics: {
    original_facility_size: "1200000.000000",
    original_senior_tranche: "1000000.000000",
    original_equity_tranche: "200000.000000",
    original_offtaker_price: "1200000.000000",
    senior_interest_rate_bps: 1000,
    origination_date: 1781806657,
    original_maturity_date: 1881806657,
  },
});

function importJson(text: string) {
  fireEvent.click(screen.getByTestId("submit-loan-import-open"));
  fireEvent.change(screen.getByTestId("import-json-input"), {
    target: { value: text },
  });
  fireEvent.click(screen.getByTestId("import-json-submit"));
}

function fillMissingBlocks() {
  const remaining: Record<string, string> = {
    "collateral_valuation.valuation_mode": "MetalConcentrate",
    "collateral_valuation.asset": "XAU",
    "collateral_valuation.price_provider": "coingecko",
    "collateral_valuation.haircut_pct": "0.15",
    "collateral_valuation.quantity_dmt": "620",
    "fee_schedule.mgmt_fee_rate_bps": "100",
    "fee_schedule.perf_fee_rate_bps": "2000",
    "fee_schedule.oet_alloc_rate_bps": "50",
  };
  for (const [path, value] of Object.entries(remaining)) {
    fireEvent.change(screen.getByTestId(`submit-loan-field-${path}`), {
      target: { value },
    });
  }
}

beforeEach(() => {
  mockServed.mockReturnValue(BOTH);
  mockNavigate.mockReset();
  mockSubmit.mutateAsync = vi.fn<(input: unknown) => Promise<{ id: number }>>(
    () => Promise.resolve({ id: 42 }),
  );
  mockSubmit.reset = vi.fn();
  mockSubmit.isPending = false;
  mockSubmit.error = null;
  mockSession.roles = ["staff", "originator"];
});

describe("Submit a loan page — route guard (#2825)", () => {
  it("redirects to /origination without the originator role and shows no form", () => {
    mockSession.roles = ["staff", "risk_council"];
    renderRoute();
    expect(screen.getByTestId("redirect")).toHaveAttribute(
      "data-to",
      "/origination",
    );
    expect(
      screen.queryByRole("heading", { name: "Submit a loan" }),
    ).not.toBeInTheDocument();
  });
});

describe("Submit a loan page — shell", () => {
  it("renders the heading, back link, unique-URI banner, all sections, and the actions", () => {
    renderRoute();
    expect(
      screen.getByRole("heading", { name: "Submit a loan" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "‹ Origination" })).toHaveAttribute(
      "href",
      "/origination",
    );
    expect(screen.getByTestId("submit-loan-uri-banner")).toHaveTextContent(
      "unique",
    );
    for (const section of [
      "Loan & metadata",
      "Economics",
      "Collateral valuation",
      "Fee schedule",
      "Documents",
    ]) {
      expect(
        screen.getByTestId(`submit-loan-section-${section}`),
      ).toBeInTheDocument();
    }
    expect(
      screen.queryByTestId("submit-loan-section-Collateral"),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Data room ID/)).toBeInTheDocument();
    expect(
      screen.queryByTestId("submit-loan-field-to"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("submit-loan-import-open")).toBeInTheDocument();
    expect(screen.getByTestId("submit-loan-submit")).toBeEnabled();
  });
});

describe("Submit a loan page — Import from JSON", () => {
  it("autofills matching fields, closes the dialog, and warns about the missing required blocks", () => {
    renderRoute();
    importJson(EXAMPLE_JSON);

    expect(screen.queryByTestId("import-json-dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("submit-loan-field-data_room_id")).toHaveValue(
      "DR-0001",
    );
    expect(
      screen.getByTestId("submit-loan-field-economics.original_facility_size"),
    ).toHaveValue("1200000.000000");
    expect(screen.getByTestId("submit-loan-document-name-0")).toHaveValue(
      "Agreement",
    );

    const warning = screen.getByTestId("submit-loan-import-warning");
    expect(warning).toHaveTextContent("collateral_valuation.valuation_mode");
    expect(warning).toHaveTextContent("fee_schedule.oet_alloc_rate_bps");
  });

  it("REPLACES previously filled fields — a field missing from the new payload is cleared, matching the warning", () => {
    renderRoute();
    fireEvent.change(
      screen.getByTestId("submit-loan-field-collateral_valuation.asset"),
      { target: { value: "XAU" } },
    );
    fireEvent.change(screen.getByTestId("submit-loan-field-commodity"), {
      target: { value: "Old commodity" },
    });
    fireEvent.click(screen.getByTestId("submit-loan-document-add"));

    importJson(EXAMPLE_JSON);

    expect(
      screen.getByTestId("submit-loan-field-collateral_valuation.asset"),
    ).toHaveValue("");
    expect(screen.getByTestId("submit-loan-field-commodity")).toHaveValue(
      "Jet fuel JET A-1",
    );
    expect(screen.getByTestId("submit-loan-document-name-0")).toHaveValue(
      "Agreement",
    );
    expect(
      screen.queryByTestId("submit-loan-document-name-1"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("submit-loan-import-warning")).toHaveTextContent(
      "collateral_valuation.asset",
    );
  });

  it("keeps the dialog open with a parse error on malformed JSON and touches nothing", () => {
    renderRoute();
    importJson("{ nope");

    expect(screen.getByTestId("import-json-dialog")).toBeInTheDocument();
    expect(screen.getByTestId("import-json-error")).toHaveTextContent(
      "Not valid JSON",
    );
    expect(screen.getByTestId("submit-loan-field-data_room_id")).toHaveValue(
      "",
    );
    expect(
      screen.queryByTestId("submit-loan-import-warning"),
    ).not.toBeInTheDocument();
  });

  it("shows no warning when the payload is complete", () => {
    renderRoute();
    const complete = JSON.parse(EXAMPLE_JSON) as Record<string, unknown>;
    complete.collateral_valuation = {
      valuation_mode: "MetalConcentrate",
      asset: "XAU",
      price_provider: "coingecko",
      haircut_pct: "0.15",
      quantity_dmt: "620",
    };
    complete.fee_schedule = {
      mgmt_fee_rate_bps: 100,
      perf_fee_rate_bps: 2000,
      oet_alloc_rate_bps: 50,
    };
    importJson(JSON.stringify(complete));
    expect(
      screen.queryByTestId("submit-loan-import-warning"),
    ).not.toBeInTheDocument();
  });
});

describe("Submit a loan page — validation + submit", () => {
  it("blocks submit on an empty form with field errors and no API call", () => {
    renderRoute();
    fireEvent.click(screen.getByTestId("submit-loan-submit"));

    expect(mockSubmit.mutateAsync).not.toHaveBeenCalled();
    expect(
      screen.getByTestId("submit-loan-validation-summary"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("submit-loan-field-error-data_room_id"),
    ).toHaveTextContent("Required.");
  });

  it("submits the built payload and navigates back to /origination on success", async () => {
    renderRoute();
    importJson(EXAMPLE_JSON);
    fillMissingBlocks();
    fireEvent.click(screen.getByTestId("submit-loan-submit"));

    expect(mockSubmit.mutateAsync).toHaveBeenCalledTimes(1);
    const variables = vi.mocked(mockSubmit.mutateAsync).mock.calls[0]![0] as {
      chainId: number;
      input: unknown;
    };
    expect(variables.chainId).toBe(99_000_001);
    expect(variables.input).toMatchObject({
      data_room_id: "DR-0001",
      protection: "LC at sight",
      economics: {
        original_facility_size: "1200000.000000",
        senior_interest_rate_bps: 1000,
      },
      collateral_valuation: { haircut_pct: "0.15", quantity_dmt: "620" },
      fee_schedule: { mgmt_fee_rate_bps: 100, oet_alloc_rate_bps: 50 },
      documents: [
        { name: "Agreement", uri: "https://example.com/ipfs/QmPm7z" },
      ],
    });

    expect(variables.input).not.toHaveProperty("to");
    expect(variables.input).not.toHaveProperty("initial_ccr");
    expect(variables.input).not.toHaveProperty("initial_location");

    await vi.waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith({ to: "/origination" }),
    );
  });

  it("surfaces the API rejection via InlineError and stays on the page", async () => {
    mockSubmit.mutateAsync = vi.fn<(input: unknown) => Promise<{ id: number }>>(
      () => Promise.reject(new Error("duplicate metadata_uri")),
    );
    mockSubmit.error = new Error("duplicate metadata_uri");
    renderRoute();
    importJson(EXAMPLE_JSON);
    fillMissingBlocks();
    fireEvent.click(screen.getByTestId("submit-loan-submit"));

    await vi.waitFor(() =>
      expect(screen.getByTestId("submit-loan-error")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("submit-loan-error")).toHaveTextContent(
      "Failed to submit the loan.",
    );
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

describe("Submit a loan page — documents", () => {
  it("adds and removes document rows", () => {
    renderRoute();
    fireEvent.click(screen.getByTestId("submit-loan-document-add"));
    fireEvent.change(screen.getByTestId("submit-loan-document-name-0"), {
      target: { value: "Agreement" },
    });
    expect(screen.getByTestId("submit-loan-document-name-0")).toHaveValue(
      "Agreement",
    );
    fireEvent.click(screen.getByTestId("submit-loan-document-remove-0"));
    expect(
      screen.queryByTestId("submit-loan-document-name-0"),
    ).not.toBeInTheDocument();
  });
});

describe("Submit a loan page — target chain (#1536)", () => {
  it("renders the selector first in Loan & metadata with Stellar selected and both configured chains", () => {
    renderRoute();
    const select = screen.getByTestId(
      "submit-loan-field-target_chain_id",
    ) as HTMLSelectElement;
    expect(select.tagName).toBe("SELECT");
    expect(select.value).toBe("99000001");
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      "Stellar",
      "Hoodi",
    ]);
    expect(screen.getByText("Borrower")).toBeInTheDocument();
  });

  it("choosing the EVM chain sends its id as chainId and survives a JSON import", async () => {
    renderRoute();
    fireEvent.change(screen.getByTestId("submit-loan-field-target_chain_id"), {
      target: { value: "560048" },
    });
    importJson(EXAMPLE_JSON);
    fillMissingBlocks();
    expect(
      (
        screen.getByTestId(
          "submit-loan-field-target_chain_id",
        ) as HTMLSelectElement
      ).value,
    ).toBe("560048");
    fireEvent.click(screen.getByTestId("submit-loan-submit"));

    const variables = vi.mocked(mockSubmit.mutateAsync).mock.calls[0]![0] as {
      chainId: number;
    };
    expect(variables.chainId).toBe(560048);
    await vi.waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith({ to: "/origination" }),
    );
  });
});

describe("Submit a loan page — served target chains (#1667)", () => {
  const select = () =>
    screen.getByTestId(
      "submit-loan-field-target_chain_id",
    ) as HTMLSelectElement;

  it("disables the selector with no options while the served list loads", () => {
    mockServed.mockReturnValue({
      options: [],
      defaultChainId: null,
      isLoading: true,
    });
    renderRoute();
    expect(select()).toBeDisabled();
    expect(select().options).toHaveLength(0);
  });

  it("offers only served chains", () => {
    mockServed.mockReturnValue({
      options: [STELLAR],
      defaultChainId: 99_000_001,
      isLoading: false,
    });
    renderRoute();
    expect(select()).toBeEnabled();
    expect(Array.from(select().options).map((o) => o.textContent)).toEqual([
      "Stellar",
    ]);
  });

  it("preselects the served default and submits it as chainId", () => {
    mockServed.mockReturnValue({ ...BOTH, defaultChainId: 560048 });
    renderRoute();
    expect(select().value).toBe("560048");
    importJson(EXAMPLE_JSON);
    fillMissingBlocks();
    fireEvent.click(screen.getByTestId("submit-loan-submit"));
    const variables = vi.mocked(mockSubmit.mutateAsync).mock.calls[0]![0] as {
      chainId: number;
    };
    expect(variables.chainId).toBe(560048);
  });

  it("an empty intersection leaves a disabled empty selector and submit reports Required.", () => {
    mockServed.mockReturnValue({
      options: [],
      defaultChainId: null,
      isLoading: false,
    });
    renderRoute();
    expect(select()).toBeDisabled();
    importJson(EXAMPLE_JSON);
    fillMissingBlocks();
    fireEvent.click(screen.getByTestId("submit-loan-submit"));
    expect(
      screen.getByTestId("submit-loan-field-error-target_chain_id"),
    ).toHaveTextContent("Required.");
    expect(mockSubmit.mutateAsync).not.toHaveBeenCalled();
  });
});
