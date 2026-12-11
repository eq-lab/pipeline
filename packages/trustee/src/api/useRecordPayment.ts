// spec: docs/frontend/trustee-flows.md#cash-movement--lifecycle-actions
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  readNextRepaymentId,
  repaymentRefHash,
  type RepaymentInput,
} from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import { isStellarTarget } from "@/lib/targetChains";
import {
  NOT_SUPPORTED_VIA_BACKEND,
  sendForApproval,
  type SentOrHash,
} from "./useTrusteeActions";

export type { RepaymentInput };

export interface UseRecordPaymentInput {
  loanId: number;
  repayment: RepaymentInput;
  valueDate: number;
  chainId: number | null | undefined;
}

export interface UseRecordPaymentResult {
  mutate: (input: UseRecordPaymentInput) => void;
  mutateAsync: (input: UseRecordPaymentInput) => Promise<SentOrHash>;
  isPending: boolean;
  isSuccess: boolean;
  error: Error | null;
  reset: () => void;
}

export function useRecordPayment(): UseRecordPaymentResult {
  const queryClient = useQueryClient();

  const mutation = useMutation<SentOrHash, Error, UseRecordPaymentInput>({
    mutationFn: async ({ loanId, repayment, valueDate, chainId }) => {
      if (!isStellarTarget(chainId)) throw new Error(NOT_SUPPORTED_VIA_BACKEND);
      if (!ENV.STELLAR_YIELD_MINTER_ID || !ENV.STELLAR_LOAN_REGISTRY_ID) {
        throw new Error(
          "On-chain payment recording is not configured for this environment.",
        );
      }
      const nextRepaymentId = await readNextRepaymentId({
        registryId: ENV.STELLAR_LOAN_REGISTRY_ID,
        loanId,
        rpcUrl: ENV.STELLAR_RPC_URL,
        networkPassphrase: ENV.STELLAR_NETWORK_PASSPHRASE,
      });
      const refHash = await repaymentRefHash({
        registryId: ENV.STELLAR_LOAN_REGISTRY_ID,
        loanId,
        nextRepaymentId,
      });
      return sendForApproval(
        "repay",
        {
          loan_id: loanId,
          repayment,
          value_date: valueDate,
          ref_hash: refHash,
          sale_id: 0,
        },
        chainId,
      );
    },
    onSuccess: () => {
      const invalidate = () => {
        void queryClient.invalidateQueries({ queryKey: ["loan-book"] });
        void queryClient.invalidateQueries({ queryKey: ["loan-financials"] });
        void queryClient.invalidateQueries({ queryKey: ["loan-security"] });
      };
      invalidate();
      void queryClient.invalidateQueries({ queryKey: ["loan-waterfall"] });
      for (const delayMs of [5_000, 15_000]) {
        setTimeout(invalidate, delayMs);
      }
    },
  });

  return {
    mutate: mutation.mutate,
    mutateAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    error: mutation.error,
    reset: mutation.reset,
  };
}
