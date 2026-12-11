/**
 * Page orchestration hook for the Origination details page's
 * Approve/Reject/Request-changes controls. Co-located with the route per
 * `docs/FRONTEND.md` rule 2 — `origination.$id.tsx` stays JSX-only; this
 * hook owns the reject-dialog, the request-changes-dialog, and the
 * approve-mint-confirmation-dialog open/close state, and maps mutation
 * errors to user-facing copy.
 *
 * spec: docs/frontend/trustee-flows.md#approve--mint-confirmation-dialog-838-figma-node-411613943,
 * docs/frontend/trustee-flows.md#chain-first-approve-ordering-831,
 * docs/frontend/trustee-flows.md#review-error-copy (#1041 → the shared
 * toUserError table, docs/frontend/error-handling.md),
 * docs/frontend/trustee-flows.md#request-changes-1017.
 */
import { useState } from "react";
import { useReviewSubmission } from "@/api/useReviewSubmission";
import {
  useDrawLoan,
  useDrawSchedule,
  type DrawPhase,
} from "@/api/useDrawLoan";
import {
  DEAD_STATUSES,
  useHoldsTrusteeRole,
  useLatestAction,
  type TrusteeAction,
} from "@/api/useTrusteeActions";
import { drawChainReason } from "@/lib/targetChains";
import { useLoanSubmissions } from "@/api/useLoanSubmissions";
import { drawLoanBlockedReason, readyDrawLoanArgs } from "@/lib/drawLoanArgs";
import { toUserError, type UserFacingError } from "@/utils/userError";

export interface UseOriginationReviewResult {
  /**
   * Fires the chain-first Approve flow (mint, then review) — no-op if
   * already Approved. As of issue #838 this is invoked as the
   * `-ApproveMintDialog`'s "Mint loan" confirm action, not directly by the
   * page's Approve button (see `openApprove`).
   */
  approve: () => void;
  /**
   * Why Approve is unavailable for this submission (#1536/#1573: the on-chain
   * draw runs on Stellar and the configured EVM chain), or `null` when it can proceed.
   */
  approveBlockedReason: string | null;
  /**
   * Set when the loan is already on-chain (drawn this session, or the served
   * submission is still InReview with a `loan_id`): Confirm only records the
   * review, no draw.
   */
  approveReviewOnlyNotice: string | null;
  /** Opens the approve & mint confirmation dialog (issue #838). */
  openApprove: () => void;
  /** Closes the approve & mint dialog without minting. */
  cancelApprove: () => void;
  /** Opens the reason dialog. */
  openReject: () => void;
  /** Closes the reject-reason dialog without submitting. */
  cancelReject: () => void;
  /** Fires the Reject mutation with the given (already-trimmed) reason. */
  submitReject: (reason: string) => void;
  /** Opens the request-changes reason dialog (#1017). */
  openRequestChanges: () => void;
  /** Closes the request-changes dialog without submitting. */
  cancelRequestChanges: () => void;
  /**
   * Fires the ChangesRequested review mutation with the given
   * (already-trimmed) reason — a pure DB call, no on-chain step (#1017).
   */
  submitRequestChanges: (reason: string) => void;
  /** True while the mint, the review call, or Reject is in flight. */
  isPending: boolean;
  /**
   * Progress label for the "Mint loan" confirm action while minting (issue
   * #831 Open Question 5: "Waiting for wallet signature…" -> "Submitting
   * on-chain…" -> "Confirming…" -> "Finalizing approval…"). `null` when not
   * minting.
   */
  mintingLabel: string | null;
  /** User-facing error copy, mapped from the last failed step, or `null`. */
  errorMessage: string | null;
  /** Full raw text behind `errorMessage`, for `InlineError`'s details dialog, or `null`. */
  errorDetails: string | null;
  /** Whether the approve & mint confirmation dialog is open (issue #838). */
  approveOpen: boolean;
  /** Whether the reject-reason dialog is open. */
  rejectOpen: boolean;
  /** Whether the request-changes reason dialog is open (#1017). */
  requestChangesOpen: boolean;
  /**
   * On-chain id of the loan drawn in this session (#876) — lets the Approved
   * banner deep-link to `/loans/{id}`. `null` before a successful mint, or if
   * the id couldn't be recovered from the tx (or after a page reload — the
   * mint mutation's data is not persisted; same accepted residual as the
   * idempotency marker).
   */
  mintedLoanId: number | null;
  sentAction: TrusteeAction | null;
  /** The draw's schedule state, from the API and the chain; `null` if not scheduled. */
  drawPhase: DrawPhase | null;
  executeDisabled: boolean;
  executeBlockedReason: string | null;
  executeDraw: () => void;
  executeError: string | null;
}

export const NOT_COUNCIL_MEMBER =
  "Only Risk Council members can approve: the loan is drawn through the Risk Council.";

export function useOriginationReview(id: string): UseOriginationReviewResult {
  const reviewMutation = useReviewSubmission();
  const drawLoanMutation = useDrawLoan();
  const [approveOpen, setApproveOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [requestChangesOpen, setRequestChangesOpen] = useState(false);
  const submissionId = Number(id);

  // Shares the `["loan-submissions", ...]` query cache with
  // `useOriginationDetail` (same default — no `status` filter) so this
  // never triggers a second network fetch.
  const { data: submissions } = useLoanSubmissions();
  const submission = submissions?.find((s) => s.id === submissionId);
  const alreadyDrawn =
    !!submission &&
    submission.status === "InReview" &&
    submission.loan_id != null;
  const sentAction = drawLoanMutation.data?.action ?? null;
  // A schedule that died in Fordefi no longer blocks a new Approve.
  const sentLatest = useLatestAction(sentAction);
  const sentLive =
    sentLatest != null && !DEAD_STATUSES.includes(sentLatest.status);
  // draw_loan is a Risk Council call (#2669): only its members may approve and draw.
  const councilMember = useHoldsTrusteeRole(
    "risk_council",
    submission?.target_chain_id,
  );
  const approveReviewOnlyNotice = alreadyDrawn
    ? "Already on-chain — confirm to record the review (off-chain, no transaction)."
    : null;
  const schedule = useDrawSchedule(
    submission?.target_chain_id,
    submission?.draw_loan?.metadata_uri,
  );
  const phase = alreadyDrawn ? null : schedule.phase;
  const executeBlockedReason =
    councilMember === false ? NOT_COUNCIL_MEMBER : null;
  // The schedule is read from the API and the chain, so it survives a reload.
  const approveBlockedReason =
    !submission || alreadyDrawn
      ? null
      : schedule.executed
        ? "The draw is executed on chain — waiting for the loan to be linked."
        : phase || sentLive
        ?"The draw is already scheduled — use Execute below."
        : schedule.readError
          ? // A done schedule exists but its ready time is unreadable: a new
            // Approve would only fail the same way, so show why instead.
            `The draw is already scheduled, but its ready time could not be read: ${schedule.readError.message}`
          : (drawChainReason(submission.target_chain_id) ??
          (councilMember === false ? NOT_COUNCIL_MEMBER : null) ??
          drawLoanBlockedReason(submission.draw_loan));

  // Fires the review call and, on success, closes the approve dialog (issue
  // #838) — the footer then flips to the Approved banner via the existing
  // list-invalidation-driven refetch (`-origination-detail.ts`).
  function fireApprovalReview() {
    reviewMutation.mutate(
      { id: submissionId, decision: "Approved" },
      { onSuccess: () => setApproveOpen(false) },
    );
  }

  function approve() {
    if (!submission) return;
    // No-double-mint guard: an already-Approved submission needs no further
    // on-chain action.
    if (submission.status === "Approved") return;

    // Idempotency guard — spec: docs/frontend/trustee-flows.md#chain-first-approve-ordering-831.
    if (alreadyDrawn) {
      fireApprovalReview();
      return;
    }
    if (approveBlockedReason) return;

    const args = readyDrawLoanArgs(submission.draw_loan);
    if (!args) return;
    drawLoanMutation
      .mutateAsync({ args, chainId: submission.target_chain_id })
      .then(() => setApproveOpen(false))
      .catch(() => {});
  }

  function openApprove() {
    if (approveBlockedReason) return;
    reviewMutation.reset();
    setApproveOpen(true);
  }

  // Skips resetting `drawLoanMutation` once it has already succeeded — see
  // the idempotency guard above.
  function cancelApprove() {
    setApproveOpen(false);
    reviewMutation.reset();
    if (!drawLoanMutation.isSuccess) {
      drawLoanMutation.reset();
    }
  }

  function openReject() {
    reviewMutation.reset();
    setRejectOpen(true);
  }

  function cancelReject() {
    setRejectOpen(false);
    reviewMutation.reset();
  }

  function submitReject(reason: string) {
    reviewMutation.mutate(
      { id: submissionId, decision: "Rejected", reason },
      { onSuccess: () => setRejectOpen(false) },
    );
  }

  // Request-changes trio (#1017) — mirrors the reject trio exactly: a pure DB
  // review call (no mint, no wallet), sharing `reviewMutation` and its
  // error mapping; the footer flips to the #950 Changes-requested banner via
  // the same list-invalidation refetch.
  function openRequestChanges() {
    reviewMutation.reset();
    setRequestChangesOpen(true);
  }

  function cancelRequestChanges() {
    setRequestChangesOpen(false);
    reviewMutation.reset();
  }

  function submitRequestChanges(reason: string) {
    reviewMutation.mutate(
      { id: submissionId, decision: "ChangesRequested", reason },
      { onSuccess: () => setRequestChangesOpen(false) },
    );
  }

  // Mint-succeeded-but-review-failed is a distinct known limitation (issue
  // #831 Open Question 4) — not a plain `toUserError` review-mapping case,
  // since retrying would attempt a second on-chain mint.
  const mappedError: UserFacingError | null = drawLoanMutation.error
    ? toUserError(
        drawLoanMutation.error,
        "The on-chain transaction failed. Please try again.",
      )
    : reviewMutation.error
      ? toUserError(reviewMutation.error)
      : null;

  const mintingLabel = drawLoanMutation.isPending
    ? "Sending for approval…"
    : null;

  return {
    approve,
    approveBlockedReason,
    approveReviewOnlyNotice,
    openApprove,
    cancelApprove,
    openReject,
    cancelReject,
    submitReject,
    openRequestChanges,
    cancelRequestChanges,
    submitRequestChanges,
    isPending: drawLoanMutation.isPending || reviewMutation.isPending,
    mintingLabel,
    errorMessage: mappedError?.message ?? null,
    errorDetails: mappedError?.details ?? null,
    approveOpen,
    rejectOpen,
    requestChangesOpen,
    mintedLoanId: drawLoanMutation.mintedLoanId,
    sentAction,
    drawPhase: phase,
    executeDisabled:
      phase?.kind !== "ready" ||
      executeBlockedReason !== null ||
      schedule.executing,
    executeBlockedReason,
    executeDraw: schedule.execute,
    executeError: schedule.executeError?.message ?? null,
  };
}
