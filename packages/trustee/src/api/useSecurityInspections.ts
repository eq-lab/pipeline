// spec: docs/frontend/trustee-flows.md#security-inspections-1857
import {
  callEvmSecurityAgent,
  recordInspection,
  type NewInspectionInput,
} from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import {
  checkCoverageConfigured,
  evmSecurityAgentAddresses,
  rpc,
  useSecurityWrite,
} from "./useSecurityMarks";

export interface RecordInspectionInput {
  chainId: number | null | undefined;
  recordId: number;
  inspection: NewInspectionInput;
}

export interface RecordInspectionResult {
  hash: string;
  inspectionId: number | null;
}

export function useRecordInspection() {
  return useSecurityWrite<RecordInspectionInput, RecordInspectionResult>(
    checkCoverageConfigured,
    (input, ctx) =>
      recordInspection({
        registryId: ENV.STELLAR_SECURITY_REGISTRY_ID,
        caller: ctx.caller,
        recordId: input.recordId,
        inspection: input.inspection,
        signTransaction: ctx.signTransaction,
        onStageChange: ctx.onStageChange,
        ...rpc(),
      }),
    async (input, ctx) => {
      const { hash, id } = await callEvmSecurityAgent({
        ...evmSecurityAgentAddresses(),
        ...ctx,
        call: {
          fn: "record_inspection",
          recordId: input.recordId,
          inspection: input.inspection,
        },
      });
      return { hash, inspectionId: id };
    },
  );
}
