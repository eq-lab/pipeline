import { useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCompleteDisbursement } from "@/api/useCompleteDisbursement";
import { useCanAct } from "@/auth/useCanAct";
import { useRolloverCouncil, type RolloverCouncil } from "@/api/useRollover";
import { CouncilSchedule } from "@/components/CouncilSchedule";
import { percentToBps } from "@/utils/rateUnits";
import { dateInputToUnixUtc, formatMaturityDate } from "@/utils/formatDate";
import { formatBpsRate } from "@/utils/formatUsd";
import {
  useLoanMutableState,
  useUpdateLifecycle,
} from "@/api/useUpdateLifecycle";
import { DocumentIcon } from "@/components/DocumentIcon";
import { Select } from "@/components/Select";
import { DetailHero } from "@/components/detail/DetailHero";
import { CardTitle } from "@/components/detail/DetailCard";
import { KeyValueRow } from "@/components/detail/KeyValueRow";
import {
  ATTENTION_AMBER,
  BRAND,
  CARD_CLASS,
  INK,
  INK_MUTED,
  LINE_COLOR,
  NEGATIVE_RED,
  POSITIVE_GREEN,
  cardStyle,
  chipStyle,
} from "@/components/detail/detailTokens";
import {
  allowedLifecycleTargets,
  useLoanDetail,
  type HeroView,
  type LifecycleStep,
  type RegistryView,
  type DocumentDisplay,
} from "./-useLoanDetail";
import {
  type RolloverCard as RolloverCardData,
  type SummaryTile,
  type TileTone,
} from "./-loanDetailStatic";
import type { SecurityCardView } from "./-loanSecurity";
import { lastLoanBookSearch } from "./-loanBookSearch";
import { SecurityRecordsCard } from "./-SecurityRecordsCard";
import { SecurityActionsCard } from "./-SecurityActionsCard";
import { toUserError } from "@/utils/userError";
import { InlineError } from "@pipeline/ui";
import { parseLoanRouteSearch } from "@/lib/loanRoute";
import { RepaymentRecoveryDialog } from "./-RepaymentRecoveryDialog";
import { RegisterDebtTokenAction } from "./-RegisterDebtTokenAction";
import { DisburseAction } from "./-DisburseAction";
import {
  useRecoveryCard,
  type RecoveryCardView,
} from "./-useRepaymentRecoveryDialog";

const ON_CHAIN_ACTIONS: ReadonlySet<string> = new Set([
  "Update lifecycle",
  "Roll over",
  "Record coupon",
  "Record repayment",
  "Close loan",
]);

/** Other actions shown only to a `repayment` role (#2797). */
const REPAYMENT_ACTIONS: ReadonlySet<string> = new Set([
  "Record coupon",
  "Record repayment",
]);

/** Minimal mapped-error shape shared by the three on-chain action dialogs below. */
interface DialogError {
  message: string;
  details: string | null;
}

/**
 * Loan detail page — the destination opened by clicking a loan row on the
 * Loans list (`/loans`, #843). A real route at `/loans/$id`, keyed by the
 * loan-book `loan_id`.
 *
 * spec: docs/frontend/trustee-flows.md#loan-detail (status-conditional
 * layout incl. the #1040 Documents card, Figma → token mapping).
 */

// Lifecycle stepper one-offs. spec: trustee-flows.md#figma--token--px-mapping-411610549.
const STEP_DONE_BG = "rgba(32, 128, 0, 0.08)";
const STEP_DONE_LINE = "rgba(32, 128, 0, 0.3)";
const STEP_ACTIVE_RING = "0px 0px 0px 4px rgba(0, 0, 128, 0.12)";

function toneColor(tone: TileTone): string {
  switch (tone) {
    case "positive":
      return POSITIVE_GREEN;
    case "attention":
      return ATTENTION_AMBER;
    case "negative":
      return NEGATIVE_RED;
    default:
      return INK_MUTED;
  }
}

/** Small circular checkmark for completed lifecycle nodes (redrawn inline, 14px). */
function CheckIcon(props: React.SVGAttributes<SVGSVGElement>) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 14 14"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      width={14}
      height={14}
      {...props}
    >
      <path
        d="M3.5 7L6 9.5L10.5 4.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Hero({ hero }: { hero: HeroView }) {
  return (
    <DetailHero
      backTo="/loans"
      backSearch={lastLoanBookSearch()}
      backLabel={hero.backLabel}
      title={hero.title}
      status={hero.status}
      meta={hero.meta}
      statusTestId="loan-detail-status-chip"
      metaTestId="loan-detail-meta"
    />
  );
}

// ── Deal journey stepper ──────────────────────────────────────────────────────

function JourneyNode({ stage }: { stage: LifecycleStep }) {
  if (stage.state === "done") {
    return (
      <span
        className="flex size-[28px] items-center justify-center rounded-full border border-solid bg-white"
        style={{
          // white base keeps the connector line from showing through the translucent tint
          backgroundImage: `linear-gradient(${STEP_DONE_BG}, ${STEP_DONE_BG})`,
          borderColor: STEP_DONE_LINE,
          color: POSITIVE_GREEN,
        }}
      >
        <CheckIcon />
      </span>
    );
  }
  if (stage.state === "active") {
    return (
      <span
        className="flex size-[28px] items-center justify-center rounded-full font-[family-name:var(--font-body)] text-[13px] leading-[18.2px] text-white"
        style={{ backgroundColor: BRAND, boxShadow: STEP_ACTIVE_RING }}
      >
        {stage.index}
      </span>
    );
  }
  return (
    <span
      className="flex size-[28px] items-center justify-center rounded-full border border-solid bg-white font-[family-name:var(--font-body)] text-[13px] leading-[18.2px]"
      style={{ borderColor: LINE_COLOR, color: INK_MUTED }}
    >
      {stage.index}
    </span>
  );
}

function Lifecycle({ steps }: { steps: LifecycleStep[] }) {
  return (
    <div
      className={`${CARD_CLASS} gap-[20px] px-[32px] pt-[47px] pb-[32px]`}
      style={cardStyle()}
      data-testid="loan-detail-lifecycle"
    >
      <p
        className="font-[family-name:var(--font-body)] text-[12px] leading-[16.8px] tracking-[0.96px] uppercase"
        style={{ color: INK_MUTED }}
      >
        Lifecycle
      </p>
      <div className="flex items-start justify-center">
        {steps.map((stage, i) => {
          const filled = stage.state === "done" || stage.state === "active";
          const labelColor =
            stage.state === "active"
              ? BRAND
              : stage.state === "pending"
                ? INK_MUTED
                : INK;
          return (
            <div
              key={stage.label}
              className="relative flex flex-1 flex-col items-center gap-px px-[4px]"
            >
              {i > 0 && (
                <span
                  aria-hidden="true"
                  className="absolute top-[14px] right-1/2 h-px w-full"
                  style={{
                    backgroundColor: filled ? STEP_DONE_LINE : LINE_COLOR,
                  }}
                />
              )}
              <span className="relative z-[1]">
                <JourneyNode stage={stage} />
              </span>
              <span
                className={`pt-[9px] text-center font-[family-name:var(--font-body)] text-[14px] leading-[19.6px] whitespace-nowrap ${
                  stage.state === "active" ? "font-semibold" : "font-normal"
                }`}
                style={{ color: labelColor }}
              >
                {stage.label}
              </span>
              <span
                className="text-center font-[family-name:var(--font-body)] text-[12px] leading-[16.8px] whitespace-nowrap"
                style={{ color: INK_MUTED }}
              >
                {stage.sub}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Summary tiles ─────────────────────────────────────────────────────────────

function SummaryTiles({ tiles }: { tiles: SummaryTile[] }) {
  return (
    <div
      className="grid w-full grid-cols-1 gap-[14px] md:grid-cols-3"
      data-testid="loan-detail-tiles"
    >
      {tiles.map((tile) => (
        <div
          key={tile.label}
          className={`${CARD_CLASS} items-start px-[21px] py-[19px]`}
          style={cardStyle()}
        >
          <p
            className="font-[family-name:var(--font-body)] text-[12.5px] leading-[17.5px]"
            style={{ color: INK_MUTED }}
          >
            {tile.label}
          </p>
          <p className="font-[family-name:var(--font-display)] text-[26px] leading-[36.4px] text-[#262524]">
            {tile.value}
          </p>
          <p
            className="pt-[6px] font-[family-name:var(--font-body)] text-[12.5px] leading-[17.5px]"
            style={{ color: toneColor(tile.subTone) }}
          >
            {tile.sub}
          </p>
        </div>
      ))}
    </div>
  );
}

// ── Security (live) ───────────────────────────────────────────────────────────

const LTV_TONE_COLOR = {
  negative: NEGATIVE_RED,
  attention: ATTENTION_AMBER,
  neutral: INK,
} as const;

function SecurityCard({
  card,
  loanId,
  chain,
}: {
  card: SecurityCardView;
  loanId: string;
  chain: number;
}) {
  if (card.state === "hidden") return null;
  return (
    <div
      className={`${CARD_CLASS} flex-1 gap-[8px] p-[26px]`}
      style={cardStyle()}
      data-testid="loan-detail-security"
    >
      <CardTitle>Security</CardTitle>

      {card.state === "loading" ? (
        <div
          data-testid="loan-detail-security-loading"
          className="flex flex-col gap-[10px] pt-[6px]"
          aria-busy="true"
        >
          {[0, 1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-[22px] w-full animate-pulse rounded-[4px] bg-[color:var(--color-pipeline-surface-muted)]"
            />
          ))}
        </div>
      ) : card.state === "error" ? (
        <div data-testid="loan-detail-security-error" className="pt-[6px]">
          <InlineError
            message={card.errorMessage ?? "Failed to load the loan security."}
            details={card.errorDetails ?? undefined}
            className="block text-[14px]"
          />
        </div>
      ) : card.state === "no-terms" ? (
        <p
          data-testid="loan-detail-security-no-terms"
          className="pt-[6px] font-[family-name:var(--font-body)] text-[14px] leading-[19.6px]"
          style={{ color: INK_MUTED }}
        >
          {card.notes[0]}
        </p>
      ) : (
        <>
          <div>
            <KeyValueRow label="LTV">
              <span
                data-testid="loan-detail-security-ltv"
                data-tone={card.ltvTone}
                style={{ color: LTV_TONE_COLOR[card.ltvTone] }}
              >
                {card.ltv}
              </span>
              {card.priceStale && (
                <span
                  data-testid="loan-detail-security-price-stale"
                  className="ml-[10px] rounded-[4px] border border-solid px-[8px] py-[2px] text-[12px]"
                  style={chipStyle("attention")}
                >
                  Price stale
                </span>
              )}
            </KeyValueRow>
            {card.rows.map((row, i) => (
              <KeyValueRow
                key={row.label}
                label={row.label}
                isLast={i === card.rows.length - 1}
              >
                {row.value}
              </KeyValueRow>
            ))}
          </div>
          {card.notes.map((note) => (
            <p
              key={note}
              data-testid="loan-detail-security-note"
              className="pt-[10px] font-[family-name:var(--font-body)] text-[13px] leading-[18.2px]"
              style={{ color: INK_MUTED }}
            >
              {note}
            </p>
          ))}
          {card.refreshPending && (
            <p
              data-testid="loan-detail-security-refresh"
              className="pt-[10px] font-[family-name:var(--font-body)] text-[13px] leading-[18.2px]"
              style={{ color: INK_MUTED }}
            >
              Updating from chain…
            </p>
          )}
        </>
      )}
      {card.actionLabel && (
        <Link
          to="/risk-council/security/$id"
          params={{ id: loanId }}
          search={{ chain }}
          data-testid="loan-detail-security-actions"
          className="self-start pt-[10px] font-[family-name:var(--font-body)] text-[14px] text-[#000080] underline"
        >
          {card.actionLabel}
        </Link>
      )}
    </div>
  );
}

// ── Registry state & derived ──────────────────────────────────────────────────

function RegistryCard({ registry }: { registry: RegistryView }) {
  return (
    <div
      className={`${CARD_CLASS} flex-1 gap-[8px] p-[26px]`}
      style={cardStyle()}
      data-testid="loan-detail-registry"
    >
      <CardTitle>Registry state &amp; derived</CardTitle>

      {registry.state === "loading" ? (
        <div
          data-testid="loan-detail-registry-loading"
          className="flex flex-col gap-[10px] pt-[6px]"
          aria-busy="true"
        >
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div
              key={i}
              className="h-[22px] w-full animate-pulse rounded-[4px] bg-[color:var(--color-pipeline-surface-muted)]"
            />
          ))}
        </div>
      ) : registry.state === "error" ? (
        <div data-testid="loan-detail-registry-error" className="pt-[6px]">
          <InlineError
            message={registry.errorMessage ?? "Failed to load the financials."}
            details={registry.errorDetails ?? undefined}
            className="block text-[14px]"
          />
        </div>
      ) : registry.state === "empty" ? (
        <p
          data-testid="loan-detail-registry-empty"
          className="pt-[6px] font-[family-name:var(--font-body)] text-[14px] leading-[19.6px]"
          style={{ color: INK_MUTED }}
        >
          No financials on record for this loan.
        </p>
      ) : (
        <div>
          {registry.rows.map((row, i) => (
            <KeyValueRow
              key={row.label}
              label={row.label}
              tag={row.tag}
              isLast={i === registry.rows.length - 1}
            >
              {row.value}
            </KeyValueRow>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Documents (issue #1039) ───────────────────────────────────────────────────

/** Documents card. Markup mirrors `origination.$id.tsx`'s `DealDetailsCard`
 * documents list verbatim. Spec: `docs/frontend/trustee-flows.md#documents`. */
function DocumentsCard({ documents }: { documents: DocumentDisplay[] }) {
  return (
    <div
      className={`${CARD_CLASS} gap-[8px] p-[26px]`}
      style={cardStyle()}
      data-testid="loan-detail-documents"
    >
      <CardTitle>Documents</CardTitle>
      <div className="flex flex-col gap-[4px]">
        {documents.length === 0 ? (
          <p
            className="py-[8px] font-[family-name:var(--font-body)] text-[15px] leading-[21px]"
            style={{ color: INK_MUTED }}
          >
            No documents provided.
          </p>
        ) : (
          documents.map((doc, i) => (
            <a
              key={`${doc.name}-${i}`}
              href={doc.uri || undefined}
              target="_blank"
              rel="noopener noreferrer"
              aria-disabled={doc.uri ? undefined : true}
              className={[
                "flex items-center gap-[12px] py-[8px] no-underline",
                doc.uri ? "cursor-pointer" : "pointer-events-none",
              ].join(" ")}
              data-testid="loan-detail-document"
            >
              <span className="flex size-[32px] shrink-0 items-center justify-center rounded-[4px] bg-[rgba(0,0,128,0.06)] text-[#000080]">
                <DocumentIcon />
              </span>
              <span
                className="border-b border-dashed pb-px font-[family-name:var(--font-body)] text-[15px] leading-[21px] text-[#262524]"
                style={{ borderBottomColor: LINE_COLOR }}
              >
                {doc.name}
              </span>
            </a>
          ))
        )}
      </div>
    </div>
  );
}

// ── Current stage ─────────────────────────────────────────────────────────────

function CurrentStageCard({
  stage,
}: {
  stage: NonNullable<ReturnType<typeof useLoanDetail>["currentStage"]>;
}) {
  return (
    <div
      className={`${CARD_CLASS} gap-[16px] p-[26px]`}
      style={cardStyle()}
      data-testid="loan-detail-current-stage"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-[8px]">
        <CardTitle>{stage.title}</CardTitle>
        {stage.tagTone === "risk" ? (
          <span
            data-testid="loan-detail-stage-tag"
            className="inline-flex items-center rounded-[4px] border border-solid px-[7px] py-[3px] font-[family-name:var(--font-body)] text-[12px] leading-[16.8px] whitespace-nowrap"
            style={{
              color: NEGATIVE_RED,
              backgroundColor: "rgba(178,0,0,0.08)",
              borderColor: "rgba(178,0,0,0.3)",
            }}
          >
            {stage.tag}
          </span>
        ) : (
          <span
            className="font-[family-name:var(--font-body)] text-[12px] leading-[16.8px]"
            style={{ color: INK_MUTED }}
          >
            {stage.tag}
          </span>
        )}
      </div>
      <p className="max-w-[640px] font-[family-name:var(--font-body)] text-[15px] leading-[22px] text-[#262524]">
        {stage.body}
      </p>
      <button
        type="button"
        data-testid="loan-detail-primary-action"
        className="inline-flex h-[40px] w-full items-center justify-center rounded-[4px] px-[16px] font-[family-name:var(--font-body)] text-[16px] text-white"
        style={{ backgroundColor: BRAND }}
      >
        {stage.actionLabel}
      </button>
    </div>
  );
}

// ── Other actions ─────────────────────────────────────────────────────────────

function OtherActionsCard({
  otherActions,
  blockedReason,
  onAction,
}: {
  otherActions: ReturnType<typeof useLoanDetail>["otherActions"];
  blockedReason: string | null;
  /** Fired with the button label when clicked; wired actions (e.g. "Update lifecycle") open a modal. */
  onAction?: (label: string) => void;
}) {
  return (
    <div
      className={`${CARD_CLASS} gap-[16px] p-[26px]`}
      style={cardStyle()}
      data-testid="loan-detail-other-actions"
    >
      <p
        className="font-[family-name:var(--font-body)] text-[11px] tracking-[0.08em] uppercase"
        style={{ color: INK_MUTED }}
      >
        Other actions on this loan
      </p>
      {otherActions.actions.length > 0 && (
        <div className="flex flex-wrap gap-[10px]">
          {otherActions.actions.map((label) => (
            <button
              key={label}
              type="button"
              data-testid={`loan-detail-action-${label}`}
              disabled={blockedReason !== null && ON_CHAIN_ACTIONS.has(label)}
              onClick={() => onAction?.(label)}
              className="inline-flex h-[40px] items-center rounded-[4px] border border-solid bg-white px-[17px] font-[family-name:var(--font-body)] text-[16px] text-[#262524] disabled:cursor-not-allowed disabled:opacity-[0.32]"
              style={{ borderColor: LINE_COLOR }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {blockedReason && (
        <p
          data-testid="loan-detail-onchain-blocked"
          className="font-[family-name:var(--font-body)] text-[13px] leading-[18.2px]"
          style={{ color: INK_MUTED }}
        >
          {blockedReason}
        </p>
      )}
      {otherActions.note && (
        <p
          className="font-[family-name:var(--font-body)] text-[13px] leading-[18.2px]"
          style={{ color: INK_MUTED }}
        >
          {otherActions.note}
        </p>
      )}
    </div>
  );
}

// ── Repayment recovery (#1711) ────────────────────────────────────────────────

function RepaymentRecoveryCard({
  card,
  onOpen,
}: {
  card: RecoveryCardView;
  onOpen: () => void;
}) {
  if (card.state === "hidden") return null;
  const blocked = card.state === "blocked-evm";
  return (
    <div
      className={`${CARD_CLASS} gap-[16px] p-[26px]`}
      style={cardStyle()}
      data-testid="loan-detail-repayment-recovery"
      data-state={card.state}
    >
      <CardTitle>Repayment recovery</CardTitle>
      <p
        className="font-[family-name:var(--font-body)] text-[13px] leading-[18.2px]"
        style={{ color: INK_MUTED }}
      >
        {card.state === "awaiting-corrected-repayment"
          ? "A repayment was reversed. Record the corrected repayment."
          : "The offtaker is fully paid but senior principal is still outstanding. Reverse the mis-split repayment and record it again."}
      </p>
      {blocked && card.blockedReason && (
        <p
          data-testid="loan-detail-repayment-recovery-blocked"
          className="font-[family-name:var(--font-body)] text-[13px] leading-[18.2px]"
          style={{ color: INK_MUTED }}
        >
          {card.blockedReason}
        </p>
      )}
      <button
        type="button"
        data-testid="loan-detail-open-recovery"
        disabled={blocked}
        onClick={onOpen}
        className="inline-flex h-[40px] w-full items-center justify-center rounded-[4px] px-[16px] font-[family-name:var(--font-body)] text-[16px] text-white disabled:cursor-not-allowed disabled:opacity-50"
        style={{ backgroundColor: BRAND }}
      >
        Open recovery
      </button>
    </div>
  );
}

// ── Disbursement action (Disbursing variant, #862) ───────────────────────────

// spec: docs/frontend/trustee-flows.md#wired-actions.
function DisbursementActionCard({
  loanName,
  onRequestComplete,
}: {
  loanName: string;
  /** Opens the confirmation modal — the actual POST fires on confirm. */
  onRequestComplete: () => void;
}) {
  return (
    <div
      className={`${CARD_CLASS} gap-[16px] p-[26px]`}
      style={cardStyle()}
      data-testid="loan-detail-disbursement"
    >
      <CardTitle>Next Step</CardTitle>
      <p className="max-w-[640px] font-[family-name:var(--font-body)] text-[15px] leading-[22px] text-[#262524]">
        Mark {loanName} USDC off-ramp complete — this will move the Disbursing
        status to Active.
      </p>
      <button
        type="button"
        data-testid="loan-detail-complete-disbursement"
        onClick={onRequestComplete}
        className="inline-flex h-[40px] w-full items-center justify-center rounded-[4px] px-[16px] font-[family-name:var(--font-body)] text-[16px] text-white"
        style={{ backgroundColor: BRAND }}
      >
        Complete off-ramp
      </button>
    </div>
  );
}

// Mirrors the shared dialog shell (`-RejectReasonDialog.tsx`). spec: trustee-flows.md#wired-actions.
function DisbursementConfirmDialog({
  open,
  loanName,
  onCancel,
  onConfirm,
  pending,
  error,
}: {
  open: boolean;
  loanName: string;
  onCancel: () => void;
  onConfirm: () => void;
  pending: boolean;
  error: DialogError | null;
}) {
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !pending) onCancel();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, pending, onCancel]);

  if (!open) return null;

  return (
    <div
      data-testid="disbursement-confirm-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(38,37,36,0.4)]"
      onClick={() => !pending && onCancel()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="disbursement-confirm-title"
        data-testid="disbursement-confirm-dialog"
        className="flex w-[460px] max-w-[calc(100vw-32px)] flex-col gap-[8px] rounded-[6px] bg-white px-[30px] py-[28px] shadow-[0px_10px_40px_0px_rgba(0,0,40,0.25)]"
        onClick={(e) => e.stopPropagation()}
      >
        <h2
          id="disbursement-confirm-title"
          className="font-[family-name:var(--font-display)] text-[26px] leading-[36.4px] text-[#262524]"
        >
          Complete off-ramp?
        </h2>
        <p className="font-[family-name:var(--font-body)] text-[15px] leading-[22px] text-[rgba(56,55,53,0.6)]">
          Mark {loanName} USDC off-ramp complete — this will move the Disbursing
          status to Active.
        </p>
        {error && (
          <div data-testid="disbursement-confirm-error">
            <InlineError
              message={error.message}
              details={error.details ?? undefined}
              className="block text-[13px]"
            />
          </div>
        )}
        <div className="flex items-start justify-end gap-[12px] pt-[16px]">
          <button
            type="button"
            data-testid="disbursement-confirm-cancel"
            onClick={onCancel}
            disabled={pending}
            className="h-[40px] rounded-[4px] border border-solid border-[rgba(56,55,53,0.18)] bg-white px-[17px] font-[family-name:var(--font-body)] text-[16px] text-[#262524] disabled:cursor-not-allowed disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="disbursement-confirm-submit"
            onClick={onConfirm}
            disabled={pending}
            className="h-[40px] rounded-[4px] px-[16px] font-[family-name:var(--font-body)] text-[16px] text-white disabled:cursor-not-allowed disabled:opacity-50"
            style={{ backgroundColor: BRAND }}
          >
            {pending ? "Completing…" : "Complete off-ramp"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Matured rollover card (Matured variant, #866) ────────────────────────────

// spec: docs/frontend/trustee-flows.md#status-conditional-layout-859862866.
function MaturedRolloverCard({
  rollover,
  maturityDate,
  blockedReason,
  onRollover,
  council,
  mayAct,
}: {
  rollover: RolloverCardData;
  maturityDate: string | null;
  blockedReason: string | null;
  /** Opens the rollover confirmation modal (#870). */
  onRollover: () => void;
  council: RolloverCouncil;
  /** The session holds a `terms` role; otherwise no rollover button is shown. */
  mayAct: boolean;
}) {
  const scheduled = council.scheduled;
  const title =
    maturityDate != null
      ? `Matured ${maturityDate} without full repayment`
      : "Matured without full repayment";
  return (
    <div
      className={`${CARD_CLASS} flex-1 gap-[16px] p-[26px]`}
      style={cardStyle()}
      data-testid="loan-detail-rollover"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-[8px]">
        <CardTitle>{title}</CardTitle>
        <span
          data-testid="loan-detail-rollover-tag"
          className="inline-flex items-center rounded-[4px] border border-solid px-[7px] py-[3px] font-[family-name:var(--font-body)] text-[12px] leading-[16.8px] whitespace-nowrap"
          style={chipStyle("attention")}
        >
          {rollover.tag}
        </span>
      </div>
      <p className="max-w-[640px] font-[family-name:var(--font-body)] text-[15px] leading-[22px] text-[#262524]">
        {rollover.body}
      </p>
      {!mayAct ? null : scheduled ? (
        <CouncilSchedule
          testId="loan-detail-rollover"
          readyAt={scheduled.readyAt}
          remainingSec={scheduled.remainingSec}
          detail={`Rollover to ${formatBpsRate(scheduled.newRateBps)}, maturity ${formatMaturityDate(scheduled.newMaturity)}`}
          label={council.mutation.isPending ? "Executing…" : "Execute rollover"}
          disabled={
            scheduled.remainingSec > 0 ||
            council.mutation.isPending ||
            blockedReason !== null
          }
          onExecute={council.execute}
          fullWidth
        />
      ) : (
        !council.hidden && (
          <button
            type="button"
            data-testid="loan-detail-rollover-action"
            disabled={blockedReason !== null}
            onClick={onRollover}
            className="inline-flex h-[40px] w-full items-center justify-center rounded-[4px] px-[16px] font-[family-name:var(--font-body)] text-[16px] text-white disabled:cursor-not-allowed disabled:opacity-[0.32]"
            style={{ backgroundColor: BRAND }}
          >
            {rollover.actionLabel}
          </button>
        )
      )}
      {scheduled && council.mutation.error && (
        <InlineError
          message={
            toUserError(
              council.mutation.error,
              "Failed to roll over this loan.",
            ).message
          }
          details={council.mutation.error.message}
          className="block text-[13px]"
        />
      )}
    </div>
  );
}

// spec: docs/frontend/trustee-flows.md#wired-actions.
function RolloverDialog({
  open,
  loanName,
  maturityLabel,
  onClose,
  onConfirm,
  pending,
  error,
  scheduleMode,
}: {
  open: boolean;
  loanName: string;
  maturityLabel: string | null;
  onClose: () => void;
  onConfirm: (newRateBps: number, newMaturityUnix: number) => void;
  pending: boolean;
  error: DialogError | null;
  scheduleMode: boolean;
}) {
  const [ratePercent, setRatePercent] = useState("");
  const [maturity, setMaturity] = useState("");

  // Reset the form each time the dialog opens.
  useEffect(() => {
    if (open) {
      setRatePercent("");
      setMaturity("");
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !pending) onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, pending, onClose]);

  if (!open) return null;

  const bps = percentToBps(ratePercent);
  const rateInvalid = ratePercent.trim() !== "" && bps === null;
  const maturityUnix = dateInputToUnixUtc(maturity);
  const valid = bps !== null && maturityUnix !== null;

  const fieldClass =
    "w-full rounded-[4px] border border-solid border-[rgba(56,55,53,0.18)] px-[13px] py-[10px] font-[family-name:var(--font-body)] text-[15px] text-[#262524]";

  return (
    <div
      data-testid="rollover-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(38,37,36,0.4)]"
      onClick={() => !pending && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="rollover-title"
        data-testid="rollover-dialog"
        className="flex w-[560px] max-w-[calc(100vw-32px)] flex-col gap-[12px] rounded-[6px] bg-white px-[30px] py-[28px] shadow-[0px_10px_40px_0px_rgba(0,0,40,0.25)]"
        onClick={(e) => e.stopPropagation()}
      >
        <h2
          id="rollover-title"
          className="font-[family-name:var(--font-display)] text-[26px] leading-[36.4px] text-[#262524]"
        >
          Rollover — {loanName}
        </h2>
        <p className="font-[family-name:var(--font-body)] text-[14px] leading-[19.6px] text-[rgba(56,55,53,0.6)]">
          LoanRegistry.rollover · Risk Council
          {scheduleMode ? " · scheduled, then executed after the delay" : ""} ·
          appends an epoch from the prior maturity, sets currentMaturityDate,
          returns status to Active. Raises the mint ceiling only — mints
          nothing.
        </p>

        <div
          data-testid="rollover-guard"
          className="rounded-[4px] border border-solid px-[14px] py-[12px] font-[family-name:var(--font-body)] text-[14px] leading-[19.6px]"
          style={{
            color: POSITIVE_GREEN,
            backgroundColor: "rgba(32,128,0,0.08)",
            borderColor: "rgba(32,128,0,0.3)",
          }}
        >
          Guard passes: matured{maturityLabel ? ` ${maturityLabel}` : ""}.
        </div>

        <div className="flex flex-wrap gap-[16px] pt-[4px]">
          <label className="flex flex-1 flex-col gap-[6px]">
            <span className="font-[family-name:var(--font-body)] text-[13px] text-[rgba(56,55,53,0.6)]">
              New rate (% p.a.)
            </span>
            <input
              type="text"
              inputMode="decimal"
              data-testid="rollover-rate"
              aria-invalid={rateInvalid || undefined}
              value={ratePercent}
              disabled={pending}
              onChange={(e) => setRatePercent(e.target.value)}
              placeholder="e.g. 14.5"
              className={fieldClass}
            />
            {rateInvalid ? (
              <span
                data-testid="rollover-rate-error"
                role="alert"
                className="font-[family-name:var(--font-body)] text-[13px] text-[color:var(--color-pipeline-negative)]"
              >
                Enter a rate from 0.01 to 100 with at most 2 decimals (1 bp =
                0.01%).
              </span>
            ) : (
              <span
                data-testid="rollover-rate-bps"
                className="font-[family-name:var(--font-body)] text-[13px] text-[rgba(56,55,53,0.6)]"
              >
                {bps !== null ? `= ${bps} bps` : "1 bp = 0.01%"}
              </span>
            )}
          </label>
          <label className="flex flex-1 flex-col gap-[6px]">
            <span className="font-[family-name:var(--font-body)] text-[13px] text-[rgba(56,55,53,0.6)]">
              New maturity
            </span>
            <input
              type="date"
              data-testid="rollover-maturity"
              value={maturity}
              disabled={pending}
              onChange={(e) => setMaturity(e.target.value)}
              className={fieldClass}
            />
          </label>
        </div>

        <p className="font-[family-name:var(--font-body)] text-[13px] leading-[18.2px] text-[rgba(56,55,53,0.6)]">
          The new mint ceiling is computed on-chain at rollover (interest
          headroom only — no mint).
        </p>

        {error && (
          <div data-testid="rollover-error">
            <InlineError
              message={error.message}
              details={error.details ?? undefined}
              className="block text-[13px]"
            />
          </div>
        )}

        <div className="flex items-start justify-end gap-[12px] pt-[12px]">
          <button
            type="button"
            data-testid="rollover-cancel"
            onClick={onClose}
            disabled={pending}
            className="h-[40px] rounded-[4px] border border-solid border-[rgba(56,55,53,0.18)] bg-white px-[17px] font-[family-name:var(--font-body)] text-[16px] text-[#262524] disabled:cursor-not-allowed disabled:opacity-50"
          >
            Close
          </button>
          <button
            type="button"
            data-testid="rollover-submit"
            onClick={() =>
              bps !== null &&
              maturityUnix !== null &&
              onConfirm(bps, maturityUnix)
            }
            disabled={!valid || pending}
            className="h-[40px] rounded-[4px] px-[16px] font-[family-name:var(--font-body)] text-[16px] text-white disabled:cursor-not-allowed disabled:opacity-50"
            style={{ backgroundColor: BRAND }}
          >
            {pending
              ? "Rolling over…"
              : scheduleMode
                ? "Schedule rollover"
                : "Roll over loan"}
          </button>
        </div>
      </div>
    </div>
  );
}

const LIFECYCLE_LABELS: Record<string, string> = {
  Performing: "Active",
  WatchList: "Watchlist",
};

// spec: docs/frontend/trustee-flows.md#wired-actions.
function UpdateLifecycleDialog({
  open,
  loanName,
  chainState,
  chainLoading,
  chainError,
  onClose,
  onConfirm,
  pending,
  error,
}: {
  open: boolean;
  loanName: string;
  chainState: { status: string; metadataUri: string } | undefined;
  chainLoading: boolean;
  chainError: Error | null;
  onClose: () => void;
  onConfirm: (input: { status: string; metadataUri: string }) => void;
  pending: boolean;
  error: DialogError | null;
}) {
  const [status, setStatus] = useState("");
  const [metadataUri, setMetadataUri] = useState("");

  useEffect(() => {
    if (open) {
      setStatus(chainState?.status ?? "");
      setMetadataUri(chainState?.metadataUri ?? "");
    }
  }, [open, chainState]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !pending) onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, pending, onClose]);

  if (!open) return null;

  const targets = chainState ? allowedLifecycleTargets(chainState.status) : [];
  const valid =
    !chainLoading &&
    !chainError &&
    !!chainState &&
    targets.includes(status) &&
    !(metadataUri.trim() === "" && chainState.metadataUri.trim() !== "") &&
    (status !== chainState.status || metadataUri !== chainState.metadataUri);

  const fieldClass =
    "w-full rounded-[4px] border border-solid border-[rgba(56,55,53,0.18)] px-[13px] py-[10px] font-[family-name:var(--font-body)] text-[15px] text-[#262524]";
  const labelClass =
    "font-[family-name:var(--font-body)] text-[13px] text-[rgba(56,55,53,0.6)]";

  return (
    <div
      data-testid="update-lifecycle-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(38,37,36,0.4)]"
      onClick={() => !pending && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-lifecycle-title"
        data-testid="update-lifecycle-dialog"
        className="flex w-[600px] max-w-[calc(100vw-32px)] flex-col gap-[12px] rounded-[6px] bg-white px-[30px] py-[28px] shadow-[0px_10px_40px_0px_rgba(0,0,40,0.25)]"
        onClick={(e) => e.stopPropagation()}
      >
        <h2
          id="update-lifecycle-title"
          className="font-[family-name:var(--font-display)] text-[26px] leading-[36.4px] text-[#262524]"
        >
          Update lifecycle — {loanName}
        </h2>
        <p className="font-[family-name:var(--font-body)] text-[14px] leading-[19.6px] text-[rgba(56,55,53,0.6)]">
          LoanRegistry.updateMutable · your key · non-economic fields only · no
          NAV impact.
        </p>

        {chainLoading && (
          <p
            data-testid="update-lifecycle-loading"
            className="font-[family-name:var(--font-body)] text-[13px] text-[rgba(56,55,53,0.6)]"
          >
            Reading the loan's on-chain state…
          </p>
        )}
        {chainError && (
          <div data-testid="update-lifecycle-read-error">
            <InlineError
              message={
                toUserError(
                  chainError,
                  "Could not read the loan's on-chain state.",
                ).message
              }
              className="block text-[13px]"
            />
          </div>
        )}
        {chainState && targets.length === 0 && (
          <p
            data-testid="update-lifecycle-no-targets"
            className="font-[family-name:var(--font-body)] text-[13px] text-[rgba(56,55,53,0.6)]"
          >
            This loan's on-chain status does not allow a lifecycle update.
          </p>
        )}

        <label className="flex flex-col gap-[6px] pt-[4px]">
          <span className={labelClass}>Status</span>
          <Select
            data-testid="update-lifecycle-status"
            value={status}
            disabled={pending || targets.length === 0}
            onChange={(e) => setStatus(e.target.value)}
          >
            {targets.length === 0 && <option value="">—</option>}
            {targets.map((t) => (
              <option key={t} value={t}>
                {LIFECYCLE_LABELS[t] ?? t}
              </option>
            ))}
          </Select>
        </label>

        <label className="flex flex-col gap-[6px]">
          <span className={labelClass}>
            Metadata URI (replaces the stored value)
          </span>
          <input
            type="text"
            data-testid="update-lifecycle-metadata"
            value={metadataUri}
            disabled={pending || targets.length === 0}
            onChange={(e) => setMetadataUri(e.target.value)}
            placeholder="ipfs://…"
            className={fieldClass}
          />
        </label>

        {error && (
          <div data-testid="update-lifecycle-error">
            <InlineError
              message={error.message}
              details={error.details ?? undefined}
              className="block text-[13px]"
            />
          </div>
        )}

        <div className="flex items-start justify-end gap-[12px] pt-[12px]">
          <button
            type="button"
            data-testid="update-lifecycle-cancel"
            onClick={onClose}
            disabled={pending}
            className="h-[40px] rounded-[4px] border border-solid border-[rgba(56,55,53,0.18)] bg-white px-[17px] font-[family-name:var(--font-body)] text-[16px] text-[#262524] disabled:cursor-not-allowed disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="update-lifecycle-submit"
            onClick={() => onConfirm({ status, metadataUri })}
            disabled={!valid || pending}
            className="h-[40px] rounded-[4px] px-[16px] font-[family-name:var(--font-body)] text-[16px] text-white disabled:cursor-not-allowed disabled:opacity-50"
            style={{ backgroundColor: BRAND }}
          >
            {pending ? "Updating…" : "Update loan"}
          </button>
        </div>
      </div>
    </div>
  );
}

// spec: docs/frontend/trustee-flows.md#wired-actions.
function PastDueNotice({
  onRecord,
  onEscalate,
}: {
  /** Absent when the session may not record payments (`repayment`). */
  onRecord?: () => void;
  onEscalate?: () => void;
}) {
  return (
    <div
      data-testid="loan-detail-past-due-notice"
      className="flex w-full flex-col gap-[12px] rounded-[4px] border border-solid px-[21px] py-[18px]"
      style={{
        borderColor: "rgba(110,100,0,0.3)",
        backgroundColor: "rgba(110,100,0,0.06)",
      }}
    >
      <div className="flex flex-col gap-[4px]">
        <span
          className="font-[family-name:var(--font-display)] text-[18px] leading-[25.2px]"
          style={{ color: ATTENTION_AMBER }}
        >
          Past due — this loan needs a decision
        </span>
        <span
          className="font-[family-name:var(--font-body)] text-[14px] leading-[19.6px]"
          style={{ color: INK_MUTED }}
        >
          Maturity has passed. If the payment arrived, record it. If it didn’t,
          escalate the loan to the Risk Council. Default is never automatic.
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-[10px]">
        {onRecord && (
          <button
            type="button"
            data-testid="loan-detail-past-due-record"
            onClick={onRecord}
            className="h-[40px] rounded-[4px] px-[16px] font-[family-name:var(--font-body)] text-[15px] text-white"
            style={{ backgroundColor: BRAND }}
          >
            Record payment
          </button>
        )}
        {onEscalate && (
          <button
            type="button"
            data-testid="loan-detail-past-due-escalate"
            onClick={onEscalate}
            className="h-[40px] rounded-[4px] border border-solid px-[16px] font-[family-name:var(--font-body)] text-[15px]"
            style={{ borderColor: LINE_COLOR, color: INK }}
          >
            Escalate to Risk Council
          </button>
        )}
      </div>
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

function LoanDetail() {
  const { id } = Route.useParams();
  const { chain } = Route.useSearch();
  const navigate = useNavigate();
  const detail = useLoanDetail(chain, id);
  const debtLoanId = /^\d+$/.test(id) ? Number(id) : null;
  const completeDisbursement = useCompleteDisbursement();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const rollover = useRolloverCouncil(chain, Number(id));
  const rolloverMutation = rollover.mutation;
  const [rolloverOpen, setRolloverOpen] = useState(false);
  const mayDisburse = useCanAct("disburse");
  const mayRepay = useCanAct("repayment");
  const mayClose = useCanAct("closeLoan");
  const mayReverse = useCanAct("recoveryReverse");
  const mayRecoveryRepay = useCanAct("recoveryRepay");
  const mayRecover = mayReverse || mayRecoveryRepay;
  const mayTerms = useCanAct("terms");
  const mayUpdate = useCanAct("updateLifecycle");
  const mayEscalate = useCanAct("escalate");
  // A scheduled rollover is executed from its own card; a second dialog would send unscheduled terms.
  const hideRollover = rollover.hidden || rollover.scheduled || !mayTerms;
  const otherActions = {
    ...detail.otherActions,
    actions: detail.otherActions.actions.filter(
      (a) =>
        !(a === "Roll over" && hideRollover) &&
        !(a === "Close loan" && !mayClose && !mayRepay) &&
        !(a === "Update lifecycle" && !mayUpdate) &&
        !(a === "Escalate to Risk Council" && !mayEscalate) &&
        !(REPAYMENT_ACTIONS.has(a) && !mayRepay),
    ),
  };
  const updateLifecycle = useUpdateLifecycle();
  const [updateOpen, setUpdateOpen] = useState(false);
  const mutableState = useLoanMutableState(chain, Number(id), updateOpen);
  const recoveryCard = useRecoveryCard(chain, id);
  const [recoveryOpen, setRecoveryOpen] = useState(false);

  const onOtherAction = (label: string) => {
    if (detail.onChainBlockedReason !== null && ON_CHAIN_ACTIONS.has(label)) {
      return;
    }
    if (label === "Update lifecycle") {
      updateLifecycle.reset();
      setUpdateOpen(true);
    } else if (label === "Roll over") {
      rolloverMutation.reset();
      setRolloverOpen(true);
    } else if (label === "Record coupon") {
      void navigate({
        to: "/loans/$id/record-coupon",
        params: { id },
        search: { chain },
      });
    } else if (label === "Close loan" || label === "Record repayment") {
      void navigate({
        to: "/loans/$id/record-repayment",
        params: { id },
        search: { chain },
      });
    } else if (label === "Escalate to Risk Council") {
      void navigate({
        to: "/risk-council/escalate/$id",
        params: { id },
        search: { chain },
      });
    }
  };

  return (
    <main className="mx-auto flex w-full max-w-[1180px] flex-col gap-[16px] px-[56px] pt-[39px] pb-[80px]">
      {detail.state === "error" ? (
        <>
          <Link
            to="/loans"
            search={lastLoanBookSearch()}
            className="self-start font-[family-name:var(--font-display)] text-[18px] leading-[25.2px] text-[#262524] no-underline hover:underline"
          >
            ‹ Loans
          </Link>
          <div
            data-testid="loan-detail-error"
            className="w-full rounded-[4px] border border-solid border-[color:var(--color-pipeline-negative)] bg-[rgba(192,57,43,0.06)] p-3 font-[family-name:var(--font-body)] text-[14px] leading-[19.6px] text-[color:var(--color-pipeline-ink)]"
          >
            <InlineError
              message={detail.errorMessage ?? "Failed to load the loan."}
              details={detail.errorDetails ?? undefined}
            />
          </div>
        </>
      ) : detail.state === "loading" ? (
        <div
          data-testid="loan-detail-loading"
          className="flex w-full flex-col gap-[16px]"
          aria-busy="true"
          aria-label="Loading loan"
        >
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-[120px] w-full animate-pulse rounded-[4px] bg-[color:var(--color-pipeline-surface-muted)]"
            />
          ))}
        </div>
      ) : detail.variant === "watchlist" ? (
        <>
          <Hero hero={detail.hero} />
          <SummaryTiles tiles={detail.tiles} />
          <div className="flex w-full flex-col gap-[16px] lg:flex-row">
            <SecurityCard card={detail.security} loanId={id} chain={chain} />
          </div>
          <SecurityRecordsCard
            view={detail.securityRecords}
            chainId={chain}
            loanId={id}
          />
          <SecurityActionsCard
            view={detail.securityActions}
            chainId={chain}
            loanId={debtLoanId}
          />
          {detail.currentStage && (
            <CurrentStageCard stage={detail.currentStage} />
          )}
          {mayDisburse && (
            <>
              <RegisterDebtTokenAction
                chainId={chain}
                loanId={debtLoanId}
                variant="card"
              />
              <DisburseAction
                chainId={chain}
                loanId={debtLoanId}
                loanName={detail.hero.title}
              />
            </>
          )}
          <DocumentsCard documents={detail.documents} />
          <OtherActionsCard
            otherActions={otherActions}
            blockedReason={detail.onChainBlockedReason}
            onAction={onOtherAction}
          />
          {mayRecover && (
            <RepaymentRecoveryCard
              card={recoveryCard}
              onOpen={() => setRecoveryOpen(true)}
            />
          )}
        </>
      ) : detail.variant === "matured" ? (
        <>
          <Hero hero={detail.hero} />
          <PastDueNotice
            onRecord={
              mayRepay ? () => onOtherAction("Record coupon") : undefined
            }
            onEscalate={
              mayEscalate
                ? () => onOtherAction("Escalate to Risk Council")
                : undefined
            }
          />
          <SummaryTiles tiles={detail.tiles} />
          <div className="flex w-full flex-col gap-[16px] lg:flex-row">
            <SecurityCard card={detail.security} loanId={id} chain={chain} />
            {detail.rollover && (
              <MaturedRolloverCard
                rollover={detail.rollover}
                maturityDate={detail.maturityDate}
                blockedReason={detail.onChainBlockedReason}
                onRollover={() => {
                  rolloverMutation.reset();
                  setRolloverOpen(true);
                }}
                council={rollover}
                mayAct={mayTerms}
              />
            )}
          </div>
          <SecurityRecordsCard
            view={detail.securityRecords}
            chainId={chain}
            loanId={id}
          />
          <SecurityActionsCard
            view={detail.securityActions}
            chainId={chain}
            loanId={debtLoanId}
          />
          {mayDisburse && (
            <>
              <RegisterDebtTokenAction
                chainId={chain}
                loanId={debtLoanId}
                variant="card"
              />
              <DisburseAction
                chainId={chain}
                loanId={debtLoanId}
                loanName={detail.hero.title}
              />
            </>
          )}
          <DocumentsCard documents={detail.documents} />
          <OtherActionsCard
            otherActions={otherActions}
            blockedReason={detail.onChainBlockedReason}
            onAction={onOtherAction}
          />
          <RolloverDialog
            open={rolloverOpen}
            loanName={detail.hero.title}
            maturityLabel={detail.maturityDate}
            pending={rolloverMutation.isPending}
            error={
              rolloverMutation.error
                ? toUserError(
                    rolloverMutation.error,
                    "Failed to roll over this loan.",
                  )
                : null
            }
            scheduleMode={rollover.scheduleMode}
            onClose={() => setRolloverOpen(false)}
            onConfirm={(newRateBps, newMaturity) => {
              void rollover
                .submit({ newRateBps, newMaturity })
                .then(() => setRolloverOpen(false))
                .catch(() => {});
            }}
          />
        </>
      ) : (
        <>
          <Hero hero={detail.hero} />
          <Lifecycle steps={detail.lifecycle} />
          <SummaryTiles tiles={detail.tiles} />
          <div className="flex w-full flex-col gap-[16px] lg:flex-row">
            <SecurityCard card={detail.security} loanId={id} chain={chain} />
            <RegistryCard registry={detail.registry} />
          </div>
          <SecurityRecordsCard
            view={detail.securityRecords}
            chainId={chain}
            loanId={id}
          />
          <SecurityActionsCard
            view={detail.securityActions}
            chainId={chain}
            loanId={debtLoanId}
          />
          {detail.variant === "disbursing" && mayDisburse && (
            <DisbursementActionCard
              loanName={detail.hero.title}
              onRequestComplete={() => {
                completeDisbursement.reset();
                setConfirmOpen(true);
              }}
            />
          )}
          {mayDisburse && (
            <>
              <RegisterDebtTokenAction
                chainId={chain}
                loanId={debtLoanId}
                variant="card"
              />
              <DisburseAction
                chainId={chain}
                loanId={debtLoanId}
                loanName={detail.hero.title}
              />
            </>
          )}
          <DocumentsCard documents={detail.documents} />
          <OtherActionsCard
            otherActions={otherActions}
            blockedReason={detail.onChainBlockedReason}
            onAction={onOtherAction}
          />
          {mayRecover && (
            <RepaymentRecoveryCard
              card={recoveryCard}
              onOpen={() => setRecoveryOpen(true)}
            />
          )}
          <DisbursementConfirmDialog
            open={confirmOpen}
            loanName={detail.hero.title}
            pending={completeDisbursement.isPending}
            error={
              completeDisbursement.error
                ? toUserError(
                    completeDisbursement.error,
                    "Failed to complete the off-ramp.",
                  )
                : null
            }
            onCancel={() => setConfirmOpen(false)}
            onConfirm={() =>
              completeDisbursement.mutate(
                { chainId: chain, loanId: id },
                { onSuccess: () => setConfirmOpen(false) },
              )
            }
          />
        </>
      )}

      <RepaymentRecoveryDialog
        open={recoveryOpen}
        chainId={chain}
        loanId={id}
        loanName={detail.hero.title}
        onchainStatus={recoveryCard.onchainStatus}
        onClose={() => setRecoveryOpen(false)}
      />

      {/* Update-lifecycle modal (#872) — opened by the "Update lifecycle" action
          in any variant; self-guards on `open`. */}
      <UpdateLifecycleDialog
        open={updateOpen}
        loanName={detail.hero.title}
        chainState={mutableState.data}
        chainLoading={mutableState.isLoading}
        chainError={mutableState.error}
        pending={updateLifecycle.isPending}
        error={
          updateLifecycle.error
            ? toUserError(
                updateLifecycle.error,
                "Failed to update the lifecycle.",
              )
            : null
        }
        onClose={() => setUpdateOpen(false)}
        onConfirm={(input) => {
          void updateLifecycle
            .mutateAsync({ loanId: Number(id), ...input, chainId: chain })
            .then(() => setUpdateOpen(false))
            .catch(() => {});
        }}
      />
    </main>
  );
}

export const Route = createFileRoute("/loans/$id")({
  validateSearch: parseLoanRouteSearch,
  component: LoanDetail,
});
