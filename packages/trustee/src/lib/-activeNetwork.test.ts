// spec: docs/frontend/trustee-flows.md#network-switch-2837
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV } from "@/lib/env";

vi.mock("@/lib/env", () => ({
  ENV: {
    EVM_DISABLED: false,
    EVM_CHAIN_ID: 42161,
    STELLAR_CHAIN_ID: 99_000_001,
  },
}));
import {
  getActiveNetwork,
  setActiveNetwork,
  useActiveChainId,
} from "./activeNetwork";

describe("active network", () => {
  const evmDisabled = ENV.EVM_DISABLED;
  beforeEach(() => {
    localStorage.clear();
    Object.assign(ENV, { EVM_DISABLED: false });
  });
  afterEach(() => Object.assign(ENV, { EVM_DISABLED: evmDisabled }));

  it("defaults to Stellar and switches the chain id of the hooks", () => {
    const { result } = renderHook(() => useActiveChainId());
    expect(result.current).toBe(ENV.STELLAR_CHAIN_ID);
    act(() => setActiveNetwork("evm"));
    expect(result.current).toBe(ENV.EVM_CHAIN_ID);
  });

  it("survives a reload (persisted in localStorage)", () => {
    setActiveNetwork("evm");
    expect(localStorage.getItem("pipeline.trustee.network")).toBe("evm");
    expect(getActiveNetwork()).toBe("evm");
  });

  it("stays Stellar with EVM off", () => {
    setActiveNetwork("evm");
    Object.assign(ENV, { EVM_DISABLED: true });
    expect(getActiveNetwork()).toBe("stellar");
  });
});
