// spec: docs/frontend/trustee-flows.md#repayment-recovery-1711
import { chainAmountDecimals } from "@/lib/targetChains";
import { sacBaseUnitsToUsdDecimal } from "@/utils/stellarSacUnits";
import {
  accessAction,
  amErrorCode,
  evmErrorName,
  LOAN_REGISTRY_PAUSED_COPY,
} from "@/lib/accessManagerAction";

export const reverseAction = accessAction;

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
