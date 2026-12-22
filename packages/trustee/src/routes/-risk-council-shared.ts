// spec: docs/frontend/trustee-flows.md#risk-council-actions
import { useEffect, useState } from "react";
import { useLoanBook, type LoanBookEntry } from "@/api/useLoanBook";
import {
  useRiskCouncilAccess,
  useRiskCouncilLoanState,
  useRiskCouncilRelay,
  type CouncilCall,
  type RiskCouncilLoanState,
} from "@/api/useRiskCouncil";
import { useScheduledOperation } from "@/api/useCouncilLoan";
import { scheduleText } from "@/components/CouncilSchedule";
import {
  evmCouncilErrorCopy,
  formatDelayHours,
  NO_LONGER_SCHEDULED,
  riskCouncilErrorCopy,
  riskCouncilRoleLine,
  securityRegistryErrorCopy,
  stageLabel,
  type AccessAction,
} from "@/lib/accessManagerAction";
import { findLoanEntry } from "@/lib/loanRoute";
import { truncateAddress } from "@/lib/truncateAddress";
import { councilTarget, useScheduledOp } from "@/lib/riskCouncilOps";
import { isStellarTarget, riskCouncilChainReason } from "@/lib/targetChains";
import { toUserError, type UserFacingError } from "@/utils/userError";
import { formatChainAmount } from "./-repayment-recovery";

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
  stageText: string;
  error: UserFacingError | null;
  hash: string | null;
  noLongerScheduled: string | null;
  chip: string | null;
  // The scheduled operation this card executes, set only while the card
  // offers Execute for it (#3013).
  scheduledOperationId?: string | null;
  executedHash?: string | null;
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
  const loanBook = useLoanBook(chainId);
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

export function useRiskCouncilActionView({
  chainId,
  call,
  fn,
  noRoleCopy,
  labels,
  enabled,
  executeGate,
  loanId,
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
  onExecuted?: () => void;
}): ActionView {
  const blockedReason = riskCouncilChainReason(chainId);
  const access = useRiskCouncilAccess(chainId, call, fn);
  const relay = useRiskCouncilRelay();
  const op = useScheduledOp(chainId, call);
  const [lastMode, setLastMode] = useState<"schedule" | "execute">("execute");

  const canCall = access.data?.canCall;
  const delayedWithoutCall =
    call === null && canCall != null && !canCall.immediate && canCall.delay > 0;
  const found = delayedWithoutCall
    ? { operationId: "", readyAt: 0 }
    : (access.data?.schedule ?? undefined);
  const { action, readyAt, remainingSec, expired } = useScheduledOperation(
    canCall,
    found,
  );
  const mode =
    action === "execute-now" || action === "execute-scheduled"
      ? "execute"
      : action === "schedule"
        ? "schedule"
        : null;

  const gate = mode === "execute" ? (executeGate ?? null) : null;
  const disabled =
    blockedReason != null ||
    !enabled ||
    mode === null ||
    call === null ||
    gate !== null ||
    (action === "execute-scheduled" && remainingSec > 0) ||
    relay.isPending;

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
    !expired &&
    !delayedWithoutCall &&
    access.dataUpdatedAt - op.scheduledAt > LATENCY_GRACE_MS;

  return {
    action,
    roleLine:
      blockedReason ??
      (action === "execute-scheduled"
        ? scheduleText(readyAt, remainingSec)
        : expired && action === "schedule"
          ? "The scheduled operation expired. Schedule it again."
          : riskCouncilRoleLine(
              action,
              canCall?.delay ?? null,
              readyAt || null,
              // Name the address so a wrong vault reads as such (#2755).
              access.data?.address
                ? `${noRoleCopy} Connected wallet: ${truncateAddress(access.data.address)}.`
                : noRoleCopy,
            )),
    buttonLabel,
    disabled,
    notice: blockedReason ?? gate,
    pending: relay.isPending,
    stageText: relay.isPending ? stageLabel(relay.stage, "Working…") : "",
    error: relayError ?? accessError,
    hash: relay.hash,
    executedHash: lastMode === "execute" ? relay.hash : null,
    noLongerScheduled: noLonger ? NO_LONGER_SCHEDULED : null,
    chip: chipFor(action, canCall?.delay),
    scheduledOperationId:
      action === "execute-scheduled" && found?.operationId
        ? found.operationId
        : null,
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
