// spec: docs/frontend/trustee-flows.md#risk-council-draw-and-rollover-2713
import { useState, useCallback } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  drawEvmLoan,
  relayCouncilLoan,
  useEvmWallet,
  type DrawLoanArgs,
  type DrawLoanStage,
  type RelayMode,
} from "@pipeline/wallet-connect";
import { useStellarWallet } from "@/api/stellarWallet";
import { COUNCIL_LOAN_KEY } from "@/api/useCouncilLoan";
import { ENV } from "@/lib/env";
import { pickChainWallet } from "@/lib/chainWallet";
import { evmLoanRegistryConfig, evmPreflight } from "@/lib/evmPreflight";
import { drawChainReason } from "@/lib/targetChains";

export type { DrawLoanStage };

export interface UseDrawLoanInput {
  args: DrawLoanArgs;
  chainId: number | null | undefined;
  mode: RelayMode;
}

export interface DrawLoanOutcome {
  hash: string;
  loanId: number | null;
}

export interface UseDrawLoanResult {
  mutateAsync: (input: UseDrawLoanInput) => Promise<DrawLoanOutcome>;
  isPending: boolean;
  isSuccess: boolean;
  error: Error | null;
  stage: DrawLoanStage | null;
  mintedLoanId: number | null;
  mode: RelayMode | null;
  reset: () => void;
}

export function useDrawLoan(): UseDrawLoanResult {
  const stellar = useStellarWallet();
  const evm = useEvmWallet();
  const [stage, setStage] = useState<DrawLoanStage | null>(null);
  const queryClient = useQueryClient();

  const mutation = useMutation<DrawLoanOutcome, Error, UseDrawLoanInput>({
    mutationFn: async ({ args, chainId, mode }) => {
      setStage(null);
      const wallet = pickChainWallet(chainId, stellar, evm);

      if (wallet.kind === "evm") {
        const {
          config,
          caller,
          chainId: evmChainId,
        } = evmPreflight({
          chainId,
          wallet,
          config: evmLoanRegistryConfig(),
          notConfigured:
            "On-chain minting is not configured for this environment.",
          chainReason: drawChainReason,
        });
        return drawEvmLoan({
          accessManager: config.accessManager,
          registry: config.registry,
          caller,
          chainId: evmChainId,
          args,
          mode,
          onStageChange: setStage,
        });
      }

      if (
        !ENV.STELLAR_LOAN_REGISTRY_ID ||
        !ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID
      ) {
        throw new Error(
          "On-chain minting is not configured for this environment.",
        );
      }
      if (!stellar.isConnected || !stellar.address) {
        throw new Error("Stellar wallet not connected.");
      }

      return relayCouncilLoan({
        mode,
        call: { fn: "draw_loan", args },
        accessManagerId: ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID,
        registryId: ENV.STELLAR_LOAN_REGISTRY_ID,
        caller: stellar.address,
        rpcUrl: ENV.STELLAR_RPC_URL,
        networkPassphrase: ENV.STELLAR_NETWORK_PASSPHRASE,
        signTransaction: stellar.signTransaction,
        onStageChange: setStage,
      });
    },
    onSettled: () => setStage(null),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: [COUNCIL_LOAN_KEY] }),
  });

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
    mintedLoanId: mutation.data?.loanId ?? null,
    mode: mutation.variables?.mode ?? null,
    reset,
  };
}
