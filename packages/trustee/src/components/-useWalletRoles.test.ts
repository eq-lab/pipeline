import { describe, it, expect, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useWalletRoles } from "./useWalletRoles";

const ME = "GME";
const STELLAR = 99_000_001;
const EVM = 560_048;
const yes = { data: { immediate: true, delay: 0 } };
const no = { data: { immediate: false, delay: 0 } };
let held: Record<string, typeof yes> = {};
let panel: string[] = [];
let sessionChain = STELLAR;

vi.mock("@/lib/env", () => ({
  ENV: { STELLAR_CHAIN_ID: 99_000_001, EVM_CHAIN_ID: 560_048 },
}));
vi.mock("@/auth/sessionStore", () => ({
  useSessionState: () => ({ chainId: sessionChain }),
}));
vi.mock("@pipeline/wallet-connect", () => ({
  useStellarWallet: () => ({ address: ME }),
}));
vi.mock("@/api/useRiskCouncil", () => ({
  useRiskCouncilAccess: () => ({ data: { canCall: no.data } }),
  useSecurityInspectors: (chainId: number) => ({
    data: chainId === STELLAR ? panel : ["0xEVMPANEL"],
  }),
}));
vi.mock("@/api/useCashReporterAccess", () => ({
  useCashReporterAccess: () => ({ query: no }),
}));
vi.mock("@/api/useSecurityMarks", () => ({
  useSecurityRegistryAccess: (fn: string) => held[fn] ?? no,
}));

function roles(h: typeof held, p: string[], chain = STELLAR) {
  held = h;
  panel = p;
  sessionChain = chain;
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
  it("on an EVM session the note still checks the Stellar panel", () => {
    expect(roles({ record_inspection: yes }, [ME], EVM)).toEqual([
      "Inspection operator",
    ]);
  });
  it("Security agent comes from can_call(register)", () => {
    expect(roles({ register: yes }, [])).toEqual(["Security agent"]);
  });
});
