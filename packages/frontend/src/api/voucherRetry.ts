// spec: docs/frontend/wallet-flows.md#request-state-model
import { useEffect, useState } from "react";

export const VOUCHER_RETRY_LIMIT = 20;
export const VOUCHER_POLL_MS = 3000;
export const VOUCHER_MIN_REFETCH_MS = 1000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

export function isRetriableVoucherError(error: unknown): boolean {
  const msg = error instanceof Error ? (error.message ?? "") : "";
  return (
    msg.includes("Not Found") ||
    msg.includes("not found") ||
    msg.includes("Forbidden") ||
    msg.includes("forbidden") ||
    msg.includes("not yet")
  );
}

type ApiErrorShape = { status?: unknown; payload?: unknown };

export function isVoucherPending(error: unknown): boolean {
  return (error as ApiErrorShape | null)?.status === 425;
}

export function shouldRetryVoucher(
  failureCount: number,
  error: unknown,
): boolean {
  return (
    isVoucherPending(error) ||
    (isRetriableVoucherError(error) && failureCount < VOUCHER_RETRY_LIMIT)
  );
}

export function voucherRetryDelay(failureCount: number): number {
  return Math.min(VOUCHER_POLL_MS + failureCount * 1000, 15_000);
}

export function voucherReason(error: unknown): string | undefined {
  const payload = (error as ApiErrorShape | null)?.payload;
  const reason = (payload as { reason?: unknown } | null | undefined)?.reason;
  return typeof reason === "string" ? reason : undefined;
}

const VOUCHER_REASON_NOTES: Record<string, string> = {
  aml_pending: "checking address and transaction…",
  kyt_pending: "checking address and transaction…",
  not_allowed_on_chain: "awaiting on-chain authorization…",
  kyc_pending: "complete KYC to continue",
  flagged: "refused by compliance screening",
};

export function voucherReasonNote(
  reason: string | undefined,
): string | undefined {
  return reason === undefined ? undefined : VOUCHER_REASON_NOTES[reason];
}

export function msUntilVoucherDeadline(
  deadline: string | undefined,
  nowMs: number,
): number | undefined {
  if (deadline === undefined || !/^\d+$/.test(deadline)) return undefined;
  return Number(BigInt(deadline) * 1000n - BigInt(Math.floor(nowMs)));
}

export function isVoucherExpired(
  deadline: string | undefined,
  nowMs: number,
): boolean {
  const ms = msUntilVoucherDeadline(deadline, nowMs);
  return ms !== undefined && ms <= 0;
}

export function voucherRefetchInterval(
  data: { signature?: string; deadline?: string } | undefined,
  error: unknown,
  nowMs: number,
): number | false {
  if (data?.signature) {
    const ms = msUntilVoucherDeadline(data.deadline, nowMs);
    if (ms === undefined) return false;
    if (ms <= 0) return VOUCHER_POLL_MS;
    return Math.min(Math.max(ms, VOUCHER_MIN_REFETCH_MS), MAX_TIMEOUT_MS);
  }
  if (error && !isRetriableVoucherError(error) && !isVoucherPending(error))
    return false;
  return VOUCHER_POLL_MS;
}

export function useVoucherExpired(deadline: string | undefined): boolean {
  const [, setTick] = useState(0);
  useEffect(() => {
    const ms = msUntilVoucherDeadline(deadline, Date.now());
    if (ms === undefined || ms <= 0) return;
    const id = setTimeout(
      () => setTick((t) => t + 1),
      Math.min(ms, MAX_TIMEOUT_MS),
    );
    return () => clearTimeout(id);
  }, [deadline]);
  return isVoucherExpired(deadline, Date.now());
}
