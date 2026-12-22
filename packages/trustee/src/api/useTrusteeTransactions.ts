// spec: docs/frontend/trustee-flows.md#transactions (hand-mirror of packages/api/src/routes/trustee_transactions.rs, #2843).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "./client";

export type TxStatus =
  | "not_on_chain"
  | "executed"
  | "failed"
  | "expired"
  | "unknown"
  | "abandoned";

export interface TargetCall {
  contract_address: string;
  function: string;
  args: Record<string, unknown>;
}

export interface TrusteeTransaction {
  chain_id: number;
  hash: string;
  unsigned_xdr: string;
  contract_address: string;
  function: string;
  args: Record<string, unknown>;
  target: TargetCall | null;
  description: string;
  known: boolean;
  initiator_email: string | null;
  initiator_role: string;
  created_at: string;
  valid_until: string | null;
  status: TxStatus;
  ledger: number | null;
  closed_at: string | null;
  signed_hash_mismatch: string | null;
  landed_hash: string | null;
  abandoned_by: string | null;
  abandoned_at: string | null;
}

export interface TrusteeEvmTransaction {
  record_id: string;
  chain_id: number;
  vault_address: string;
  contract_address: string;
  function: string;
  args: Record<string, unknown>;
  target: TargetCall | null;
  description: string;
  known: boolean;
  initiator_email: string | null;
  initiator_role: string;
  created_at: string;
  status: TxStatus;
  hash: string | null;
  /** Only when it differs from the landed `hash`. */
  reported_hash: string | null;
  block: number | null;
  closed_at: string | null;
  abandoned_by: string | null;
  abandoned_at: string | null;
}

export type TrusteeTransactionItem = TrusteeTransaction | TrusteeEvmTransaction;

export const isEvmTx = (
  t: TrusteeTransactionItem,
): t is TrusteeEvmTransaction => "record_id" in t;

export const txKey = (t: TrusteeTransactionItem) =>
  isEvmTx(t) ? t.record_id : `${t.chain_id}-${t.hash}`;

export const TX_PAGE_SIZE = 50;

export const isPartialHash = (hash: string) =>
  hash.trim() !== "" && !/^(0x)?[0-9a-f]{64}$/i.test(hash.trim());

export function useTrusteeTransactions(
  hash: string,
  status: string,
  page: number,
  chainId = "",
) {
  const params = new URLSearchParams({
    limit: String(TX_PAGE_SIZE + 1),
    offset: String(page * TX_PAGE_SIZE),
  });
  if (status) params.set("status", status);
  if (chainId) params.set("chain_id", chainId);
  if (hash.trim()) params.set("hash", hash.trim().toLowerCase());
  return useQuery<{ items: TrusteeTransactionItem[] }, Error>({
    enabled: !isPartialHash(hash),
    queryKey: ["trustee-transactions", params.toString()],
    queryFn: () => apiFetch(`/v1/trustee-transactions?${params.toString()}`),
  });
}

export function useAbandonTransaction() {
  const queryClient = useQueryClient();
  return useMutation<TrusteeTransactionItem, Error, TrusteeTransactionItem>({
    mutationFn: (tx) =>
      apiFetch(
        isEvmTx(tx)
          ? `/v1/trustee-evm-transactions/${tx.record_id}/abandon`
          : `/v1/trustee-transactions/${tx.chain_id}/${tx.hash}/abandon`,
        { method: "POST" },
      ),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["trustee-transactions"] }),
  });
}
