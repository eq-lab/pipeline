// spec: docs/product-specs/trustee-actions.md#trustee-app
import { createFileRoute } from "@tanstack/react-router";
import { InlineError } from "@pipeline/ui";
import {
  fordefiLink,
  useRebuildTrusteeAction,
  useTrusteeActions,
  type TrusteeAction,
} from "@/api/useTrusteeActions";

const LINE_COLOR = "rgba(56, 55, 53, 0.18)";
const CELL =
  "px-[14px] py-[14px] text-left align-top font-[family-name:var(--font-body)] text-[15px]";

const STATUS_LABELS: Record<string, string> = {
  queued: "Queued",
  creating: "Pending",
  waiting_approval: "Waiting for approval",
  signed: "Signed",
  submitted: "Submitted",
  done: "Done",
  failed: "Failed",
  expired: "Expired",
  rejected: "Rejected",
  rebuild_needed: "Needs rebuild",
};

function describe(a: TrusteeAction): string {
  const p = a.params;
  if (a.type === "update_mutable") {
    return `Update lifecycle — loan ${String(p.loan_id)} → ${String(p.status)}`;
  }
  if (p.mode == null) return a.type;
  const verb = p.mode === "schedule" ? "Schedule" : "Execute";
  return p.loan_id == null
    ? `${verb} ${a.type}`
    : `${verb} ${a.type} — loan ${String(p.loan_id)}`;
}

function RebuildButton({ id }: { id: string }) {
  const rebuild = useRebuildTrusteeAction();
  return (
    <div>
      <button
        type="button"
        className="mt-[6px] underline disabled:opacity-50"
        disabled={rebuild.isPending}
        onClick={() => rebuild.mutate(id)}
      >
        Rebuild and send for approval
      </button>
      {rebuild.error && (
        <div className="text-[13px] text-[color:var(--color-pipeline-negative)]">
          {rebuild.error.message}
        </div>
      )}
    </div>
  );
}

function ActionRow({ a, rebuilt }: { a: TrusteeAction; rebuilt: boolean }) {
  return (
    <tr
      data-testid="trustee-action-row"
      style={{ borderTop: `1px solid ${LINE_COLOR}` }}
    >
      <td className={CELL}>{new Date(a.created_at).toLocaleString()}</td>
      <td className={CELL}>{describe(a)}</td>
      <td className={CELL}>
        {STATUS_LABELS[a.status] ?? a.status}
        {a.error && (
          <div className="text-[13px] text-[color:var(--color-pipeline-negative)]">
            {a.error}
          </div>
        )}
        {a.status === "rebuild_needed" && !rebuilt && (
          <RebuildButton id={a.id} />
        )}
      </td>
      <td className={CELL}>
        <a
          className="underline"
          href={fordefiLink(a)}
          target="_blank"
          rel="noreferrer"
        >
          Fordefi
        </a>
        {a.tx_hash && (
          <div className="text-[13px] break-all text-[color:var(--color-pipeline-ink-muted)]">
            {a.tx_hash}
          </div>
        )}
      </td>
    </tr>
  );
}

function Actions() {
  const { data, error, isLoading } = useTrusteeActions();
  return (
    <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-[26px] px-4 py-12 md:px-8">
      <h1 className="font-[family-name:var(--font-display)] text-[64px] leading-[64px] text-[rgba(56,55,53,0.3)]">
        My actions
      </h1>
      {error ? (
        <InlineError
          message="Failed to load your actions."
          details={error.message}
        />
      ) : isLoading ? (
        <p aria-busy="true">Loading…</p>
      ) : !data?.length ? (
        <p data-testid="trustee-actions-empty">
          No actions yet. Actions you send for approval in Fordefi appear here.
        </p>
      ) : (
        <table className="w-full rounded-[4px] bg-[color:var(--color-pipeline-surface)]">
          <thead>
            <tr>
              {["Sent", "Action", "Status", "Fordefi"].map((h) => (
                <th
                  key={h}
                  className={`${CELL} text-[color:var(--color-pipeline-ink-muted)]`}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((a) => (
              <ActionRow
                key={a.id}
                a={a}
                rebuilt={data.some((r) => r.rebuild_of === a.id)}
              />
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}

export const Route = createFileRoute("/actions")({
  component: Actions,
});
