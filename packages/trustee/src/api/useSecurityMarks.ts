// spec: docs/frontend/trustee-flows.md#security-marks-1859
import {
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { ENV } from "@/lib/env";
import { stellarOnlyActionReason } from "@/lib/targetChains";
import {
  submitTrusteeAction,
  type SubmitTrusteeActionInput,
} from "./useTrusteeActions";

export interface RevalueInput {
  chainId: number | null | undefined;
  recordId: number;
  valuePerUnit: string;
  benchmark: string;
  reportHash: string;
}

export interface ExtensionConsentInput {
  chainId: number | null | undefined;
  loanId: number;
  newMaturity: number;
  consentHash: string;
}

const RECHECK_DELAYS_MS = [5_000, 15_000];
const INVALIDATED_KEYS = ["loan-security", "loan-book", "audit-log"];

export function securityMarksConfigured(): boolean {
  return (
    !!ENV.STELLAR_SECURITY_REGISTRY_ID &&
    !!ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID
  );
}

function invalidateSecurity(queryClient: QueryClient) {
  for (const key of INVALIDATED_KEYS) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
}

export function useSecurityWrite<
  I extends { chainId: number | null | undefined },
  R extends { hash: string } = { hash: string },
>(asAction: (input: I) => Pick<SubmitTrusteeActionInput, "type" | "params">) {
  const queryClient = useQueryClient();

  const mutation = useMutation<R, Error, I>({
    mutationFn: async (input) => {
      const blocked = stellarOnlyActionReason(input.chainId);
      if (blocked) throw new Error(blocked);
      const action = await submitTrusteeAction({
        chain_id: input.chainId as number,
        ...asAction(input),
        idempotency_key: crypto.randomUUID(),
      });
      return { hash: "", inspectionId: null, action } as unknown as R;
    },
    onSuccess: () => {
      invalidateSecurity(queryClient);
      for (const delayMs of RECHECK_DELAYS_MS) {
        setTimeout(() => invalidateSecurity(queryClient), delayMs);
      }
    },
  });

  return {
    mutateAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    error: mutation.error,
    reset: mutation.reset,
  };
}

export function useRevalue() {
  return useSecurityWrite<RevalueInput>((input) => ({
    type: "revalue",
    params: {
      record_id: input.recordId,
      value_per_unit: input.valuePerUnit,
      benchmark: input.benchmark,
      report_hash: input.reportHash,
    },
  }));
}

export function useSecurityAgentAction() {
  return useSecurityWrite<{
    chainId: number | null | undefined;
    type: string;
    params: Record<string, unknown>;
  }>(({ type, params }) => ({ type, params }));
}

export function useCheckCoverage() {
  return useSecurityWrite<{
    chainId: number | null | undefined;
    loanId: number;
  }>((input) => ({
    type: "check_coverage",
    params: { loan_id: input.loanId },
  }));
}

export function useRecordExtensionConsent() {
  return useSecurityWrite<ExtensionConsentInput>((input) => ({
    type: "record_extension_consent",
    params: {
      loan_id: input.loanId,
      new_maturity: input.newMaturity,
      consent_hash: input.consentHash,
    },
  }));
}
