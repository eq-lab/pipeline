import { describe, it, expect, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useWalletRoles } from "./useWalletRoles";

const ME = "GME";
const yes = { data: { immediate: true, delay: 0 } };
const no = { data: { immediate: false, delay: 0 } };
let held: Record<string, typeof yes> = {};
let panel: string[] = [];

vi.mock("@/auth/sessionStore", () => ({
  useSessionState: () => ({ chainId: 1 }),
}));
vi.mock("@/lib/chainWallet", () => ({
  useChainWallet: () => ({ address: ME }),
}));
vi.mock("@/api/useRiskCouncil", () => ({
  useRiskCouncilAccess: () => ({ data: { canCall: no.data } }),
  useSecurityInspectors: () => ({ data: panel }),
}));
vi.mock("@/api/useCashReporterAccess", () => ({
  useCashReporterAccess: () => ({ query: no }),
}));
vi.mock("@/api/useSecurityMarks", () => ({
  useSecurityRegistryAccess: (fn: string) => held[fn] ?? no,
}));

function roles(h: typeof held, p: string[]) {
  held = h;
  panel = p;
  return renderHook(() => useWalletRoles()).result.current;
}

describe("useWalletRoles — Inspection operator (#2788)", () => {
  it("role with panel: plain role", () => {
    expect(roles({ record_inspection: yes }, [ME])).toEqual([
      "Inspection operator",
    ]);
  });
  it("role without panel: says it is not on the panel", () => {
    expect(roles({ record_inspection: yes }, [])).toEqual([
      "Inspection operator (not on the inspector panel)",
    ]);
  });
  it("panel without role: no role", () => {
    expect(roles({}, [ME])).toEqual([]);
  });
  it("Security agent comes from can_call(register)", () => {
    expect(roles({ register: yes }, [])).toEqual(["Security agent"]);
  });
});
