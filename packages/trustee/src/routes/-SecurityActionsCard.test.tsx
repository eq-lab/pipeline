// spec: docs/frontend/trustee-flows.md#security-marks-1859
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  consent: {
    mutateAsync: vi.fn(),
    reset: vi.fn(),
    isPending: false,
    error: null as Error | null,
  },
  marksConfigured: true,
}));

vi.mock("@pipeline/wallet-connect", () => ({
  securityReasonHash: async (text: string) => `hash:${text.trim()}`,
}));
vi.mock("@/api/useSecurityMarks", () => ({
  securityMarksConfigured: () => mocks.marksConfigured,
  useRecordExtensionConsent: () => mocks.consent,
  useCheckCoverage: () => mocks.consent,
  useSecurityAgentAction: () => mocks.consent,
}));
vi.mock("@/lib/env", () => ({
  ENV: { STELLAR_CHAIN_ID: 99_000_001, EVM_CHAIN_ID: 560_048 },
}));

import { SecurityActionsCard } from "./-SecurityActionsCard";
import type { SecurityActionsView } from "./-securityActions";

const STELLAR = 99_000_001;
const READY: SecurityActionsView = {
  state: "ready",
  notes: ["LTV is back at or below the advance ratio."],
  consents: [
    {
      key: "0-0",
      position: "#0",
      newMaturity: "1 Jan 2027",
      consentHash: "ab".repeat(32),
      recordedAt: "20 Nov 2026",
    },
  ],
};

function renderCard(
  view: SecurityActionsView = READY,
  chainId: number = STELLAR,
  loanId: number | null = 4488,
) {
  return render(
    <SecurityActionsCard view={view} chainId={chainId} loanId={loanId} />,
  );
}

beforeEach(() => {
  mocks.consent.mutateAsync.mockReset();
  mocks.consent.mutateAsync.mockResolvedValue({ hash: "" });
  mocks.consent.isPending = false;
  mocks.consent.error = null;
  mocks.marksConfigured = true;
});

describe("SecurityActionsCard", () => {
  it("renders only the security agent card when hidden, nothing for an EVM loan or without a numeric loan", () => {
    const hidden: SecurityActionsView = {
      state: "hidden",
      notes: [],
      consents: [],
    };
    renderCard(hidden);
    expect(
      screen.getByTestId("loan-detail-security-agent"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("loan-detail-security-actions"),
    ).not.toBeInTheDocument();
    expect(renderCard(READY, 560_048).container).toBeEmptyDOMElement();
    expect(renderCard(READY, STELLAR, null).container).toBeEmptyDOMElement();
  });

  it("shows the served hints and the consents verbatim", () => {
    renderCard();
    expect(
      screen.getByTestId("loan-detail-security-actions-note"),
    ).toHaveTextContent("LTV is back at or below the advance ratio.");
    expect(
      screen.getByTestId("loan-detail-extension-consent"),
    ).toHaveTextContent("Extend to 1 Jan 2027");
    expect(
      screen.getByTestId("loan-detail-extension-consent"),
    ).toHaveTextContent("Recorded 20 Nov 2026");
  });

  it("shows the empty consents line", () => {
    renderCard({ ...READY, consents: [] });
    expect(
      screen.getByTestId("loan-detail-extension-consents-empty"),
    ).toHaveTextContent("No extension consents are recorded.");
  });

  it("validates and submits the consent with the hashed reference and UTC midnight", async () => {
    renderCard();
    expect(screen.getByTestId("extension-consent-submit")).toBeDisabled();
    fireEvent.change(screen.getByTestId("extension-consent-date"), {
      target: { value: "2099-01-02" },
    });
    fireEvent.change(screen.getByTestId("extension-consent-reference"), {
      target: { value: " email-42 " },
    });
    await waitFor(() =>
      expect(screen.getByTestId("extension-consent-hash")).toHaveTextContent(
        "hash:email-42",
      ),
    );
    fireEvent.click(screen.getByTestId("extension-consent-submit"));
    await waitFor(() =>
      expect(mocks.consent.mutateAsync).toHaveBeenCalledWith({
        chainId: STELLAR,
        loanId: 4488,
        newMaturity: Date.parse("2099-01-02T00:00:00Z") / 1000,
        consentHash: "hash:email-42",
      }),
    );
    expect(
      await screen.findByTestId("extension-consent-result"),
    ).toHaveTextContent("sent for approval");
  });

  it("rejects a past maturity date", () => {
    renderCard();
    fireEvent.change(screen.getByTestId("extension-consent-date"), {
      target: { value: "2001-01-01" },
    });
    fireEvent.change(screen.getByTestId("extension-consent-reference"), {
      target: { value: "x" },
    });
    expect(
      screen.getByTestId("extension-consent-validation"),
    ).toHaveTextContent("after today");
    expect(screen.getByTestId("extension-consent-submit")).toBeDisabled();
  });

  it("hides the card when the executor is not configured", () => {
    mocks.marksConfigured = false;
    expect(renderCard().container).toBeEmptyDOMElement();
  });
});
