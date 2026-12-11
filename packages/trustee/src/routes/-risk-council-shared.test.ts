// spec: docs/frontend/trustee-flows.md#risk-council-actions
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { STELLAR } from "./-riskCouncilFixtures";

const mocks = vi.hoisted(() => ({
  relay: {} as Record<string, unknown>,
  scheduled: [] as unknown[],
  scheduledArgs: [] as unknown[],
}));

vi.mock("@/api/useRiskCouncil", async () => {
  const actual = await vi.importActual<typeof import("@/api/useRiskCouncil")>(
    "@/api/useRiskCouncil",
  );
  return {
    ...actual,
    useRiskCouncilAccess: () => ({
      data: {
        canCall: { immediate: false, delay: 3600 },
        schedule: { operationId: "", readyAt: 0 },
      },
      error: null,
      dataUpdatedAt: 0,
    }),
    useRiskCouncilRelay: () => mocks.relay,
    useScheduledCouncilOps: (...args: unknown[]) => {
      mocks.scheduledArgs = args;
      return mocks.scheduled;
    },
  };
});
vi.mock("@/lib/riskCouncilOps", async () => {
  const actual = await vi.importActual<typeof import("@/lib/riskCouncilOps")>(
    "@/lib/riskCouncilOps",
  );
  return { ...actual, useScheduledOp: () => null };
});

import type { RiskCouncilCall } from "@/api/useRiskCouncil";
import { useRiskCouncilActionView } from "./-risk-council-shared";

const CALL = { fn: "write_down", loanId: 7, amount: "100" } as RiskCouncilCall;

function view() {
  return renderHook(() =>
    useRiskCouncilActionView({
      chainId: STELLAR,
      call: CALL,
      fn: "write_down",
      noRoleCopy: "",
      labels: { now: "Now", schedule: "Schedule", execute: "Execute" },
      enabled: true,
    }),
  ).result.current;
}

beforeEach(() => {
  mocks.scheduled = [];
  mocks.scheduledArgs = [];
  mocks.relay = {
    mutateAsync: vi.fn().mockResolvedValue({ id: "x" }),
    isPending: false,
    error: null,
    hash: null,
    sentAction: null,
    sentInFlight: false,
    activeActions: [],
    stage: null,
  };
});

describe("useRiskCouncilActionView after an email-path submit", () => {
  it("keeps Schedule enabled with no trustee action in flight", () => {
    const v = view();
    expect(v.action).toBe("schedule");
    expect(v.disabled).toBe(false);
  });

  it("disables Schedule while the action this click sent is in flight", () => {
    mocks.relay.sentAction = { id: "a1" };
    mocks.relay.sentInFlight = true;
    expect(view().disabled).toBe(true);
  });

  it("re-enables once the action this click sent is no longer in flight", () => {
    mocks.relay.sentAction = { id: "a1" };
    mocks.relay.sentInFlight = false;
    expect(view().disabled).toBe(false);
  });

  it("disables Schedule while an action for the same loan and fn is in flight", () => {
    mocks.relay.activeActions = [
      { type: "write_down", params: { mode: "schedule", loan_id: 7 } },
    ];
    expect(view().disabled).toBe(true);
  });

  it("ignores in-flight actions for another loan or fn", () => {
    mocks.relay.activeActions = [
      { type: "write_down", params: { mode: "schedule", loan_id: 8 } },
      { type: "close_defaulted", params: { mode: "schedule", loan_id: 7 } },
    ];
    expect(view().disabled).toBe(false);
  });
});

describe("useRiskCouncilActionView scheduled rows", () => {
  const STORED = {
    fn: "adjust_interest",
    loanId: 7,
    delta: "-5",
    reasonHash: "ab",
  } as RiskCouncilCall;

  function reloaded(call: RiskCouncilCall | null) {
    return renderHook(() =>
      useRiskCouncilActionView({
        chainId: STELLAR,
        call,
        fn: "adjust_interest",
        noRoleCopy: "",
        labels: { now: "Now", schedule: "Schedule", execute: "Execute" },
        enabled: true,
        loanId: 7,
      }),
    ).result.current;
  }

  it("lists a stored schedule with no edit and executes its stored call", async () => {
    const past = Math.floor(Date.now() / 1000) - 60;
    mocks.scheduled = [{ call: STORED, readyAt: past }];
    const v = reloaded(null);
    expect(mocks.scheduledArgs.slice(0, 3)).toEqual([
      STELLAR,
      "adjust_interest",
      7,
    ]);
    expect(v.scheduled).toHaveLength(1);
    const row = v.scheduled![0]!;
    expect(row.call).toEqual(STORED);
    expect(row.disabled).toBe(false);
    row.run();
    expect(mocks.relay.mutateAsync).toHaveBeenCalledWith({
      mode: "execute",
      call: STORED,
      chainId: STELLAR,
      loanId: 7,
    });
  });

  it("keeps Execute disabled before readyAt", () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    mocks.scheduled = [{ call: STORED, readyAt: future }];
    expect(reloaded(null).scheduled![0]!.disabled).toBe(true);
  });

  it("enables Execute at readyAt without a re-render from outside", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      const readyAt = Math.floor(Date.now() / 1000) + 3;
      mocks.scheduled = [{ call: STORED, readyAt }];
      const { result } = renderHook(() =>
        useRiskCouncilActionView({
          chainId: STELLAR,
          call: null,
          fn: "adjust_interest",
          noRoleCopy: "",
          labels: { now: "Now", schedule: "Schedule", execute: "Execute" },
          enabled: true,
          loanId: 7,
        }),
      );
      expect(result.current.scheduled![0]!.disabled).toBe(true);
      expect(result.current.scheduled![0]!.remainingSec).toBe(3);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(result.current.scheduled![0]!.remainingSec).toBe(2);
      expect(result.current.scheduled![0]!.disabled).toBe(true);
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(result.current.scheduled![0]!.disabled).toBe(false);
      expect(result.current.scheduled![0]!.remainingSec).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the op matching the current edit to the main control", () => {
    mocks.scheduled = [{ call: STORED, readyAt: 1 }];
    expect(reloaded({ ...STORED } as RiskCouncilCall).scheduled).toEqual([]);
  });
});
