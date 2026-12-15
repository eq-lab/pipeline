// spec: docs/frontend/trustee-flows.md#wallet-menu-2755
import { useCashReporterAccess } from "@/api/useCashReporterAccess";
import {
  useRiskCouncilAccess,
  useSecurityInspectors,
} from "@/api/useRiskCouncil";
import { useSecurityRegistryAccess } from "@/api/useSecurityMarks";
import { useSessionState } from "@/auth/sessionStore";
import { useChainWallet } from "@/lib/chainWallet";
import type { CanCall } from "@pipeline/wallet-connect";

const canHold = (c?: CanCall) => !!c && (c.immediate || c.delay > 0);

/**
 * On-chain roles the connected wallet holds, each from `can_call`: Risk
 * Council (`set_inspectors`), Cash reporter (`record_income` on the minter),
 * Inspection operator (`record_inspection`; the inspector panel only adds a
 * note) and Security agent (`register`). Every read keys on the wallet
 * address, so a new address re-reads them all. Returns undefined while no role is known and a read is
 * still loading or has failed, so the caller does not show "No trustee role".
 */
export function useWalletRoles(): string[] | undefined {
  const { chainId } = useSessionState();
  const { address } = useChainWallet(chainId);
  const council = useRiskCouncilAccess(chainId, null, "set_inspectors");
  const cash = useCashReporterAccess("record_income", true, chainId);
  const operator = useSecurityRegistryAccess("record_inspection", true);
  const agent = useSecurityRegistryAccess("register", true);
  const inspectors = useSecurityInspectors(chainId);

  const roles: string[] = [];
  const councilCan = council.data?.canCall;
  if (councilCan && (councilCan.immediate || councilCan.delay > 0)) {
    roles.push("Risk Council");
  }
  const cashCan = cash.query.data;
  if (cashCan && (cashCan.immediate || cashCan.delay > 0)) {
    roles.push("Cash reporter");
  }
  if (canHold(operator.data)) {
    // record_inspection needs the role and a seat on the inspector panel.
    const me = address?.toLowerCase();
    const onPanel = inspectors.data?.some((a) => a.toLowerCase() === me);
    roles.push(
      onPanel === false
        ? "Inspection operator (not on the inspector panel)"
        : "Inspection operator",
    );
  }
  if (canHold(agent.data)) roles.push("Security agent");
  // A read still loading or failed (with no earlier data) leaves its role
  // unknown: show the roles the other reads found, but never claim "no role"
  // while one is unknown (#2761).
  const unknown = [council, cash.query, operator, agent].some(
    (q) => q.data === undefined && (q.isLoading || q.isError),
  );
  return roles.length === 0 && unknown ? undefined : roles;
}
