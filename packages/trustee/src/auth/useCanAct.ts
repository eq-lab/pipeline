// spec: docs/frontend/trustee-flows.md#roles-and-menu-by-role-2797
import { useTrusteeSession } from "@/auth/TrusteeSessionProvider";
import { canAct, type UiAction } from "@/lib/actionRoles";

/** Whether the session's roles show the buttons of `action`. */
export function useCanAct(action: UiAction): boolean {
  return canAct(useTrusteeSession().roles, action);
}
