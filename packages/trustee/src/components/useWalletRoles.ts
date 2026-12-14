// spec: docs/frontend/trustee-flows.md#wallet-menu-2755
import { useCashReporterAccess } from "@/api/useCashReporterAccess";
import {
  useRiskCouncilAccess,
  useSecurityInspectors,
} from "@/api/useRiskCouncil";
import { useSessionState } from "@/auth/sessionStore";
import { useChainWallet } from "@/lib/chainWallet";

/**
 * On-chain roles the connected wallet holds: Risk Council
 * (`can_call(set_inspectors)`), Cash reporter (`can_call(record_income)` on
 * the minter) and Inspection operator (listed in the security registry's
 * inspectors). Every read keys on the wallet address, so a new address
 * re-reads all three.
 */
export function useWalletRoles(): string[] | undefined {
  const { chainId } = useSessionState();
  const { address } = useChainWallet(chainId);
  const council = useRiskCouncilAccess(chainId, null, "set_inspectors");
  const cash = useCashReporterAccess("record_income", true, chainId);
  const inspectors = useSecurityInspectors(chainId);

  // undefined while any read loads or has failed: the roles are unknown, not empty.
  if ([council, cash.query, inspectors].some((q) => q.isLoading || q.isError)) {
    return undefined;
  }
  const roles: string[] = [];
  const councilCan = council.data?.canCall;
  if (councilCan && (councilCan.immediate || councilCan.delay > 0)) {
    roles.push("Risk Council");
  }
  const cashCan = cash.query.data;
  if (cashCan && (cashCan.immediate || cashCan.delay > 0)) {
    roles.push("Cash reporter");
  }
  const me = address?.toLowerCase();
  if (me && inspectors.data?.some((a) => a.toLowerCase() === me)) {
    roles.push("Inspection operator");
  }
  return roles;
}
