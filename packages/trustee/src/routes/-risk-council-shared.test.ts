// spec: docs/frontend/trustee-flows.md#risk-council-actions
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXPIRATION_SECONDS } from "@/lib/accessManagerAction";
import { useRiskCouncilActionView } from "./-risk-council-shared";
import {
  READY_AT,
  SCHEDULED,
  accessResult,
  clockAt,
  relayResult,
} from "./-riskCouncilFixtures";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  relay: vi.fn(),
}));

vi.mock("@/api/useLoanBook", () => ({ useLoanBook: vi.fn() }));
vi.mock("@/api/useRiskCouncil", () => ({
  useRiskCouncilAccess: mocks.access,
  useRiskCouncilRelay: mocks.relay,
  useRiskCouncilLoanState: vi.fn(),
}));
vi.mock("@/lib/riskCouncilOps", () => ({
  councilTarget: vi.fn(),
  useScheduledOp: () => undefined,
}));
vi.mock("@/lib/targetChains", () => ({
  isStellarTarget: () => true,
  riskCouncilChainReason: () => null,
}));

function view() {
  mocks.access.mockReturnValue(accessResult(SCHEDULED));
  mocks.relay.mockReturnValue(relayResult());
  return renderHook(() =>
    useRiskCouncilActionView({
      chainId: 1,
      call: { fn: "write_down" } as never,
      fn: "write_down",
      noRoleCopy: "",
      labels: { now: "Now", schedule: "Schedule", execute: "Execute" },
      enabled: true,
    }),
  ).result.current;
}

describe("useRiskCouncilActionView clock gate", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps Execute disabled with a countdown before readyAt", () => {
    clockAt(READY_AT - 90);
    const v = view();
    expect(v.action).toBe("execute-scheduled");
    expect(v.disabled).toBe(true);
    expect(v.roleLine).toContain("0h 1m 30s left");
  });

  it("enables Execute at readyAt", () => {
    clockAt(READY_AT);
    const v = view();
    expect(v.disabled).toBe(false);
    expect(v.roleLine).toContain("ready to execute");
  });

  it("offers Schedule again after expiry", () => {
    clockAt(READY_AT + EXPIRATION_SECONDS);
    const v = view();
    expect(v.action).toBe("schedule");
    expect(v.disabled).toBe(false);
    expect(v.roleLine).toContain("expired");
  });
});
