// spec: docs/product-specs/trustee-actions.md
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { readOperationSchedule } from "@pipeline/wallet-connect";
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

export const DEAD_STATUSES = ["failed", "rejected", "expired"];

type OperationArgs = Parameters<typeof readOperationSchedule>[0]["args"];

export class NotReadyError extends Error {
  readonly readyAt: number;
  constructor(readyAt: number) {
    super(
      `The Risk Council delay has not passed: the scheduled operation can be executed from ${new Date(readyAt * 1000).toISOString()}.`,
    );
    this.name = "NotReadyError";
    this.readyAt = readyAt;
  }
}

const COUNCIL_NOT_CONFIGURED =
  "On-chain Risk Council actions are not configured for this environment.";

// The AccessManager's ready time of the operation the RC vault scheduled with
// these params; 0 once it is executed, cancelled or expired.
export async function scheduledReadyAt(
  type: string,
  params: Record<string, unknown>,
  chainId: number,
  encodeArgs: (p: Record<string, unknown>) => OperationArgs,
): Promise<number> {
  const accessManagerId = ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID;
  const registryId = ENV.STELLAR_LOAN_REGISTRY_ID;
  if (!accessManagerId || !registryId) throw new Error(COUNCIL_NOT_CONFIGURED);
  const vaults = await apiFetch<TrusteeVault[]>("/v1/trustee/vaults");
  const caller = vaults.find(
    (v) => v.role === "risk_council" && v.chain_id === chainId,
  )?.vault_address;
  if (!caller) throw new Error("No Risk Council vault for this chain.");
  const { readyAt } = await readOperationSchedule({
    accessManagerId,
    caller,
    target: registryId,
    fn: type,
    args: encodeArgs(params),
    rpcUrl: ENV.STELLAR_RPC_URL,
    networkPassphrase: ENV.STELLAR_NETWORK_PASSPHRASE,
  });
  return readyAt;
}

/**
 * Sends a Risk Council call (`draw_loan`, `rollover`) as schedule, then
 * execute: once the caller's latest live action for it is a `done` schedule
 * whose operation is still pending on chain, it re-sends the scheduled params
 * with `mode: execute` (refusing before the ready time); otherwise it schedules.
 */
export async function sendCouncilCall(
  type: string,
  params: Record<string, unknown>,
  chainId: number | null | undefined,
  same: (p: Record<string, unknown>) => boolean,
  encodeArgs: (p: Record<string, unknown>) => OperationArgs,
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
      const { mode: _mode, ...scheduled } = latest.params;
      const readyAt = await scheduledReadyAt(
        type,
        scheduled,
        chainId,
        encodeArgs,
      );
      if (readyAt > Date.now() / 1000) throw new NotReadyError(readyAt);
      if (readyAt > 0) sent = { ...scheduled, mode: "execute" };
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

/**
 * Whether the caller holds a vault of `role` on this backend (Stellar) chain;
 * `null` while the vault list loads, on its error, or off a backend chain.
 */
export function useHoldsTrusteeRole(
  role: string,
  chainId: number | null | undefined,
): boolean | null {
  const enabled = chainId != null && isStellarTarget(chainId);
  const { data } = useQuery<TrusteeVault[], Error>({
    queryKey: ["trustee-vaults"],
    queryFn: () => apiFetch<TrusteeVault[]>("/v1/trustee/vaults"),
    enabled,
    staleTime: 60_000,
  });
  if (!enabled || !data) return null;
  return data.some((v) => v.role === role && v.chain_id === chainId);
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

export function useScheduledActions(chainId: number | null | undefined) {
  return useQuery<InFlightAction[], Error>({
    queryKey: ["trustee-actions", "scheduled", chainId],
    queryFn: () =>
      apiFetch<InFlightAction[]>(
        `/v1/trustee/actions/scheduled?chain_id=${chainId}`,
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
