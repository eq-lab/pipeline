// spec: docs/frontend/trustee-flows.md#roles-and-menu-by-role-2797
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { RequireAction } from "./RequireAction";

const session = vi.hoisted(() => ({
  value: { roles: undefined as string[] | undefined, rolesUnavailable: false },
}));
vi.mock("./TrusteeSessionProvider", () => ({
  useTrusteeSession: () => session.value,
}));
vi.mock("@tanstack/react-router", () => ({
  Navigate: ({ to }: { to: string }) => <p>redirect:{to}</p>,
}));

function renderGuard(roles: string[] | undefined) {
  session.value = { roles, rolesUnavailable: false };
  render(
    <RequireAction action="terms" to="/">
      <p>risk council page</p>
    </RequireAction>,
  );
}

describe("RequireAction", () => {
  it("lets the Risk Council in", () => {
    renderGuard(["staff", "risk_council"]);
    expect(screen.getByText("risk council page")).toBeInTheDocument();
  });

  it("redirects a session holding only another role", () => {
    renderGuard(["staff", "trustee"]);
    expect(screen.queryByText("risk council page")).not.toBeInTheDocument();
    expect(screen.getByText("redirect:/")).toBeInTheDocument();
  });

  it("renders nothing while the roles load", () => {
    renderGuard(undefined);
    expect(screen.queryByText("risk council page")).not.toBeInTheDocument();
    expect(screen.queryByText("redirect:/")).not.toBeInTheDocument();
  });
});
