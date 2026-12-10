// spec: docs/frontend/trustee-flows.md#chain-first-approve-ordering-831
import { useMutation } from "@tanstack/react-query";
import { encodeDrawLoanArgs, type DrawLoanArgs } from "@pipeline/wallet-connect";
import { sendCouncilCall, type SentOrHash } from "./useTrusteeActions";

export interface UseDrawLoanInput {
  args: DrawLoanArgs;
  chainId: number | null | undefined;
}

export interface DrawLoanOutcome extends SentOrHash {
  loanId: number | null;
}

export interface UseDrawLoanResult {
  mutateAsync: (input: UseDrawLoanInput) => Promise<DrawLoanOutcome>;
  isPending: boolean;
  isSuccess: boolean;
  error: Error | null;
  mintedLoanId: number | null;
  data: DrawLoanOutcome | undefined;
  reset: () => void;
}

export function useDrawLoan(): UseDrawLoanResult {
  const mutation = useMutation<DrawLoanOutcome, Error, UseDrawLoanInput>({
    mutationFn: async ({ args, chainId }) => ({
      ...(await sendCouncilCall(
        "draw_loan",
        { ...args },
        chainId,
        (p) => p.metadata_uri === args.metadata_uri,
        (p) => encodeDrawLoanArgs(p as unknown as DrawLoanArgs),
      )),
      loanId: null,
    }),
  });

  return {
    mutateAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    error: mutation.error,
    mintedLoanId: mutation.data?.loanId ?? null,
    data: mutation.data,
    reset: mutation.reset,
  };
}
