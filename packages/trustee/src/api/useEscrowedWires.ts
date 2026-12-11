// spec: docs/frontend/trustee-flows.md#cash-management--escrowed-wires
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  readMinterPlusdId,
  readMinterWireIn,
  type MinterWireIn,
} from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import { sendForApproval, type SentOrHash } from "./useTrusteeActions";

export type WireEscrowFn = "assign_wire_in" | "return_wire_in";

const NOT_CONFIGURED =
  "Escrowed-wire actions are not configured for this environment.";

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

export function minterWireInKey(minterId: string, id: number) {
  return ["minter-wire-in", minterId, id] as const;
}

export function fetchMinterWireIn(id: number): Promise<MinterWireIn> {
  return readMinterWireIn({
    minterId: ENV.STELLAR_YIELD_MINTER_ID,
    id,
    ...rpc(),
  });
}

export function useMinterWireIns(ids: number[], enabled = true) {
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: minterWireInKey(ENV.STELLAR_YIELD_MINTER_ID, id),
      queryFn: () => fetchMinterWireIn(id),
      enabled: enabled && !!ENV.STELLAR_YIELD_MINTER_ID,
      staleTime: 0,
      retry: false,
    })),
  });
}

export function minterPlusdQuery(minterId: string) {
  return {
    queryKey: ["minter-plusd", minterId] as const,
    queryFn: () => readMinterPlusdId({ minterId, ...rpc() }),
    staleTime: Infinity,
  };
}

export function ensureMinterPlusdId(queryClient: QueryClient): Promise<string> {
  if (!ENV.STELLAR_YIELD_MINTER_ID) throw new Error(NOT_CONFIGURED);
  return queryClient.ensureQueryData(
    minterPlusdQuery(ENV.STELLAR_YIELD_MINTER_ID),
  );
}

export function useMinterPlusdId(enabled = true) {
  return useQuery<string, Error>({
    ...minterPlusdQuery(ENV.STELLAR_YIELD_MINTER_ID),
    enabled: enabled && !!ENV.STELLAR_YIELD_MINTER_ID,
    retry: false,
  });
}

export interface AssignWireInput {
  id: number;
  receiver: string;
}

export interface ReturnWireInput {
  id: number;
  refHash: string;
}

export interface UseWireEscrowMutationResult<I> {
  mutateAsync: (input: I) => Promise<SentOrHash>;
  isPending: boolean;
  error: Error | null;
  reset: () => void;
}

function useWireEscrowMutation<I extends { id: number }>(
  asAction: (input: I) => [WireEscrowFn, Record<string, unknown>],
): UseWireEscrowMutationResult<I> {
  const queryClient = useQueryClient();

  const mutation = useMutation<SentOrHash, Error, I>({
    mutationFn: async (input) => {
      if (!configured()) throw new Error(NOT_CONFIGURED);
      return sendForApproval(...asAction(input));
    },
    onSuccess: (_result, { id }) => {
      void queryClient.invalidateQueries({ queryKey: ["cash-book"] });
      void queryClient.invalidateQueries({
        queryKey: minterWireInKey(ENV.STELLAR_YIELD_MINTER_ID, id),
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

export function useAssignWireIn(): UseWireEscrowMutationResult<AssignWireInput> {
  return useWireEscrowMutation<AssignWireInput>(({ id, receiver }) => [
    "assign_wire_in",
    { id, receiver },
  ]);
}

export function useReturnWireIn(): UseWireEscrowMutationResult<ReturnWireInput> {
  return useWireEscrowMutation<ReturnWireInput>(({ id, refHash }) => [
    "return_wire_in",
    { id, ref_hash: refHash },
  ]);
}
