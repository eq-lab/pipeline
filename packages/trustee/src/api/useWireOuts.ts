// spec: docs/frontend/trustee-flows.md#cash-management--bank-wire-outs
import { useCallback, useState } from "react";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  cancelWireOut,
  readCanCall,
  readEvmWireOutRecord,
  readEvmWireOutRecords,
  readWireOutRecord,
  settleWireOut,
  type CanCall,
  type EvmMinterCashCall,
  type EvmWireOutRecord,
  type RelayStage,
  type WireOutRecord,
} from "@pipeline/wallet-connect";
import { useStellarWallet } from "@/api/stellarWallet";
import { ENV } from "@/lib/env";
import { useActiveNetwork } from "@/lib/activeNetwork";
import { useChainWallet } from "@/lib/chainWallet";
import {
  evmMinterCashConfigured,
  readEvmMinterCashAccess,
  runEvmMinterCash,
} from "@/lib/evmMinterCash";

export type WireOutFn = "settle_wire_out" | "cancel_wire_out";

const EVM_FN = {
  settle_wire_out: "settleWireOut",
  cancel_wire_out: "cancelWireOut",
} as const;

const NOT_CONFIGURED =
  "Bank wire-out actions are not configured for this environment.";

function rpc() {
  return {
    rpcUrl: ENV.STELLAR_RPC_URL,
    networkPassphrase: ENV.STELLAR_NETWORK_PASSPHRASE,
  };
}

function configured(): boolean {
  return (
    !!ENV.STELLAR_YIELD_MINTER_ID && !!ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID
  );
}

export function wireOutRecordKey(minterId: string, id: number) {
  return ["minter-wire-out", minterId, id] as const;
}

export function fetchWireOutRecord(id: number): Promise<WireOutRecord> {
  return readWireOutRecord({
    minterId: ENV.STELLAR_YIELD_MINTER_ID,
    id,
    ...rpc(),
  });
}

/** PLUSD on Arbitrum One has 6 decimals (Stellar SAC PLUSD has 7). */
export const EVM_PLUSD_DECIMALS = 6;

export function evmWireOutsKey(minter: string) {
  return ["evm-minter-wire-outs", minter] as const;
}

function fromEvm(record: EvmWireOutRecord): WireOutRecord {
  // The 0bbec7b WireOut struct stores lp, status and amount only; the request
  // time and settle reference live in events, which this read does not scan.
  return { ...record, requestedAt: 0, refHash: "" };
}

export async function fetchEvmWireOutRecord(
  id: number,
): Promise<WireOutRecord> {
  return fromEvm(
    await readEvmWireOutRecord({ minter: ENV.EVM_MINTER_ADDRESS, id }),
  );
}

export function useEvmWireOutRecords(enabled: boolean, refetchMs: number) {
  return useQuery<WireOutRecord[], Error>({
    queryKey: evmWireOutsKey(ENV.EVM_MINTER_ADDRESS),
    enabled: enabled && !!ENV.EVM_MINTER_ADDRESS,
    refetchInterval: refetchMs,
    staleTime: 0,
    retry: false,
    queryFn: async () =>
      (await readEvmWireOutRecords({ minter: ENV.EVM_MINTER_ADDRESS })).map(
        fromEvm,
      ),
  });
}

export function useWireOutRecords(ids: number[], enabled = true) {
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: wireOutRecordKey(ENV.STELLAR_YIELD_MINTER_ID, id),
      queryFn: () => fetchWireOutRecord(id),
      enabled: enabled && !!ENV.STELLAR_YIELD_MINTER_ID,
      staleTime: 0,
      retry: false,
    })),
  });
}

export function useWireOutAccess(fn: WireOutFn, enabled: boolean) {
  const evm = useActiveNetwork() === "evm";
  const { address } = useChainWallet(evm ? ENV.EVM_CHAIN_ID : null);
  const ready = evm ? evmMinterCashConfigured() : configured();
  return useQuery<CanCall, Error>({
    queryKey: ["wire-out-access", address, fn],
    enabled: enabled && !!address && ready,
    staleTime: 30_000,
    retry: false,
    queryFn: () => {
      if (!ready) throw new Error(NOT_CONFIGURED);
      if (evm) return readEvmMinterCashAccess(address!, EVM_FN[fn]);
      return readCanCall({
        accessManagerId: ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID,
        caller: address!,
        target: ENV.STELLAR_YIELD_MINTER_ID,
        fn,
        ...rpc(),
      });
    },
  });
}

export interface SettleWireOutInput {
  id: number;
  amountRaw: string;
  valueDate: number;
  refHash: string;
}

export interface CancelWireOutInput {
  id: number;
}

export interface UseWireOutMutationResult<I> {
  mutateAsync: (input: I) => Promise<{ hash: string }>;
  isPending: boolean;
  error: Error | null;
  stage: RelayStage | null;
  reset: () => void;
}

function useWireOutMutation<I extends { id: number }>(
  run: (
    input: I,
    ctx: {
      caller: string;
      signTransaction: Parameters<typeof settleWireOut>[0]["signTransaction"];
      onStageChange: (stage: RelayStage) => void;
    },
  ) => Promise<{ hash: string }>,
  evmCall: (input: I) => EvmMinterCashCall,
): UseWireOutMutationResult<I> {
  const { address, isConnected, signTransaction } = useStellarWallet();
  const evm = useActiveNetwork() === "evm";
  const evmWallet = useChainWallet(ENV.EVM_CHAIN_ID);
  const [stage, setStage] = useState<RelayStage | null>(null);
  const queryClient = useQueryClient();

  const mutation = useMutation<{ hash: string }, Error, I>({
    mutationFn: async (input) => {
      setStage(null);
      if (evm) {
        return runEvmMinterCash(
          evmWallet,
          evmCall(input),
          NOT_CONFIGURED,
          setStage,
        );
      }
      if (!configured()) throw new Error(NOT_CONFIGURED);
      if (!isConnected || !address) {
        throw new Error("Stellar wallet not connected.");
      }
      return run(input, {
        caller: address,
        signTransaction,
        onStageChange: setStage,
      });
    },
    onSettled: () => setStage(null),
    onSuccess: (_result, { id }) => {
      void queryClient.invalidateQueries({ queryKey: ["cash-book"] });
      void queryClient.invalidateQueries({
        queryKey: evmWireOutsKey(ENV.EVM_MINTER_ADDRESS),
      });
      void queryClient.invalidateQueries({
        queryKey: wireOutRecordKey(ENV.STELLAR_YIELD_MINTER_ID, id),
      });
    },
  });

  const reset = useCallback(() => {
    setStage(null);
    mutation.reset();
  }, [mutation]);

  return {
    mutateAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    error: mutation.error,
    stage,
    reset,
  };
}

export function useSettleWireOut(): UseWireOutMutationResult<SettleWireOutInput> {
  return useWireOutMutation<SettleWireOutInput>(
    (
      { id, amountRaw, valueDate, refHash },
      { caller, signTransaction, onStageChange },
    ) =>
      settleWireOut({
        accessManagerId: ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID,
        minterId: ENV.STELLAR_YIELD_MINTER_ID,
        caller,
        id,
        amountRaw,
        valueDate,
        refHash,
        signTransaction,
        onStageChange,
        ...rpc(),
      }),
    ({ refHash, ...input }) => ({
      fn: "settleWireOut",
      ...input,
      refHash: refHash.startsWith("0x") ? refHash : `0x${refHash}`,
    }),
  );
}

export function useCancelWireOut(): UseWireOutMutationResult<CancelWireOutInput> {
  return useWireOutMutation<CancelWireOutInput>(
    ({ id }, { caller, signTransaction, onStageChange }) =>
      cancelWireOut({
        accessManagerId: ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID,
        minterId: ENV.STELLAR_YIELD_MINTER_ID,
        caller,
        id,
        signTransaction,
        onStageChange,
        ...rpc(),
      }),
    ({ id }) => ({ fn: "cancelWireOut", id }),
  );
}
