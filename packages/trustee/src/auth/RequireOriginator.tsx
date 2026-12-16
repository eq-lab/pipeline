// spec: docs/frontend/trustee-flows.md#roles-and-menu-by-role-2797
import { Navigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { canAct } from "@/lib/actionRoles";
import { useTrusteeSession } from "./TrusteeSessionProvider";

export function RequireOriginator({ children }: { children: ReactNode }) {
  const { roles, rolesUnavailable } = useTrusteeSession();
  if (roles === undefined && !rolesUnavailable) return null;
  if (!canAct(roles, "submitLoan")) return <Navigate to="/origination" replace />;
  return <>{children}</>;
}
