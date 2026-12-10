// spec: docs/frontend/trustee-flows.md#risk-council-actions
import { useEffect, useState } from "react";
import { useLoanBook, type LoanBookEntry } from "@/api/useLoanBook";
import {
  useRiskCouncilAccess,
  useRiskCouncilLoanState,
  useRiskCouncilRelay,
  useScheduledCouncilOps,
  type CouncilCall,
  type RiskCouncilLoanState,
} from "@/api/useRiskCouncil";
import {
  accessAction,
  evmCouncilErrorCopy,
  formatDelayHours,
  NO_LONGER_SCHEDULED,
  riskCouncilErrorCopy,
  riskCouncilRoleLine,
  securityRegistryErrorCopy,
  type AccessAction,
} from "@/lib/accessManagerAction";
import type { TrusteeAction } from "@/api/useTrusteeActions";
import { findLoanEntry } from "@/lib/loanRoute";
import {
  councilCallMatchKey,
  councilTarget,
  riskCouncilCallKey,
  useScheduledOp,
} from "@/lib/riskCouncilOps";
import { isStellarTarget, riskCouncilChainReason } from "@/lib/targetChains";
import { toUserError, type UserFacingError } from "@/utils/userError";
import { formatChainAmount } from "./-repayment-recovery";
import type { PendingOpItem } from "./-risk-council-pending";

export interface LabelValue {
  label: string;
  value: string;
}

export type PageState = "loading" | "error" | "not-found" | "ready";

export interface LoanBase {
  state: PageState;
  errorMessage: string | null;
  errorDetails: string | null;
  entry: LoanBookEntry | undefined;
  loanId: number | null;
  blockedReason: string | null;
  chainState: RiskCouncilLoanState | undefined;
  chainStatus: string | null;
}

export interface ActionView {
  action: AccessAction | null;
  roleLine: string;
  buttonLabel: string;
  disabled: boolean;
  notice: string | null;
  pending: boolean;
  error: UserFacingError | null;
  hash: string | null;
  sentAction?: TrusteeAction | null;
  noLongerScheduled: string | null;
  chip: string | null;
  scheduled?: ScheduledRow[];
  run: () => void;
}

export interface ScheduledRow {
  key: string;
  call: CouncilCall;
  chainId: number;
  readyAt: number;
  remainingSec: number;
  disabled: boolean;
  run: () => void;
}

export interface ActionLabels {
  now: string;
  schedule: string;
  execute: string;
}

const LATENCY_GRACE_MS = 14_000;
const NOT_ELIGIBLE_STATUSES: ReadonlySet<string> = new Set([
  "Closed",
  "Approved",
]);

export function formatLoanLabel(
  originator: string | null | undefined,
  commodity: string | null | undefined,
): string {
  return `${originator ?? "—"} — ${commodity ?? "—"}`;
}

export function formatSignedChainAmount(raw: string, chainId: number): string {
  return raw.startsWith("-")
    ? `-${formatChainAmount(raw.slice(1), chainId)}`
    : formatChainAmount(raw, chainId);
}

export type ChainStateKey =
  | "status"
  | "outstanding"
  | "disbursed"
  | "repaid"
  | "writtenDown"
  | "pocket"
  | "closure";

const CHAIN_STATE_LABELS: Record<ChainStateKey, string> = {
  status: "Status (on chain)",
  outstanding: "Outstanding principal",
  disbursed: "Disbursed",
  repaid: "Principal repaid",
  writtenDown: "Written down",
  pocket: "Pocket opened",
  closure: "Closure reason",
};

export function chainStateRows(
  chainId: number,
  state: RiskCouncilLoanState | undefined,
  keys: ReadonlyArray<ChainStateKey>,
): LabelValue[] {
  const money = (raw: string | undefined) =>
    raw == null ? "—" : formatChainAmount(raw, chainId);
  const values: Record<ChainStateKey, string> = {
    status: state?.chain.status || "—",
    outstanding: money(state?.money.outstanding),
    disbursed: money(state?.money.disbursed),
    repaid: money(state?.money.repaid),
    writtenDown: money(state?.money.writtenDown),
    pocket: state == null ? "—" : state.chain.carvedOut ? "Yes" : "No",
    closure: state?.chain.closureReason || "—",
  };
  return keys.map((key) => ({
    label: CHAIN_STATE_LABELS[key],
    value: values[key],
  }));
}

export function amendEligibility(status: string | null): boolean {
  return status != null && !NOT_ELIGIBLE_STATUSES.has(status);
}

export function notAvailableNote(status: string | null): string | null {
  return status != null && NOT_ELIGIBLE_STATUSES.has(status)
    ? `Not available for a ${status} loan.`
    : null;
}

export function useRiskCouncilLoanBase(
  chainId: number,
  loanIdParam: string,
): LoanBase {
  const loanBook = useLoanBook();
  const entry = findLoanEntry(loanBook.data?.loans, chainId, loanIdParam);
  const parsed = Number(loanIdParam);
  const loanId = Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
  const chainStateQuery = useRiskCouncilLoanState(chainId, loanId);

  const state: PageState = loanBook.isLoading
    ? "loading"
    : loanBook.error
      ? "error"
      : entry == null
        ? "not-found"
        : "ready";
  const loanBookError = loanBook.error
    ? toUserError(loanBook.error, "Failed to load the loan.")
    : null;

  return {
    state,
    errorMessage: loanBookError?.message ?? null,
    errorDetails: loanBookError?.details ?? null,
    entry,
    loanId,
    blockedReason: riskCouncilChainReason(chainId),
    chainState: chainStateQuery.data,
    chainStatus: chainStateQuery.data?.chain.status || null,
  };
}

function chipFor(
  action: AccessAction | null,
  delay: number | undefined,
): string | null {
  switch (action) {
    case "execute-now":
      return "Risk Council · executes at once";
    case "schedule":
    case "execute-scheduled":
      return `Risk Council · ${formatDelayHours(delay ?? 0)} delay`;
    case "no-role":
      return "Risk Council only";
    default:
      return null;
  }
}

// True when the page's indexer «Scheduled operations» card already lists `call`.
export function inPendingCard(
  pending: readonly PendingOpItem[],
  call: CouncilCall,
): boolean {
  const key = councilCallMatchKey(call);
  return pending.some(
    (p) =>
      p.call != null &&
      p.call.fn !== "reverse_repay" &&
      councilCallMatchKey(p.call) === key,
  );
}

export function useRiskCouncilActionView({
  chainId,
  call,
  fn,
  noRoleCopy,
  labels,
  enabled,
  executeGate,
  loanId,
  recordIds,
  pending = [],
  onExecuted,
}: {
  chainId: number;
  call: CouncilCall | null;
  fn: CouncilCall["fn"];
  noRoleCopy: string;
  labels: ActionLabels;
  enabled: boolean;
  executeGate?: string | null;
  loanId?: number;
  recordIds?: readonly number[];
  // Ops the page's indexer «Scheduled operations» card already lists.
  pending?: readonly PendingOpItem[];
  onExecuted?: () => void;
}): ActionView {
  const blockedReason = riskCouncilChainReason(chainId);
  const access = useRiskCouncilAccess(chainId, call, fn);
  const relay = useRiskCouncilRelay(chainId);
  const op = useScheduledOp(chainId, call);
  const [lastMode, setLastMode] = useState<"schedule" | "execute">("execute");
  const currentKey = call === null ? null : riskCouncilCallKey(call);
  const [now, setNow] = useState(() => Date.now() / 1000);
  const listed = useScheduledCouncilOps(
    chainId,
    fn,
    loanId ?? null,
    recordIds,
  )
    .filter((s) => riskCouncilCallKey(s.call) !== currentKey)
    .filter((s) => !inPendingCard(pending, s.call));
  const waiting = listed.some((s) => now < s.readyAt);
  useEffect(() => {
    if (!waiting) return;
    setNow(Date.now() / 1000);
    const id = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(id);
  }, [waiting]);
  const scheduled = listed.map((s) => ({
      ...s,
      key: riskCouncilCallKey(s.call),
      chainId,
      remainingSec: Math.max(0, Math.ceil(s.readyAt - now)),
      disabled:
        blockedReason != null ||
        executeGate != null ||
        now < s.readyAt ||
        relay.isPending ||
        relay.sentInFlight === true,
      run: () => {
        setLastMode("execute");
        relay
          .mutateAsync({ mode: "execute", call: s.call, chainId, loanId })
          .then(() => onExecuted?.())
          .catch(() => {});
      },
    }));

  const canCall = access.data?.canCall;
  const delayedWithoutCall =
    call === null && canCall != null && !canCall.immediate && canCall.delay > 0;
  const schedule = delayedWithoutCall
    ? { operationId: "", readyAt: 0 }
    : (access.data?.schedule ?? undefined);
  const action = accessAction(canCall, schedule);
  const mode =
    action === "execute-now" || action === "execute-scheduled"
      ? "execute"
      : action === "schedule"
        ? "schedule"
        : null;

  const gate = mode === "execute" ? (executeGate ?? null) : null;
  const callLoanId =
    call != null && "loanId" in call ? call.loanId : (loanId ?? null);
  const sent =
    relay.sentInFlight === true ||
    (relay.activeActions ?? []).some(
      (a) => a.type === fn && a.params.loan_id === callLoanId,
    );
  const disabled =
    blockedReason != null ||
    !enabled ||
    mode === null ||
    call === null ||
    gate !== null ||
    relay.isPending ||
    sent;

  const buttonLabel =
    action === "execute-now"
      ? labels.now
      : action === "execute-scheduled"
        ? labels.execute
        : labels.schedule;

  const accessError = access.error
    ? toUserError(access.error, "Failed to read this wallet's permissions.")
    : null;
  const relayError = relay.error
    ? mapRelayError(lastMode, relay.error, fn, chainId)
    : null;

  const noLonger =
    op != null &&
    !op.executedHere &&
    action === "schedule" &&
    !delayedWithoutCall &&
    access.dataUpdatedAt - op.scheduledAt > LATENCY_GRACE_MS;

  return {
    action,
    roleLine:
      blockedReason ??
      riskCouncilRoleLine(
        action,
        canCall?.delay ?? null,
        access.data?.schedule?.readyAt ?? null,
        noRoleCopy,
      ),
    buttonLabel,
    disabled,
    notice: blockedReason ?? gate,
    pending: relay.isPending,
    error: relayError ?? accessError,
    hash: null,
    sentAction: relay.sentAction,
    noLongerScheduled: noLonger ? NO_LONGER_SCHEDULED : null,
    chip: chipFor(action, canCall?.delay),
    scheduled,
    run: () => {
      if (mode === null || call === null) return;
      setLastMode(mode);
      relay
        .mutateAsync({ mode, call, chainId, loanId })
        .then(() => {
          if (mode === "execute") onExecuted?.();
        })
        .catch(() => {});
    },
  };
}

export function mapRelayError(
  mode: "schedule" | "execute",
  error: Error,
  fn: CouncilCall["fn"],
  chainId: number,
): UserFacingError {
  const mapped = toUserError(error, "The Risk Council action failed.");
  const copy = isStellarTarget(chainId)
    ? (riskCouncilErrorCopy(mode, mapped.details) ??
      (councilTarget(fn) === "security_registry"
        ? securityRegistryErrorCopy(mapped.details)
        : null))
    : evmCouncilErrorCopy(mapped.details, councilTarget(fn));
  return copy ? { ...mapped, message: copy, isSpecific: true } : mapped;
}

export function useTextHash(
  text: string,
  hash: (text: string) => Promise<string>,
): string | null {
  const [hashed, setHashed] = useState<{ text: string; hash: string } | null>(
    null,
  );
  const trimmed = text.trim();
  useEffect(() => {
    if (trimmed === "") return;
    let cancelled = false;
    void hash(trimmed).then((value) => {
      if (!cancelled) setHashed({ text: trimmed, hash: value });
    });
    return () => {
      cancelled = true;
    };
  }, [trimmed, hash]);
  return hashed != null && hashed.text === trimmed ? hashed.hash : null;
}
