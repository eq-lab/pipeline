// spec: docs/frontend/trustee-flows.md#cash-management--bank-wire-outs
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import {
  readWireOutRecord,
  type WireOutRecord,
} from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import { sendForApproval, type SentOrHash } from "./useTrusteeActions";

export type WireOutFn = "settle_wire_out" | "cancel_wire_out";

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
  mutateAsync: (input: I) => Promise<SentOrHash>;
  isPending: boolean;
  error: Error | null;
  reset: () => void;
}

function useWireOutMutation<I extends { id: number }>(
  asAction: (input: I) => [WireOutFn, Record<string, unknown>],
): UseWireOutMutationResult<I> {
  const queryClient = useQueryClient();

  const mutation = useMutation<SentOrHash, Error, I>({
    mutationFn: async (input) => {
      if (!configured()) throw new Error(NOT_CONFIGURED);
      return sendForApproval(...asAction(input));
    },
    onSuccess: (_result, { id }) => {
      void queryClient.invalidateQueries({ queryKey: ["cash-book"] });
      void queryClient.invalidateQueries({
        queryKey: wireOutRecordKey(ENV.STELLAR_YIELD_MINTER_ID, id),
      });
    },
  });

  return {
    mutateAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    error: mutation.error,
    reset: mutation.reset,
  };
}

export function useSettleWireOut(): UseWireOutMutationResult<SettleWireOutInput> {
  return useWireOutMutation<SettleWireOutInput>(
    ({ id, amountRaw, valueDate, refHash }) => [
      "settle_wire_out",
      { id, amount: amountRaw, value_date: valueDate, ref_hash: refHash },
    ],
  );
}

export function useCancelWireOut(): UseWireOutMutationResult<CancelWireOutInput> {
  return useWireOutMutation<CancelWireOutInput>(({ id }) => [
    "cancel_wire_out",
    { id },
  ]);
}
