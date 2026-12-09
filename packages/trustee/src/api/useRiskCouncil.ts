// spec: docs/frontend/trustee-flows.md#risk-council-actions
import { useCallback, useState } from "react";
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  encodeEvmRiskCouncilCalldata,
  encodeEvmSecurityRegistryCalldata,
  evmRecoveryErrorAbi,
  evmRiskCouncilErrorAbi,
  evmRiskCouncilSelector,
  evmSecurityErrorAbi,
  evmSecuritySelector,
  type EvmSecurityFn,
  evmSecurityTarget,
  decodeRiskCouncilCall,
  executeEvmScheduledOperation,
  executeScheduledOperation,
  readCanCall,
  readEvmCanCall,
  readEvmLoanChainState,
  readEvmLoanMoney,
  readEvmRiskCouncilSchedule,
  readEvmScheduledOperation,
  readEvmSecurityInspectors,
  readEvmSecurityRegistrySchedule,
  readEvmSecurityTermsShape,
  readLoanChainState,
  readLoanMoney,
  readRiskCouncilSchedule,
  readSecurityInspectors,
  readScheduledOperation,
  readSecurityRegistrySchedule,
  relayRiskCouncil,
  relayEvmRiskCouncil,
  relayEvmSecurityRegistry,
  relaySecurityRegistry,
  riskCouncilArgsXdr,
  securityRegistryArgsXdr,
  useEvmWallet,
  useStellarWallet,
  type CanCall,
  type EvmSecurityTermsShape,
  type LoanChainState,
  type LoanMoney,
  type OperationSchedule,
  type RelayMode,
  type RelayStage,
  type RiskCouncilCall,
  type RiskCouncilClosureReason,
  type SecurityRegistryCall,
} from "@pipeline/wallet-connect";
import type { PendingTargetKind } from "@/api/pendingOperations";
import {
  submitTrusteeAction,
  useTrusteeVaultAddress,
  type TrusteeAction,
} from "@/api/useTrusteeActions";
import { isEmailSession } from "@/auth/sessionStore";
import { otherWalletCopy } from "@/lib/accessManagerAction";
import { securityActionOf } from "@/lib/securityActions";
import { pickChainWallet, useChainWallet } from "@/lib/chainWallet";
import { ENV } from "@/lib/env";
import { evmPreflight } from "@/lib/evmPreflight";
import {
  isStellarTarget,
  riskCouncilChainReason,
  sameChainAddress,
} from "@/lib/targetChains";
import {
  councilTarget,
  markExecuted,
  markOperationExecuted,
  recordScheduledOp,
  riskCouncilCallKey,
  type CouncilCall,
  type CouncilTarget,
} from "@/lib/riskCouncilOps";

export type {
  CouncilCall,
  RelayStage,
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

interface RelayOutcome {
  hash: string;
  action?: TrusteeAction;
  schedule?: OperationSchedule;
  caller?: string;
  target?: string;
  argsXdr?: string;
  calldata?: string;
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

interface EvmCouncilConfig {
  accessManager: string;
  registry: string;
  recordNft: string;
  target: string;
  chainId: number;
}

function evmCouncilConfig(fn: CouncilCall["fn"]): EvmCouncilConfig | null {
  const accessManager = ENV.EVM_ACCESS_MANAGER_ADDRESS;
  if (councilTarget(fn) === "loan_registry") {
    const registry = ENV.EVM_LOAN_REGISTRY_ADDRESS;
    if (!accessManager || !registry) return null;
    return {
      accessManager,
      registry,
      recordNft: "",
      target: registry,
      chainId: ENV.EVM_CHAIN_ID,
    };
  }
  const registry = ENV.EVM_SECURITY_REGISTRY_ADDRESS;
  const recordNft = ENV.EVM_SECURITY_RECORD_NFT_ADDRESS;
  if (!accessManager || !registry || !recordNft) return null;
  return {
    accessManager,
    registry,
    recordNft,
    target: evmSecurityTarget(fn as SecurityRegistryCall["fn"], {
      registry,
      recordNft,
    }),
    chainId: ENV.EVM_CHAIN_ID,
  };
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

export function useEvmSecurityTermsShape(chainId: number | null | undefined) {
  return useQuery({
    ...evmSecurityTermsShapeQuery(),
    enabled:
      !isStellarTarget(chainId) && riskCouncilChainReason(chainId) === null,
  });
}

async function evmTermsShapeFor(
  queryClient: QueryClient,
  fn: CouncilCall["fn"],
): Promise<EvmSecurityTermsShape | undefined> {
  return fn === "set_terms"
    ? queryClient.fetchQuery(evmSecurityTermsShapeQuery())
    : undefined;
}

function evmSelectorFor(
  fn: CouncilCall["fn"],
  termsShape?: EvmSecurityTermsShape,
): ReturnType<typeof evmSecuritySelector> {
  return councilTarget(fn) === "security_registry"
    ? evmSecuritySelector(fn as EvmSecurityFn, termsShape)
    : evmRiskCouncilSelector(fn as RiskCouncilCall["fn"]);
}

function evmCalldataFor(
  call: CouncilCall,
  termsShape?: EvmSecurityTermsShape,
): string {
  return councilTarget(call) === "security_registry"
    ? encodeEvmSecurityRegistryCalldata(
        call as SecurityRegistryCall,
        termsShape,
      )
    : encodeEvmRiskCouncilCalldata(call as RiskCouncilCall);
}

function readEvmScheduleFor(
  evm: EvmCouncilConfig,
  call: CouncilCall,
  caller: string,
  termsShape?: EvmSecurityTermsShape,
): Promise<OperationSchedule> {
  const base = {
    accessManager: evm.accessManager,
    registry: evm.registry,
    caller,
  };
  return councilTarget(call) === "security_registry"
    ? readEvmSecurityRegistrySchedule({
        ...base,
        call: call as SecurityRegistryCall,
        recordNft: evm.recordNft,
        termsShape,
      })
    : readEvmRiskCouncilSchedule({ ...base, call: call as RiskCouncilCall });
}

function relayEvmFor(
  evm: EvmCouncilConfig,
  call: CouncilCall,
  caller: string,
  mode: RelayMode,
  onStageChange: (stage: RelayStage) => void,
  termsShape?: EvmSecurityTermsShape,
) {
  const base = {
    mode,
    accessManager: evm.accessManager,
    registry: evm.registry,
    caller,
    chainId: evm.chainId,
    onStageChange,
  };
  return councilTarget(call) === "security_registry"
    ? relayEvmSecurityRegistry({
        ...base,
        call: call as SecurityRegistryCall,
        recordNft: evm.recordNft,
        termsShape,
      })
    : relayEvmRiskCouncil({ ...base, call: call as RiskCouncilCall });
}

function notConfiguredFor(target: CouncilTarget): string {
  return target === "security_registry"
    ? SECURITY_NOT_CONFIGURED
    : NOT_CONFIGURED;
}

function evmErrorAbiFor(kind: PendingTargetKind) {
  switch (kind) {
    case "security_registry":
      return evmSecurityErrorAbi;
    case "loan_registry":
      return evmRiskCouncilErrorAbi;
    case "minter":
      return evmRecoveryErrorAbi;
    default:
      return [];
  }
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

function viaTrusteeActions(
  chainId: number | null | undefined,
  target: string,
): chainId is number {
  return (
    isEmailSession() &&
    chainId != null &&
    isStellarTarget(chainId) &&
    target === "loan_registry"
  );
}

function useCouncilVault(chainId: number | null | undefined) {
  return useTrusteeVaultAddress(
    "risk_council",
    chainId,
    viaTrusteeActions(chainId, "loan_registry"),
  );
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

export function useRiskCouncilAccess(
  chainId: number | null | undefined,
  call: CouncilCall | null,
  fn: CouncilCall["fn"],
) {
  const target = councilTarget(fn);
  const { address: wallet } = useChainWallet(chainId);
  const vault = useCouncilVault(chainId);
  const address = viaTrusteeActions(chainId, target) ? vault : wallet;
  const callKey = call == null ? null : riskCouncilCallKey(call);
  const queryClient = useQueryClient();

  return useQuery<RiskCouncilAccess, Error>({
    queryKey: ["risk-council-access", chainId, address, target, fn, callKey],
    enabled: riskCouncilChainReason(chainId) === null && !!address,
    staleTime: 5_000,
    retry: false,
    queryFn: async () => {
      if (!isStellarTarget(chainId)) {
        const evm = evmCouncilConfig(fn);
        if (!evm) throw new Error(notConfiguredFor(target));
        if (!address) throw new Error("EVM wallet not connected.");
        const termsShape = await evmTermsShapeFor(queryClient, fn);
        const canCall = await readEvmCanCall({
          accessManager: evm.accessManager,
          caller: address,
          target: evm.target,
          selector: evmSelectorFor(fn, termsShape),
        });
        let schedule: OperationSchedule | null = null;
        if (!canCall.immediate && canCall.delay > 0 && call !== null) {
          schedule = await readEvmScheduleFor(evm, call, address, termsShape);
        }
        return { canCall, schedule };
      }
      const cfg = riskCouncilConfig(target);
      if (!cfg) throw new Error(notConfiguredFor(target));
      if (!address) throw new Error("Stellar wallet not connected.");
      const base = {
        rpcUrl: cfg.rpcUrl,
        networkPassphrase: cfg.networkPassphrase,
      };
      const canCall = await readCanCall({
        accessManagerId: cfg.accessManagerId,
        caller: address,
        target: cfg.registryId,
        fn,
        ...base,
      });
      let schedule: OperationSchedule | null = null;
      if (!canCall.immediate && canCall.delay > 0 && call !== null) {
        schedule = await readScheduleFor(call, {
          accessManagerId: cfg.accessManagerId,
          registryId: cfg.registryId,
          caller: address,
          ...base,
        });
      }
      return { canCall, schedule };
    },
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
  "risk-council-loan",
  "risk-council-inspectors",
  "loan-book",
  "loan-financials",
  "loan-security",
  "audit-log",
];

const MINTER_KEYS = [
  "repayment-recovery",
  "repayment-recovery-access",
  "loan-waterfall",
];

function invalidateKeys(queryClient: QueryClient, keys: ReadonlyArray<string>) {
  for (const key of keys) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
}

function invalidateRiskCouncil(queryClient: QueryClient) {
  invalidateKeys(queryClient, RISK_COUNCIL_KEYS);
}

function invalidatePendingExecute(queryClient: QueryClient) {
  invalidateKeys(queryClient, [...RISK_COUNCIL_KEYS, ...MINTER_KEYS]);
}

export function useRiskCouncilRelay() {
  const stellarWallet = useStellarWallet();
  const evmWallet = useEvmWallet();
  const { signTransaction } = stellarWallet;
  const [stage, setStage] = useState<RelayStage | null>(null);
  const queryClient = useQueryClient();

  const mutation = useMutation<RelayOutcome, Error, RiskCouncilRelayInput>({
    mutationFn: async ({ mode, call, chainId }) => {
      setStage(null);
      const blocked = riskCouncilChainReason(chainId);
      if (blocked) throw new Error(blocked);
      const target = councilTarget(call);
      if (
        isEmailSession() &&
        isStellarTarget(chainId) &&
        chainId != null &&
        target === "security_registry"
      ) {
        await submitTrusteeAction({
          chain_id: chainId,
          ...securityActionOf(call as SecurityRegistryCall, mode),
          idempotency_key: crypto.randomUUID(),
        });
        return { hash: "" };
      }
      if (viaTrusteeActions(chainId, target)) {
        const action = await submitCouncilAction(
          chainId,
          mode,
          call as RiskCouncilCall,
        );
        return { hash: "", action };
      }
      const wallet = pickChainWallet(chainId, stellarWallet, evmWallet);
      const { address, isConnected } = wallet;
      if (wallet.kind === "evm") {
        const { config: evm, caller: evmCaller } = evmPreflight({
          chainId,
          wallet,
          config: evmCouncilConfig(call.fn),
          notConfigured: notConfiguredFor(target),
          chainReason: riskCouncilChainReason,
        });
        const termsShape = await evmTermsShapeFor(queryClient, call.fn);
        let executing: OperationSchedule | undefined;
        if (mode === "execute") {
          try {
            executing = await readEvmScheduleFor(
              evm,
              call,
              evmCaller,
              termsShape,
            );
          } catch {
            executing = undefined;
          }
        }
        const { hash } = await relayEvmFor(
          evm,
          call,
          evmCaller,
          mode,
          setStage,
          termsShape,
        );
        if (mode !== "schedule") return { hash, schedule: executing };
        let schedule: OperationSchedule | undefined;
        try {
          schedule = await readEvmScheduleFor(evm, call, evmCaller, termsShape);
        } catch {
          schedule = undefined;
        }
        return {
          hash,
          schedule,
          caller: evmCaller,
          target: evm.target,
          calldata: evmCalldataFor(call, termsShape),
        };
      }
      const cfg = riskCouncilConfig(target);
      if (!cfg) throw new Error(notConfiguredFor(target));
      if (!isConnected || !address) {
        throw new Error("Stellar wallet not connected.");
      }
      const params = {
        mode,
        accessManagerId: cfg.accessManagerId,
        registryId: cfg.registryId,
        caller: address,
        rpcUrl: cfg.rpcUrl,
        networkPassphrase: cfg.networkPassphrase,
        signTransaction,
        onStageChange: setStage,
      };
      const scheduleParams = {
        accessManagerId: cfg.accessManagerId,
        registryId: cfg.registryId,
        caller: address,
        rpcUrl: cfg.rpcUrl,
        networkPassphrase: cfg.networkPassphrase,
      };
      let executing: OperationSchedule | undefined;
      if (mode === "execute") {
        try {
          executing = await readScheduleFor(call, scheduleParams);
        } catch {
          executing = undefined;
        }
      }
      const { hash } =
        target === "security_registry"
          ? await relaySecurityRegistry({
              ...params,
              call: call as SecurityRegistryCall,
            })
          : await relayRiskCouncil({
              ...params,
              call: call as RiskCouncilCall,
            });
      if (mode !== "schedule") return { hash, schedule: executing };
      let schedule: OperationSchedule | undefined;
      try {
        schedule = await readScheduleFor(call, scheduleParams);
      } catch {
        schedule = undefined;
      }
      return {
        hash,
        schedule,
        caller: address,
        target: cfg.registryId,
        argsXdr:
          target === "security_registry"
            ? securityRegistryArgsXdr(call as SecurityRegistryCall)
            : riskCouncilArgsXdr(call as RiskCouncilCall),
      };
    },
    onSuccess: (data, { mode, call, chainId, loanId }) => {
      if (data.action) {
        void queryClient.invalidateQueries({ queryKey: ["trustee-actions"] });
      } else if (mode === "schedule") {
        recordScheduledOp({
          chainId,
          call,
          loanId,
          operationId: data.schedule?.operationId,
          readyAt: data.schedule?.readyAt,
          caller: data.caller,
          target: data.target,
          argsXdr: data.argsXdr,
          calldata: data.calldata,
        });
      } else {
        markExecuted(chainId, call, data.hash);
        if (data.schedule?.operationId && data.schedule.readyAt > 0) {
          markOperationExecuted(
            chainId,
            data.schedule.operationId,
            data.hash,
            data.schedule.readyAt,
          );
        }
      }
      invalidateRiskCouncil(queryClient);
      for (const delayMs of [5_000, 15_000]) {
        setTimeout(() => invalidateRiskCouncil(queryClient), delayMs);
      }
    },
  });

  const reset = useCallback(() => {
    setStage(null);
    mutation.reset();
  }, [mutation]);

  return {
    mutateAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    error: mutation.error,
    hash: mutation.data?.hash || null,
    sentAction: mutation.data?.action ?? null,
    stage,
    reset,
  };
}

export function usePendingOperationExecute(chainId?: number) {
  const vaultAddress = useCouncilVault(chainId);
  const stellarWallet = useStellarWallet();
  const evmWallet = useEvmWallet();
  const { signTransaction } = stellarWallet;
  const [stage, setStage] = useState<RelayStage | null>(null);
  const queryClient = useQueryClient();

  const mutation = useMutation<
    { hash: string; readyAt: number; action?: TrusteeAction },
    Error,
    PendingOperationExecuteInput
  >({
    mutationFn: async ({
      chainId,
      operationId,
      caller,
      target,
      expectedTarget,
      paused,
      fn,
      argsXdr,
      calldata,
      targetKind,
    }) => {
      setStage(null);
      const blocked = riskCouncilChainReason(chainId);
      if (blocked) throw new Error(blocked);
      if (!sameChainAddress(chainId, target, expectedTarget)) {
        throw new PendingTargetMismatchError(target);
      }
      if (paused) throw new RegistryPausedError();
      if (viaTrusteeActions(chainId, targetKind)) {
        let call: RiskCouncilCall;
        try {
          call = decodeRiskCouncilCall(fn, argsXdr ?? "");
        } catch {
          throw new PendingArgsMismatchError();
        }
        const action = await submitCouncilAction(chainId, "execute", call);
        return { hash: "", readyAt: 0, action };
      }
      const wallet = pickChainWallet(chainId, stellarWallet, evmWallet);
      const { address, isConnected } = wallet;
      if (wallet.kind === "evm") {
        const {
          config: accessManager,
          caller: evmCaller,
          chainId: evmChainId,
        } = evmPreflight({
          chainId,
          wallet,
          config: ENV.EVM_ACCESS_MANAGER_ADDRESS,
          notConfigured: NOT_CONFIGURED,
          chainReason: riskCouncilChainReason,
        });
        if (!sameChainAddress(chainId, evmCaller, caller)) {
          throw new Error(otherWalletCopy(caller));
        }
        if (calldata == null) throw new PendingArgsMismatchError();
        const evmBase = { accessManager, caller, target, calldata };
        const schedule = await readEvmScheduledOperation(evmBase);
        if (schedule.operationId !== operationId.toLowerCase()) {
          throw new PendingArgsMismatchError();
        }
        if (schedule.readyAt === 0) throw new NoLongerScheduledError();
        const { hash } = await executeEvmScheduledOperation({
          ...evmBase,
          chainId: evmChainId,
          errorAbi: evmErrorAbiFor(targetKind),
          onStageChange: setStage,
        });
        return { hash, readyAt: schedule.readyAt };
      }
      const accessManagerId = ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID;
      if (!accessManagerId) throw new Error(NOT_CONFIGURED);
      if (!isConnected || !address) {
        throw new Error("Stellar wallet not connected.");
      }
      if (address !== caller) throw new Error(otherWalletCopy(caller));
      if (argsXdr == null) throw new PendingArgsMismatchError();
      const chain = chainConfig();
      const schedule = await readScheduledOperation({
        accessManagerId,
        caller,
        target,
        fn,
        argsXdr,
        ...chain,
      });
      if (schedule.operationId !== operationId) {
        throw new PendingArgsMismatchError();
      }
      if (schedule.readyAt === 0) throw new NoLongerScheduledError();
      const { hash } = await executeScheduledOperation({
        accessManagerId,
        caller,
        target,
        fn,
        argsXdr,
        ...chain,
        signTransaction,
        onStageChange: setStage,
      });
      return { hash, readyAt: schedule.readyAt };
    },
    onSuccess: ({ hash, readyAt, action }, { chainId, operationId }) => {
      if (action) {
        void queryClient.invalidateQueries({ queryKey: ["trustee-actions"] });
        return;
      }
      markOperationExecuted(chainId, operationId, hash, readyAt);
      invalidatePendingExecute(queryClient);
      for (const delayMs of [5_000, 15_000]) {
        setTimeout(() => invalidatePendingExecute(queryClient), delayMs);
      }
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
    hash: mutation.data?.hash || null,
    sentAction: mutation.data?.action ?? null,
    vaultAddress,
    stage,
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
