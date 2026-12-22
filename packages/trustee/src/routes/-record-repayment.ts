/**
 * View-model + data wiring for the Trustee Record Repayment — Principal
 * full-page route (`loans.$id_.record-repayment.tsx`) — the
 * principal-repayment sibling of the Record Coupon flow (`-record-coupon.ts`).
 * Per `docs/FRONTEND.md` Code structure rule 2 the `.tsx` route is
 * JSX/styling only; this hook owns the live fetches, the amount/date input
 * state, and the value→display mapping.
 *
 * spec: docs/frontend/trustee-flows.md#cash-movement--lifecycle-actions
 * (scope, key difference from Record Coupon, scale handling, close-loan
 * gating).
 */
import { useEffect, useState } from "react";
import { useLoanBook } from "@/api/useLoanBook";
import { useLoanFinancials } from "@/api/useLoanFinancials";
import type { Epoch } from "@/api/useLoanFinancials";
import { useLoanWaterfall } from "@/api/useLoanWaterfall";
import type { RepaymentInput } from "@/api/useRecordPayment";
import { findLoanEntry, loanTitle } from "@/lib/loanRoute";
import { useCashReporterAccess } from "@/api/useCashReporterAccess";
import { chainAmountDecimals, loanActionChainReason } from "@/lib/targetChains";
import { formatFullUsd, formatUsdInputValue } from "@/utils/formatUsd";
import {
  dateInputToValueDate,
  formatEpochDate,
  todayDateInput,
} from "@/utils/formatDate";
import {
  SAC_DECIMALS,
  economicsUsdDecimal,
  parsePositiveUsdInput,
  sacBaseUnitsToUsdDecimal,
  usdInputToSacBaseUnits,
} from "@/utils/stellarSacUnits";
import { mapWaterfallError, toUserError } from "@/utils/userError";
import type { UserFacingError } from "@/utils/userError";

// ── Pure helpers (exported for unit tests) ──────────────────────────────────

export { todayDateInput, dateInputToValueDate };

/**
 * Parses the "Offtaker payment received" USD text input into a positive
 * dollar amount. Empty/zero/negative/non-numeric input → `null` (keeps the
 * waterfall query disabled and every downstream derived value at its neutral
 * "—"/unset state).
 */
export function parseUsdInput(input: string): number | null {
  return parsePositiveUsdInput(input);
}

/**
 * Converts the entered USD amount into the raw 7-decimal SAC integer string the
 * `/waterfall` endpoint expects. Invalid/empty/zero input returns `"0"` so
 * `useLoanWaterfall` remains disabled.
 */
export function usdToBaseUnits(
  input: string | null,
  decimals: number = SAC_DECIMALS,
): string {
  return usdInputToSacBaseUnits(input, decimals) ?? "0";
}

/** Divides a raw 7-decimal SAC waterfall amount into display USD. */
function baseUnitsToUsd(
  baseUnits: string | undefined,
  decimals: number = SAC_DECIMALS,
): number | null {
  const display = sacBaseUnitsToUsdDecimal(baseUnits, decimals);
  if (display == null) return null;
  const n = Number(display);
  return Number.isFinite(n) ? n : null;
}

/** Sums whole-base-unit integer strings via `BigInt` — exact, no float drift. */
function sumBaseUnits(values: (string | undefined)[]): string | null {
  if (values.some((v) => v == null)) return null;
  return values.reduce((acc, v) => acc + BigInt(v!), 0n).toString();
}

/** `$X` (whole dollars, per `formatFullUsd`) for a USD number; `—` for `null`. */
function usdFull(usd: number | null): string {
  return usd == null ? "—" : formatFullUsd(usd.toString());
}

// spec: docs/frontend/trustee-flows.md#record-repayment--principal-884--key-difference-from-record-coupon.
export function buildRepaymentInput(
  amountBaseUnits: string,
  waterfall:
    | {
        senior_principal_returned: string;
        senior_coupon_net: string;
        management_fee: string;
        performance_fee: string;
        oet_allocation: string;
      }
    | undefined,
): RepaymentInput | null {
  if (waterfall == null || amountBaseUnits === "0") return null;
  const carveouts =
    BigInt(waterfall.senior_principal_returned) +
    BigInt(waterfall.senior_coupon_net) +
    BigInt(waterfall.management_fee) +
    BigInt(waterfall.performance_fee) +
    BigInt(waterfall.oet_allocation);
  const residual = BigInt(amountBaseUnits) - carveouts;
  return {
    offtaker_received: amountBaseUnits,
    senior_principal_repaid: waterfall.senior_principal_returned,
    senior_interest: waterfall.senior_coupon_net,
    equity_distributed: (residual > 0n ? residual : 0n).toString(),
    mgmt_fee: waterfall.management_fee,
    perf_fee: waterfall.performance_fee,
    oet_alloc: waterfall.oet_allocation,
  };
}

// Displayed as served, no rescaling (issue #906).
function parseServedUsd(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : null;
}

export function prefillAmountInput(
  served: string | null | undefined,
): string | null {
  const decimal = economicsUsdDecimal(served);
  if (decimal == null || !/[1-9]/.test(decimal)) return null;
  const trimmed = decimal.includes(".")
    ? decimal.replace(/0+$/, "").replace(/\.$/, "")
    : decimal;
  return formatUsdInputValue(trimmed);
}

// e.g. "31 Mar 2026 → 24 Jun 2026 · 85 days" — same computation as
// `computeCouponPeriod`, renamed for this page's "Final period" row.
export function computeFinalPeriod(epoch: Epoch | null): {
  label: string;
  days: number | null;
} {
  if (epoch == null) return { label: "—", days: null };
  const start = new Date(epoch.start_date);
  const maturity = new Date(epoch.maturity_date);
  if (Number.isNaN(start.getTime()) || Number.isNaN(maturity.getTime())) {
    return { label: "—", days: null };
  }
  const days = Math.round((maturity.getTime() - start.getTime()) / 86_400_000);
  return {
    label: `${formatEpochDate(epoch.start_date)} → ${formatEpochDate(epoch.maturity_date)} · ${days} days`,
    days,
  };
}

// spec: docs/frontend/trustee-flows.md#close-loan-gating-884-resolved-open-questions-13.
export function closureReason(
  nowSeconds: number,
  maturitySeconds: number,
): "ScheduledMaturity" | "EarlyRepayment" {
  return nowSeconds >= maturitySeconds ? "ScheduledMaturity" : "EarlyRepayment";
}

// ── View types ──────────────────────────────────────────────────────────────

export interface WaterfallRow {
  label: string;
  value: string;
  /** Muted sub-line under the row (e.g. on-ramp / mint notes); `null` when none. */
  sub: string | null;
  /** Rendered greyed-out (opacity 0.5) to match the Figma — used for the
   *  "Originator residual" leg (stays USD off-chain, not on-ramped/minted). */
  disabled?: boolean;
}

export interface RecordRepaymentView {
  state: "loading" | "error" | "not-found" | "ready";
  errorMessage: string | null;
  errorDetails: string | null;
  originator: string;
  backLabel: string;
  commodity: string;
  finalPeriod: string;
  seniorOutstandingBefore: string;
  offtakerOwed: string;
  amountInput: string;
  onAmountChange: (value: string) => void;
  /** Fixed to today (read-only) — the repayment is always recorded as of today (#916). */
  dateInput: string;
  valueDate: number;
  waterfall: {
    /** `true` once a positive amount has been entered and the preview has resolved. */
    ready: boolean;
    /** `true` while a recalculation for the entered amount is pending (#1049). */
    isCalculating: boolean;
    errorMessage: string | null;
    errorDetails: string | null;
    rows: WaterfallRow[];
  };
  /** `"Components sum to received $<amount>"` — `null` until the entered amount has settled and its preview resolved. */
  summaryText: string | null;
  /**
   * The on-chain `RepaymentData` for `record_payment` (base-unit strings);
   * `null` until the entered amount has settled and its preview resolved. The
   * page passes this to `useRecordPayment` on confirm (#884).
   */
  recordPaymentInput: RepaymentInput | null;
  onChainBlockedReason: string | null;
  roleBlockedReason: string | null;
  /**
   * `true` when the financials' `offtaker_outstanding` is `0` — the offtaker
   * owes nothing, so there is nothing left to record (#1090). The page renders
   * the fully-repaid notice instead of the amount form/waterfall.
   */
  offtakerFullyPaid: boolean;
  /** `Default` on chain: the amount is editable and the loan cannot be closed here. */
  isDefault: boolean;
  seniorStillOutstanding: string | null;
  /**
   * The close-loan checklist (#1090) — Close-loan enables only when every item
   * is green. Items 1–2 are hard gates with no manual override; item 3 is
   * auto-green when the received cash covers the contracted price, or manually
   * acknowledged by the trustee on an early payoff or waiver.
   */
  closeChecklist: {
    /** Hard gate — the loan-book's `senior_outstanding` is `0`. */
    seniorZero: boolean;
    /** Formatted current senior outstanding, for the unmet-item detail line. */
    seniorOutstanding: string;
    /** Hard gate — the financials' `not_minted_yield` is `0` (covers both mint legs). */
    nothingToMint: boolean;
    /** Formatted current unminted yield, for the unmet-item detail line. */
    unminted: string;
    /** Auto-green — `offtaker_outstanding` is `0` (received covers the contracted price). */
    offtakerCovered: boolean;
    /** The trustee's manual acknowledgement tick (early payoff or waiver). */
    offtakerAck: boolean;
    onOfftakerAckChange: (value: boolean) => void;
  };
  /** The `ClosureReason` to pass to `useCloseLoan`; `null` while the loan's maturity is unknown. */
  closureReason: "ScheduledMaturity" | "EarlyRepayment" | null;
}

// ── Hook ──────────────────────────────────────────────────────────────────────

/**
 * Wires the loan-book row (identity + outstanding senior + maturity), the
 * loan's financials (final period + offtaker outstanding), and the waterfall
 * preview for the trustee-entered amount/date, for `loanId`.
 */
export function useRecordRepayment(
  chainId: number,
  loanId: string,
): RecordRepaymentView {
  const loanBook = useLoanBook(chainId);
  const decimals = chainAmountDecimals(chainId);
  const toUsd = (baseUnits: string | undefined) =>
    baseUnitsToUsd(baseUnits, decimals);
  const financials = useLoanFinancials(chainId, loanId);

  const [amountInput, setAmountInput] = useState("");
  const [offtakerAck, setOfftakerAck] = useState(false);
  // Date is fixed to today and not editable (#916) — no calendar/date picker.
  const dateInput = todayDateInput();

  // Debounce the amount that drives the waterfall query (the input field itself
  // stays fully responsive) so holding/typing doesn't fire a `/waterfall`
  // request per keystroke (mirrors #882).
  const [debouncedAmount, setDebouncedAmount] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedAmount(amountInput), 400);
    return () => clearTimeout(timer);
  }, [amountInput]);

  const offtakerOutstandingUsd = parseServedUsd(
    financials.data?.offtaker_outstanding,
  );
  const offtakerFullyPaid =
    offtakerOutstandingUsd != null && offtakerOutstandingUsd <= 0;

  const isDefault = financials.data?.onchain_status === "Default";
  // A zero-amount preview is how the API serves the Default limit.
  const defaultLimit = useLoanWaterfall(
    chainId,
    loanId,
    isDefault ? "0" : "",
    null,
    true,
  );

  const enteredUsd = offtakerFullyPaid ? null : parseUsdInput(debouncedAmount);
  const amountBaseUnits = offtakerFullyPaid
    ? "0"
    : usdToBaseUnits(debouncedAmount, decimals);

  const waterfall = useLoanWaterfall(chainId, loanId, amountBaseUnits, null);

  const entry = findLoanEntry(loanBook.data?.loans, chainId, loanId);
  const onChainBlockedReason = entry
    ? loanActionChainReason(entry.chain_id)
    : null;

  const roleAccess = useCashReporterAccess(
    "repay",
    entry != null && onChainBlockedReason === null,
    chainId,
  );
  const roleBlockedReason =
    entry != null && onChainBlockedReason === null ? roleAccess.reason : null;

  const state: RecordRepaymentView["state"] = loanBook.isLoading
    ? "loading"
    : loanBook.error
      ? "error"
      : entry == null
        ? "not-found"
        : "ready";

  const outstandingSeniorUsd = parseServedUsd(entry?.senior_outstanding);

  // One-shot so a later refetch never clobbers the field. A Default loan takes
  // the API limit (editable); any other loan the full remaining owed (read-only).
  const [prefilled, setPrefilled] = useState(false);
  useEffect(() => {
    const prefill = prefillAmountInput(
      isDefault
        ? sacBaseUnitsToUsdDecimal(
            defaultLimit.data?.default_max_amount,
            decimals,
          )
        : financials.data?.offtaker_outstanding,
    );
    if (
      !prefilled &&
      amountInput === "" &&
      offtakerOutstandingUsd != null &&
      offtakerOutstandingUsd > 0 &&
      prefill != null
    ) {
      setAmountInput(prefill);
      setPrefilled(true);
    }
  }, [
    prefilled,
    amountInput,
    offtakerOutstandingUsd,
    financials.data?.offtaker_outstanding,
    isDefault,
    defaultLimit.data?.default_max_amount,
    decimals,
  ]);

  const finalPeriod = computeFinalPeriod(financials.data?.epoch ?? null);

  const seniorPrincipalReturnedUsd = toUsd(
    waterfall.data?.senior_principal_returned,
  );
  const managementFeeUsd = toUsd(waterfall.data?.management_fee);
  const performanceFeeUsd = toUsd(waterfall.data?.performance_fee);
  const oetAllocationUsd = toUsd(waterfall.data?.oet_allocation);
  const netSeniorCouponUsd = toUsd(waterfall.data?.senior_coupon_net);
  const grossInterestBase = waterfall.data
    ? sumBaseUnits([
        waterfall.data.senior_coupon_net,
        waterfall.data.management_fee,
        waterfall.data.performance_fee,
      ])
    : null;
  const grossInterestUsd = toUsd(grossInterestBase ?? undefined);

  const recordPaymentInput = buildRepaymentInput(
    amountBaseUnits,
    waterfall.data,
  );
  const equityUsd = recordPaymentInput
    ? toUsd(recordPaymentInput.equity_distributed)
    : null;

  const enteredUsdLive = offtakerFullyPaid ? null : parseUsdInput(amountInput);
  const isCalculating =
    enteredUsdLive != null &&
    (amountInput !== debouncedAmount ||
      (waterfall.data == null && waterfall.error == null));

  const rows: WaterfallRow[] =
    !offtakerFullyPaid && (waterfall.data != null || enteredUsdLive != null)
      ? [
          {
            // Principal repayment: the real, waterfall-served figure (unlike
            // #882's always-$0 forced coupon row) — never disabled.
            label: "Senior principal returned",
            value: usdFull(seniorPrincipalReturnedUsd),
            sub: "On-ramped, no mint (rebalances backing)",
          },
          {
            label: "Gross interest (final period)",
            value: usdFull(grossInterestUsd),
            sub: null,
          },
          {
            label: "Management fee",
            value: usdFull(managementFeeUsd),
            sub: null,
          },
          {
            label: "Performance fee",
            value: usdFull(performanceFeeUsd),
            sub: null,
          },
          {
            label: "OET allocation",
            value: usdFull(oetAllocationUsd),
            sub: null,
          },
          {
            label: `Net senior coupon → ${isDefault ? "Pocket" : "vault"}`,
            value: usdFull(netSeniorCouponUsd),
            sub: isDefault
              ? "Mints to the loan's Pocket, no share-price effect"
              : "Mints to sPLUSD, lifts NAV",
          },
          {
            // The offtaker-received residual after principal + interest + fees.
            // Dimmed to match the Figma (it stays USD off-chain — not on-ramped
            // / not minted), like the other non-vault leg.
            label: "Originator residual",
            value: usdFull(equityUsd),
            sub: "Stays USD off-chain, not on-ramped",
            disabled: true,
          },
        ]
      : [];

  const amountSettled = amountInput === debouncedAmount;

  const summaryText =
    amountSettled && enteredUsd != null && waterfall.data != null
      ? `Components sum to received ${usdFull(enteredUsd)}`
      : null;

  const notMintedUsd = parseServedUsd(financials.data?.not_minted_yield);
  const closeChecklist: RecordRepaymentView["closeChecklist"] = {
    seniorZero: outstandingSeniorUsd != null && outstandingSeniorUsd <= 0,
    seniorOutstanding: usdFull(outstandingSeniorUsd),
    nothingToMint: notMintedUsd != null && notMintedUsd <= 0,
    unminted: usdFull(notMintedUsd),
    offtakerCovered: offtakerFullyPaid,
    offtakerAck,
    onOfftakerAckChange: setOfftakerAck,
  };

  const maturity = entry?.maturity ?? null;
  const reason =
    maturity == null
      ? null
      : closureReason(Math.floor(Date.now() / 1000), maturity);

  const loanBookError: UserFacingError | null = loanBook.error
    ? toUserError(loanBook.error, "Failed to load the loan.")
    : null;
  const waterfallError = mapWaterfallError(
    waterfall.error ?? (waterfall.data == null ? defaultLimit.error : null),
  );

  return {
    state,
    errorMessage: loanBookError?.message ?? null,
    errorDetails: loanBookError?.details ?? null,
    originator: entry?.originator ?? "—",
    backLabel: entry != null ? `‹ ${loanTitle(entry)}` : "‹ Loan",
    commodity: entry?.commodity ?? "—",
    finalPeriod: finalPeriod.label,
    seniorOutstandingBefore: usdFull(outstandingSeniorUsd),
    offtakerOwed: usdFull(offtakerOutstandingUsd),
    amountInput,
    onAmountChange: setAmountInput,
    dateInput,
    valueDate: dateInputToValueDate(dateInput),
    waterfall: {
      ready: waterfall.data != null,
      isCalculating,
      errorMessage: waterfallError?.message ?? null,
      errorDetails: waterfallError?.details ?? null,
      rows,
    },
    summaryText,
    recordPaymentInput:
      onChainBlockedReason === null &&
      roleBlockedReason === null &&
      amountSettled
        ? recordPaymentInput
        : null,
    onChainBlockedReason,
    roleBlockedReason,
    offtakerFullyPaid,
    isDefault,
    seniorStillOutstanding:
      offtakerFullyPaid &&
      outstandingSeniorUsd != null &&
      outstandingSeniorUsd > 0
        ? usdFull(outstandingSeniorUsd)
        : null,
    closeChecklist,
    closureReason: onChainBlockedReason === null ? reason : null,
  };
}
