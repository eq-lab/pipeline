// spec: docs/frontend/trustee-flows.md#risk-council-completed-actions
import { useAuditLog, type AuditLogItem } from "@/api/useAuditLog";
import { formatIsoDateTimeUtc } from "@/utils/formatDate";
import { formatUsdDecimal } from "@/utils/formatUsd";
import { toUserError, type UserFacingError } from "@/utils/userError";
import { CLOSURE_LABELS, type PendingOpItem } from "./-risk-council-pending";
import type { LabelValue } from "./-risk-council-shared";

export interface CompletedAction {
  key: string;
  title: string;
  rows: LabelValue[];
  txHash: string | null;
}

export interface CompletedHistory {
  actions: CompletedAction[];
  loading: boolean;
  error: UserFacingError | null;
}

type Described = Pick<CompletedAction, "title" | "rows">;
type Describe = (item: AuditLogItem) => Described | null;

export function describeResolution(item: AuditLogItem): Described | null {
  if (item.event_name === "LoanWrittenDown") {
    const { amount } = item.details;
    return {
      title: "Written down",
      rows: [
        {
          label: "Amount",
          value: typeof amount === "string" ? formatUsdDecimal(amount) : "—",
        },
      ],
    };
  }
  const reason = item.details.closure_reason;
  if (
    item.event_name === "LoanClosed" &&
    (reason === "Default" || reason === "OtherWriteDown")
  ) {
    return {
      title: "Defaulted loan closed",
      rows: [{ label: "Closure reason", value: CLOSURE_LABELS[reason] }],
    };
  }
  return null;
}

export function describeDefault(item: AuditLogItem): Described | null {
  if (item.event_name !== "LoanDefaulted") return null;
  const { outstanding } = item.details;
  return {
    title: "Default declared",
    rows:
      typeof outstanding === "string"
        ? [
            {
              label: "Outstanding principal",
              value: formatUsdDecimal(outstanding),
            },
          ]
        : [],
  };
}

function completedActions(
  items: ReadonlyArray<AuditLogItem> | undefined,
  loanId: number | null,
  describe: Describe,
): CompletedAction[] {
  if (items === undefined || loanId === null) return [];
  const own = items.filter((item) => item.scope.loan_id === String(loanId));
  const drawn = own.findIndex((item) => item.event_name === "LoanDrawn");
  return (drawn === -1 ? own : own.slice(0, drawn))
    .flatMap((item, index) => {
      const action = describe(item);
      if (action === null) return [];
      const txHash = item.tx_hash ?? null;
      return [
        {
          key: `${txHash}-${item.event_name}-${index}`,
          title: action.title,
          rows: [
            ...action.rows,
            { label: "Executed", value: formatIsoDateTimeUtc(item.timestamp) },
          ],
          txHash,
        },
      ];
    })
    .reverse();
}

export function useCompletedActions(
  chainId: number,
  loanId: number | null,
  describe: Describe,
): CompletedHistory {
  const audit = useAuditLog(chainId);
  return {
    actions: completedActions(audit.data?.items, loanId, describe),
    loading: audit.isLoading,
    error:
      audit.error && audit.data === undefined
        ? toUserError(audit.error, "Failed to load the completed actions.")
        : null,
  };
}

function normalizedHash(hash: string): string {
  return hash.toLowerCase().replace(/^0x/, "");
}

export function isIndexed(
  completed: ReadonlyArray<CompletedAction>,
  hash: string,
): boolean {
  return completed.some(
    ({ txHash }) =>
      txHash !== null && normalizedHash(txHash) === normalizedHash(hash),
  );
}

export function withoutIndexed(
  pending: ReadonlyArray<PendingOpItem>,
  completed: ReadonlyArray<CompletedAction>,
): PendingOpItem[] {
  return pending.filter(
    ({ executed }) => executed === null || !isIndexed(completed, executed.hash),
  );
}
