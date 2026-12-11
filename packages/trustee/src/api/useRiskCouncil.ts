// spec: docs/frontend/trustee-flows.md#risk-council-actions
import { useCallback, useEffect, useRef } from "react";
import {
  queryOptions,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  decodeReverseRepayArgs,
  decodeRiskCouncilCall,
  readCanCall,
  reverseRepayRefHash,
  readEvmLoanChainState,
  readEvmLoanMoney,
  readEvmSecurityInspectors,
  readEvmSecurityTermsShape,
  readLoanChainState,
  readLoanMoney,
  readRiskCouncilSchedule,
  readSecurityInspectors,
  readSecurityRegistrySchedule,
  readStellarSecurityTermsShape,
  type CanCall,
  type EvmSecurityTermsShape,
  type LoanChainState,
  type LoanMoney,
  type OperationSchedule,
  type RelayMode,
  type ReverseRepayArgs,
  type RiskCouncilCall,
  type RiskCouncilClosureReason,
  type SecurityRegistryCall,
  type SecurityTermsShape,
} from "@pipeline/wallet-connect";
import type { PendingTargetKind } from "@/api/pendingOperations";
import {
  NOT_SUPPORTED_VIA_BACKEND,
  submitTrusteeAction,
  useInFlightActions,
  useScheduledActions,
  useTrusteeActions,
  useTrusteeVaultAddress,
  type InFlightAction,
  type TrusteeAction,
} from "@/api/useTrusteeActions";
import { councilCallOf, securityActionOf } from "@/lib/securityActions";
import { ENV } from "@/lib/env";
import {
  isStellarTarget,
  riskCouncilChainReason,
  sameChainAddress,
} from "@/lib/targetChains";
import {
  councilTarget,
  riskCouncilCallKey,
  type CouncilCall,
  type CouncilTarget,
} from "@/lib/riskCouncilOps";

export type {
  CouncilCall,
  RiskCouncilCall,
  RiskCouncilClosureReason,
  SecurityRegistryCall,
};

export interface RiskCouncilAccess {
  canCall: CanCall;
  schedule: OperationSchedule | null;
}

export interface RiskCouncilRelayInput {
  mode: RelayMode;
  call: CouncilCall;
  chainId: number;
  loanId?: number;
}

export class PendingArgsMismatchError extends Error {
  constructor() {
    super("The served arguments do not match the scheduled operation.");
    this.name = "PendingArgsMismatchError";
  }
}

export class NoLongerScheduledError extends Error {
  constructor() {
    super("The operation is no longer scheduled.");
    this.name = "NoLongerScheduledError";
  }
}

export class PendingTargetMismatchError extends Error {
  readonly target: string;
  constructor(target: string) {
    super("The operation targets another registry than this console.");
    this.name = "PendingTargetMismatchError";
    this.target = target;
  }
}

export class RegistryPausedError extends Error {
  constructor() {
    super("The registry is paused. Executing is blocked until it resumes.");
    this.name = "RegistryPausedError";
  }
}

export interface PendingOperationExecuteInput {
  chainId: number;
  operationId: string;
  caller: string;
  target: string;
  expectedTarget: string;
  paused: boolean;
  fn: string;
  argsXdr: string | null;
  calldata: string | null;
  targetKind: PendingTargetKind;
}

export interface RiskCouncilLoanState {
  chain: LoanChainState;
  money: LoanMoney;
}

const NOT_CONFIGURED =
  "On-chain Risk Council actions are not configured for this environment.";
export const SECURITY_NOT_CONFIGURED =
  "On-chain SecurityRegistry actions are not configured for this environment.";

function chainConfig() {
  return {
    rpcUrl: ENV.STELLAR_RPC_URL,
    networkPassphrase: ENV.STELLAR_NETWORK_PASSPHRASE,
  };
}

function riskCouncilConfig(target: CouncilTarget = "loan_registry") {
  const accessManagerId = ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID;
  const registryId =
    target === "security_registry"
      ? ENV.STELLAR_SECURITY_REGISTRY_ID
      : ENV.STELLAR_LOAN_REGISTRY_ID;
  if (!accessManagerId || !registryId) return null;
  return { accessManagerId, registryId, ...chainConfig() };
}

export function evmSecurityTermsShapeQuery() {
  return queryOptions<EvmSecurityTermsShape, Error>({
    queryKey: ["evm-security-terms-shape", ENV.EVM_SECURITY_REGISTRY_ADDRESS],
    queryFn: () => {
      const registry = ENV.EVM_SECURITY_REGISTRY_ADDRESS;
      if (!registry) throw new Error(SECURITY_NOT_CONFIGURED);
      return readEvmSecurityTermsShape({ registry });
    },
    staleTime: Infinity,
    gcTime: Infinity,
    retry: 2,
  });
}

function stellarSecurityTermsShapeQuery() {
  return queryOptions<SecurityTermsShape, Error>({
    queryKey: [
      "stellar-security-terms-shape",
      ENV.STELLAR_SECURITY_REGISTRY_ID,
    ],
    queryFn: () => {
      const registryId = ENV.STELLAR_SECURITY_REGISTRY_ID;
      if (!registryId) throw new Error(SECURITY_NOT_CONFIGURED);
      return readStellarSecurityTermsShape({
        registryId,
        rpcUrl: ENV.STELLAR_RPC_URL,
      });
    },
    staleTime: Infinity,
    gcTime: Infinity,
    retry: 2,
  });
}

export function useSecurityTermsShape(chainId: number | null | undefined) {
  return useQuery({
    ...(isStellarTarget(chainId)
      ? stellarSecurityTermsShapeQuery()
      : evmSecurityTermsShapeQuery()),
    enabled: riskCouncilChainReason(chainId) === null,
  });
}

function notConfiguredFor(target: CouncilTarget): string {
  return target === "security_registry"
    ? SECURITY_NOT_CONFIGURED
    : NOT_CONFIGURED;
}

function readScheduleFor(
  call: CouncilCall,
  params: {
    accessManagerId: string;
    registryId: string;
    caller: string;
    rpcUrl: string;
    networkPassphrase: string;
  },
): Promise<OperationSchedule> {
  return councilTarget(call) === "security_registry"
    ? readSecurityRegistrySchedule({
        call: call as SecurityRegistryCall,
        ...params,
      })
    : readRiskCouncilSchedule({ call: call as RiskCouncilCall, ...params });
}

function backendChain(chainId: number | null | undefined): chainId is number {
  return chainId != null && isStellarTarget(chainId);
}

export function useCouncilVault(chainId: number | null | undefined) {
  return useTrusteeVaultAddress("risk_council", chainId, backendChain(chainId));
}

const IN_FLIGHT = [
  "queued",
  "creating",
  "waiting_approval",
  "signed",
  "submitted",
];

// The action this hook sent stays in flight until the polled list shows it in
// a terminal status; before the list refetches it, its submit status is used.
function useInFlightCouncilActions(
  chainId: number | null | undefined,
  sent: TrusteeAction | null | undefined,
): {
  activeActions: InFlightAction[];
  sentInFlight: boolean;
  sentConfirmed: boolean;
} {
  const queryClient = useQueryClient();
  const { data } = useTrusteeActions(sent != null);
  const { data: active } = useInFlightActions(chainId);
  const actions = data ?? [];
  const latest =
    sent == null ? undefined : actions.find((a) => a.id === sent.id);
  const sentStatus = sent == null ? null : (latest ?? sent).status;
  const sentInFlight = sentStatus != null && IN_FLIGHT.includes(sentStatus);
  const sentId = sent?.id;
  // Leaving flight (confirmed) must refresh the data rows are derived from, or
  // an executed operation keeps an enabled Execute until the next refetch.
  const wasInFlight = useRef(false);
  useEffect(() => {
    if (wasInFlight.current && !sentInFlight)
      invalidateRiskCouncil(queryClient);
    wasInFlight.current = sentInFlight;
  }, [sentInFlight, sentId, queryClient]);
  return {
    activeActions: active ?? [],
    sentInFlight,
    sentConfirmed: sentStatus === "confirmed",
  };
}

function submitCouncilAction(
  chainId: number,
  mode: RelayMode,
  call: RiskCouncilCall,
): Promise<TrusteeAction> {
  const params: Record<string, unknown> = { mode, loan_id: call.loanId };
  switch (call.fn) {
    case "amend_economics":
      Object.assign(params, {
        rate_bps: call.rateBps,
        maturity: call.maturity,
      });
      break;
    case "adjust_interest":
      Object.assign(params, {
        delta: call.delta,
        reason_hash: call.reasonHash,
      });
      break;
    case "write_down":
      params.amount = call.amount;
      break;
    case "close_defaulted":
      params.reason = call.reason;
      break;
  }
  return submitTrusteeAction({
    chain_id: chainId,
    type: call.fn,
    params,
    idempotency_key: crypto.randomUUID(),
  });
}

function submitReverseRepay(
  chainId: number,
  mode: RelayMode,
  { loanId, repaymentId, refHash }: ReverseRepayArgs,
): Promise<TrusteeAction> {
  return submitTrusteeAction({
    chain_id: chainId,
    type: "reverse_repay",
    params: {
      mode,
      loan_id: loanId,
      repayment_id: repaymentId,
      ref_hash: refHash,
    },
    idempotency_key: crypto.randomUUID(),
  });
}

export interface ReverseRepayInput {
  mode: RelayMode;
  loanId: number;
  repaymentId: number;
}

export function useReverseRepay(chainId: number) {
  const queryClient = useQueryClient();
  const mutation = useMutation<TrusteeAction, Error, ReverseRepayInput>({
    mutationFn: async ({ mode, loanId, repaymentId }) => {
      if (!backendChain(chainId)) throw new Error(NOT_SUPPORTED_VIA_BACKEND);
      const minterId = ENV.STELLAR_YIELD_MINTER_ID;
      if (!minterId) throw new Error(NOT_CONFIGURED);
      const refHash = await reverseRepayRefHash({
        minterId,
        loanId,
        repaymentId,
      });
      return submitReverseRepay(chainId, mode, {
        loanId,
        repaymentId,
        refHash,
      });
    },
    onSuccess: () => invalidateRiskCouncil(queryClient),
  });
  return {
    mutate: mutation.mutate,
    isPending: mutation.isPending,
    error: mutation.error,
    sentAction: mutation.data ?? null,
  };
}

export function useRiskCouncilAccess(
  chainId: number | null | undefined,
  call: CouncilCall | null,
  fn: CouncilCall["fn"],
) {
  const target = councilTarget(fn);
  const address = useCouncilVault(chainId);
  const callKey = call == null ? null : riskCouncilCallKey(call);

  return useQuery<RiskCouncilAccess, Error>({
    queryKey: ["risk-council-access", chainId, address, target, fn, callKey],
    enabled:
      backendChain(chainId) &&
      riskCouncilChainReason(chainId) === null &&
      !!address,
    staleTime: 5_000,
    retry: false,
    queryFn: async () => {
      const cfg = riskCouncilConfig(target);
      if (!cfg) throw new Error(notConfiguredFor(target));
      const base = {
        rpcUrl: cfg.rpcUrl,
        networkPassphrase: cfg.networkPassphrase,
      };
      const canCall = await readCanCall({
        accessManagerId: cfg.accessManagerId,
        caller: address!,
        target: cfg.registryId,
        fn,
        ...base,
      });
      let schedule: OperationSchedule | null = null;
      if (!canCall.immediate && canCall.delay > 0 && call !== null) {
        schedule = await readScheduleFor(call, {
          accessManagerId: cfg.accessManagerId,
          registryId: cfg.registryId,
          caller: address!,
          ...base,
        });
      }
      return { canCall, schedule };
    },
  });
}

export interface ScheduledCouncilOp {
  call: CouncilCall;
  readyAt: number;
}

function isScheduleOf(
  a: InFlightAction,
  chainId: number | null | undefined,
  fn: CouncilCall["fn"],
): boolean {
  return (
    a.chain_id === chainId &&
    a.type === fn &&
    a.status === "done" &&
    a.params.mode === "schedule"
  );
}

// resolve_flag and release_with_consent carry no loan id: their record ids
// tie them to the page's loan. A loan-scoped call shows only on its own loan.
export function inScope(
  call: CouncilCall,
  loanId: number | null,
  recordIds: readonly number[],
): boolean {
  if ("recordId" in call) return recordIds.includes(call.recordId);
  if ("loanId" in call) return call.loanId === loanId;
  return true;
}

export function useScheduledCouncilOps(
  chainId: number | null | undefined,
  fn: CouncilCall["fn"],
  loanId: number | null,
  recordIds: readonly number[] = [],
): ScheduledCouncilOp[] {
  const target = councilTarget(fn);
  const address = useCouncilVault(chainId);
  const { data: actions } = useScheduledActions(chainId);
  const calls = new Map<string, CouncilCall>();
  for (const a of actions ?? []) {
    if (!isScheduleOf(a, chainId, fn)) continue;
    const call = councilCallOf(a.type, a.params);
    if (call == null || !inScope(call, loanId, recordIds)) continue;
    calls.set(riskCouncilCallKey(call), call);
  }
  const list = [...calls];
  return useQueries({
    queries: list.map(([callKey, call]) => ({
      queryKey: ["risk-council-schedule", chainId, address, target, callKey],
      enabled:
        backendChain(chainId) &&
        riskCouncilChainReason(chainId) === null &&
        !!address,
      staleTime: 5_000,
      retry: false,
      queryFn: async () => {
        const cfg = riskCouncilConfig(target);
        if (!cfg) throw new Error(notConfiguredFor(target));
        return readScheduleFor(call, {
          accessManagerId: cfg.accessManagerId,
          registryId: cfg.registryId,
          caller: address!,
          rpcUrl: cfg.rpcUrl,
          networkPassphrase: cfg.networkPassphrase,
        });
      },
    })),
    combine: (results) =>
      results.flatMap((r, i) =>
        r.data != null && r.data.readyAt > 0
          ? [{ call: list[i]![1], readyAt: r.data.readyAt }]
          : [],
      ),
  });
}

export function useRiskCouncilLoanState(
  chainId: number | null | undefined,
  loanId: number | null,
) {
  return useQuery<RiskCouncilLoanState, Error>({
    queryKey: ["risk-council-loan", chainId, loanId],
    enabled:
      riskCouncilChainReason(chainId) === null &&
      loanId !== null &&
      Number.isInteger(loanId),
    staleTime: 15_000,
    retry: false,
    queryFn: async () => {
      if (!isStellarTarget(chainId)) {
        const registry = ENV.EVM_LOAN_REGISTRY_ADDRESS;
        if (!registry) throw new Error(NOT_CONFIGURED);
        const params = { registry, loanId: loanId as number };
        const [chain, money] = await Promise.all([
          readEvmLoanChainState(params),
          readEvmLoanMoney(params),
        ]);
        return { chain, money };
      }
      const cfg = riskCouncilConfig();
      if (!cfg) throw new Error(NOT_CONFIGURED);
      const params = {
        registryId: cfg.registryId,
        loanId: loanId as number,
        rpcUrl: cfg.rpcUrl,
        networkPassphrase: cfg.networkPassphrase,
      };
      const [chain, money] = await Promise.all([
        readLoanChainState(params),
        readLoanMoney(params),
      ]);
      return { chain, money };
    },
  });
}

const RISK_COUNCIL_KEYS = [
  "risk-council-access",
  "risk-council-schedule",
  "risk-council-loan",
  "risk-council-inspectors",
  "loan-book",
  "loan-financials",
  "loan-security",
  "audit-log",
  "trustee-actions",
];

function invalidateRiskCouncil(queryClient: QueryClient) {
  for (const key of RISK_COUNCIL_KEYS) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
}

export function useRiskCouncilRelay(chainId?: number) {
  const queryClient = useQueryClient();

  const mutation = useMutation<TrusteeAction, Error, RiskCouncilRelayInput>({
    mutationFn: async ({ mode, call, chainId }) => {
      const blocked = riskCouncilChainReason(chainId);
      if (blocked) throw new Error(blocked);
      if (!backendChain(chainId)) throw new Error(NOT_SUPPORTED_VIA_BACKEND);
      if (councilTarget(call) === "security_registry") {
        return submitTrusteeAction({
          chain_id: chainId,
          ...securityActionOf(call as SecurityRegistryCall, mode),
          idempotency_key: crypto.randomUUID(),
        });
      }
      return submitCouncilAction(chainId, mode, call as RiskCouncilCall);
    },
    onSuccess: () => {
      invalidateRiskCouncil(queryClient);
      for (const delayMs of [5_000, 15_000]) {
        setTimeout(() => invalidateRiskCouncil(queryClient), delayMs);
      }
    },
  });

  const reset = useCallback(() => mutation.reset(), [mutation]);
  const { activeActions, sentInFlight } = useInFlightCouncilActions(
    chainId,
    mutation.data,
  );

  return {
    mutateAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    error: mutation.error,
    sentAction: mutation.data ?? null,
    sentInFlight,
    activeActions,
    reset,
  };
}

export function usePendingOperationExecute(chainId?: number) {
  const queryClient = useQueryClient();

  const mutation = useMutation<
    TrusteeAction,
    Error,
    PendingOperationExecuteInput
  >({
    mutationFn: async ({
      chainId,
      target,
      expectedTarget,
      paused,
      fn,
      argsXdr,
      targetKind,
    }) => {
      const blocked = riskCouncilChainReason(chainId);
      if (blocked) throw new Error(blocked);
      if (!sameChainAddress(chainId, target, expectedTarget)) {
        throw new PendingTargetMismatchError(target);
      }
      if (paused) throw new RegistryPausedError();
      if (
        backendChain(chainId) &&
        targetKind === "minter" &&
        fn === "reverse_repay"
      ) {
        let args: ReverseRepayArgs;
        try {
          args = decodeReverseRepayArgs(argsXdr ?? "");
        } catch {
          throw new PendingArgsMismatchError();
        }
        return submitReverseRepay(chainId, "execute", args);
      }
      if (!backendChain(chainId) || targetKind !== "loan_registry") {
        throw new Error(NOT_SUPPORTED_VIA_BACKEND);
      }
      let call: RiskCouncilCall;
      try {
        call = decodeRiskCouncilCall(fn, argsXdr ?? "");
      } catch {
        throw new PendingArgsMismatchError();
      }
      return submitCouncilAction(chainId, "execute", call);
    },
    onSuccess: () => {
      invalidateRiskCouncil(queryClient);
      void queryClient.invalidateQueries({ queryKey: ["loan-waterfall"] });
    },
  });

  const reset = useCallback(() => mutation.reset(), [mutation]);
  const inFlight = useInFlightCouncilActions(chainId, mutation.data);
  const activeActions = inFlight.activeActions.filter(
    (a) => a.params.mode === "execute",
  );

  return {
    mutateAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    error: mutation.error,
    sentAction: mutation.data ?? null,
    sentInFlight: inFlight.sentInFlight,
    // The served pending list comes from the indexer, which can still list the
    // operation after the worker confirms it; a confirmed execute is final.
    sentConfirmed: inFlight.sentConfirmed,
    activeActions,
    reset,
  };
}

export function useSecurityInspectors(chainId: number | null | undefined) {
  return useQuery<string[], Error>({
    queryKey: ["risk-council-inspectors", chainId],
    enabled: riskCouncilChainReason(chainId) === null,
    staleTime: 15_000,
    retry: false,
    queryFn: async () => {
      if (!isStellarTarget(chainId)) {
        const recordNft = ENV.EVM_SECURITY_RECORD_NFT_ADDRESS;
        if (!recordNft) throw new Error(SECURITY_NOT_CONFIGURED);
        return readEvmSecurityInspectors({ recordNft });
      }
      const cfg = riskCouncilConfig("security_registry");
      if (!cfg) throw new Error(SECURITY_NOT_CONFIGURED);
      return readSecurityInspectors({
        registryId: cfg.registryId,
        rpcUrl: cfg.rpcUrl,
        networkPassphrase: cfg.networkPassphrase,
      });
    },
  });
}
