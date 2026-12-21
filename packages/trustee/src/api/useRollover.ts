// spec: docs/frontend/trustee-flows.md#risk-council-draw-and-rollover-2713
import { useState, useCallback } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  relayCouncilLoan,
  rolloverEvmLoan,
  useEvmWallet,
  type RelayMode,
  type RolloverStage,
} from "@pipeline/wallet-connect";
import { useStellarWallet } from "@/api/stellarWallet";
import { COUNCIL_LOAN_KEY, useCouncilLoan } from "@/api/useCouncilLoan";
import { useLoanBook } from "@/api/useLoanBook";
import type { PendingOperation } from "@/api/pendingOperations";
import { ENV } from "@/lib/env";
import { pickChainWallet, useChainWallet } from "@/lib/chainWallet";
import { evmLoanRegistryConfig, evmPreflight } from "@/lib/evmPreflight";
import { findLoanEntry } from "@/lib/loanRoute";
import { sameChainAddress } from "@/lib/targetChains";

export type { RolloverStage };

export interface UseRolloverInput {
  loanId: number;
  newRateBps: number;
  newMaturity: number;
  chainId: number | null | undefined;
  mode: RelayMode;
}

export interface UseRolloverResult {
  mutate: (input: UseRolloverInput) => void;
  mutateAsync: (input: UseRolloverInput) => Promise<{ hash: string }>;
  isPending: boolean;
  isSuccess: boolean;
  error: Error | null;
  stage: RolloverStage | null;
  reset: () => void;
}

export function useRollover(): UseRolloverResult {
  const stellar = useStellarWallet();
  const evm = useEvmWallet();
  const [stage, setStage] = useState<RolloverStage | null>(null);
  const queryClient = useQueryClient();

  const mutation = useMutation<{ hash: string }, Error, UseRolloverInput>({
    mutationFn: async ({ loanId, newRateBps, newMaturity, chainId, mode }) => {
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
            "On-chain rollover is not configured for this environment.",
        });
        return rolloverEvmLoan({
          accessManager: config.accessManager,
          registry: config.registry,
          caller,
          chainId: evmChainId,
          loanId,
          newRateBps,
          newMaturity,
          mode,
          onStageChange: setStage,
        });
      }

      if (
        !ENV.STELLAR_LOAN_REGISTRY_ID ||
        !ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID
      ) {
        throw new Error(
          "On-chain rollover is not configured for this environment.",
        );
      }
      if (!stellar.isConnected || !stellar.address) {
        throw new Error("Stellar wallet not connected.");
      }

      return relayCouncilLoan({
        mode,
        call: { fn: "rollover", loanId, newRateBps, newMaturity },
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
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [COUNCIL_LOAN_KEY] });
      void queryClient.invalidateQueries({ queryKey: ["loan-book"] });
      void queryClient.invalidateQueries({ queryKey: ["loan-financials"] });
      void queryClient.invalidateQueries({ queryKey: ["loan-security"] });
    },
  });

  const reset = useCallback(() => {
    setStage(null);
    mutation.reset();
  }, [mutation]);

  return {
    mutate: mutation.mutate,
    mutateAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    error: mutation.error,
    stage,
    reset,
  };
}

interface RolloverTerms {
  newRateBps: number;
  newMaturity: number;
}

export function servedRolloverTerms(
  ops: ReadonlyArray<PendingOperation> | undefined,
  chainId: number,
  caller: string,
): RolloverTerms | null {
  const op = ops?.find(
    (o) =>
      o.target_kind === "loan_registry" &&
      o.function === "rollover" &&
      o.state !== "expired" &&
      sameChainAddress(chainId, o.caller, caller),
  );
  if (!op || !Array.isArray(op.args)) return null;
  const newRateBps = Number(op.args[1]) / 100;
  const newMaturity = Number(op.args[2]);
  return Number.isInteger(newRateBps) && Number.isInteger(newMaturity)
    ? { newRateBps, newMaturity }
    : null;
}

export interface RolloverCouncil {
  hidden: boolean;
  scheduleMode: boolean;
  scheduled: (RolloverTerms & { readyAt: number; remainingSec: number }) | null;
  submit: (terms: RolloverTerms) => Promise<void>;
  execute: () => void;
  mutation: UseRolloverResult;
}

export function useRolloverCouncil(
  chainId: number,
  loanId: number,
): RolloverCouncil {
  const { address } = useChainWallet(chainId);
  const loanBook = useLoanBook(chainId);
  const [justScheduled, setJustScheduled] = useState<RolloverTerms | null>(
    null,
  );
  const served = address
    ? servedRolloverTerms(
        findLoanEntry(loanBook.data?.loans, chainId, String(loanId))
          ?.pending_operations,
        chainId,
        address,
      )
    : null;
  const terms = served ?? justScheduled;
  const call = terms ? { fn: "rollover" as const, loanId, ...terms } : null;
  const council = useCouncilLoan(chainId, "rollover", call);
  const mutation = useRollover();

  const run = (t: RolloverTerms, mode: RelayMode) =>
    mutation.mutateAsync({ loanId, chainId, mode, ...t });

  return {
    hidden: council.action === "no-role",
    scheduleMode: council.action === "schedule",
    scheduled:
      terms && council.readyAt > 0
        ? {
            ...terms,
            readyAt: council.readyAt,
            remainingSec: council.remainingSec,
          }
        : null,
    submit: async (t) => {
      // Unresolved, failed or already-scheduled council state must not fall back to an immediate execute with new terms.
      if (council.action !== "schedule" && council.action !== "execute-now")
        throw new Error("Rollover action is not available yet.");
      const mode = council.action === "schedule" ? "schedule" : "execute";
      await run(t, mode);
      if (mode === "schedule") setJustScheduled(t);
    },
    execute: () => {
      if (!terms) return;
      void run(terms, "execute")
        .then(() => setJustScheduled(null))
        .catch(() => {});
    },
    mutation,
  };
}
