// spec: docs/frontend/trustee-flows.md#cash-management--conversions-and-bank-charges
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  readMinterPaused,
  readMinterPoolState,
  readMinterRamp,
  type MinterPoolState,
  type MinterRamp,
  type RampDirection,
} from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import { sendForApproval, type SentOrHash } from "./useTrusteeActions";

export type ConversionFn = "open_ramp" | "close_ramp" | "record_expense";

const NOT_CONFIGURED =
  "Conversion and bank-charge actions are not configured for this environment.";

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

export function minterRampKey(minterId: string, id: number) {
  return ["minter-ramp", minterId, id] as const;
}

export function minterPoolStateKey(minterId: string) {
  return ["minter-pool-state", minterId] as const;
}

export function minterPausedKey(minterId: string) {
  return ["minter-paused", minterId] as const;
}

export function fetchMinterRamp(id: number): Promise<MinterRamp> {
  return readMinterRamp({
    minterId: ENV.STELLAR_YIELD_MINTER_ID,
    id,
    ...rpc(),
  });
}

export function fetchMinterPaused(): Promise<boolean> {
  return readMinterPaused({ minterId: ENV.STELLAR_YIELD_MINTER_ID, ...rpc() });
}

export function useMinterRamps(ids: number[], enabled = true) {
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: minterRampKey(ENV.STELLAR_YIELD_MINTER_ID, id),
      queryFn: () => fetchMinterRamp(id),
      enabled: enabled && !!ENV.STELLAR_YIELD_MINTER_ID,
      staleTime: 0,
      retry: false,
    })),
  });
}

export function useMinterPoolState(enabled: boolean) {
  return useQuery<MinterPoolState, Error>({
    queryKey: minterPoolStateKey(ENV.STELLAR_YIELD_MINTER_ID),
    enabled: enabled && !!ENV.STELLAR_YIELD_MINTER_ID,
    refetchInterval: 30_000,
    retry: false,
    queryFn: () =>
      readMinterPoolState({ minterId: ENV.STELLAR_YIELD_MINTER_ID, ...rpc() }),
  });
}

export function useMinterPaused(enabled: boolean) {
  return useQuery<boolean, Error>({
    queryKey: minterPausedKey(ENV.STELLAR_YIELD_MINTER_ID),
    enabled: enabled && !!ENV.STELLAR_YIELD_MINTER_ID,
    staleTime: 30_000,
    retry: false,
    queryFn: fetchMinterPaused,
  });
}

export interface OpenRampInput {
  direction: RampDirection;
  amountRaw: string;
  refHash: string;
}

export interface CloseRampInput {
  id: number;
  receivedRaw: string;
  refHash: string;
}

export interface RecordExpenseInput {
  deltaRaw: string;
  valueDate: number;
  refHash: string;
}

export interface UseConversionMutationResult<I> {
  mutateAsync: (input: I) => Promise<SentOrHash>;
  isPending: boolean;
  error: Error | null;
  reset: () => void;
}

function useConversionMutation<I>(
  rampId: (input: I) => number | null,
  asAction: (input: I) => [ConversionFn, Record<string, unknown>],
): UseConversionMutationResult<I> {
  const queryClient = useQueryClient();

  const mutation = useMutation<SentOrHash, Error, I>({
    mutationFn: async (input) => {
      if (!configured()) throw new Error(NOT_CONFIGURED);
      return sendForApproval(...asAction(input));
    },
    onSuccess: (_result, input) => {
      void queryClient.invalidateQueries({ queryKey: ["cash-book"] });
      void queryClient.invalidateQueries({
        queryKey: minterPoolStateKey(ENV.STELLAR_YIELD_MINTER_ID),
      });
      const id = rampId(input);
      if (id !== null) {
        void queryClient.invalidateQueries({
          queryKey: minterRampKey(ENV.STELLAR_YIELD_MINTER_ID, id),
        });
      }
    },
  });

  return {
    mutateAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    error: mutation.error,
    reset: mutation.reset,
  };
}

export function useOpenRamp(): UseConversionMutationResult<OpenRampInput> {
  return useConversionMutation<OpenRampInput>(
    () => null,
    ({ direction, amountRaw, refHash }) => [
      "open_ramp",
      { direction, amount: amountRaw, ref_hash: refHash },
    ],
  );
}

export function useCloseRamp(): UseConversionMutationResult<CloseRampInput> {
  return useConversionMutation<CloseRampInput>(
    ({ id }) => id,
    ({ id, receivedRaw, refHash }) => [
      "close_ramp",
      { id, received: receivedRaw, ref_hash: refHash },
    ],
  );
}

export function useRecordExpense(): UseConversionMutationResult<RecordExpenseInput> {
  return useConversionMutation<RecordExpenseInput>(
    () => null,
    ({ deltaRaw, valueDate, refHash }) => [
      "record_expense",
      { delta: deltaRaw, value_date: valueDate, ref_hash: refHash },
    ],
  );
}
