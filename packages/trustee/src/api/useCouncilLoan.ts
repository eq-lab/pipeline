// spec: docs/frontend/trustee-flows.md#risk-council-draw-and-rollover-2713
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  readCanCall,
  readCouncilLoanSchedule,
  type CanCall,
  type CouncilLoanCall,
  type OperationSchedule,
} from "@pipeline/wallet-connect";
import { accessAction, type AccessAction } from "@/lib/accessManagerAction";
import { useChainWallet } from "@/lib/chainWallet";
import { ENV } from "@/lib/env";
import { isStellarTarget } from "@/lib/targetChains";

export const COUNCIL_LOAN_KEY = "council-loan";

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

export function useCouncilLoan(
  chainId: number | null | undefined,
  fn: CouncilLoanCall["fn"],
  call: CouncilLoanCall | null,
): CouncilLoanView {
  const stellar = isStellarTarget(chainId);
  const { address } = useChainWallet(chainId);
  const query = useQuery<
    { canCall: CanCall; schedule: OperationSchedule | null },
    Error
  >({
    queryKey: [COUNCIL_LOAN_KEY, chainId, address, fn, JSON.stringify(call)],
    enabled: stellar && !!address,
    staleTime: 5_000,
    retry: false,
    queryFn: async () => {
      const accessManagerId = ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID;
      const registryId = ENV.STELLAR_LOAN_REGISTRY_ID;
      if (!accessManagerId || !registryId || !address) {
        throw new Error(
          "On-chain Risk Council actions are not configured for this environment.",
        );
      }
      const base = {
        accessManagerId,
        caller: address,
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
    },
  });
  const readyAt = query.data?.schedule?.readyAt ?? 0;
  const now = useNowSec(readyAt);
  const action = stellar
    ? accessAction(
        query.data?.canCall,
        query.data && (query.data.schedule ?? { operationId: "", readyAt: 0 }),
      )
    : "execute-now";
  const waitingReason =
    action !== null
      ? null
      : !address
        ? "Connect your Risk Council wallet."
        : query.error
          ? "Could not verify this wallet's Risk Council role."
          : "Checking this wallet's permissions…";
  return {
    action,
    waitingReason,
    readyAt,
    remainingSec: Math.max(0, Math.ceil(readyAt - now)),
    loaded: !stellar || query.isSuccess,
  };
}
