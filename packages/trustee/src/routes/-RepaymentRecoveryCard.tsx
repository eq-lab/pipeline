// spec: docs/frontend/trustee-flows.md#repayment-recovery-1711
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button, InlineError } from "@pipeline/ui";
import { useAuditLog } from "@/api/useAuditLog";
import { useMinterPoolState } from "@/api/useConversions";
import { useLoanBook, type LoanBookEntry } from "@/api/useLoanBook";
import { useLoanFinancials } from "@/api/useLoanFinancials";
import { useLoanWaterfall } from "@/api/useLoanWaterfall";
import { useRecordPayment } from "@/api/useRecordPayment";
import {
  useRecoveryRepayments,
  useReverseRepayAccess,
  type RecoveryRow,
} from "@/api/useRepaymentRecovery";
import { useCouncilVault, useReverseRepay } from "@/api/useRiskCouncil";
import {
  NOT_SUPPORTED_VIA_BACKEND,
  useLatestAction,
  useTrusteeVaultAddress,
  type TrusteeAction,
} from "@/api/useTrusteeActions";
import { CardTitle } from "@/components/detail/DetailCard";
import {
  BRAND,
  CARD_CLASS,
  DETAIL_SECONDARY_BUTTON_CLASS,
  INK_MUTED,
  cardStyle,
  detailSecondaryButtonStyle,
} from "@/components/detail/detailTokens";
import { SentForApproval } from "@/components/SentForApproval";
import { riskCouncilRoleLine } from "@/lib/accessManagerAction";
import { findLoanEntry } from "@/lib/loanRoute";
import { isStellarTarget, riskCouncilTargetId } from "@/lib/targetChains";
import { mapWaterfallError, toUserError } from "@/utils/userError";
import { buildRepaymentInput } from "./-record-repayment";
import {
  actionErrorCopy,
  correctedBlockedReason,
  formatChainAmount,
  hasServedPositive,
  loanSymptoms,
  misSplitRows,
  NO_COUNCIL_ROLE,
  originalValueDate,
  READING_BANK_CASH,
  RECOVERY_STATUSES,
  recoveryCardState,
  recoveryErrorCopy,
  reverseAction,
  reverseBlockedReason,
  type RecoveryCardState,
} from "./-repayment-recovery";
import { useLoanPendingOps } from "./-risk-council-pending";
import { PendingOperationsList } from "./-RiskCouncilParts";

const BODY = "font-[family-name:var(--font-body)] text-[13px] leading-[18.2px]";
const BUTTON =
  "h-[40px] w-fit rounded-[4px] px-[16px] font-[family-name:var(--font-body)] text-[16px] text-white disabled:cursor-not-allowed disabled:opacity-50";

const REVERSE_LABEL = {
  "execute-now": "Reverse repayment",
  schedule: "Schedule reversal",
  "execute-scheduled": "Execute reversal",
  "no-role": "Reverse repayment",
} as const;

const SPLIT_FIELDS = [
  ["Offtaker received", "offtaker_received"],
  ["Senior principal repaid", "senior_principal_repaid"],
  ["Senior interest", "senior_interest"],
  ["Equity distributed", "equity_distributed"],
  ["Management fee", "mgmt_fee"],
  ["Performance fee", "perf_fee"],
  ["OET allocation", "oet_alloc"],
] as const;

function Muted({ testId, children }: { testId?: string; children: string }) {
  return (
    <p data-testid={testId} className={BODY} style={{ color: INK_MUTED }}>
      {children}
    </p>
  );
}

function ErrorLine({
  testId,
  message,
  details,
}: {
  testId: string;
  message: string | null;
  details?: string;
}) {
  if (!message) return null;
  return (
    <div data-testid={testId}>
      <InlineError
        message={message}
        details={details}
        className="block text-[13px]"
      />
    </div>
  );
}

function useRefreshWhenDone(action: TrusteeAction | null) {
  const queryClient = useQueryClient();
  const done = action?.status === "done";
  useEffect(() => {
    if (!done) return;
    for (const key of [
      "repayment-recovery",
      "repayment-recovery-access",
      "loan-book",
      "loan-financials",
      "audit-log",
    ]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  }, [done, queryClient]);
}

export function RepaymentRecoveryCard({
  chainId,
  loanId,
}: {
  chainId: number;
  loanId: string;
}) {
  const id = Number(loanId);
  const stellar = isStellarTarget(chainId);
  const entry = findLoanEntry(useLoanBook().data?.loans, chainId, loanId);
  const financials = useLoanFinancials(chainId, loanId);
  const symptoms = loanSymptoms(
    financials.data?.offtaker_outstanding,
    entry?.senior_outstanding,
  );
  const repayments = useRecoveryRepayments(
    chainId,
    id,
    RECOVERY_STATUSES.has(entry?.onchain_status ?? ""),
  );
  const rows = repayments.data ?? [];
  const state = recoveryCardState({
    onchainStatus: entry?.onchain_status,
    stellar,
    symptoms,
    rows,
  });
  const loadFailed = symptoms && repayments.error != null;
  if (state === "hidden" && !loadFailed) return null;
  return (
    <RecoveryCardBody
      chainId={chainId}
      loanId={loanId}
      state={state === "hidden" ? "eligible" : state}
      rows={rows}
      entry={entry}
      offtakerOutstanding={financials.data?.offtaker_outstanding}
      loadError={repayments.error}
    />
  );
}

function RecoveryCardBody({
  chainId,
  loanId,
  state,
  rows,
  entry,
  offtakerOutstanding,
  loadError,
}: {
  chainId: number;
  loanId: string;
  state: Exclude<RecoveryCardState, "hidden">;
  rows: RecoveryRow[];
  entry: LoanBookEntry | undefined;
  offtakerOutstanding: string | undefined;
  loadError: Error | null;
}) {
  const id = Number(loanId);
  const stellar = isStellarTarget(chainId);
  const candidates = misSplitRows(rows);
  const [picked, setPicked] = useState<number | null>(null);
  const reversedRow =
    state === "awaiting-corrected-repayment" ? rows.at(-1)! : null;
  const selected =
    reversedRow ??
    candidates.find((r) => r.repaymentId === picked) ??
    candidates[0] ??
    null;

  const councilVault = useCouncilVault(chainId);
  const cashReporterVault = useTrusteeVaultAddress(
    "cash_reporter",
    chainId,
    stellar,
  );
  const access = useReverseRepayAccess(
    chainId,
    id,
    state === "eligible" ? (selected?.repaymentId ?? null) : null,
    councilVault,
  );
  const action = reverseAction(
    access.data?.canCall,
    access.data?.schedule ?? undefined,
  );
  const pool = useMinterPoolState(state === "eligible");
  const reverse = useReverseRepay(chainId);
  const reverseSent = useLatestAction(reverse.sentAction);
  useRefreshWhenDone(reverseSent);
  const mode = action === "schedule" ? "schedule" : "execute";

  const audit = useAuditLog();
  const valueDate =
    reversedRow === null
      ? null
      : originalValueDate(
          audit.data?.items,
          chainId,
          loanId,
          reversedRow.repaymentId,
        );
  const waterfall = useLoanWaterfall(
    chainId,
    loanId,
    reversedRow?.repayment.offtaker_received ?? "",
    valueDate,
  );
  const corrected = reversedRow
    ? buildRepaymentInput(
        reversedRow.repayment.offtaker_received,
        waterfall.data,
      )
    : null;
  const record = useRecordPayment();
  const [recordSentAction, setRecordSentAction] =
    useState<TrusteeAction | null>(null);
  const recordSent = useLatestAction(recordSentAction);
  useRefreshWhenDone(recordSent);

  const pending = useLoanPendingOps({
    chainId,
    loanId: Number.isInteger(id) ? id : null,
    entry,
  });

  const reverseReason =
    selected === null
      ? null
      : reverseBlockedReason({
          councilVault,
          action,
          readyAt: access.data?.schedule?.readyAt ?? 0,
          nowSec: Date.now() / 1000,
          cash: selected.minter.cash,
          bankCash: pool.data?.bankCash,
          sent: reverseSent,
          chainId,
        });
  // The pool error replaces only the bank-cash wait: any earlier block reason
  // (no role, an in-flight reversal, a scheduled ready time) still shows.
  const poolFailed =
    reverseReason === READING_BANK_CASH &&
    pool.error != null &&
    pool.data === undefined;
  const correctedReason = correctedBlockedReason({
    reversed: reversedRow !== null,
    cashReporterVault,
    valueDate,
    indexed: hasServedPositive(offtakerOutstanding),
    corrected,
    splitError: waterfall.error
      ? (mapWaterfallError(waterfall.error)?.message ??
        "The corrected split could not be computed.")
      : null,
    sent: recordSent,
  });
  const reverseError = reverse.error
    ? toUserError(reverse.error, "Failed to submit the reversal.")
    : null;
  const reverseFailure =
    recoveryErrorCopy(mode, reverseSent?.error ?? "") ??
    actionErrorCopy(reverseSent, "The reversal");
  const recordError = record.error
    ? toUserError(record.error, "Failed to submit the corrected repayment.")
    : null;

  return (
    <div
      className={`${CARD_CLASS} gap-[16px] p-[26px]`}
      style={cardStyle()}
      data-testid="loan-detail-repayment-recovery"
      data-state={state}
    >
      <CardTitle>Repayment recovery</CardTitle>
      <Muted>
        {state === "awaiting-corrected-repayment"
          ? "A repayment was reversed. Record the corrected repayment."
          : "The offtaker is fully paid but senior principal is still outstanding. Reverse the mis-split repayment and record it again."}
      </Muted>
      {state === "blocked-evm" ? (
        <Muted testId="loan-detail-repayment-recovery-blocked">
          {NOT_SUPPORTED_VIA_BACKEND}
        </Muted>
      ) : (
        <>
          <Muted testId="repayment-recovery-warning">
            The LP share price dips between the reversal and the corrected
            repayment. Run the two steps back to back.
          </Muted>
          <ErrorLine
            testId="repayment-recovery-load-error"
            message={
              loadError
                ? toUserError(loadError, "Failed to load the repayments.")
                    .message
                : null
            }
            details={loadError?.message}
          />

          <section
            data-testid="repayment-recovery-step1"
            className="flex flex-col gap-[12px]"
          >
            <strong className={BODY}>
              Step 1. Reverse the repayment (Risk Council)
            </strong>
            <PendingOperationsList
              testId="repayment-recovery-pending"
              items={pending}
              chainId={chainId}
              owner="recovery"
              executeGate={null}
              expectedTarget={riskCouncilTargetId(chainId, "minter")}
            />
            {reversedRow ? (
              <Muted testId="repayment-recovery-reversed">
                {`Repayment #${reversedRow.repaymentId} is reversed on-chain.`}
              </Muted>
            ) : (
              <>
                {candidates.map((row) => (
                  <label
                    key={row.repaymentId}
                    className={`flex flex-col gap-[4px] ${BODY}`}
                  >
                    <span className="flex items-center gap-[8px]">
                      <input
                        type="radio"
                        name="repayment"
                        data-testid={`repayment-recovery-radio-${row.repaymentId}`}
                        checked={selected?.repaymentId === row.repaymentId}
                        onChange={() => setPicked(row.repaymentId)}
                      />
                      {`Repayment #${row.repaymentId}: ${formatChainAmount(row.repayment.offtaker_received, chainId)} received, ${formatChainAmount(row.repayment.equity_distributed, chainId)} booked as equity, cash ${formatChainAmount(row.minter.cash, chainId)}`}
                    </span>
                  </label>
                ))}
                {councilVault && action !== null && action !== "no-role" && (
                  <Muted testId="repayment-recovery-role">
                    {riskCouncilRoleLine(
                      action,
                      access.data?.canCall.delay ?? null,
                      access.data?.schedule?.readyAt ?? null,
                      NO_COUNCIL_ROLE,
                    )}
                  </Muted>
                )}
                {poolFailed && pool.error && (
                  <>
                    <ErrorLine
                      testId="repayment-recovery-pool-error"
                      message={
                        toUserError(
                          pool.error,
                          "Failed to read the Minter's booked bank cash.",
                        ).message
                      }
                      details={pool.error.message}
                    />
                    <Button
                      variant="secondary"
                      size="m"
                      data-testid="repayment-recovery-pool-retry"
                      disabled={pool.isFetching}
                      onClick={() => void pool.refetch()}
                      className={`w-fit ${DETAIL_SECONDARY_BUTTON_CLASS}`}
                      style={detailSecondaryButtonStyle()}
                    >
                      Retry
                    </Button>
                  </>
                )}
                {reverseReason && !poolFailed && (
                  <Muted testId="repayment-recovery-reverse-blocked">
                    {reverseReason}
                  </Muted>
                )}
                <ErrorLine
                  testId="repayment-recovery-reverse-error"
                  message={reverseError?.message ?? reverseFailure}
                  details={
                    reverseError?.details ?? reverseSent?.error ?? undefined
                  }
                />
                <button
                  type="button"
                  data-testid="repayment-recovery-reverse"
                  disabled={
                    selected === null ||
                    reverseReason !== null ||
                    reverse.isPending
                  }
                  onClick={() =>
                    selected &&
                    reverse.mutate({
                      mode,
                      loanId: id,
                      repaymentId: selected.repaymentId,
                    })
                  }
                  className={BUTTON}
                  style={{ backgroundColor: BRAND }}
                >
                  {reverse.isPending
                    ? "Submitting…"
                    : REVERSE_LABEL[action ?? "execute-now"]}
                </button>
                <SentForApproval action={reverse.sentAction} what="Reversal" />
              </>
            )}
          </section>

          <section
            data-testid="repayment-recovery-step2"
            className="flex flex-col gap-[12px]"
          >
            <strong className={BODY}>
              Step 2. Record the corrected repayment (Cash reporter)
            </strong>
            {corrected && (
              <div data-testid="repayment-recovery-corrected" className={BODY}>
                {SPLIT_FIELDS.map(([label, key]) => (
                  <div
                    key={key}
                  >{`${label}: ${formatChainAmount(corrected[key], chainId)}`}</div>
                ))}
              </div>
            )}
            {correctedReason && (
              <Muted testId="repayment-recovery-step2-blocked">
                {correctedReason}
              </Muted>
            )}
            <ErrorLine
              testId="repayment-recovery-record-error"
              message={
                recordError?.message ??
                actionErrorCopy(recordSent, "The corrected repayment")
              }
              details={recordError?.details ?? recordSent?.error ?? undefined}
            />
            <button
              type="button"
              data-testid="repayment-recovery-record"
              disabled={correctedReason !== null || record.isPending}
              onClick={() => {
                if (corrected === null || valueDate === null) return;
                void record
                  .mutateAsync({
                    loanId: id,
                    repayment: corrected,
                    valueDate,
                    chainId,
                  })
                  .then((r) => setRecordSentAction(r.action ?? null))
                  .catch(() => {});
              }}
              className={BUTTON}
              style={{ backgroundColor: BRAND }}
            >
              {record.isPending ? "Submitting…" : "Record corrected repayment"}
            </button>
            <SentForApproval
              action={recordSentAction}
              what="Corrected repayment"
            />
          </section>
        </>
      )}
    </div>
  );
}
