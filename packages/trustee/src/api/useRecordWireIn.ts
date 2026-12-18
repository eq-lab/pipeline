// spec: docs/frontend/trustee-flows.md#lp-bank-deposits
import { useState, useCallback } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  recordWireIn,
  readEvmRefHashSeen,
  readRefHashSeen,
  type RecordWireInStage,
  type RecordWireInResult,
} from "@pipeline/wallet-connect";
import { useStellarWallet } from "@/api/stellarWallet";
import { useActiveNetwork } from "@/lib/activeNetwork";
import { useChainWallet } from "@/lib/chainWallet";
import { ENV } from "@/lib/env";
import { runEvmMinterCash } from "@/lib/evmMinterCash";
import { EVM_USDC_DECIMALS } from "@/lib/targetChains";
import { parseExactAmount } from "@/utils/stellarSacUnits";
import { lpBankDepositsKey } from "./useLpBankDeposits";

export type { RecordWireInStage };

export interface UseRecordWireInInput {
  lpId: number;
  depositId: number;
  receiver: string;
  amount: string;
  occurredAt: string;
  refHash: string;
}

export interface UseRecordWireInResult {
  mutateAsync: (input: UseRecordWireInInput) => Promise<RecordWireInResult>;
  isPending: boolean;
  isSuccess: boolean;
  error: Error | null;
  stage: RecordWireInStage | null;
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
  const { address, isConnected, signTransaction } = useStellarWallet();
  const evm = useActiveNetwork() === "evm";
  const evmWallet = useChainWallet(ENV.EVM_CHAIN_ID);
  const [stage, setStage] = useState<RecordWireInStage | null>(null);
  const queryClient = useQueryClient();

  const mutation = useMutation<RecordWireInResult, Error, UseRecordWireInInput>(
    {
      mutationFn: async ({ receiver, amount, occurredAt, refHash }) => {
        setStage(null);

        if (evm) {
          const evmRef = refHash.startsWith("0x") ? refHash : `0x${refHash}`;
          if (
            ENV.EVM_MINTER_ADDRESS &&
            (await readEvmRefHashSeen({
              minter: ENV.EVM_MINTER_ADDRESS,
              refHash: evmRef,
            }))
          ) {
            throw new Error(
              "MinterRefHashSeen: this deposit's ref_hash is already consumed on the minter.",
            );
          }
          const { hash } = await runEvmMinterCash(
            evmWallet,
            {
              fn: "recordWireIn",
              receiver,
              amountRaw: String(
                parseExactAmount(amount, EVM_USDC_DECIMALS) ?? "0",
              ),
              valueDate: toValueDateSeconds(occurredAt),
              refHash: evmRef,
            },
            "On-chain PLUSD minting is not configured for this environment.",
            setStage,
          );
          return { hash, wireId: null };
        }

        if (!ENV.STELLAR_YIELD_MINTER_ID) {
          throw new Error(
            "On-chain PLUSD minting is not configured for this environment.",
          );
        }
        if (!isConnected || !address) {
          throw new Error("Stellar wallet not connected.");
        }
        if (!receiver) {
          throw new Error(
            "This LP has no linked Stellar wallet and no capital wallet is configured.",
          );
        }

        const rpcUrl = ENV.STELLAR_RPC_URL;
        const networkPassphrase = ENV.STELLAR_NETWORK_PASSPHRASE;
        const seen = await readRefHashSeen({
          minterId: ENV.STELLAR_YIELD_MINTER_ID,
          refHash,
          rpcUrl,
          networkPassphrase,
        });
        if (seen) {
          throw new Error(
            "RefHashSeen: this deposit's ref_hash is already consumed on the minter.",
          );
        }

        return recordWireIn({
          minterId: ENV.STELLAR_YIELD_MINTER_ID,
          caller: address,
          receiver,
          amount,
          valueDate: toValueDateSeconds(occurredAt),
          refHash,
          rpcUrl,
          networkPassphrase,
          signTransaction,
          onStageChange: setStage,
        });
      },
      onSettled: () => setStage(null),
      onSuccess: (_result, { lpId }) => {
        void queryClient.invalidateQueries({
          queryKey: lpBankDepositsKey(lpId),
        });
        void queryClient.invalidateQueries({ queryKey: ["lp", lpId] });
      },
    },
  );

  const reset = useCallback(() => {
    setStage(null);
    mutation.reset();
  }, [mutation]);

  return {
    mutateAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    error: mutation.error,
    stage,
    reset,
  };
}
