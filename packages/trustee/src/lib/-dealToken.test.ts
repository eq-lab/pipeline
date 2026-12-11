// spec: docs/frontend/trustee-flows.md#register-debt-token-1766
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  ENV: { STELLAR_CHAIN_ID: 99_000_001, EVM_CHAIN_ID: 560_048 },
}));

import {
  DEBT_TOKEN_NOT_CONFIGURED,
  debtTokenRegistered,
  debtTokenView,
} from "./dealToken";

const STELLAR = 99_000_001;
const EVM = 560_048;
const REGISTERED = {
  data: { debt: "CDEBT" },
  isPending: false,
  isError: false,
};
const UNREGISTERED = { data: null, isPending: false, isError: false };

describe("debtTokenView", () => {
  it("blocks a non-configured chain with the Stellar-only reason", () => {
    const view = debtTokenView(1, true, UNREGISTERED);
    expect(view.kind).toBe("blocked");
    expect(view.kind === "blocked" && view.reason).toContain("Stellar only");
  });

  it("opens the configured EVM chain", () => {
    expect(debtTokenView(EVM, true, UNREGISTERED)).toEqual({
      kind: "unregistered",
    });
    expect(
      debtTokenView(EVM, true, {
        data: { debt: "0xDEBT" },
        isPending: false,
        isError: false,
      }),
    ).toEqual({ kind: "registered", debt: "0xDEBT" });
  });

  it("blocks an unconfigured environment", () => {
    expect(debtTokenView(STELLAR, false, UNREGISTERED)).toEqual({
      kind: "blocked",
      reason: DEBT_TOKEN_NOT_CONFIGURED,
    });
  });

  it("is unregistered only when deal() reports no deal", () => {
    expect(debtTokenView(STELLAR, true, UNREGISTERED)).toEqual({
      kind: "unregistered",
    });
    expect(debtTokenView(STELLAR, true, REGISTERED)).toEqual({
      kind: "registered",
      debt: "CDEBT",
    });
  });

  it("hides while loading and on a read error", () => {
    expect(
      debtTokenView(STELLAR, true, {
        data: undefined,
        isPending: true,
        isError: false,
      }),
    ).toEqual({ kind: "hidden" });
    expect(
      debtTokenView(STELLAR, true, {
        data: undefined,
        isPending: false,
        isError: true,
      }),
    ).toEqual({ kind: "hidden" });
  });
});

describe("debtTokenRegistered", () => {
  it("maps registered, unregistered and unknown", () => {
    expect(debtTokenRegistered(REGISTERED)).toEqual({
      registered: true,
      debt: "CDEBT",
    });
    expect(debtTokenRegistered(UNREGISTERED)).toEqual({
      registered: false,
      debt: null,
    });
    expect(
      debtTokenRegistered({ data: undefined, isPending: false, isError: true }),
    ).toEqual({ registered: null, debt: null });
  });
});
