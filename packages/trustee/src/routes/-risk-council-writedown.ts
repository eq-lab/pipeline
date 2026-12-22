// spec: docs/frontend/trustee-flows.md#risk-council-actions
import { useState } from "react";
import { useAuditLog } from "@/api/useAuditLog";
import type {
  RiskCouncilCall,
  RiskCouncilClosureReason,
} from "@/api/useRiskCouncil";
import { chainAmountDecimals, riskCouncilTargetId } from "@/lib/targetChains";
import { usdInputToSacBaseUnits } from "@/utils/stellarSacUnits";
import { toUserError, type UserFacingError } from "@/utils/userError";
import { formatChainAmount } from "./-repayment-recovery";
import {
  completedResolutionActions,
  withoutIndexed,
  type CompletedAction,
} from "./-risk-council-history";
import {
  executedFn,
  useLoanPendingOps,
  type PendingOpItem,
} from "./-risk-council-pending";
import {
  chainStateRows,
  formatLoanLabel,
  useRiskCouncilActionView,
  useRiskCouncilLoanBase,
  type ActionView,
  type LabelValue,
  type PageState,
} from "./-risk-council-shared";

export const RESOLUTION_NO_ROLE =
  "Writing down, closing a defaulted loan and curing belong to the Risk Council.";
export const CLOSE_GATE = "Executable once the outstanding principal is zero.";
export const CURE_EFFECTS =
  "The loan returns to WatchList. The pocket stays open; later repayments still go to the pocket holders.";
export const NOT_IN_DEFAULT = "This loan is not in Default.";
export const LOAN_CLOSED = "This loan is Closed.";

export const CLOSURE_TABLE: ReadonlyArray<{
  reason: RiskCouncilClosureReason;
  label: string;
  who: string;
  delay: string;
}> = [
  {
    reason: "Default",
    label: "Default",
    who: "Risk Council only",
    delay: "24 hours",
  },
  {
    reason: "OtherWriteDown",
    label: "Other write-down",
    who: "Risk Council only",
    delay: "24 hours",
  },
];

export function closeExecuteGate(
  outstanding: string | null | undefined,
): string | null {
  return outstanding === "0" ? null : CLOSE_GATE;
}

export function writeDownPrefill(
  outstanding: string | null | undefined,
  chainId: number,
): string {
  return outstanding == null ? "" : formatChainAmount(outstanding, chainId);
}

export function buildWriteDownCall(
  loanId: number | null,
  amountInput: string,
  chainId: number,
): RiskCouncilCall | null {
  const amount = usdInputToSacBaseUnits(
    amountInput,
    chainAmountDecimals(chainId),
  );
  if (loanId === null || amount === null) return null;
  return { fn: "write_down", loanId, amount };
}

export interface WriteDownView {
  amountInput: string;
  setAmountInput: (value: string) => void;
  action: ActionView;
}

export interface CloseView {
  reason: RiskCouncilClosureReason;
  setReason: (value: RiskCouncilClosureReason) => void;
  action: ActionView;
}

export interface RiskCouncilWritedownView {
  state: PageState;
  errorMessage: string | null;
  errorDetails: string | null;
  loanId: string;
  loan: string;
  chainState: LabelValue[];
  notInDefault: boolean;
  closed: boolean;
  completed: CompletedAction[];
  completedLoading: boolean;
  completedError: UserFacingError | null;
  visible: { writeDown: boolean; close: boolean; cure: boolean };
  unavailable: string | null;
  writeDown: WriteDownView;
  close: CloseView;
  cure: { effects: string; action: ActionView };
  pending: PendingOpItem[];
  expectedTarget: string;
  pendingGateFor: (item: PendingOpItem) => string | null;
}

export function useRiskCouncilWritedown(
  chainId: number,
  loanIdParam: string,
): RiskCouncilWritedownView {
  const base = useRiskCouncilLoanBase(chainId, loanIdParam);
  const [amountEdit, setAmountEdit] = useState<string | null>(null);
  const [reason, setReason] = useState<RiskCouncilClosureReason>("Default");

  const pending = useLoanPendingOps({
    chainId,
    loanId: base.loanId,
    entry: base.entry,
  });
  const inDefault = base.chainStatus === "Default";
  const notInDefault = base.chainStatus != null && !inDefault;
  const closed = base.chainStatus === "Closed";
  const audit = useAuditLog(chainId);
  const completed = completedResolutionActions(audit.data?.items, base.loanId);
  const outstanding = base.chainState?.money.outstanding;
  const amountInput = amountEdit ?? writeDownPrefill(outstanding, chainId);

  const writeDown = useRiskCouncilActionView({
    chainId,
    call: buildWriteDownCall(base.loanId, amountInput, chainId),
    fn: "write_down",
    noRoleCopy: RESOLUTION_NO_ROLE,
    labels: {
      now: "Write down",
      schedule: "Schedule write-down",
      execute: "Execute write-down",
    },
    enabled: inDefault,
  });
  const close = useRiskCouncilActionView({
    chainId,
    call:
      base.loanId === null
        ? null
        : { fn: "close_defaulted", loanId: base.loanId, reason },
    fn: "close_defaulted",
    noRoleCopy: RESOLUTION_NO_ROLE,
    labels: {
      now: "Close defaulted loan",
      schedule: "Schedule close",
      execute: "Execute close",
    },
    enabled: inDefault,
    executeGate: closeExecuteGate(outstanding),
  });
  const cure = useRiskCouncilActionView({
    chainId,
    call: base.loanId === null ? null : { fn: "cure", loanId: base.loanId },
    fn: "cure",
    noRoleCopy: RESOLUTION_NO_ROLE,
    labels: { now: "Cure", schedule: "Schedule cure", execute: "Execute cure" },
    enabled: inDefault,
  });

  return {
    state: base.state,
    errorMessage: base.errorMessage,
    errorDetails: base.errorDetails,
    loanId: loanIdParam,
    loan: formatLoanLabel(base.entry?.originator, base.entry?.commodity),
    chainState: chainStateRows(chainId, base.chainState, [
      "status",
      "outstanding",
      "disbursed",
      "repaid",
      "writtenDown",
      "pocket",
      "closure",
    ]),
    notInDefault,
    closed,
    completed,
    completedLoading: audit.isLoading,
    completedError:
      audit.error && audit.data === undefined
        ? toUserError(audit.error, "Failed to load the completed actions.")
        : null,
    visible: {
      writeDown: !notInDefault && outstanding !== "0",
      close: !notInDefault && !executedFn(pending, "close_defaulted"),
      cure: !notInDefault && !executedFn(pending, "cure"),
    },
    unavailable: closed ? LOAN_CLOSED : notInDefault ? NOT_IN_DEFAULT : null,
    writeDown: {
      amountInput,
      setAmountInput: setAmountEdit,
      action: writeDown,
    },
    close: { reason, setReason, action: close },
    cure: { effects: CURE_EFFECTS, action: cure },
    pending: withoutIndexed(pending, completed),
    expectedTarget: riskCouncilTargetId(chainId, "loan_registry"),
    pendingGateFor: (item) =>
      item.fn === "close_defaulted" && outstanding != null
        ? closeExecuteGate(outstanding)
        : null,
  };
}
