// spec: docs/frontend/trustee-flows.md#chain-first-approve-ordering-831
import { describe, it, expect } from "vitest";
import { drawPhase } from "./useDrawLoan";

describe("drawPhase", () => {
  it("is waiting in Fordefi whatever the chain says", () => {
    expect(drawPhase(true, 2000, 1000)).toEqual({ kind: "in-fordefi" });
  });

  it("counts down to the ready time, then is ready", () => {
    expect(drawPhase(false, 1090, 1000)).toEqual({
      kind: "scheduled",
      readyAt: 1090,
      remainingSec: 90,
    });
    expect(drawPhase(false, 1000, 1000)).toEqual({
      kind: "ready",
      remainingSec: 0,
    });
  });

  it("is not scheduled when the chain has no pending operation", () => {
    expect(drawPhase(false, undefined, 1000)).toBeNull();
    expect(drawPhase(false, 0, 1000)).toBeNull();
  });
});
