// spec: docs/product-specs/trustee-actions.md#trustee-app
import { Link } from "@tanstack/react-router";
import { fordefiLink, type TrusteeAction } from "@/api/useTrusteeActions";

export function SentForApproval({
  action,
  what,
}: {
  action: TrusteeAction | null | undefined;
  what: string;
}) {
  if (!action) return null;
  return (
    <p
      data-testid="action-sent"
      className="font-[family-name:var(--font-body)] text-[14px] text-[color:var(--color-pipeline-ink)]"
    >
      {what} sent for approval.{" "}
      <a
        className="underline"
        href={fordefiLink(action)}
        target="_blank"
        rel="noreferrer"
      >
        Open Fordefi
      </a>{" "}
      ·{" "}
      <Link className="underline" to="/actions">
        My actions
      </Link>
    </p>
  );
}
