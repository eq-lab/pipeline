// spec: docs/frontend/dashboard-components.md#riskbanner
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { Route } from "./__root";

vi.mock("@/auth/TrusteeSessionProvider", () => ({
  TrusteeSessionProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));
vi.mock("@/components/ToastProvider", () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/TrusteeShell", () => ({
  TrusteeShell: () => <div data-testid="shell" />,
}));

describe("trustee root", () => {
  it("renders the shell without the risk banner", () => {
    const Root = Route.options.component!;
    render(<Root />);
    expect(screen.getByTestId("shell")).toBeInTheDocument();
    expect(screen.queryByTestId("risk-banner")).not.toBeInTheDocument();
  });
});
