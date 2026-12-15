// spec: docs/frontend/trustee-flows.md#wallet-menu-2755
import { useCashReporterAccess } from "@/api/useCashReporterAccess";
import {
  useRiskCouncilAccess,
  useSecurityInspectors,
} from "@/api/useRiskCouncil";
import { useSecurityRegistryAccess } from "@/api/useSecurityMarks";
import { useSessionState } from "@/auth/sessionStore";
import { ENV } from "@/lib/env";
import { useStellarWallet, type CanCall } from "@pipeline/wallet-connect";

const canHold = (c?: CanCall) => !!c && (c.immediate || c.delay > 0);

export function useWalletRoles(): string[] | undefined {
  const { chainId } = useSessionState();
  const { address: stellarAddress } = useStellarWallet();
  const council = useRiskCouncilAccess(chainId, null, "set_inspectors");
  const cash = useCashReporterAccess("record_income", true, chainId);
  const operator = useSecurityRegistryAccess("record_inspection", true);
  const agent = useSecurityRegistryAccess("register", true);
  const inspectors = useSecurityInspectors(ENV.STELLAR_CHAIN_ID);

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
    const onPanel = inspectors.data?.some((a) => a === stellarAddress);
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
