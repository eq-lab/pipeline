/**
 * Trustee-local message-mapping layer for user-facing errors (#1037) — the
 * trustee counterpart of #1034's `packages/frontend/src/utils/userError.ts`.
 * Not hoisted to `@pipeline/wallet-connect` or `@pipeline/ui`: see
 * docs/frontend/error-handling.md#trustee-mapping-layer for why (D1).
 * spec: docs/frontend/error-handling.md
 */
import {
  EvmTxNotRecordedError,
  EvmTxPendingError,
  SignedHashMismatchError,
  TxNotRecordedError,
} from "@pipeline/wallet-connect/record-then-sign";
import { ApiError } from "@/api/client";

export interface UserFacingError {
  /** Short human copy. Safe to render inline — never raw. */
  message: string;
  /** Normalized raw text for `ErrorDetailsDialog`. Never rendered inline. */
  details: string;
  /** True when a known shape matched — callers may use `message` as a toast title. */
  isSpecific: boolean;
}

/** spec: docs/frontend/error-handling.md#trustee-mapping-layer */
const GENERIC_MESSAGE = "Something went wrong. Please try again.";

/** #2845: the API did not record the transaction, so the wallet never opened. */
export const TX_NOT_RECORDED_MESSAGE =
  "The transaction could not be recorded, so signing is blocked. Please try again.";
/** #2845: the wallet signed something other than the recorded transaction. */
export const SIGNED_HASH_MISMATCH_MESSAGE =
  "The wallet signed a different transaction than the one recorded. Report this to the team before retrying.";

/**
 * Normalizes unknown thrown values into readable `Error`s. Ported verbatim
 * from the LP's `toError` (#1024 / #1034) — this half of the module is
 * chain-generic, not trustee-specific (D1).
 */
export function toError(err: unknown): Error {
  if (err instanceof Error) return err;
  if (
    typeof err === "object" &&
    err !== null &&
    "message" in err &&
    typeof (err as { message: unknown }).message === "string"
  ) {
    return new Error((err as { message: string }).message);
  }
  if (typeof err === "string") return new Error(err);
  try {
    return new Error(JSON.stringify(err));
  } catch {
    return new Error(String(err));
  }
}

/**
 * Matches the Soroban simulation error shape `Error(Contract, #N)` and
 * returns the numeric code, or `null` when the text doesn't contain one.
 * When the text contains multiple occurrences, the first one wins.
 */
export function parseSorobanContractErrorCode(raw: string): number | null {
  const match = raw.match(/Error\(Contract,\s*#(\d+)\)/);
  if (!match) return null;
  const code = Number(match[1]);
  return Number.isFinite(code) ? code : null;
}

// ── Wallet / user-rejection detection ──────────────────────────────────────
// Checked FIRST in `toUserError` — a rejection can arrive wrapped inside a
// simulation/revert string. Ported verbatim from the LP module (D1).

const REJECTION_PATTERNS: RegExp[] = [
  /user rejected/i,
  /user declined/i,
  /declined by user/i,
  /user cancell?ed/i,
  /request rejected/i,
  /action_rejected/i,
  // toError JSON-stringifies bare `{ code: 4001 }` / `{ code: -4001 }`
  // objects (EIP-1193 user-rejection code) into `'{"code":4001}'`.
  /"code":\s*-?4001\b/,
];

function isWalletRejection(raw: string): boolean {
  return REJECTION_PATTERNS.some((pattern) => pattern.test(raw));
}

// ── Trustee preflight guards ────────────────────────────────────────────────
// The five on-chain hooks (useDrawLoan/useRollover/useUpdateLifecycle/
// useRecordPayment/useCloseLoan) throw these BEFORE any RPC call, and their
// text is already a short, hook-specific, human sentence — not a diagnostic
// dump — so "not configured" is rendered as-is; "not connected" is
// translated to the same copy `mapMintError` already ships for that case.

export function isWalletNotConnectedError(err: unknown): boolean {
  return err instanceof Error && /wallet not connected/i.test(err.message);
}

function matchPreflightGuard(raw: string): string | null {
  if (/not configured for this environment/i.test(raw)) return raw;
  // #2755: StellarAccountChangedError — another account picked in the wallet.
  const changed = raw.match(/Wallet account changed:.*/);
  if (changed) return changed[0];
  if (isWalletNotConnectedError(new Error(raw))) {
    return "Connect your trustee wallet to approve on-chain.";
  }
  return null;
}

// ── Soroban contract-error → human copy ────────────────────────────────────
// Empty for now — no trustee-side `#[contracterror]` code has been confirmed
// against a live contract yet (unlike the LP's #3/#11/#13, D2). The lookup
// stays wired so a confirmed code can be added without a match-order change.

const SOROBAN_ERROR_COPY: Record<number, string> = {};

export const CLOSE_LOAN_ROLE_MESSAGE =
  "Closing the loan needs the Trustee role";

/** spec: docs/frontend/error-handling.md#trustee-mapping-layer */
function isSimulationErrorShape(raw: string): boolean {
  return /simulation error/i.test(raw);
}

// ── ApiError.status → human copy ───────────────────────────────────────────
// Seeded with exactly the copy `-useOriginationReview.ts`'s `mapReviewError`
// already ships (D3) — the only existing trustee-side status-driven mapping.

const CHAIN_ID_ERROR_PATTERN =
  /^(unknown chain_id|chain_id is required|invalid chain_id)/i;

export const CHAIN_NOT_ENABLED_MESSAGE =
  "This network isn't enabled on the server. Contact your administrator.";

/** spec: docs/frontend/error-handling.md#trustee-mapping-layer (chain_id 400s, #1602). */
export function isChainIdError(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status === 400 &&
    CHAIN_ID_ERROR_PATTERN.test(error.message)
  );
}

function matchApiStatus(error: ApiError): string | null {
  switch (error.status) {
    case 401:
      return "Your session has expired or is not authorized. Please sign in again.";
    case 409:
      return "This submission has already been reviewed. Refresh to see the latest status.";
    case 403:
      return "You are not authorized to review submissions.";
    case 400:
      return isChainIdError(error)
        ? CHAIN_NOT_ENABLED_MESSAGE
        : "This request was invalid.";
    case 404:
      return "That request could not be found. It may have already been processed.";
    default:
      return error.status >= 500
        ? "The service is temporarily unavailable. Please try again."
        : null;
  }
}

/**
 * Maps an unknown thrown value to a `UserFacingError`: a short human
 * `message` (specific where the shape is recognised, `fallback` otherwise)
 * plus the normalized raw `details` text for `ErrorDetailsDialog`. `details`
 * is always the full normalized text — never truncated — regardless of
 * whether a specific mapping matched.
 *
 * Match order (spec: docs/frontend/error-handling.md#trustee-match-order):
 * wallet/user rejection → trustee preflight guard → Soroban contract error →
 * simulation-error shape → `ApiError.status` → `fallback`.
 */
export function toUserError(
  err: unknown,
  fallback: string = GENERIC_MESSAGE,
): UserFacingError {
  const details = toError(err).message;

  // #2845: checked first — the not-recorded reason carries raw API text that
  // must not be read as a wallet rejection; the wallet never opened.
  if (err instanceof EvmTxPendingError) {
    return {
      message: `${err.message} (record ${err.recordId}).`,
      details,
      isSpecific: true,
    };
  }
  if (
    err instanceof TxNotRecordedError ||
    err instanceof EvmTxNotRecordedError
  ) {
    return { message: TX_NOT_RECORDED_MESSAGE, details, isSpecific: true };
  }
  if (err instanceof SignedHashMismatchError) {
    return { message: SIGNED_HASH_MISMATCH_MESSAGE, details, isSpecific: true };
  }

  if (isWalletRejection(details)) {
    return {
      message: "You cancelled the transaction in your wallet.",
      details,
      isSpecific: true,
    };
  }

  const guardCopy = matchPreflightGuard(details);
  if (guardCopy !== null) {
    return { message: guardCopy, details, isSpecific: true };
  }

  const contractCode = parseSorobanContractErrorCode(details);
  if (contractCode === 1 && /closeLoan simulation error/i.test(details)) {
    return { message: CLOSE_LOAN_ROLE_MESSAGE, details, isSpecific: true };
  }
  if (contractCode !== null) {
    const copy = SOROBAN_ERROR_COPY[contractCode];
    if (copy !== undefined) {
      return { message: copy, details, isSpecific: true };
    }
  }

  if (isSimulationErrorShape(details)) {
    return {
      message:
        "Could not verify this action on-chain. No signature was requested — safe to retry.",
      details,
      isSpecific: true,
    };
  }

  if (err instanceof ApiError) {
    const statusCopy = matchApiStatus(err);
    if (statusCopy !== null) {
      return { message: statusCopy, details, isSpecific: true };
    }
  }

  return { message: fallback, details, isSpecific: false };
}

const WATERFALL_REINDEX_MESSAGE =
  "Loan data is incomplete — the indexer needs a re-sync. Contact support.";
const WATERFALL_DEFAULT_MESSAGE =
  "This loan is in Default: a payment can only cover senior principal and accrued interest. Enter a smaller amount.";
export const WATERFALL_STATUS_MESSAGE =
  "This loan can't take a repayment in its current status. Repayments are recorded only while the loan is Performing, Watchlist or Default.";
const RESUBMIT_URI_COLLISION_PATTERN = /metadata_uri .* already used/i;

// spec: docs/frontend/trustee-flows.md#amend-and-resubmit-originationidedit-1913
export function mapResubmitError(error: Error | null): UserFacingError | null {
  if (error == null) return null;
  if (error instanceof ApiError) {
    const specific = (message: string): UserFacingError => ({
      message,
      details: error.message,
      isSpecific: true,
    });
    if (error.status === 400) return specific(error.message);
    if (error.status === 403) {
      return specific("Only the originator can resubmit this loan.");
    }
    if (error.status === 404) {
      return specific(
        "Only the originator who submitted this loan can resubmit it.",
      );
    }
    if (error.status === 409) {
      return RESUBMIT_URI_COLLISION_PATTERN.test(error.message)
        ? specific(
            "This metadata URI is already used by another open submission. Use a unique one.",
          )
        : specific(
            "This submission is no longer awaiting changes. Refresh to see its latest status.",
          );
    }
  }
  return toUserError(error, "Failed to resubmit the loan.");
}

const WATERFALL_DEFAULT_PATTERN = /^loan is in Default\b/i;
const WATERFALL_STATUS_PATTERN = /^loan status is /i;

// spec: docs/frontend/error-handling.md#waterfall-preview-no-details-on-the-expected-input-case-d5
export function mapWaterfallError(error: Error | null): UserFacingError | null {
  if (error == null) return null;
  if (isChainIdError(error)) return toUserError(error);
  if (error instanceof ApiError && error.status === 422) {
    return {
      message: WATERFALL_REINDEX_MESSAGE,
      details: error.message,
      isSpecific: true,
    };
  }
  if (
    error instanceof ApiError &&
    error.status === 400 &&
    WATERFALL_DEFAULT_PATTERN.test(error.message)
  ) {
    return {
      message: WATERFALL_DEFAULT_MESSAGE,
      details: error.message,
      isSpecific: true,
    };
  }
  if (
    error instanceof ApiError &&
    error.status === 400 &&
    WATERFALL_STATUS_PATTERN.test(error.message)
  ) {
    return {
      message: WATERFALL_STATUS_MESSAGE,
      details: error.message,
      isSpecific: true,
    };
  }
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
    return {
      message: "This amount is too high for this loan. Enter a smaller amount.",
      details: "",
      isSpecific: true,
    };
  }
  return {
    message: "Couldn't preview this payment. Please try again.",
    details: error.message,
    isSpecific: false,
  };
}
