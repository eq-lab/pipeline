// spec: docs/frontend/trustee-flows.md#repayment-recovery-1711
import type { RepaymentInput } from "@pipeline/wallet-connect";
import type { AuditLogItem } from "@/api/useAuditLog";
import type { RecoveryRow } from "@/api/useRepaymentRecovery";
import type { TrusteeAction } from "@/api/useTrusteeActions";
import { chainAmountDecimals } from "@/lib/targetChains";
import { sacBaseUnitsToUsdDecimal } from "@/utils/stellarSacUnits";
import {
  accessAction,
  amErrorCode,
  evmErrorName,
  formatReadyAt,
  LOAN_REGISTRY_PAUSED_COPY,
  type AccessAction,
} from "@/lib/accessManagerAction";

export const reverseAction = accessAction;

export const RECOVERY_STATUSES: ReadonlySet<string> = new Set([
  "Performing",
  "WatchList",
  "Default",
]);

export type RecoveryCardState =
  | "hidden"
  | "eligible"
  | "awaiting-corrected-repayment"
  | "blocked-evm";

const ZERO_SERVED = /^0+(?:\.0*)?$/;
const POSITIVE_SERVED = /^\d*\.?\d*[1-9]\d*\.?\d*$/;
const IN_FLIGHT = [
  "queued",
  "creating",
  "waiting_approval",
  "signed",
  "submitted",
];

export const NO_COUNCIL_ROLE = "Only the Risk Council can reverse a repayment.";
export const NO_CASH_REPORTER_ROLE =
  "Only the Cash reporter can record the corrected repayment.";
export const REVERSE_FIRST = "Reverse the repayment first.";

export function hasServedPositive(value: string | null | undefined): boolean {
  return value != null && POSITIVE_SERVED.test(value.trim());
}

export function loanSymptoms(
  offtakerOutstanding: string | null | undefined,
  seniorOutstanding: string | null | undefined,
): boolean {
  return (
    offtakerOutstanding != null &&
    ZERO_SERVED.test(offtakerOutstanding.trim()) &&
    hasServedPositive(seniorOutstanding)
  );
}

export function misSplitRows(rows: ReadonlyArray<RecoveryRow>): RecoveryRow[] {
  return rows.filter(
    (r) =>
      !r.reversed &&
      r.repayment.senior_principal_repaid === "0" &&
      r.repayment.equity_distributed !== "0",
  );
}

export function recoveryCardState({
  onchainStatus,
  stellar,
  symptoms,
  rows,
}: {
  onchainStatus: string | null | undefined;
  stellar: boolean;
  symptoms: boolean;
  rows: ReadonlyArray<RecoveryRow>;
}): RecoveryCardState {
  if (onchainStatus == null || !RECOVERY_STATUSES.has(onchainStatus)) {
    return "hidden";
  }
  if (!stellar) return symptoms ? "blocked-evm" : "hidden";
  if (rows.at(-1)?.reversed) return "awaiting-corrected-repayment";
  return symptoms && misSplitRows(rows).length > 0 ? "eligible" : "hidden";
}

export function isInFlight(action: TrusteeAction | null): boolean {
  return action != null && IN_FLIGHT.includes(action.status);
}

export function actionErrorCopy(
  action: TrusteeAction | null,
  what: string,
): string | null {
  const reason = action?.error ?? "no reason given";
  switch (action?.status) {
    case "rebuild_needed":
      return `${what} needs a rebuild (${reason}). Rebuild it from My actions.`;
    case "failed":
    case "rejected":
    case "expired":
      return `${what} ${action.status}: ${reason}.`;
    default:
      return null;
  }
}

export const READING_BANK_CASH = "Reading the Minter's booked bank cash…";

export function reverseBlockedReason({
  councilVault,
  action,
  readyAt,
  nowSec,
  cash,
  bankCash,
  sent,
  chainId,
}: {
  councilVault: string | undefined;
  action: AccessAction | null;
  readyAt: number;
  nowSec: number;
  cash: string;
  bankCash: string | null | undefined;
  sent: TrusteeAction | null;
  chainId: number;
}): string | null {
  if (!councilVault || action === "no-role") return NO_COUNCIL_ROLE;
  if (action === null) return "Checking the Risk Council vault's permissions…";
  if (isInFlight(sent)) return "The reversal is waiting for Fordefi approval.";
  if (action === "schedule") return null;
  if (action === "execute-scheduled" && readyAt > nowSec) {
    return `Scheduled. Executable from ${formatReadyAt(readyAt)}.`;
  }
  if (bankCash == null) return READING_BANK_CASH;
  if (BigInt(bankCash) < BigInt(cash)) {
    return `The Minter's booked bank cash (${formatChainAmount(bankCash, chainId)}) is below this repayment's cash (${formatChainAmount(cash, chainId)}). Book the incoming wires first.`;
  }
  return null;
}

export function correctedBlockedReason({
  reversed,
  cashReporterVault,
  valueDate,
  indexed,
  corrected,
  splitError,
  sent,
}: {
  reversed: boolean;
  cashReporterVault: string | undefined;
  valueDate: number | null;
  indexed: boolean;
  corrected: RepaymentInput | null;
  splitError: string | null;
  sent: TrusteeAction | null;
}): string | null {
  if (!reversed) return REVERSE_FIRST;
  if (!cashReporterVault) return NO_CASH_REPORTER_ROLE;
  if (valueDate === null) {
    return "The original value date was not found in the audit log, so the corrected repayment cannot be recorded here.";
  }
  if (!indexed) return "Waiting for the backend to index the reversal.";
  if (corrected === null) return splitError ?? "Computing the corrected split.";
  if (isInFlight(sent) || sent?.status === "done") {
    return "The corrected repayment is sent. Close the loan from Record Repayment once its checklist is green.";
  }
  return null;
}

export function originalValueDate(
  items: ReadonlyArray<AuditLogItem> | undefined,
  chainId: number,
  loanId: string,
  repaymentId: number,
): number | null {
  const item = items?.find(
    (i) =>
      i.event_name === "CashRepaid" &&
      i.chain_id === chainId &&
      i.scope.loan_id === loanId &&
      Number(i.details.repayment_id) === repaymentId,
  );
  const valueDate = Number(item?.details.value_date);
  return Number.isInteger(valueDate) && valueDate > 0 ? valueDate : null;
}

export function formatChainAmount(raw: string, chainId: number): string {
  const decimal = sacBaseUnitsToUsdDecimal(raw, chainAmountDecimals(chainId));
  if (decimal == null) return "—";
  const [whole = "0", frac = ""] = decimal.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const trimmed = frac.replace(/0+$/, "").padEnd(2, "0");
  return `$${grouped}.${trimmed}`;
}

const RECOVERY_ERROR_COPY: Record<string, string> = {
  "execute:6":
    "No scheduled reversal found for this wallet. Schedule it first.",
  "execute:7":
    "This reversal is not ready yet. Execute it once the ready time has passed.",
  "execute:8":
    "The scheduled reversal expired, or the Minter's bank cash is below this repayment's cash. See details.",
  "execute:25": "This repayment is already reversed.",
  "schedule:9": "A reversal is already scheduled for this repayment.",
};

export function recoveryErrorCopy(
  mode: "schedule" | "execute",
  details: string,
): string | null {
  const code = amErrorCode(details);
  return code == null ? null : (RECOVERY_ERROR_COPY[`${mode}:${code}`] ?? null);
}

const EVM_RECOVERY_ERROR_COPY: Record<string, string> = {
  AccessManagerNotScheduled: RECOVERY_ERROR_COPY["execute:6"]!,
  AccessManagerNotReady: RECOVERY_ERROR_COPY["execute:7"]!,
  AccessManagerExpired: RECOVERY_ERROR_COPY["execute:8"]!,
  MinterInsufficientBankCash: RECOVERY_ERROR_COPY["execute:8"]!,
  LoanRegistryRepaymentAlreadyReversed: RECOVERY_ERROR_COPY["execute:25"]!,
  MinterAlreadyReversed: RECOVERY_ERROR_COPY["execute:25"]!,
  AccessManagerAlreadyScheduled: RECOVERY_ERROR_COPY["schedule:9"]!,
  EnforcedPause: LOAN_REGISTRY_PAUSED_COPY,
};

export function evmRecoveryErrorCopy(details: string): string | null {
  const name = evmErrorName(details);
  return name == null ? null : (EVM_RECOVERY_ERROR_COPY[name] ?? null);
}
