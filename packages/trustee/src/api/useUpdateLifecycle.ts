// spec: docs/frontend/trustee-flows.md#wired-actions
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  readEvmLoanChainState,
  readLoanChainState,
} from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import { sendForApproval, type TrusteeAction } from "./useTrusteeActions";
import { isStellarTarget, loanActionChainReason } from "@/lib/targetChains";

export interface UseUpdateLifecycleInput {
  loanId: number;
  status: string;
  metadataUri: string;
  chainId: number | null | undefined;
}

export interface LoanMutableState {
  status: string;
  metadataUri: string;
}

export function useLoanMutableState(
  chainId: number | null | undefined,
  loanId: number | null,
  enabled: boolean,
) {
  return useQuery<LoanMutableState, Error>({
    queryKey: ["loan-mutable", chainId, loanId],
    enabled:
      enabled &&
      loanActionChainReason(chainId) === null &&
      Number.isInteger(loanId) &&
      !!(isStellarTarget(chainId)
        ? ENV.STELLAR_LOAN_REGISTRY_ID
        : ENV.EVM_LOAN_REGISTRY_ADDRESS),
    staleTime: 0,
    retry: false,
    queryFn: async () => {
      if (!isStellarTarget(chainId)) {
        const state = await readEvmLoanChainState({
          registry: ENV.EVM_LOAN_REGISTRY_ADDRESS,
          loanId: loanId as number,
        });
        return { status: state.status, metadataUri: state.metadataUri };
      }
      const state = await readLoanChainState({
        registryId: ENV.STELLAR_LOAN_REGISTRY_ID,
        loanId: loanId as number,
        rpcUrl: ENV.STELLAR_RPC_URL,
        networkPassphrase: ENV.STELLAR_NETWORK_PASSPHRASE,
      });
      return { status: state.status, metadataUri: state.metadataUri };
    },
  });
}

export interface UpdateLifecycleResult {
  hash: string;
  action?: TrusteeAction;
}

export interface UseUpdateLifecycleResult {
  mutate: (input: UseUpdateLifecycleInput) => void;
  mutateAsync: (
    input: UseUpdateLifecycleInput,
  ) => Promise<UpdateLifecycleResult>;
  isPending: boolean;
  isSuccess: boolean;
  error: Error | null;
  reset: () => void;
}

export function useUpdateLifecycle(): UseUpdateLifecycleResult {
  const queryClient = useQueryClient();

  const mutation = useMutation<
    UpdateLifecycleResult,
    Error,
    UseUpdateLifecycleInput
  >({
    mutationFn: ({ loanId, status, metadataUri, chainId }) =>
      sendForApproval(
        "update_mutable",
        { loan_id: loanId, status, metadata_uri: metadataUri },
        chainId,
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["loan-book"] });
      void queryClient.invalidateQueries({ queryKey: ["loan-financials"] });
      void queryClient.invalidateQueries({ queryKey: ["loan-security"] });
      void queryClient.invalidateQueries({ queryKey: ["loan-mutable"] });
      void queryClient.invalidateQueries({ queryKey: ["risk-council-loan"] });
      void queryClient.invalidateQueries({ queryKey: ["trustee-actions"] });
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
