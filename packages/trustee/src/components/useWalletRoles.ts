// spec: docs/frontend/trustee-flows.md#wallet-menu-2755
import { useRiskCouncilAccess } from "@/api/useRiskCouncil";
import { useSessionState } from "@/auth/sessionStore";

/**
 * On-chain roles the connected wallet holds.
 * shortcut: only Risk Council is probed (`can_call(set_inspectors)`); add
 * cash reporter / inspection operator probes when a cheap read exists.
 */
export function useWalletRoles(): string[] {
  const { chainId } = useSessionState();
  const council = useRiskCouncilAccess(chainId, null, "set_inspectors");
  const can = council.data?.canCall;
  return can && (can.immediate || can.delay > 0) ? ["Risk Council"] : [];
}
