// spec: docs/frontend/trustee-flows.md#chain-first-approve-ordering-831
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import {
  NOT_COUNCIL_MEMBER,
  useOriginationReview,
} from "./-useOriginationReview";
import { ApiError, ApiUnauthorizedError } from "@/api/client";
import type { SubmissionView } from "@/api/useLoanSubmissions";

// ── Mock @/api/useReviewSubmission ────────────────────────────────────────────

const mockMutate = vi.fn();
const mockReset = vi.fn();
let mockReviewState: { isPending: boolean; error: Error | null };

vi.mock("@/api/useReviewSubmission", () => ({
  useReviewSubmission: () => ({
    mutate: mockMutate,
    reset: mockReset,
    isPending: mockReviewState.isPending,
    error: mockReviewState.error,
  }),
}));

// ── Mock @/api/useDrawLoan ─────────────────────────────────────────────────────

const mockMutateAsync = vi.fn();
const mockDrawLoanReset = vi.fn();
let mockDrawLoanState: {
  isPending: boolean;
  isSuccess: boolean;
  error: Error | null;
  stage: string | null;
};

vi.mock("@/api/useDrawLoan", () => ({
  useDrawLoan: () => ({
    mutateAsync: mockMutateAsync,
    isPending: mockDrawLoanState.isPending,
    isSuccess: mockDrawLoanState.isSuccess,
    error: mockDrawLoanState.error,
    stage: mockDrawLoanState.stage,
    data: mockDrawLoanData,
    reset: mockDrawLoanReset,
  }),
  useDrawSchedule: () => ({
    phase: mockDrawPhase,
    executed: mockDrawExecuted,
    execute: mockExecuteDraw,
    executing: false,
    executeError: null,
    readError: mockDrawReadError,
  }),
}));
let mockDrawLoanData: unknown;
let mockDrawReadError: Error | null = null;
let mockDrawPhase: unknown = null;
let mockDrawExecuted = false;
const mockExecuteDraw = vi.fn();

// ── Mock @/api/useLoanSubmissions ──────────────────────────────────────────────

let mockSubmissions: SubmissionView[] | undefined;

vi.mock("@/api/useLoanSubmissions", () => ({
  useLoanSubmissions: () => ({
    data: mockSubmissions,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

// ── Mock @/api/useTrusteeActions (Risk Council membership, #2669) ──────────────

let mockCouncilMember: boolean | null;

let mockLatestStatus: string | null = null;

vi.mock("@/api/useTrusteeActions", () => ({
  DEAD_STATUSES: ["failed", "rejected", "expired"],
  useHoldsTrusteeRole: () => mockCouncilMember,
  useLatestAction: (sent: { status: string } | null) =>
    sent == null
      ? null
      : mockLatestStatus == null
        ? sent
        : { ...sent, status: mockLatestStatus },
}));

// ── Fixtures ───────────────────────────────────────────────────────────────────

const LOAN_DATA = {
  metadata_uri: "ipfs://loan-metadata",
  originator: "Auric Andes S.A.C.",
  borrower_id: "borrower-1",
  commodity: "Gold",
  corridor: "PE-CN",
  governing_law: "England & Wales",
  economics: {
    original_facility_size: "1200000.000000",
    original_senior_tranche: "1000000.000000",
    original_equity_tranche: "200000.000000",
    original_offtaker_price: "1250000.000000",
    senior_interest_rate_bps: 1000,
    origination_date: 1_750_000_000,
    original_maturity_date: 1_780_000_000,
  },
} as SubmissionView["loan_data"];

const BORROWER_REF =
  "ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12";

const DRAW_LOAN: NonNullable<SubmissionView["draw_loan"]> = {
  metadata_uri: "ipfs://loan-metadata",
  economics: {
    borrower_ref: BORROWER_REF,
    original_facility_size: "12000000000000",
    original_senior_tranche: "10000000000000",
    original_equity_tranche: "2000000000000",
    original_offtaker_price: "12500000000000",
    senior_interest_rate: 100000,
    origination_date: 1_750_000_000,
    original_maturity_date: 1_780_000_000,
  },
  missing_inputs: [],
};

const READY_ARGS = {
  metadata_uri: DRAW_LOAN.metadata_uri,
  economics: {
    borrower_ref: BORROWER_REF,
    original_facility_size: "12000000000000",
    original_senior_tranche: "10000000000000",
    original_equity_tranche: "2000000000000",
    original_offtaker_price: "12500000000000",
    senior_interest_rate: 100000,
    origination_date: 1_750_000_000,
    original_maturity_date: 1_780_000_000,
  },
};

function makeSubmission(
  overrides: Partial<SubmissionView> = {},
): SubmissionView {
  return {
    id: 7,
    status: "InReview",
    reason: null,
    originator: "GORIGINATOR00000000000000000000000000000000000000000000000",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    documents: [],
    loan_data: LOAN_DATA,
    draw_loan: DRAW_LOAN,
    ...overrides,
  };
}

beforeEach(() => {
  mockMutate.mockReset();
  mockReset.mockReset();
  mockMutateAsync.mockReset();
  mockDrawLoanReset.mockReset();
  mockReviewState = { isPending: false, error: null };
  mockDrawLoanState = {
    isPending: false,
    isSuccess: false,
    error: null,
    stage: null,
  };
  mockDrawLoanData = undefined;
  mockDrawPhase = null;
  mockDrawExecuted = false;
  mockDrawReadError = null;
  mockSubmissions = [makeSubmission()];
  mockCouncilMember = null;
  mockLatestStatus = null;
});

describe("useOriginationReview", () => {
  // ── Chain-first ordering (issue #831) ───────────────────────────────────────

  it("approve() sends the draw for approval and records no review", async () => {
    mockMutateAsync.mockResolvedValue({
      hash: "",
      loanId: null,
      action: { id: "a1" },
    });

    const { result } = renderHook(() => useOriginationReview("7"));
    act(() => result.current.openApprove());
    await act(async () => {
      result.current.approve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockMutateAsync).toHaveBeenCalledWith({
      args: READY_ARGS,
      chainId: undefined,
    });
    expect(mockMutate).not.toHaveBeenCalled();
    expect(result.current.approveOpen).toBe(false);
  });

  it("a rejected/failed mint does NOT call review, and the submission stays actionable", async () => {
    mockMutateAsync.mockRejectedValue(new Error("Signature cancelled"));

    const { result } = renderHook(() => useOriginationReview("7"));
    await act(async () => {
      result.current.approve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockMutateAsync).toHaveBeenCalledTimes(1);
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it("a draw sent to Fordefi records no review and blocks a second draw", async () => {
    const action = { id: "a1", status: "queued" };
    mockMutateAsync.mockResolvedValue({ hash: "", loanId: null, action });

    const { result, rerender } = renderHook(() => useOriginationReview("7"));
    await act(async () => {
      result.current.approve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockMutate).not.toHaveBeenCalled();

    mockDrawLoanState = { ...mockDrawLoanState, isSuccess: true };
    mockDrawLoanData = { hash: "", loanId: null, action };
    rerender();
    expect(result.current.approveReviewOnlyNotice).toBeNull();
    expect(result.current.approveBlockedReason).not.toBeNull();
    act(() => result.current.approve());
    expect(mockMutate).not.toHaveBeenCalled();
    expect(mockMutateAsync).toHaveBeenCalledTimes(1);
  });

  it("a schedule rejected in Fordefi no longer blocks a new Approve (#2695)", () => {
    mockDrawLoanState = { ...mockDrawLoanState, isSuccess: true };
    mockDrawLoanData = {
      hash: "",
      loanId: null,
      action: { id: "a1", status: "queued" },
    };
    const { result, rerender } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).not.toBeNull();

    mockLatestStatus = "rejected";
    rerender();
    expect(result.current.approveBlockedReason).toBeNull();
  });

  it("a scheduled draw read from the API blocks Approve and enables Execute only when ready, for any council member (#2695)", () => {
    mockCouncilMember = true;
    mockDrawPhase = { kind: "scheduled", readyAt: 2e9, remainingSec: 60 };
    const { result, rerender } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).not.toBeNull();
    expect(result.current.executeDisabled).toBe(true);

    mockDrawPhase = { kind: "ready", remainingSec: 0 };
    rerender();
    expect(result.current.executeDisabled).toBe(false);
    act(() => result.current.executeDraw());
    expect(mockExecuteDraw).toHaveBeenCalledTimes(1);

    mockCouncilMember = false;
    rerender();
    expect(result.current.executeDisabled).toBe(true);
  });

  it("an executed draw not yet linked to a loan blocks a second draw (#2699)", async () => {
    mockCouncilMember = true;
    mockDrawExecuted = true;
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.drawPhase).toBeNull();
    expect(result.current.approveBlockedReason).not.toBeNull();
    await act(async () => {
      result.current.openApprove();
      result.current.approve();
      await Promise.resolve();
    });
    expect(result.current.approveOpen).toBe(false);
    expect(mockMutateAsync).not.toHaveBeenCalled();
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it("a done schedule whose ready time cannot be read blocks Approve with the read error (#2700)", async () => {
    mockCouncilMember = true;
    mockDrawReadError = new Error("rpc down");
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.drawPhase).toBeNull();
    expect(result.current.approveBlockedReason).toContain("rpc down");
    await act(async () => {
      result.current.openApprove();
      result.current.approve();
      await Promise.resolve();
    });
    expect(result.current.approveOpen).toBe(false);
    expect(mockMutateAsync).not.toHaveBeenCalled();
  });

  it("an on-chain draw offers only the off-chain review record, whatever the schedule says (#2695)", () => {
    mockDrawPhase = { kind: "ready", remainingSec: 0 };
    mockSubmissions = [makeSubmission({ loan_id: "5" })];
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.drawPhase).toBeNull();
    expect(result.current.approveBlockedReason).toBeNull();
    expect(result.current.approveReviewOnlyNotice).toContain("off-chain");
  });

  it("a user without the Risk Council vault cannot draw; a member can (#2669)", () => {
    mockCouncilMember = false;
    const { result, rerender } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).toBe(NOT_COUNCIL_MEMBER);
    act(() => result.current.approve());
    expect(mockMutateAsync).not.toHaveBeenCalled();

    mockCouncilMember = true;
    rerender();
    expect(result.current.approveBlockedReason).toBeNull();
  });

  it("an already-drawn loan's review is not gated on Risk Council membership", () => {
    mockCouncilMember = false;
    mockSubmissions = [makeSubmission({ draw_loan: null, loan_id: "9" })];
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).toBeNull();
  });

  it("skips the mint entirely for an already-Approved submission (no-double-mint guard)", async () => {
    mockSubmissions = [makeSubmission({ status: "Approved" })];

    const { result } = renderHook(() => useOriginationReview("7"));
    await act(async () => {
      result.current.approve();
      await Promise.resolve();
    });

    expect(mockMutateAsync).not.toHaveBeenCalled();
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it("retry after mint success still sends the review once draw_loan is nulled by the refetch", () => {
    mockDrawLoanState = {
      isPending: false,
      isSuccess: true,
      error: null,
      stage: null,
    };
    mockReviewState = { isPending: false, error: new Error("boom") };
    mockSubmissions = [makeSubmission({ draw_loan: null, loan_id: "9" })];

    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).toBeNull();
    act(() => result.current.approve());

    expect(mockMutateAsync).not.toHaveBeenCalled();
    expect(mockMutate).toHaveBeenCalledWith(
      { id: 7, decision: "Approved" },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  it("an InReview submission with loan_id set is review-only: no draw, no blocked reason", () => {
    mockSubmissions = [makeSubmission({ draw_loan: null, loan_id: "9" })];

    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).toBeNull();
    expect(result.current.approveReviewOnlyNotice).toMatch(/Already on-chain/);
    act(() => result.current.openApprove());
    expect(result.current.approveOpen).toBe(true);
    act(() => result.current.approve());

    expect(mockMutateAsync).not.toHaveBeenCalled();
    expect(mockMutate).toHaveBeenCalledWith(
      { id: 7, decision: "Approved" },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  it("approve() is a no-op while the gate is closed (draw_loan null, no loan_id), and the reason stays exposed", () => {
    mockSubmissions = [makeSubmission({ draw_loan: null })];

    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).toMatch(/not available/);
    expect(result.current.approveReviewOnlyNotice).toBeNull();
    act(() => result.current.approve());

    expect(mockMutateAsync).not.toHaveBeenCalled();
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it("does nothing when the submission is not found", async () => {
    mockSubmissions = [];

    const { result } = renderHook(() => useOriginationReview("7"));
    await act(async () => {
      result.current.approve();
      await Promise.resolve();
    });

    expect(mockMutateAsync).not.toHaveBeenCalled();
    expect(mockMutate).not.toHaveBeenCalled();
  });

  // ── isPending / mintingLabel ─────────────────────────────────────────────────

  it("isPending is true while the mint is in flight", () => {
    mockDrawLoanState = {
      isPending: true,
      isSuccess: false,
      error: null,
      stage: "awaiting-signature",
    };
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.isPending).toBe(true);
  });

  it("isPending is true while the review call is in flight", () => {
    mockReviewState = { isPending: true, error: null };
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.isPending).toBe(true);
  });

  it("mintingLabel is set while the draw is being sent and null otherwise", () => {
    mockDrawLoanState = {
      isPending: true,
      isSuccess: false,
      error: null,
      stage: null,
    };
    const sending = renderHook(() => useOriginationReview("7"));
    expect(sending.result.current.mintingLabel).toBe("Sending for approval…");
    mockDrawLoanState = { ...mockDrawLoanState, isPending: false };
    const idle = renderHook(() => useOriginationReview("7"));
    expect(idle.result.current.mintingLabel).toBeNull();
  });

  it("shows the backend refusal for an EVM draw", () => {
    mockDrawLoanState = {
      isPending: false,
      isSuccess: false,
      error: new Error("Not supported via backend: Stellar actions only."),
      stage: null,
    };
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.errorMessage).toMatch(/Not supported via backend/);
  });

  it("maps an unrecognized mint failure to the generic on-chain-failed message, raw text only in errorDetails (mint-default branch)", () => {
    mockDrawLoanState = {
      isPending: false,
      isSuccess: false,
      error: new Error("HostError: some unrecognized trap"),
      stage: null,
    };
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.errorMessage).toBe(
      "The on-chain transaction failed. Please try again.",
    );
    expect(result.current.errorMessage).not.toMatch(/HostError/);
    expect(result.current.errorDetails).toBe(
      "HostError: some unrecognized trap",
    );
  });

  // ── Unchanged Reject flow + review error mapping (issue #829) ────────────────

  it("openReject()/cancelReject() toggle rejectOpen", () => {
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.rejectOpen).toBe(false);

    act(() => result.current.openReject());
    expect(result.current.rejectOpen).toBe(true);

    act(() => result.current.cancelReject());
    expect(result.current.rejectOpen).toBe(false);
    expect(mockReset).toHaveBeenCalled();
  });

  it("submitReject(reason) fires { id, decision: 'Rejected', reason } and closes the dialog on success", () => {
    mockMutate.mockImplementation((_input, opts) => {
      opts?.onSuccess?.();
    });
    const { result } = renderHook(() => useOriginationReview("7"));

    act(() => result.current.openReject());
    expect(result.current.rejectOpen).toBe(true);

    act(() => result.current.submitReject("Missing export permit"));

    expect(mockMutate).toHaveBeenCalledWith(
      { id: 7, decision: "Rejected", reason: "Missing export permit" },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
    expect(result.current.rejectOpen).toBe(false);
  });

  it("dialog stays open when the reject mutation does not call onSuccess (error case)", () => {
    mockMutate.mockImplementation(() => {
      // Simulates a failure: onSuccess is never invoked.
    });
    const { result } = renderHook(() => useOriginationReview("7"));

    act(() => result.current.openReject());
    act(() => result.current.submitReject("Missing export permit"));

    expect(result.current.rejectOpen).toBe(true);
  });

  it("openRequestChanges()/cancelRequestChanges() toggle requestChangesOpen (#1017)", () => {
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.requestChangesOpen).toBe(false);

    act(() => result.current.openRequestChanges());
    expect(result.current.requestChangesOpen).toBe(true);

    act(() => result.current.cancelRequestChanges());
    expect(result.current.requestChangesOpen).toBe(false);
    expect(mockReset).toHaveBeenCalled();
  });

  it("submitRequestChanges(reason) fires { id, decision: 'ChangesRequested', reason }, closes on success, and never touches the mint (#1017)", () => {
    mockMutate.mockImplementation((_input, opts) => {
      opts?.onSuccess?.();
    });
    const { result } = renderHook(() => useOriginationReview("7"));

    act(() => result.current.openRequestChanges());
    expect(result.current.requestChangesOpen).toBe(true);

    act(() =>
      result.current.submitRequestChanges("Assay certificate incomplete"),
    );

    expect(mockMutate).toHaveBeenCalledWith(
      {
        id: 7,
        decision: "ChangesRequested",
        reason: "Assay certificate incomplete",
      },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
    expect(result.current.requestChangesOpen).toBe(false);
    // Pure DB call — the on-chain mint must never be involved.
    expect(mockMutateAsync).not.toHaveBeenCalled();
  });

  it("request-changes dialog stays open when the mutation does not call onSuccess (error case, #1017)", () => {
    mockMutate.mockImplementation(() => {
      // Simulates a failure: onSuccess is never invoked.
    });
    const { result } = renderHook(() => useOriginationReview("7"));

    act(() => result.current.openRequestChanges());
    act(() =>
      result.current.submitRequestChanges("Assay certificate incomplete"),
    );

    expect(result.current.requestChangesOpen).toBe(true);
  });

  it("maps a 409 ApiError to the 'already reviewed' copy", () => {
    mockReviewState = {
      isPending: false,
      error: new ApiError("Conflict", 409),
    };
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.errorMessage).toMatch(/already been reviewed/);
  });

  it("maps a 403 ApiError to the 'not authorized' copy", () => {
    mockReviewState = {
      isPending: false,
      error: new ApiError("Forbidden", 403),
    };
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.errorMessage).toBe(
      "You are not authorized to review submissions.",
    );
  });

  it("maps ApiUnauthorizedError to session/expired copy", () => {
    mockReviewState = {
      isPending: false,
      error: new ApiUnauthorizedError("token expired"),
    };
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.errorMessage).toMatch(/session/i);
  });

  it("maps a 400 ApiError to the curated 'invalid request' copy, raw text only in errorDetails (review-400 branch)", () => {
    mockReviewState = {
      isPending: false,
      error: new ApiError("amount must be positive", 400),
    };
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.errorMessage).toBe("This request was invalid.");
    expect(result.current.errorMessage).not.toMatch(/amount must be positive/);
    expect(result.current.errorDetails).toBe("amount must be positive");
  });

  it("maps a 5xx ApiError to the service-unavailable copy, raw text only in errorDetails", () => {
    mockReviewState = {
      isPending: false,
      error: new ApiError("boom", 599),
    };
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.errorMessage).toBe(
      "The service is temporarily unavailable. Please try again.",
    );
    expect(result.current.errorMessage).not.toContain("boom");
    expect(result.current.errorDetails).toBe("boom");
  });

  it("maps a truly unmapped status (e.g. 418) to the generic fallback, raw text only in errorDetails (review-default branch)", () => {
    mockReviewState = {
      isPending: false,
      error: new ApiError("boom", 418),
    };
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.errorMessage).toBe(
      "Something went wrong. Please try again.",
    );
    expect(result.current.errorMessage).not.toContain("boom");
    expect(result.current.errorDetails).toBe("boom");
  });

  it("returns null errorMessage and errorDetails when there is no error", () => {
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.errorMessage).toBeNull();
    expect(result.current.errorDetails).toBeNull();
  });

  // ── Approve confirmation dialog (issue #838) ────────────────────────────────

  describe("approve confirmation dialog (issue #838)", () => {
    it("approveOpen defaults to false", () => {
      const { result } = renderHook(() => useOriginationReview("7"));
      expect(result.current.approveOpen).toBe(false);
    });

    it("openApprove() opens the dialog and resets a stale review error", () => {
      const { result } = renderHook(() => useOriginationReview("7"));
      act(() => result.current.openApprove());
      expect(result.current.approveOpen).toBe(true);
      expect(mockReset).toHaveBeenCalled();
    });

    it("cancelApprove() closes the dialog and resets the review mutation", () => {
      const { result } = renderHook(() => useOriginationReview("7"));
      act(() => result.current.openApprove());
      act(() => result.current.cancelApprove());
      expect(result.current.approveOpen).toBe(false);
      expect(mockReset).toHaveBeenCalled();
    });

    it("cancelApprove() resets the draw-loan mutation when the mint has NOT already succeeded", () => {
      mockDrawLoanState = {
        isPending: false,
        isSuccess: false,
        error: new Error("Signature cancelled"),
        stage: null,
      };
      const { result } = renderHook(() => useOriginationReview("7"));
      act(() => result.current.cancelApprove());
      expect(mockDrawLoanReset).toHaveBeenCalled();
    });

    it("cancelApprove() does NOT reset the draw-loan mutation once the mint already succeeded (idempotency guard)", () => {
      mockDrawLoanState = {
        isPending: false,
        isSuccess: true,
        error: null,
        stage: null,
      };
      mockReviewState = { isPending: false, error: new Error("boom") };
      const { result } = renderHook(() => useOriginationReview("7"));
      act(() => result.current.cancelApprove());
      expect(mockDrawLoanReset).not.toHaveBeenCalled();
    });

    it("Approve does not mint directly — mint fires only when approve() (the dialog's confirm action) is invoked", async () => {
      mockMutateAsync.mockResolvedValue({ hash: "tx-hash" });
      const { result } = renderHook(() => useOriginationReview("7"));

      act(() => result.current.openApprove());
      expect(mockMutateAsync).not.toHaveBeenCalled();
      expect(mockMutate).not.toHaveBeenCalled();

      await act(async () => {
        result.current.approve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockMutateAsync).toHaveBeenCalledWith({
        args: READY_ARGS,
        chainId: undefined,
      });
      expect(mockMutate).not.toHaveBeenCalled();
    });
  });
});

describe("useOriginationReview — target chain gate (#1536)", () => {
  it("a Stellar (or legacy, field-less) target can approve", () => {
    mockSubmissions = [makeSubmission({ target_chain_id: 99_000_001 })];
    expect(
      renderHook(() => useOriginationReview("7")).result.current
        .approveBlockedReason,
    ).toBeNull();
    mockSubmissions = [makeSubmission()];
    expect(
      renderHook(() => useOriginationReview("7")).result.current
        .approveBlockedReason,
    ).toBeNull();
  });

  it("an unknown chain id blocks Approve: reason set, approve()/openApprove() neither draw nor review nor open the dialog", async () => {
    mockSubmissions = [makeSubmission({ target_chain_id: 1234 })];
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).toContain("Chain 1234");
    expect(result.current.approveBlockedReason).toContain("Stellar only");

    await act(async () => {
      result.current.openApprove();
      result.current.approve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.approveOpen).toBe(false);
    expect(mockMutateAsync).not.toHaveBeenCalled();
    expect(mockMutate).not.toHaveBeenCalled();
  });
});

describe("useOriginationReview — EVM draw (#1573)", () => {
  const EVM = 560048;

  async function flush() {
    await Promise.resolve();
    await Promise.resolve();
  }

  it("an EVM target with a complete draw_loan is not blocked", () => {
    mockSubmissions = [makeSubmission({ target_chain_id: EVM })];
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).toBeNull();
  });

  it("approve() hands the EVM chain id to the draw", async () => {
    mockMutateAsync.mockResolvedValue({ hash: "", loanId: null });
    mockSubmissions = [makeSubmission({ target_chain_id: EVM })];
    const { result } = renderHook(() => useOriginationReview("7"));

    await act(async () => {
      result.current.approve();
      await flush();
    });

    expect(mockMutateAsync).toHaveBeenCalledWith({
      args: READY_ARGS,
      chainId: EVM,
    });
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it("InReview with a loan_id is review-only", () => {
    mockSubmissions = [
      makeSubmission({ target_chain_id: EVM, draw_loan: null, loan_id: "9" }),
    ];
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).toBeNull();
    act(() => result.current.approve());
    expect(mockMutateAsync).not.toHaveBeenCalled();
    expect(mockMutate).toHaveBeenCalledTimes(1);
  });

  it("draw_loan null shows the not-available copy", async () => {
    mockSubmissions = [
      makeSubmission({ target_chain_id: EVM, draw_loan: null }),
    ];
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).toContain(
      "On-chain draw inputs are not available",
    );
    await act(async () => {
      result.current.approve();
      await flush();
    });
    expect(mockMutateAsync).not.toHaveBeenCalled();
  });

  it("a missing data_room_id shows the data-room copy", () => {
    mockSubmissions = [
      makeSubmission({
        target_chain_id: EVM,
        draw_loan: {
          ...DRAW_LOAN,
          economics: { ...DRAW_LOAN.economics, borrower_ref: null },
          missing_inputs: ["data_room_id"],
        },
      }),
    ];
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).toContain(
      "Data room ID missing",
    );
  });
});

describe("useOriginationReview — draw inputs gate (#1805)", () => {
  async function attempt(result: {
    current: ReturnType<typeof useOriginationReview>;
  }) {
    await act(async () => {
      result.current.openApprove();
      result.current.approve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.approveOpen).toBe(false);
    expect(mockMutateAsync).not.toHaveBeenCalled();
    expect(mockMutate).not.toHaveBeenCalled();
  }

  it("missing data_room_id: data-room copy, approve()/openApprove() no-op", async () => {
    mockSubmissions = [
      makeSubmission({
        draw_loan: {
          ...DRAW_LOAN,
          economics: { ...DRAW_LOAN.economics, borrower_ref: null },
          missing_inputs: ["data_room_id"],
        },
      }),
    ];
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).toContain(
      "Data room ID missing",
    );
    await attempt(result);
  });

  it("other missing inputs: lists them", async () => {
    mockSubmissions = [
      makeSubmission({
        draw_loan: {
          ...DRAW_LOAN,
          economics: { ...DRAW_LOAN.economics, original_facility_size: null },
          missing_inputs: ["economics.original_facility_size"],
        },
      }),
    ];
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).toContain(
      "On-chain draw inputs missing: economics.original_facility_size",
    );
    await attempt(result);
  });

  it("draw_loan null and absent: unavailable copy", async () => {
    for (const draw_loan of [null, undefined]) {
      mockSubmissions = [makeSubmission({ draw_loan })];
      const { result } = renderHook(() => useOriginationReview("7"));
      expect(result.current.approveBlockedReason).toContain(
        "On-chain draw inputs are not available",
      );
      await attempt(result);
    }
  });

  it("an unknown chain keeps the Stellar-only reason ahead of the draw gate", () => {
    mockSubmissions = [
      makeSubmission({ target_chain_id: 1234, draw_loan: null }),
    ];
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).toContain("Stellar only");
  });

  it("a legacy loan_data with to / initial_* plus a full draw_loan approves from draw_loan only", async () => {
    mockMutateAsync.mockResolvedValue({ hash: "tx-hash" });
    mockSubmissions = [
      makeSubmission({
        loan_data: {
          ...LOAN_DATA,
          to: "GLEGACY",
          initial_ccr: 1_500_000,
          initial_location: { location_type: "Vessel" },
        } as unknown as SubmissionView["loan_data"],
      }),
    ];
    const { result } = renderHook(() => useOriginationReview("7"));
    expect(result.current.approveBlockedReason).toBeNull();
    await act(async () => {
      result.current.approve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockMutateAsync).toHaveBeenCalledWith({
      args: READY_ARGS,
      chainId: undefined,
    });
  });
});
