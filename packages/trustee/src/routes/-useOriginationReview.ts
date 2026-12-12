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
import type { DrawLoanArgs, RelayMode } from "@pipeline/wallet-connect";
import { useCouncilLoan } from "@/api/useCouncilLoan";
import { useDrawLoan, type DrawLoanStage } from "@/api/useDrawLoan";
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
  approveHidden: boolean;
  approveConfirmLabel: string | null;
  drawSchedule: { readyAt: number; remainingSec: number } | null;
  executeDraw: () => void;
  executeDisabled: boolean;
}

export const DRAW_NO_ROLE =
  "Approving draws the loan on-chain, which belongs to the Risk Council.";
export const DRAW_SCHEDULED =
  "The draw is scheduled — execute it below once it is ready.";

/**
 * Maps a thrown `useDrawLoan` (on-chain mint) error to user-facing copy.
 * Uses substring heuristics on the error message since wallet kits/Soroban
 * RPC don't expose a stable typed error taxonomy for "user rejected" vs.
 * other failures. Kept local rather than folded into the shared
 * `toUserError` table (#1037) — every branch here carries Approve-specific
 * wording ("the loan", "Click Approve again") that would be wrong on the
 * other four on-chain hooks sharing `toUserError`'s generic copy.
 * spec: docs/frontend/error-handling.md
 */
function mapMintError(error: Error): UserFacingError {
  const details = error.message;

  if (/simulation error/i.test(details)) {
    return {
      message:
        "Could not verify the loan on-chain. No signature was requested — safe to retry.",
      details,
      isSpecific: true,
    };
  }
  if (/reject|cancel|declin|denied|dismiss/i.test(details)) {
    return {
      message: "Signature cancelled. Click Approve again to retry.",
      details,
      isSpecific: true,
    };
  }
  if (/invalid draw_loan input/i.test(details)) {
    return {
      message:
        "This submission's on-chain inputs are incomplete. No signature was requested.",
      details,
      isSpecific: true,
    };
  }
  if (/not configured/i.test(details)) {
    return {
      message: "On-chain minting isn't configured for this environment.",
      details,
      isSpecific: true,
    };
  }
  if (/not connected/i.test(details)) {
    return {
      message: "Connect your trustee wallet to approve on-chain.",
      details,
      isSpecific: true,
    };
  }
  return {
    message: "The on-chain transaction failed. Please try again.",
    details,
    isSpecific: false,
  };
}

/** Progress copy for each `useDrawLoan` stage, shown on the Approve button. */
function mintStageLabel(stage: DrawLoanStage | null): string {
  switch (stage) {
    case "awaiting-signature":
      return "Waiting for wallet signature…";
    case "submitting":
      return "Submitting on-chain…";
    case "confirming":
      return "Confirming…";
    default:
      return "Registering on-chain…";
  }
}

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
  const drawn = drawLoanMutation.isSuccess && drawLoanMutation.mode === "execute";
  const reviewOnly = drawn || alreadyDrawn;
  const drawArgs =
    submission?.status === "InReview" && !reviewOnly
      ? readyDrawLoanArgs(submission.draw_loan)
      : null;
  const council = useCouncilLoan(
    submission?.target_chain_id,
    "draw_loan",
    drawArgs ? { fn: "draw_loan", args: drawArgs } : null,
  );
  const scheduled = !reviewOnly && council.readyAt > 0;
  const approveReviewOnlyNotice = reviewOnly
    ? "Already on-chain — confirm to record the review."
    : null;
  const approveBlockedReason =
    !submission || reviewOnly
      ? null
      : (drawChainReason(submission.target_chain_id) ??
        drawLoanBlockedReason(submission.draw_loan) ??
        (scheduled ? DRAW_SCHEDULED : null) ??
        (council.action === "no-role" ? DRAW_NO_ROLE : council.waitingReason));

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
    if (reviewOnly) {
      fireApprovalReview();
      return;
    }
    if (approveBlockedReason || !drawArgs) return;
    const mode = council.action === "schedule" ? "schedule" : "execute";
    draw(drawArgs, mode, () =>
      mode === "schedule" ? setApproveOpen(false) : fireApprovalReview(),
    );
  }

  function draw(
    args: DrawLoanArgs,
    mode: RelayMode,
    onDone: () => void,
  ): void {
    drawLoanMutation
      .mutateAsync({ args, chainId: submission?.target_chain_id, mode })
      .then(onDone)
      .catch(() => {});
  }

  function executeDraw() {
    if (!scheduled || council.remainingSec > 0 || !drawArgs) return;
    reviewMutation.reset();
    draw(drawArgs, "execute", fireApprovalReview);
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
    if (!drawn) {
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
    ? mapMintError(drawLoanMutation.error)
    : reviewMutation.error
      ? drawn
        ? {
            message:
              "The loan was drawn on-chain, but marking it Approved failed. Click Approve again — it only records the review and does not draw the loan again.",
            details: reviewMutation.error.message || "unknown error",
            isSpecific: true,
          }
        : toUserError(reviewMutation.error)
      : null;

  const mintingLabel = drawLoanMutation.isPending
    ? mintStageLabel(drawLoanMutation.stage)
    : drawn && reviewMutation.isPending
      ? "Finalizing approval…"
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
    approveHidden: !reviewOnly && council.action === "no-role",
    approveConfirmLabel:
      council.action === "schedule" && !reviewOnly ? "Schedule draw" : null,
    drawSchedule: scheduled
      ? { readyAt: council.readyAt, remainingSec: council.remainingSec }
      : null,
    executeDraw,
    executeDisabled:
      !scheduled || council.remainingSec > 0 || drawLoanMutation.isPending,
  };
}
