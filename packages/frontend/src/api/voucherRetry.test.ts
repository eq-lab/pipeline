/**
 * Tests for the shared voucher retry classification (#313).
 * spec: docs/frontend/wallet-flows.md#request-state-model
 */
import { describe, it, expect } from "vitest";
import {
  isRetriableVoucherError,
  isVoucherExpired,
  msUntilVoucherDeadline,
  shouldRetryVoucher,
  VOUCHER_RETRY_LIMIT,
  voucherReason,
  voucherReasonNote,
  voucherRefetchInterval,
  voucherRetryDelay,
} from "./voucherRetry";
import { ApiError } from "./client";

describe("isRetriableVoucherError", () => {
  it.each([
    "404 Not Found",
    "voucher not found",
    "403 Forbidden",
    "request forbidden",
    "voucher not yet available",
  ])("retriable: %s", (msg) => {
    expect(isRetriableVoucherError(new Error(msg))).toBe(true);
  });

  it.each([
    "409 Conflict: already claimed",
    "Internal Server Error",
    "signing failed",
    "",
  ])("non-retriable: %s", (msg) => {
    expect(isRetriableVoucherError(new Error(msg))).toBe(false);
  });

  it("non-Error values are non-retriable", () => {
    expect(isRetriableVoucherError(undefined)).toBe(false);
    expect(isRetriableVoucherError("Not Found")).toBe(false);
  });

  it("retry limit stays at the historical cap", () => {
    expect(VOUCHER_RETRY_LIMIT).toBe(20);
  });
});

describe("pending vs refused voucher", () => {
  const pending = new ApiError(425, "KYT screening pending", {
    reason: "kyt_pending",
  });
  const refused = new ApiError(403, "KYT screening not passed", {
    reason: "flagged",
  });

  it("keeps retrying past the cap while pending, stops when refused", () => {
    expect(shouldRetryVoucher(500, pending)).toBe(true);
    expect(shouldRetryVoucher(0, refused)).toBe(false);
    expect(shouldRetryVoucher(VOUCHER_RETRY_LIMIT, new Error("Not Found"))).toBe(
      false,
    );
  });

  it("keeps polling on pending, stops on refused", () => {
    expect(voucherRefetchInterval(undefined, pending, 0)).toBe(3000);
    expect(voucherRefetchInterval(undefined, refused, 0)).toBe(false);
  });

  it("reads the machine reason and maps it to a note", () => {
    expect(voucherReason(pending)).toBe("kyt_pending");
    expect(voucherReason(new Error("x"))).toBeUndefined();
    expect(voucherReasonNote("kyt_pending")).toMatch(/checking/);
    expect(voucherReasonNote("flagged")).toMatch(/refused/);
    expect(voucherReasonNote(undefined)).toBeUndefined();
  });

  it("backs off but caps the delay", () => {
    expect(voucherRetryDelay(0)).toBe(3000);
    expect(voucherRetryDelay(1000)).toBe(15_000);
  });
});

describe("voucher deadline helpers", () => {
  const NOW = 1_800_000_000_000;

  it("isVoucherExpired is true only for a numeric deadline at or before now", () => {
    expect(isVoucherExpired("1799999999", NOW)).toBe(true);
    expect(isVoucherExpired("1800000000", NOW)).toBe(true);
    expect(isVoucherExpired("1800000001", NOW)).toBe(false);
    expect(isVoucherExpired(undefined, NOW)).toBe(false);
    expect(isVoucherExpired("", NOW)).toBe(false);
    expect(isVoucherExpired("abc", NOW)).toBe(false);
  });

  it("msUntilVoucherDeadline returns the signed distance in ms", () => {
    expect(msUntilVoucherDeadline("1800000060", NOW)).toBe(60_000);
    expect(msUntilVoucherDeadline("1799999990", NOW)).toBe(-10_000);
    expect(msUntilVoucherDeadline(undefined, NOW)).toBeUndefined();
    expect(msUntilVoucherDeadline("-5", NOW)).toBeUndefined();
  });

  it("voucherRefetchInterval schedules the deadline and polls past it", () => {
    const ok = { signature: "0xab", deadline: "1800000060" };
    expect(voucherRefetchInterval(ok, null, NOW)).toBe(60_000);
    expect(voucherRefetchInterval({ signature: "0xab" }, null, NOW)).toBe(
      false,
    );
    expect(
      voucherRefetchInterval({ signature: "0xab", deadline: "1" }, null, NOW),
    ).toBe(3000);
    expect(voucherRefetchInterval(undefined, null, NOW)).toBe(3000);
    expect(
      voucherRefetchInterval(
        undefined,
        new Error("Internal Server Error"),
        NOW,
      ),
    ).toBe(false);
  });
});
