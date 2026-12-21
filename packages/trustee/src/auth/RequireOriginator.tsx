// spec: docs/frontend/trustee-flows.md#roles-and-menu-by-role-2797
import type { ReactNode } from "react";
import { RequireAction } from "./RequireAction";

export function RequireOriginator({ children }: { children: ReactNode }) {
  return (
    <RequireAction action="submitLoan" to="/origination">
      {children}
    </RequireAction>
  );
}
