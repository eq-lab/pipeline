// spec: docs/frontend/trustee-flows.md#register-debt-token-1766
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  deal: {
    data: null as { debt: string } | null | undefined,
    isPending: false,
    isError: false,
  },
  register: {
    mutateAsync: vi.fn(),
    reset: vi.fn(),
    isPending: false,
    error: null as Error | null,
    data: undefined,
  },
  configured: true,
}));

vi.mock("@/lib/env", () => ({
  ENV: { STELLAR_CHAIN_ID: 99_000_001, EVM_CHAIN_ID: 560_048 },
}));
vi.mock("@/api/useDealToken", () => ({
  dealTokenConfigured: () => mocks.configured,
  useLoanDeal: () => mocks.deal,
  useRegisterDeal: () => mocks.register,
}));

import { RegisterDebtTokenAction } from "./-RegisterDebtTokenAction";

const STELLAR = 99_000_001;
const EVM = 560_048;

beforeEach(() => {
  mocks.deal.data = null;
  mocks.deal.isPending = false;
  mocks.deal.isError = false;
  mocks.register.mutateAsync.mockReset();
  mocks.register.mutateAsync.mockResolvedValue({ hash: "" });
  mocks.register.reset.mockReset();
  mocks.register.isPending = false;
  mocks.register.error = null;
  mocks.configured = true;
});

function renderAction(
  props: Partial<Parameters<typeof RegisterDebtTokenAction>[0]> = {},
) {
  return render(
    <RegisterDebtTokenAction
      chainId={STELLAR}
      loanId={7}
      variant="card"
      {...props}
    />,
  );
}

describe("RegisterDebtTokenAction", () => {
  it("sends the registration for approval with one click", async () => {
    renderAction();
    const button = screen.getByTestId("register-debt-token-button");
    expect(button).toHaveTextContent("Register debt token");
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() =>
      expect(mocks.register.mutateAsync).toHaveBeenCalledWith({
        loanId: 7,
        chainId: STELLAR,
      }),
    );
  });

  it("shows the backend error on a failed send", () => {
    mocks.register.error = new Error(
      "Not supported via backend: the trustee app sends Stellar actions only.",
    );
    renderAction({ chainId: EVM });
    expect(screen.getByTestId("register-debt-token-error")).toHaveTextContent(
      /Not supported via backend/,
    );
  });

  it("blocks a non-configured chain with the Stellar-only reason and no button", () => {
    renderAction({ chainId: 1 });
    expect(screen.queryByTestId("register-debt-token-button")).toBeNull();
    expect(screen.getByTestId("register-debt-token-note")).toHaveTextContent(
      /Stellar only/,
    );
  });

  it("blocks an unconfigured environment with no button", () => {
    mocks.configured = false;
    renderAction();
    expect(screen.queryByTestId("register-debt-token-button")).toBeNull();
    expect(screen.getByTestId("register-debt-token-note")).toHaveTextContent(
      "Debt token registration isn't configured for this environment.",
    );
  });

  it("renders nothing while loading, on a read error, and (card) once registered", () => {
    mocks.deal.isPending = true;
    mocks.deal.data = undefined;
    const first = renderAction();
    expect(first.container).toBeEmptyDOMElement();
    first.unmount();

    mocks.deal.isPending = false;
    mocks.deal.isError = true;
    const second = renderAction();
    expect(second.container).toBeEmptyDOMElement();
    second.unmount();

    mocks.deal.isError = false;
    mocks.deal.data = { debt: "CDEBT" };
    const third = renderAction();
    expect(third.container).toBeEmptyDOMElement();
  });

  it("inline variant swaps in the registered debt address verbatim", () => {
    mocks.deal.data = { debt: "CDEBTADDRESS" };
    renderAction({ variant: "inline" });
    expect(
      screen.getByTestId("register-debt-token-registered"),
    ).toHaveTextContent("Debt token registered · CDEBTADDRESS");
    expect(screen.queryByTestId("register-debt-token-button")).toBeNull();
  });
});
