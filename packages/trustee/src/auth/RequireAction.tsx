// spec: docs/frontend/trustee-flows.md#roles-and-menu-by-role-2797
import { Navigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { canAct, type UiAction } from "@/lib/actionRoles";
import { useTrusteeSession } from "./TrusteeSessionProvider";

export function RequireAction({
  action,
  to,
  children,
}: {
  action: UiAction;
  to: "/origination" | "/";
  children: ReactNode;
}) {
  const { roles, rolesUnavailable } = useTrusteeSession();
  if (roles === undefined && !rolesUnavailable) return null;
  if (!canAct(roles, action)) return <Navigate to={to} replace />;
  return <>{children}</>;
}
