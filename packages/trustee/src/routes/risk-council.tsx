import { createFileRoute, Outlet } from "@tanstack/react-router";
import { RequireAction } from "@/auth/RequireAction";

// spec: docs/frontend/trustee-flows.md#routing (Risk Council pass-through layout).
function RiskCouncilLayout() {
  return (
    <RequireAction action="terms" to="/">
      <Outlet />
    </RequireAction>
  );
}

export const Route = createFileRoute("/risk-council")({
  component: RiskCouncilLayout,
});
