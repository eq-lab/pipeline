// spec: docs/frontend/trustee-flows.md#risk-council-draw-and-rollover-2713
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  evmCouncilLoanSelector,
  readCanCall,
  readCouncilLoanSchedule,
  readEvmCanCall,
  readEvmCouncilLoanSchedule,
  type CanCall,
  type CouncilLoanCall,
  type OperationSchedule,
} from "@pipeline/wallet-connect";
import {
  accessAction,
  EXPIRATION_SECONDS,
  type AccessAction,
} from "@/lib/accessManagerAction";
import { useChainWallet } from "@/lib/chainWallet";
import { ENV } from "@/lib/env";
import { isStellarTarget, riskCouncilChainReason } from "@/lib/targetChains";

export const COUNCIL_LOAN_KEY = "council-loan";

const NOT_CONFIGURED =
  "On-chain Risk Council actions are not configured for this environment.";

export interface CouncilLoanView {
  action: AccessAction | null;
  waitingReason: string | null;
  readyAt: number;
  remainingSec: number;
  loaded: boolean;
}

export function useNowSec(readyAt: number, expiresAt = 0): number {
  const [now, setNow] = useState(() => Date.now() / 1000);
  const waiting = readyAt > now;
  const untilExpiry = !waiting && expiresAt > now ? expiresAt - now : 0;
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(id);
  }, [waiting]);
  useEffect(() => {
    if (untilExpiry <= 0) return;
    const id = setTimeout(
      () => setNow(Date.now() / 1000),
      Math.ceil(untilExpiry * 1000),
    );
    return () => clearTimeout(id);
  }, [untilExpiry]);
  return now;
}

export interface ScheduledOperationView {
  action: AccessAction | null;
  readyAt: number;
  remainingSec: number;
  expired: boolean;
}

export function useScheduledOperation(
  canCall: CanCall | undefined,
  found: OperationSchedule | undefined,
): ScheduledOperationView {
  const readyAt = found?.readyAt ?? 0;
  const expiresAt = readyAt > 0 ? readyAt + EXPIRATION_SECONDS : 0;
  const now = useNowSec(readyAt, expiresAt);
  const expired = readyAt > 0 && now >= expiresAt;
  return {
    action: accessAction(
      canCall,
      expired && found ? { ...found, readyAt: 0 } : found,
    ),
    readyAt,
    remainingSec: Math.max(0, Math.ceil(readyAt - now)),
    expired,
  };
}

async function readCouncilLoanAccess(
  chainId: number | null | undefined,
  fn: CouncilLoanCall["fn"],
  call: CouncilLoanCall | null,
  caller: string,
): Promise<{ canCall: CanCall; schedule: OperationSchedule | null }> {
  if (!isStellarTarget(chainId)) {
    const accessManager = ENV.EVM_ACCESS_MANAGER_ADDRESS;
    const registry = ENV.EVM_LOAN_REGISTRY_ADDRESS;
    if (!accessManager || !registry) throw new Error(NOT_CONFIGURED);
    const canCall = await readEvmCanCall({
      accessManager,
      caller,
      target: registry,
      selector: evmCouncilLoanSelector(fn),
    });
    const delayed = !canCall.immediate && canCall.delay > 0;
    const schedule =
      delayed && call
        ? await readEvmCouncilLoanSchedule({
            accessManager,
            registry,
            caller,
            call,
          })
        : null;
    return { canCall, schedule };
  }
  const accessManagerId = ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID;
  const registryId = ENV.STELLAR_LOAN_REGISTRY_ID;
  if (!accessManagerId || !registryId) throw new Error(NOT_CONFIGURED);
  const base = {
    accessManagerId,
    caller,
    rpcUrl: ENV.STELLAR_RPC_URL,
    networkPassphrase: ENV.STELLAR_NETWORK_PASSPHRASE,
  };
  const canCall = await readCanCall({ ...base, target: registryId, fn });
  const delayed = !canCall.immediate && canCall.delay > 0;
  const schedule =
    delayed && call
      ? await readCouncilLoanSchedule({ ...base, registryId, call })
      : null;
  return { canCall, schedule };
}

export function useCouncilLoan(
  chainId: number | null | undefined,
  fn: CouncilLoanCall["fn"],
  call: CouncilLoanCall | null,
): CouncilLoanView {
  const { address } = useChainWallet(chainId);
  const query = useQuery<
    { canCall: CanCall; schedule: OperationSchedule | null },
    Error
  >({
    queryKey: [COUNCIL_LOAN_KEY, chainId, address, fn, JSON.stringify(call)],
    enabled: riskCouncilChainReason(chainId) === null && !!address,
    staleTime: 5_000,
    retry: false,
    queryFn: () => readCouncilLoanAccess(chainId, fn, call, address as string),
  });
  const view = useScheduledOperation(
    query.data?.canCall,
    query.data && (query.data.schedule ?? { operationId: "", readyAt: 0 }),
  );
  const waitingReason =
    view.action !== null
      ? null
      : !address
        ? "Connect your Risk Council wallet."
        : query.error
          ? "Could not verify this wallet's Risk Council role."
          : "Checking this wallet's permissions…";
  return {
    action: view.action,
    waitingReason,
    readyAt: view.expired ? 0 : view.readyAt,
    remainingSec: view.remainingSec,
    loaded: query.isSuccess,
  };
}
