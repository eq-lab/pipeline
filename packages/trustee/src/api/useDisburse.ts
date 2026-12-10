// spec: docs/frontend/trustee-flows.md#disburse-1898
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  bankReferenceRefHash,
  readDebtTrustline,
  readEvmLoanDisbursementState,
  readEvmMinterBankCash,
  readEvmMinterPaused,
  readLoanDisbursementState,
  readLoanOwner,
  readRefHashSeen,
  type LoanDisbursementState,
} from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import { isStellarTarget, loanActionChainReason } from "@/lib/targetChains";
import {
  DISBURSE_NOT_CONFIGURED,
  MINTER_PAUSED,
  REUSED_DISBURSE_REFERENCE,
  type DebtTrustlineRead,
} from "@/lib/disburse";
import { fetchMinterPaused, minterPoolStateKey } from "./useConversions";
import {
  NOT_SUPPORTED_VIA_BACKEND,
  sendForApproval,
  type SentOrHash,
} from "./useTrusteeActions";

export interface DisburseInput {
  chainId: number | null | undefined;
  loanId: number;
  amountRaw: string;
  valueDate: number;
  reference: string;
}

const RECHECK_DELAYS_MS = [5_000, 15_000];
const INVALIDATED_KEYS = [
  "loan-disbursement",
  "loan-mutable",
  "loan-book",
  "loan-financials",
  "loan-security",
  "loan-waterfall",
  "cash-book",
  "deal-token",
  "evm-deal-token",
  "debt-trustline",
  "audit-log",
  "evm-minter-bank-cash",
  "evm-minter-paused",
];

export function disburseConfigured(
  chainId?: number | null | undefined,
): boolean {
  if (!isStellarTarget(chainId)) {
    return (
      !!ENV.EVM_MINTER_ADDRESS &&
      !!ENV.EVM_ACCESS_MANAGER_ADDRESS &&
      !!ENV.EVM_LOAN_REGISTRY_ADDRESS &&
      !!ENV.EVM_DEAL_TOKEN_FACTORY_ADDRESS
    );
  }
  return (
    !!ENV.STELLAR_YIELD_MINTER_ID &&
    !!ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID &&
    !!ENV.STELLAR_LOAN_REGISTRY_ID &&
    !!ENV.STELLAR_DEAL_TOKEN_FACTORY_ID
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

export function useLoanDisbursementState(
  chainId: number | null | undefined,
  loanId: number | null | undefined,
) {
  return useQuery<LoanDisbursementState, Error>({
    queryKey: ["loan-disbursement", chainId ?? null, loanId ?? null],
    enabled:
      loanActionChainReason(chainId) === null &&
      disburseConfigured(chainId) &&
      validLoanId(loanId),
    staleTime: 15_000,
    retry: false,
    queryFn: () =>
      isStellarTarget(chainId)
        ? readLoanDisbursementState({
            registryId: ENV.STELLAR_LOAN_REGISTRY_ID,
            loanId: loanId as number,
            ...rpc(),
          })
        : readEvmLoanDisbursementState({
            registry: ENV.EVM_LOAN_REGISTRY_ADDRESS,
            loanId: loanId as number,
          }),
  });
}

export function useDebtTrustline(
  chainId: number | null | undefined,
  loanId: number | null | undefined,
  debt: string | null | undefined,
) {
  return useQuery<DebtTrustlineRead, Error>({
    queryKey: ["debt-trustline", chainId ?? null, loanId ?? null, debt ?? null],
    enabled:
      !!debt &&
      isStellarTarget(chainId) &&
      disburseConfigured(chainId) &&
      validLoanId(loanId),
    staleTime: 15_000,
    retry: false,
    queryFn: async () => {
      const holder = await readLoanOwner({
        registryId: ENV.STELLAR_LOAN_REGISTRY_ID,
        loanId: loanId as number,
        ...rpc(),
      });
      const trustline = await readDebtTrustline({
        debtId: debt as string,
        holder,
        ...rpc(),
      });
      return { holder, trustline };
    },
  });
}

export function useEvmMinterBankCash(enabled: boolean) {
  return useQuery<string, Error>({
    queryKey: ["evm-minter-bank-cash", ENV.EVM_MINTER_ADDRESS],
    enabled: enabled && !!ENV.EVM_MINTER_ADDRESS,
    refetchInterval: 30_000,
    retry: false,
    queryFn: () => readEvmMinterBankCash({ minter: ENV.EVM_MINTER_ADDRESS }),
  });
}

export function useEvmMinterPaused(enabled: boolean) {
  return useQuery<boolean, Error>({
    queryKey: ["evm-minter-paused", ENV.EVM_MINTER_ADDRESS],
    enabled: enabled && !!ENV.EVM_MINTER_ADDRESS,
    staleTime: 30_000,
    retry: false,
    queryFn: () => readEvmMinterPaused({ minter: ENV.EVM_MINTER_ADDRESS }),
  });
}

function invalidateDisburse(queryClient: QueryClient) {
  for (const key of INVALIDATED_KEYS) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
  void queryClient.invalidateQueries({
    queryKey: minterPoolStateKey(ENV.STELLAR_YIELD_MINTER_ID),
  });
}

export function useDisburse() {
  const queryClient = useQueryClient();

  const mutation = useMutation<SentOrHash, Error, DisburseInput>({
    mutationFn: async ({
      chainId,
      loanId,
      amountRaw,
      valueDate,
      reference,
    }) => {
      const blocked = loanActionChainReason(chainId);
      if (blocked) throw new Error(blocked);
      if (!disburseConfigured(chainId))
        throw new Error(DISBURSE_NOT_CONFIGURED);
      if (!isStellarTarget(chainId)) throw new Error(NOT_SUPPORTED_VIA_BACKEND);

      const refHash = await bankReferenceRefHash(reference);
      const seen = await readRefHashSeen({
        minterId: ENV.STELLAR_YIELD_MINTER_ID,
        refHash,
        ...rpc(),
      });
      if (seen) throw new Error(REUSED_DISBURSE_REFERENCE);
      if (await fetchMinterPaused()) throw new Error(MINTER_PAUSED);
      return sendForApproval(
        "disburse",
        {
          loan_id: loanId,
          amount: amountRaw,
          value_date: valueDate,
          ref_hash: refHash,
        },
        chainId,
      );
    },
    onSuccess: () => {
      invalidateDisburse(queryClient);
      for (const delayMs of RECHECK_DELAYS_MS) {
        setTimeout(() => invalidateDisburse(queryClient), delayMs);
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
