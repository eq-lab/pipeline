// spec: docs/frontend/trustee-flows.md#cash-reporter-bookings
import { useState } from "react";
import { useStellarWallet } from "@/api/stellarWallet";
import { useCashReporterAccess } from "@/api/useCashReporterAccess";
import { useRecordIncome, type RecordIncomeStage } from "@/api/useRecordIncome";
import { useMintYield } from "@/api/useMintYield";
import { ENV } from "@/lib/env";
import { useSessionState } from "@/auth/sessionStore";
import {
  chainAmountDecimals,
  loanActionChainReason,
  targetChainLabel,
} from "@/lib/targetChains";
import { chainKindOf } from "./-settlementAddresses";
import {
  dateInputToValueDate,
  formatEpochDate,
  todayDateInput,
} from "@/utils/formatDate";
import {
  sacBaseUnitsToUsdDecimal,
  usdInputToSacBaseUnits,
} from "@/utils/stellarSacUnits";
import { parseUsdCentsInput } from "@/utils/formatUsd";
import { toUserError, type UserFacingError } from "@/utils/userError";

export function incomeError(
  error: Error | null,
  evm = false,
): UserFacingError | null {
  if (!error) return null;
  const mapped = toUserError(
    error,
    evm
      ? "Could not confirm this booking. Check Transactions before booking again: the same income can be booked twice."
      : "Could not book this income. Please try again.",
  );
  if (/RefHashSeen/i.test(mapped.details)) {
    return {
      message:
        "This bank reference is already booked on-chain. Each bank record's reference can be used once.",
      details: mapped.details,
      isSpecific: true,
    };
  }
  return mapped;
}

export function incomeStageLabel(stage: RecordIncomeStage | null): string {
  switch (stage) {
    case "awaiting-signature":
      return "Awaiting signature…";
    case "submitting":
      return "Submitting…";
    case "confirming":
      return "Confirming…";
    default:
      return "Book income";
  }
}

export function incomeValidationError(input: {
  amount: string;
  valueDateInput: string;
  reference: string;
  today: string;
}): string | null {
  if (!parseUsdCentsInput(input.amount)) {
    return "Enter an amount greater than 0 with at most 2 decimal places.";
  }
  if (!input.reference.trim()) {
    return "Enter the bank's reference for this income.";
  }
  if (!input.valueDateInput) return "Enter the value date.";
  if (input.valueDateInput > input.today) {
    return "The value date cannot be in the future.";
  }
  return null;
}

export function yieldBlockedReason(
  wallets: { configured: boolean; balance: string; allowance: string },
  amountRaw: string | null,
  decimals: number,
): string | null {
  if (!wallets.configured) return "Yield wallets are not configured.";
  const needed = BigInt(amountRaw ?? "1");
  if (
    BigInt(wallets.balance) >= needed &&
    BigInt(wallets.allowance) >= needed
  ) {
    return null;
  }
  const usdc = (raw: string) =>
    sacBaseUnitsToUsdDecimal(raw, decimals)!.replace(/\.?0+$/, "");
  return `Yield source has ${usdc(wallets.balance)} USDC, approved ${usdc(wallets.allowance)}.`;
}

const YIELD_EPOCH_SECONDS = 30 * 24 * 60 * 60;

export function yieldVestingWindow(epoch: number) {
  const date = (e: number) =>
    formatEpochDate(new Date(e * YIELD_EPOCH_SECONDS * 1000).toISOString());
  return { from: date(epoch + 1), to: date(epoch + 2) };
}

export interface BookedIncome {
  hash: string;
  amount: string | null;
  valueDate: string | null;
  vesting: { from: string; to: string } | null;
}

export function useBankIncome() {
  const chainId = useSessionState().chainId ?? ENV.STELLAR_CHAIN_ID;
  const kind = chainKindOf(chainId);
  const chainLabel = targetChainLabel(chainId);
  const wallet = useStellarWallet();
  const evm = kind === "evm";
  const decimals = chainAmountDecimals(chainId);
  const role = useCashReporterAccess("record_income", true, chainId);
  const record = useRecordIncome();
  const mint = useMintYield(chainId, evm);
  const busy = record.isPending || mint.isPending;

  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [valueDateInput, setValueDateInput] = useState(todayDateInput());
  const [reference, setReference] = useState("");
  const [touched, setTouched] = useState(false);
  const [lastBooked, setLastBooked] = useState<BookedIncome | null>(null);

  const evmOpenReason = () => {
    const chainReason = loanActionChainReason(chainId);
    if (chainReason) return chainReason;
    if (!ENV.EVM_MINTER_ADDRESS) {
      return "On-chain bank income booking is not configured for this environment.";
    }
    if (mint.wallets.isError) return "Could not read the yield wallets.";
    if (!mint.wallets.data) return "Checking the yield wallets…";
    return yieldBlockedReason(mint.wallets.data, null, decimals);
  };
  const openReason = evm ? evmOpenReason() : null;

  const amountRaw = usdInputToSacBaseUnits(
    parseUsdCentsInput(amount),
    decimals,
  );
  const stellarSubmitReason = () =>
    !wallet.isConnected || !wallet.address
      ? "Connect your trustee wallet to book bank income."
      : !ENV.STELLAR_YIELD_MINTER_ID
        ? "On-chain bank income booking is not configured for this environment."
        : role.reason;
  const evmSubmitReason = () => {
    if (!mint.connected) {
      return "Connect your trustee wallet to book bank income.";
    }
    if (role.reason || !mint.wallets.data) return role.reason;
    return yieldBlockedReason(mint.wallets.data, amountRaw, decimals);
  };
  const submitReason =
    openReason ?? (evm ? evmSubmitReason() : stellarSubmitReason());

  const today = todayDateInput();
  const validationError = incomeValidationError({
    amount,
    valueDateInput,
    reference: evm ? "-" : reference,
    today,
  });

  function openDialog() {
    if (openReason !== null) return;
    record.reset();
    mint.reset();
    setAmount("");
    setReference("");
    setValueDateInput(todayDateInput());
    setTouched(false);
    setOpen(true);
  }

  function close() {
    if (busy) return;
    setOpen(false);
  }

  async function submit() {
    setTouched(true);
    const normalized = parseUsdCentsInput(amount);
    if (validationError !== null || submitReason !== null || !normalized) {
      return;
    }
    try {
      if (evm) {
        const { hash, booked } = await mint.mutateAsync(amountRaw!);
        setLastBooked({
          hash,
          amount: booked
            ? sacBaseUnitsToUsdDecimal(booked.amount, decimals)
            : null,
          valueDate: null,
          vesting: booked ? yieldVestingWindow(booked.epoch) : null,
        });
      } else {
        const { hash } = await record.mutateAsync({
          amount: normalized,
          valueDate: dateInputToValueDate(valueDateInput),
          reference,
        });
        setLastBooked({
          hash,
          amount: normalized,
          valueDate: valueDateInput,
          vesting: null,
        });
      }
      setOpen(false);
    } catch {
      return;
    }
  }

  return {
    kind,
    chainLabel,
    open,
    openDialog,
    close,
    amount,
    setAmount,
    valueDateInput,
    setValueDateInput,
    maxValueDate: today,
    reference,
    setReference,
    validationError: touched ? validationError : null,
    openReason,
    submitReason,
    busy,
    stage: evm ? mint.stage : record.stage,
    error: incomeError(evm ? mint.error : record.error, evm),
    lastBooked,
    submit,
  };
}

export type BankIncomeView = ReturnType<typeof useBankIncome>;
