// spec: docs/frontend/trustee-flows.md#risk-council-actions
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { STELLAR } from "./-riskCouncilFixtures";

const mocks = vi.hoisted(() => ({
  relay: {} as Record<string, unknown>,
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
    useScheduledCouncilOps: () => [],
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
  mocks.relay = {
    mutateAsync: vi.fn(),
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
