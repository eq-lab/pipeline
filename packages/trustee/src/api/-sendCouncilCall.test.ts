// spec: docs/product-specs/trustee-actions.md
import { describe, it, expect, beforeEach, vi } from "vitest";

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("./client", () => ({ apiFetch }));
vi.mock("@/lib/targetChains", () => ({ isStellarTarget: () => true }));

import { sendCouncilCall } from "./useTrusteeActions";

const PARAMS = { loan_id: 4, new_rate_bps: 1250, new_maturity: 9 };
const same = (p: Record<string, unknown>) => p.loan_id === 4;
const past = (status: string, mode: string, created_at: string) => ({
  id: created_at,
  chain_id: 1000,
  type: "rollover",
  status,
  created_at,
  params: { ...PARAMS, new_rate_bps: 1000, mode },
});

beforeEach(() => {
  apiFetch.mockReset();
});

function sent() {
  return JSON.parse(apiFetch.mock.calls[1]![1].body).params;
}

describe("sendCouncilCall", () => {
  it("schedules when nothing is scheduled", async () => {
    apiFetch.mockResolvedValueOnce([]).mockResolvedValueOnce({ id: "n" });
    await sendCouncilCall("rollover", PARAMS, 1000, same);
    expect(sent()).toEqual({ ...PARAMS, mode: "schedule" });
  });

  it("executes the scheduled params once the schedule is done", async () => {
    apiFetch
      .mockResolvedValueOnce([past("done", "schedule", "2026-12-01")])
      .mockResolvedValueOnce({ id: "n" });
    await sendCouncilCall("rollover", PARAMS, 1000, same);
    expect(sent()).toEqual({ ...PARAMS, new_rate_bps: 1000, mode: "execute" });
  });

  it("schedules again after an execute", async () => {
    apiFetch
      .mockResolvedValueOnce([
        past("done", "schedule", "2026-12-01"),
        past("done", "execute", "2026-12-02"),
      ])
      .mockResolvedValueOnce({ id: "n" });
    await sendCouncilCall("rollover", PARAMS, 1000, same);
    expect(sent().mode).toBe("schedule");
  });
});
