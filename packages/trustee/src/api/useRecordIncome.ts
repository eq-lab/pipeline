// spec: docs/frontend/trustee-flows.md#cash-reporter-bookings
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  parseUsdDollarsToI128,
  readRefHashSeen,
  bankReferenceRefHash,
} from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import { sendForApproval, type SentOrHash } from "./useTrusteeActions";

export interface UseRecordIncomeInput {
  amount: string;
  valueDate: number;
  reference: string;
}

export interface UseRecordIncomeResult {
  mutateAsync: (input: UseRecordIncomeInput) => Promise<SentOrHash>;
  isPending: boolean;
  isSuccess: boolean;
  error: Error | null;
  reset: () => void;
}

export function useRecordIncome(): UseRecordIncomeResult {
  const queryClient = useQueryClient();

  const mutation = useMutation<SentOrHash, Error, UseRecordIncomeInput>({
    mutationFn: async ({ amount, valueDate, reference }) => {
      if (!ENV.STELLAR_YIELD_MINTER_ID) {
        throw new Error(
          "On-chain bank income booking is not configured for this environment.",
        );
      }
      const refHash = await bankReferenceRefHash(reference);
      const seen = await readRefHashSeen({
        minterId: ENV.STELLAR_YIELD_MINTER_ID,
        refHash,
        rpcUrl: ENV.STELLAR_RPC_URL,
        networkPassphrase: ENV.STELLAR_NETWORK_PASSPHRASE,
      });
      if (seen) {
        throw new Error(
          "RefHashSeen: this bank reference's ref_hash is already consumed on the minter.",
        );
      }
      return sendForApproval("record_income", {
        amount: parseUsdDollarsToI128(amount).toString(),
        value_date: valueDate,
        ref_hash: refHash,
      });
    },
    onSuccess: () => {
      const invalidate = () => {
        void queryClient.invalidateQueries({
          queryKey: ["capital-allocation"],
        });
        void queryClient.invalidateQueries({ queryKey: ["audit-log"] });
      };
      invalidate();
      for (const delayMs of [5_000, 15_000]) {
        setTimeout(invalidate, delayMs);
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
