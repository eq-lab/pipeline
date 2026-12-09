// spec: docs/frontend/trustee-flows.md#security-inspections-1857
import {
  recordInspection,
  type NewInspectionInput,
} from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import {
  checkCoverageConfigured,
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
    (input) => ({
      type: "record_inspection",
      params: {
        record_id: input.recordId,
        inspection: {
          inspector: input.inspection.inspector,
          kind: input.inspection.kind,
          inspected_at: Number(input.inspection.inspectedAt),
          region: input.inspection.region,
          site_hash: input.inspection.siteHash,
          quantity: input.inspection.quantity,
          grade: input.inspection.grade,
          certificate_hash: input.inspection.certificateHash,
          certificate_no: input.inspection.certificateNo,
        },
      },
    }),
  );
}
