// spec: docs/frontend/trustee-flows.md#register-debt-token-1766
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { readDeal, readEvmDeal, type DealRead } from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import {
  isStellarTarget,
  loanActionChainReason,
  stellarOnlyActionReason,
} from "@/lib/targetChains";
import { DEBT_TOKEN_NOT_CONFIGURED } from "@/lib/dealToken";
import { sendForApproval, type SentOrHash } from "./useTrusteeActions";

export interface RegisterDealInput {
  loanId: number;
  chainId: number | null | undefined;
}

export function dealTokenConfigured(
  chainId?: number | null | undefined,
): boolean {
  if (!isStellarTarget(chainId)) {
    return (
      !!ENV.EVM_DEAL_TOKEN_FACTORY_ADDRESS && !!ENV.EVM_ACCESS_MANAGER_ADDRESS
    );
  }
  return (
    !!ENV.STELLAR_DEAL_TOKEN_FACTORY_ID &&
    !!ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID
  );
}

function rpc() {
  return {
    rpcUrl: ENV.STELLAR_RPC_URL,
    networkPassphrase: ENV.STELLAR_NETWORK_PASSPHRASE,
  };
}

function validLoanId(loanId: number | null | undefined): loanId is number {
  return loanId != null && Number.isInteger(loanId) && loanId >= 0;
}

export function useDeal(
  chainId: number | null | undefined,
  loanId: number | null | undefined,
) {
  return useQuery<DealRead | null, Error>({
    queryKey: ["deal-token", chainId ?? null, loanId ?? null],
    enabled:
      stellarOnlyActionReason(chainId) === null &&
      !!ENV.STELLAR_DEAL_TOKEN_FACTORY_ID &&
      validLoanId(loanId),
    staleTime: 15_000,
    retry: false,
    queryFn: () =>
      readDeal({
        factoryId: ENV.STELLAR_DEAL_TOKEN_FACTORY_ID,
        loanId: loanId as number,
        ...rpc(),
      }),
  });
}

export function useEvmDeal(
  chainId: number | null | undefined,
  loanId: number | null | undefined,
) {
  return useQuery<DealRead | null, Error>({
    queryKey: ["evm-deal-token", chainId ?? null, loanId ?? null],
    enabled:
      !isStellarTarget(chainId) &&
      loanActionChainReason(chainId) === null &&
      !!ENV.EVM_DEAL_TOKEN_FACTORY_ADDRESS &&
      validLoanId(loanId),
    staleTime: 15_000,
    retry: false,
    queryFn: () =>
      readEvmDeal({
        factory: ENV.EVM_DEAL_TOKEN_FACTORY_ADDRESS,
        loanId: loanId as number,
      }),
  });
}

export function useLoanDeal(
  chainId: number | null | undefined,
  loanId: number | null | undefined,
) {
  const stellar = useDeal(chainId, loanId);
  const evm = useEvmDeal(chainId, loanId);
  return isStellarTarget(chainId) ? stellar : evm;
}

function invalidateDealToken(queryClient: QueryClient) {
  for (const key of ["deal-token", "evm-deal-token", "audit-log"]) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
}

export function useRegisterDeal() {
  const queryClient = useQueryClient();

  const mutation = useMutation<SentOrHash, Error, RegisterDealInput>({
    mutationFn: async ({ loanId, chainId }) => {
      const blocked = loanActionChainReason(chainId);
      if (blocked) throw new Error(blocked);
      if (!dealTokenConfigured(chainId)) {
        throw new Error(DEBT_TOKEN_NOT_CONFIGURED);
      }
      return sendForApproval("register_deal", { loan_id: loanId }, chainId);
    },
    onSuccess: () => {
      invalidateDealToken(queryClient);
      setTimeout(() => invalidateDealToken(queryClient), 5_000);
    },
  });

  return {
    mutateAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    data: mutation.data,
    error: mutation.error,
    reset: mutation.reset,
  };
}
