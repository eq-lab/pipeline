/**
 * React Query hook — fetches loan submissions (the "In Origination" pipeline)
 * from the Pipeline API (`GET /v1/loan-book/submissions`).
 *
 * The hook is always enabled (no wallet connection required — this endpoint is
 * public, mirroring `useLoanBook`).
 *
 * No `?status=` filter is sent — the backend serves all statuses (newest
 * first), including merged loan-lifecycle statuses for drawn loans (#892). The
 * In Origination tab keeps only in-flight submissions client-side via
 * `normalizeOriginationSubmissionStatus` (#1053).
 *
 * Mock layer
 * ----------
 * Before issuing a real network request, `apiFetch` checks:
 *
 *   `pipeline.mock.api.GET./v1/loan-book/submissions`
 *
 * When the key is present its value is parsed as JSON and returned immediately.
 *
 * See `src/api/README.md` for the full mock-key schema and DevTools snippets.
 *
 * Data-layer note
 * ---------------
 * `loan_data` is the verbatim submitted payload (backend `SubmissionView.loan_data`
 * is a `serde_json::Value`), returned as a **nested JSON object** — not a
 * JSON-encoded string. Its four monetary fields (`economics.original_facility_size`
 * / `original_senior_tranche` / `original_equity_tranche` /
 * `original_offtaker_price`) are served at the on-chain **7-decimal (10^7)
 * base-unit scale** (e.g. `"80000000000.000000"` = 80,000,000,000 base units
 * = $8,000.00) — NOT human-unit dollars (issue #912; corrects the prior
 * assumption here). Normalize ÷10^7 (BigInt-safe — never `Number`/`parseFloat`
 * on the raw string) via `economicsUsdDecimal` (`@/utils/formatCompactUsd`)
 * before `formatCompactUsd`.
 */
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./client";

// ── Types ─────────────────────────────────────────────────────────────────────

/**
 * Loan economics fixed at origination (mirrors the contract's
 * `ImmutableLoanData`). The four monetary fields are decimal strings at the
 * on-chain 7-decimal base-unit scale (NOT human units — see the module doc's
 * Data-layer note, issue #912).
 */
export interface EconomicsInput {
  /** Total facility size — 7-decimal base-unit string. Equals senior + equity. */
  original_facility_size: string;
  /** Senior tranche — 7-decimal base-unit string. */
  original_senior_tranche: string;
  /** Equity tranche — 7-decimal base-unit string. */
  original_equity_tranche: string;
  /** Offtaker price — 7-decimal base-unit string. */
  original_offtaker_price: string;
  /** Senior interest rate in basis points. */
  senior_interest_rate_bps: number;
  /** Origination timestamp (Unix seconds). */
  origination_date: number;
  /** Original maturity timestamp (Unix seconds). */
  original_maturity_date: number;
}

/** Initial collateral location (mirrors the contract's `LocationUpdate`). */
export interface LocationInput {
  /** One of `Vessel`, `Warehouse`, `TankFarm`, `Other`. */
  location_type: string;
  location_identifier: string;
  tracking_url: string;
  /** Report timestamp (Unix seconds). */
  updated_at: number;
}

/**
 * The submitted loan payload — every input required by the on-chain
 * `draw_loan`, persisted verbatim for trustee review (`SubmitLoanRequest`).
 */
export interface SubmitLoanRequest {
  /** Address the soulbound loan token is minted to. */
  to: string;
  metadata_uri: string;
  originator: string;
  borrower_id: string;
  commodity: string;
  corridor: string;
  governing_law: string;
  economics: EconomicsInput;
  /** Initial collateral-coverage ratio (1e6-scaled; `>= 1_000_000`). */
  initial_ccr: number;
  initial_location: LocationInput;
  /** Trade-finance protection instrument (e.g. `"LC at sight"`). */
  protection?: string;
  /** Optional secondary URI inside the metadata document. */
  secondary_metadata_uri?: string | null;
}

/**
 * A submission's normalized origination-decision status (issue #1053; ports the
 * trustee app's equivalent — `packages/trustee/src/api/useLoanSubmissions.ts`,
 * issues #892/#950 — the two apps deliberately don't share code, TD-42).
 */
export type OriginationSubmissionStatus =
  | "InReview"
  | "Approved"
  | "Rejected"
  | "ChangesRequested";

/**
 * Normalizes the backend's merged submission/loan lifecycle status into the
 * origination vocabulary: once a submission reports a loan lifecycle status
 * (`Performing`, `WatchList`, `Past Due`, `Closed`, …) the origination decision
 * is complete, so it normalizes to `Approved`. `ChangesRequested` is a genuine
 * pre-decision outcome and is preserved.
 */
export function normalizeOriginationSubmissionStatus(
  status: SubmissionView["status"],
): OriginationSubmissionStatus {
  if (status === "InReview") return "InReview";
  if (status === "Rejected") return "Rejected";
  if (status === "ChangesRequested") return "ChangesRequested";
  return "Approved";
}

/** One submission as returned by `GET /v1/loan-book/submissions`. */
export interface SubmissionView {
  id: number;
  /**
   * Raw backend status — a decision status (`"InReview"` | `"Approved"` |
   * `"Rejected"` | `"ChangesRequested"`) or, for drawn loans, a merged loan
   * lifecycle status. Use `normalizeOriginationSubmissionStatus` before
   * origination-specific rendering/filtering (#1053).
   */
  status:
    | "InReview"
    | "Approved"
    | "Rejected"
    | "ChangesRequested"
    | (string & Record<never, never>);
  /** Reviewer reason; present iff `status` is `"Rejected"` or `"ChangesRequested"`. */
  reason: string | null;
  /** The submitter's wallet address; `null` for an email-session submission. */
  originator: string | null;
  /** Chain the submission is meant to be drawn on (#1529). */
  target_chain_id: number;
  /** Chain the linked loan was drawn on; `null` while pre-drawn. */
  chain_id: number | null;
  /** On-chain loan id (`uint256`, decimal string) once drawn; `null` before. */
  loan_id: string | null;
  /** Submission timestamp (RFC 3339). */
  created_at: string;
  /** Last update timestamp (RFC 3339). */
  updated_at: string;
  /** The full submitted payload, passed through verbatim. */
  loan_data: SubmitLoanRequest;
}

/** Return value of `useLoanSubmissions`. */
export interface UseLoanSubmissionsResult {
  data: SubmissionView[] | undefined;
  isLoading: boolean;
  error: Error | null;
  refetch: () => void;
}

// ── Hook ──────────────────────────────────────────────────────────────────────

/**
 * Returns loan submissions (the In Origination pipeline), newest first.
 *
 * - Always enabled — no wallet connection required (public endpoint).
 * - Polls every 30 s per the dashboard "Real-time updates" convention
 *   (`docs/FRONTEND.md`).
 * - Returns all statuses; the caller renders each row's `status`.
 * - Sends no `chain_id`: the In Origination tab shows submissions for every target chain.
 */
export function useLoanSubmissions(): UseLoanSubmissionsResult {
  const query = useQuery<SubmissionView[], Error>({
    queryKey: ["loan-submissions"],
    queryFn: () => apiFetch<SubmissionView[]>("/v1/loan-book/submissions"),
    refetchInterval: 30_000,
  });

  return {
    data: query.data,
    isLoading: query.isLoading,
    error: query.error,
    refetch: () => void query.refetch(),
  };
}
