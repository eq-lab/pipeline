// spec: docs/product-specs/trustee-actions.md
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ENV } from "@/lib/env";
import { isStellarTarget } from "@/lib/targetChains";
import { apiFetch } from "./client";

export interface TrusteeAction {
  id: string;
  chain_id: number;
  type: string;
  params: Record<string, unknown>;
  role: string;
  status: string;
  fordefi_tx_id: string | null;
  tx_hash: string | null;
  error: string | null;
  rebuild_of: string | null;
  created_at: string;
  updated_at: string;
}

export interface SentOrHash {
  hash: string;
  action?: TrusteeAction;
}

export interface SubmitTrusteeActionInput {
  chain_id: number;
  type: string;
  params: Record<string, unknown>;
  idempotency_key: string;
}

export const FORDEFI_APP_URL = "https://app.fordefi.com";

export function fordefiLink(action: TrusteeAction): string {
  return action.fordefi_tx_id
    ? `${FORDEFI_APP_URL}/transactions/${action.fordefi_tx_id}`
    : FORDEFI_APP_URL;
}

export function submitTrusteeAction(
  input: SubmitTrusteeActionInput,
): Promise<TrusteeAction> {
  return apiFetch<TrusteeAction>("/v1/trustee/actions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export const NOT_SUPPORTED_VIA_BACKEND =
  "Not supported via backend: the trustee app sends Stellar actions only.";

export async function sendForApproval(
  type: string,
  params: Record<string, unknown>,
  chainId: number | null | undefined = ENV.STELLAR_CHAIN_ID,
): Promise<{ hash: string; action: TrusteeAction }> {
  if (chainId == null || !isStellarTarget(chainId)) {
    throw new Error(NOT_SUPPORTED_VIA_BACKEND);
  }
  const action = await submitTrusteeAction({
    chain_id: chainId,
    type,
    params,
    idempotency_key: crypto.randomUUID(),
  });
  return { hash: "", action };
}

const DEAD_STATUSES = ["failed", "rejected", "expired"];

export async function sendCouncilCall(
  type: string,
  params: Record<string, unknown>,
  chainId: number | null | undefined,
  same: (p: Record<string, unknown>) => boolean,
): Promise<{ hash: string; action: TrusteeAction }> {
  let sent = { ...params, mode: "schedule" };
  if (chainId != null && isStellarTarget(chainId)) {
    const actions = await apiFetch<TrusteeAction[]>("/v1/trustee/actions");
    const latest = actions
      .filter(
        (a) =>
          a.type === type &&
          a.chain_id === chainId &&
          !DEAD_STATUSES.includes(a.status) &&
          same(a.params),
      )
      .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    if (latest?.params.mode === "schedule" && latest.status === "done") {
      sent = { ...latest.params, mode: "execute" };
    }
  }
  return sendForApproval(type, sent, chainId);
}

export function useRebuildTrusteeAction() {
  const queryClient = useQueryClient();
  return useMutation<TrusteeAction, Error, string>({
    mutationFn: (id) =>
      apiFetch<TrusteeAction>(`/v1/trustee/actions/${id}/rebuild`, {
        method: "POST",
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["trustee-actions"] }),
  });
}

export interface TrusteeVault {
  role: string;
  chain_id: number;
  vault_address: string;
}

export function useTrusteeVaultAddress(
  role: string,
  chainId: number | null | undefined,
  enabled: boolean,
): string | undefined {
  const { data } = useQuery<TrusteeVault[], Error>({
    queryKey: ["trustee-vaults"],
    queryFn: () => apiFetch<TrusteeVault[]>("/v1/trustee/vaults"),
    enabled,
    staleTime: 60_000,
  });
  return enabled
    ? data?.find((v) => v.role === role && v.chain_id === chainId)
        ?.vault_address
    : undefined;
}

export function useTrusteeActions(enabled = true) {
  return useQuery<TrusteeAction[], Error>({
    queryKey: ["trustee-actions"],
    queryFn: () => apiFetch<TrusteeAction[]>("/v1/trustee/actions"),
    enabled,
    refetchInterval: 15_000,
  });
}

export type InFlightAction = Pick<
  TrusteeAction,
  "id" | "chain_id" | "type" | "params" | "role" | "status" | "created_at"
>;

export function useInFlightActions(chainId: number | null | undefined) {
  return useQuery<InFlightAction[], Error>({
    queryKey: ["trustee-actions", "in-flight", chainId],
    queryFn: () =>
      apiFetch<InFlightAction[]>(
        `/v1/trustee/actions/in-flight?chain_id=${chainId}`,
      ),
    enabled: chainId != null && isStellarTarget(chainId),
    refetchInterval: 15_000,
  });
}

export function useLatestAction(
  sent: TrusteeAction | null | undefined,
): TrusteeAction | null {
  const { data } = useTrusteeActions(sent != null);
  if (sent == null) return null;
  return data?.find((a) => a.id === sent.id) ?? sent;
}
