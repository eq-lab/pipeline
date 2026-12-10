// spec: docs/frontend/trustee-flows.md#wired-actions
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { encodeRolloverArgs } from "@pipeline/wallet-connect";
import { sendCouncilCall, type SentOrHash } from "./useTrusteeActions";

export interface UseRolloverInput {
  loanId: number;
  newRateBps: number;
  newMaturity: number;
  chainId: number | null | undefined;
}

export interface UseRolloverResult {
  mutate: (input: UseRolloverInput) => void;
  mutateAsync: (input: UseRolloverInput) => Promise<SentOrHash>;
  isPending: boolean;
  isSuccess: boolean;
  error: Error | null;
  reset: () => void;
}

export function useRollover(): UseRolloverResult {
  const queryClient = useQueryClient();

  const mutation = useMutation<SentOrHash, Error, UseRolloverInput>({
    mutationFn: ({ loanId, newRateBps, newMaturity, chainId }) =>
      sendCouncilCall(
        "rollover",
        {
          loan_id: loanId,
          new_rate_bps: newRateBps,
          new_maturity: newMaturity,
        },
        chainId,
        (p) => p.loan_id === loanId,
        (p) =>
          encodeRolloverArgs(
            Number(p.loan_id),
            Number(p.new_rate_bps),
            Number(p.new_maturity),
          ),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["loan-book"] });
      void queryClient.invalidateQueries({ queryKey: ["loan-financials"] });
      void queryClient.invalidateQueries({ queryKey: ["loan-security"] });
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
