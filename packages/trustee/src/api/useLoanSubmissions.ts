/**
 * React Query hook — fetches loan submissions (the "In Origination" pipeline)
 * from the Pipeline API (`GET /v1/loan-book/submissions`) for the Trustee
 * Origination page.
 *
 * spec: docs/frontend/trustee-flows.md#data-layer-useloansubmissions
 * (conventions, TD-42 duplication).
 */
import { useQuery } from "@tanstack/react-query";
import { useTrusteeSession } from "@/auth/TrusteeSessionProvider";
import { ENV } from "@/lib/env";
import { isOriginatorOnly } from "@/lib/nav";
import { apiFetch } from "./client";

// ── Types ─────────────────────────────────────────────────────────────────────

/**
 * Loan economics fixed at origination. The four monetary fields are decimal strings at the
 * human-unit decimal scale (#1620; the served `draw_loan` block carries the
 * base units). `senior_interest_rate_bps` is basis points;
 * the two date fields are Unix seconds.
 */
export interface EconomicsInput {
  /** Total facility size — human-unit decimal string. Equals senior + equity. */
  original_facility_size: string;
  /** Senior tranche — human-unit decimal string. */
  original_senior_tranche: string;
  /** Equity tranche — human-unit decimal string. */
  original_equity_tranche: string;
  /** Offtaker price — human-unit decimal string. */
  original_offtaker_price: string;
  /** Senior interest rate in basis points. */
  senior_interest_rate_bps: number;
  /** Origination timestamp (Unix seconds). */
  origination_date: number;
  /** Original maturity timestamp (Unix seconds). */
  original_maturity_date: number;
}

export interface DrawLoanEconomics {
  borrower_ref: string | null;
  original_facility_size: string | null;
  original_senior_tranche: string | null;
  original_equity_tranche: string | null;
  original_offtaker_price: string | null;
  senior_interest_rate: number | null;
  origination_date: number | null;
  original_maturity_date: number | null;
}

export interface ServedDrawLoanArgs {
  metadata_uri: string | null;
  economics: DrawLoanEconomics;
  missing_inputs: string[];
}

/**
 * The submitted loan payload — every input required by the on-chain
 * `draw_loan`, persisted verbatim for trustee review (`SubmitLoanRequest`).
 */
export interface SubmitLoanRequest {
  metadata_uri: string;
  data_room_id?: string;
  originator: string;
  borrower_id: string;
  commodity: string;
  corridor: string;
  governing_law: string;
  economics: EconomicsInput;
  /** Trade-finance protection instrument (e.g. `"LC at sight"`). */
  protection?: string;
  /** Optional secondary URI inside the metadata document. */
  secondary_metadata_uri?: string | null;
}

/**
 * A single document reference (name + URI) from the loan metadata document
 * (backend `LoanDocumentDto`, `loan_book.rs:123`).
 */
export interface LoanDocumentDto {
  name: string;
  uri: string;
}

export type OriginationSubmissionStatus =
  | "InReview"
  | "Approved"
  | "Rejected"
  | "ChangesRequested";

// spec: docs/frontend/trustee-flows.md#data-layer-useloansubmissions (status normalization).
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
   * Raw backend status. Backend now returns a merged submission/loan lifecycle
   * status set; use `normalizeOriginationSubmissionStatus` before rendering an
   * Origination-specific status.
   */
  status:
    | "InReview"
    | "Approved"
    | "Rejected"
    | "ChangesRequested"
    | (string & Record<never, never>);
  /**
   * Reviewer reason; present iff `status === "Rejected"` or
   * `status === "ChangesRequested"` (backend requires a reason for both, #949).
   */
  reason: string | null;
  /** The submitter's wallet address; `null` for an email-session submission. */
  originator: string | null;
  /** Chain the submission is meant to be drawn on (#1536). */
  target_chain_id?: number;
  /** Chain and id of the drawn loan once the indexer links it; null until then. */
  chain_id?: number | null;
  loan_id?: string | null;
  /** Submission timestamp (RFC 3339). */
  created_at: string;
  /** Last update timestamp (RFC 3339). */
  updated_at: string;
  /**
   * Documents referenced in the submitted metadata (Agreement, License,
   * T&Cs, …), lifted by the backend from `loan_data.documents` for direct
   * consumption (`loan_book.rs:233-235`). Empty for legacy submissions that
   * predate the field — render a graceful empty state, never fabricate.
   */
  documents: LoanDocumentDto[];
  /**
   * The full submitted payload, passed through verbatim by the backend as
   * `serde_json::Value` — treat as loosely-typed at the boundary even though
   * it is declared as `SubmitLoanRequest` here (matching the LP convention).
   */
  loan_data: SubmitLoanRequest;
  draw_loan?: ServedDrawLoanArgs | null;
}

/** Return value of `useLoanSubmissions`. */
export interface UseLoanSubmissionsResult {
  data: SubmissionView[] | undefined;
  isLoading: boolean;
  error: Error | null;
  refetch: () => void;
}

/**
 * Narrow status filter accepted by `useLoanSubmissions`. Mirrors the known
 * `SubmissionView["status"]` literals (not `string`) — the backend's
 * `SubmissionsQuery.status` 400s on unknown values, so widening this would
 * let a bad filter silently reach the API.
 */
export type SubmissionStatusFilter =
  | "InReview"
  | "Approved"
  | "Rejected"
  | "ChangesRequested";

/** Options accepted by `useLoanSubmissions`. */
export interface UseLoanSubmissionsOptions {
  /**
   * Server-side status filter (`&status=<value>` on the request). Omit for
   * today's default behavior — all statuses, unchanged query key — so
   * existing callers (e.g. `useOriginationTable`, issue #813) are unaffected.
   */
  status?: SubmissionStatusFilter;
}

// ── Hook ──────────────────────────────────────────────────────────────────────

/**
 * Returns loan submissions (the In Origination pipeline), newest first.
 *
 * - Always enabled — no wallet connection required (public endpoint).
 * - Sends no `chain_id` (#1536): submissions for every configured target
 *   chain, each carrying `target_chain_id`.
 * - Polls every 30 s per the dashboard "Real-time updates" convention
 *   (`docs/FRONTEND.md`).
 * - Returns all statuses by default; the caller renders each row's `status`.
 * - Optional `status` filter (issue #818): appends `&status=<value>` to the
 *   request URL — a real server-side filter (`packages/api/src/routes/loan_book.rs`'s
 *   `SubmissionsQuery.status`), not a client-side one — and is included in the
 *   query key (`["loan-submissions", status ?? "all"]`) so filtered
 *   and unfiltered variants cache independently. Omitting `status` preserves
 *   the pre-#818 behavior exactly.
 */
function stellarSubmissionsOnly(rows: SubmissionView[]): SubmissionView[] {
  return rows.filter((row) => row.target_chain_id === ENV.STELLAR_CHAIN_ID);
}

export function useLoanSubmissions(
  options?: UseLoanSubmissionsOptions,
): UseLoanSubmissionsResult {
  const status = options?.status;
  const mine = isOriginatorOnly(useTrusteeSession().roles);
  const query = useQuery<SubmissionView[], Error>({
    queryKey: ["loan-submissions", mine ? "mine" : (status ?? "all")],
    queryFn: () =>
      apiFetch<SubmissionView[]>(
        mine
          ? "/v1/loan-book/submissions/mine"
          : `/v1/loan-book/submissions${status ? `?status=${status}` : ""}`,
      ),
    // The endpoint has no chain filter; with EVM off (#2711) drop EVM-targeted submissions here.
    select: ENV.EVM_DISABLED ? stellarSubmissionsOnly : undefined,
    refetchInterval: 30_000,
  });

  return {
    data: query.data,
    isLoading: query.isLoading,
    error: query.error,
    refetch: () => void query.refetch(),
  };
}
