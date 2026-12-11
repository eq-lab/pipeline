// spec: docs/frontend/trustee-flows.md#lp-bank-deposits
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  parseUsdDollarsToI128,
  readRefHashSeen,
} from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import { lpBankDepositsKey } from "./useLpBankDeposits";
import { sendForApproval, type SentOrHash } from "./useTrusteeActions";

export interface UseRecordWireInInput {
  lpId: number;
  depositId: number;
  receiver: string;
  amount: string;
  occurredAt: string;
  refHash: string;
}

export interface UseRecordWireInResult {
  mutateAsync: (input: UseRecordWireInInput) => Promise<SentOrHash>;
  isPending: boolean;
  isSuccess: boolean;
  error: Error | null;
  reset: () => void;
}

export function toValueDateSeconds(occurredAt: string): number {
  const ms = Date.parse(occurredAt);
  if (!Number.isFinite(ms)) {
    throw new Error(
      `Could not read the deposit's receipt time "${occurredAt}".`,
    );
  }
  return Math.floor(ms / 1000);
}

export function useRecordWireIn(): UseRecordWireInResult {
  const queryClient = useQueryClient();

  const mutation = useMutation<SentOrHash, Error, UseRecordWireInInput>({
    mutationFn: async ({ receiver, amount, occurredAt, refHash }) => {
      if (!ENV.STELLAR_YIELD_MINTER_ID) {
        throw new Error(
          "On-chain PLUSD minting is not configured for this environment.",
        );
      }
      if (!receiver) {
        throw new Error(
          "This LP has no linked Stellar wallet and no capital wallet is configured.",
        );
      }
      const seen = await readRefHashSeen({
        minterId: ENV.STELLAR_YIELD_MINTER_ID,
        refHash,
        rpcUrl: ENV.STELLAR_RPC_URL,
        networkPassphrase: ENV.STELLAR_NETWORK_PASSPHRASE,
      });
      if (seen) {
        throw new Error(
          "RefHashSeen: this deposit's ref_hash is already consumed on the minter.",
        );
      }
      return sendForApproval("record_wire_in", {
        receiver,
        amount: parseUsdDollarsToI128(amount).toString(),
        value_date: toValueDateSeconds(occurredAt),
        ref_hash: refHash,
      });
    },
    onSuccess: (_result, { lpId }) => {
      void queryClient.invalidateQueries({ queryKey: lpBankDepositsKey(lpId) });
      void queryClient.invalidateQueries({ queryKey: ["lp", lpId] });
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
