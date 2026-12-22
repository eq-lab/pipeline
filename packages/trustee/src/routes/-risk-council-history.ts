// spec: docs/frontend/trustee-flows.md#risk-council-completed-actions
import type { AuditLogItem } from "@/api/useAuditLog";
import { formatIsoDateTimeUtc } from "@/utils/formatDate";
import { formatUsdDecimal } from "@/utils/formatUsd";
import { CLOSURE_LABELS, type PendingOpItem } from "./-risk-council-pending";
import type { LabelValue } from "./-risk-council-shared";

export interface CompletedAction {
  key: string;
  title: string;
  rows: LabelValue[];
  txHash: string | null;
}

function describe(
  item: AuditLogItem,
): Pick<CompletedAction, "title" | "rows"> | null {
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

export function completedResolutionActions(
  items: ReadonlyArray<AuditLogItem> | undefined,
  loanId: number | null,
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

function normalizedHash(hash: string): string {
  return hash.toLowerCase().replace(/^0x/, "");
}

export function withoutIndexed(
  pending: ReadonlyArray<PendingOpItem>,
  completed: ReadonlyArray<CompletedAction>,
): PendingOpItem[] {
  const indexed = new Set(
    completed.flatMap(({ txHash }) =>
      txHash === null ? [] : [normalizedHash(txHash)],
    ),
  );
  return pending.filter(
    ({ executed }) =>
      executed === null || !indexed.has(normalizedHash(executed.hash)),
  );
}
