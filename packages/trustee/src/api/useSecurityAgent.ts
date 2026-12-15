// spec: docs/frontend/trustee-flows.md#security-agent-actions
import {
  callSecurityAgent,
  type SecurityAgentCall,
} from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import {
  checkCoverageConfigured,
  rpc,
  useSecurityWrite,
} from "./useSecurityMarks";

export interface SecurityAgentInput {
  chainId: number | null | undefined;
  call: SecurityAgentCall;
}

export function useSecurityAgent() {
  return useSecurityWrite<
    SecurityAgentInput,
    { hash: string; recordId: number | null }
  >(checkCoverageConfigured, (input, ctx) =>
    callSecurityAgent({
      registryId: ENV.STELLAR_SECURITY_REGISTRY_ID,
      caller: ctx.caller,
      call: input.call,
      signTransaction: ctx.signTransaction,
      onStageChange: ctx.onStageChange,
      ...rpc(),
    }),
  );
}
