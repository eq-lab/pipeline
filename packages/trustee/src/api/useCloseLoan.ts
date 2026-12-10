// spec: docs/frontend/trustee-flows.md#close-loan-gating-884-resolved-open-questions-13
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { sendForApproval, type SentOrHash } from "./useTrusteeActions";

export interface UseCloseLoanInput {
  loanId: number;
  reason: string;
  chainId: number | null | undefined;
}

export interface UseCloseLoanResult {
  mutate: (input: UseCloseLoanInput) => void;
  mutateAsync: (input: UseCloseLoanInput) => Promise<SentOrHash>;
  isPending: boolean;
  isSuccess: boolean;
  data: SentOrHash | undefined;
  error: Error | null;
  reset: () => void;
}

export function useCloseLoan(): UseCloseLoanResult {
  const queryClient = useQueryClient();

  const mutation = useMutation<SentOrHash, Error, UseCloseLoanInput>({
    mutationFn: ({ loanId, reason, chainId }) =>
      sendForApproval("close_loan", { loan_id: loanId, reason }, chainId),
    onSuccess: () => {
      const invalidate = () => {
        void queryClient.invalidateQueries({ queryKey: ["loan-book"] });
        void queryClient.invalidateQueries({ queryKey: ["loan-financials"] });
      };
      invalidate();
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
    data: mutation.data,
    error: mutation.error,
    reset: mutation.reset,
  };
}
