// spec: docs/frontend/trustee-flows.md#risk-council-draw-and-rollover-2713
import { formatReadyAt } from "@/lib/accessManagerAction";

export function scheduleText(readyAt: number, remainingSec: number): string {
  const left =
    remainingSec > 0
      ? `${Math.floor(remainingSec / 3600)}h ${Math.floor((remainingSec % 3600) / 60)}m ${remainingSec % 60}s left`
      : "ready to execute";
  return `Scheduled · executable from ${formatReadyAt(readyAt)} · ${left}`;
}

export function CouncilSchedule({
  testId,
  readyAt,
  remainingSec,
  detail,
  label,
  disabled,
  onExecute,
  fullWidth = false,
}: {
  testId: string;
  readyAt: number;
  remainingSec: number;
  detail?: string;
  label: string;
  disabled: boolean;
  onExecute: () => void;
  /** Stretch the execute button to its card (loan page action cards, #2961). */
  fullWidth?: boolean;
}) {
  return (
    <div className="flex flex-col items-start gap-[10px]">
      <p
        data-testid={`${testId}-state`}
        className="font-[family-name:var(--font-body)] text-[14px] leading-[19.6px] text-[color:var(--color-pipeline-ink-muted)]"
      >
        {detail ? `${detail} · ` : ""}
        {scheduleText(readyAt, remainingSec)}
      </p>
      <button
        type="button"
        disabled={disabled}
        onClick={onExecute}
        data-testid={`${testId}-execute`}
        className={`h-[40px] rounded-[4px] bg-[#000080] px-[17px] font-[family-name:var(--font-body)] text-[16px] text-white disabled:cursor-not-allowed disabled:opacity-50${fullWidth ? " w-full" : ""}`}
      >
        {label}
      </button>
    </div>
  );
}
