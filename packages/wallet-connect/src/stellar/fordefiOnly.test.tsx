/** spec: GitHub issue #2759 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const kit = vi.hoisted(() => ({
  init: vi.fn(),
  setWallet: vi.fn(),
  fetchAddress: vi.fn(),
  available: true,
}));

vi.mock("@creit.tech/stellar-wallets-kit", () => ({
  addressUpdatedEvent: { subscribe: vi.fn() },
  disconnectEvent: { subscribe: vi.fn() },
  StellarWalletsKit: {
    init: kit.init,
    setWallet: kit.setWallet,
    fetchAddress: kit.fetchAddress,
    get selectedModule() {
      return { isAvailable: async () => kit.available };
    },
  },
}));
vi.mock("@creit.tech/stellar-wallets-kit/modules/utils", () => ({
  defaultModules: () => ["default-modules"],
}));

vi.mock("@creit.tech/stellar-wallets-kit/modules/lobstr", () => ({
  LOBSTR_ID: "lobstr",
}));
vi.mock("@creit.tech/stellar-wallets-kit/modules/freighter", () => ({
  FREIGHTER_ID: "freighter",
}));
vi.mock("@creit.tech/stellar-wallets-kit/modules/xbull", () => ({
  XBULL_ID: "xbull",
}));
vi.mock("@creit.tech/stellar-wallets-kit/modules/hana", () => ({
  HANA_ID: "hana",
}));
vi.mock("@creit.tech/stellar-wallets-kit/modules/albedo", () => ({
  ALBEDO_ID: "albedo",
}));
vi.mock("@creit.tech/stellar-wallets-kit/modules/rabet", () => ({
  RABET_ID: "rabet",
}));

import { setWalletConnectConfig, getWalletConnectConfig } from "../config";
import {
  FORDEFI_ID,
  _resetStellarWalletConnectForTests,
  initStellarWalletConnect,
} from "./config";
import { useStellarConnectors } from "./useStellarWallet";

const baseConfig = getWalletConnectConfig();

beforeEach(() => {
  vi.clearAllMocks();
  kit.available = true;
  kit.fetchAddress.mockResolvedValue({ address: "GABC" });
  _resetStellarWalletConnectForTests();
});

describe("wallets: fordefi-only (#2759)", () => {
  it("initialises the kit with the Fordefi module only, preselected", () => {
    setWalletConnectConfig({ ...baseConfig, wallets: "fordefi-only" });
    initStellarWalletConnect();
    const [arg] = kit.init.mock.calls[0] ?? [];
    expect(arg.selectedWalletId).toBe(FORDEFI_ID);
    expect(arg.modules).toHaveLength(1);
    expect(arg.modules[0].productId).toBe(FORDEFI_ID);
  });

  it("keeps the full module list and no preselection by default", () => {
    setWalletConnectConfig(baseConfig);
    initStellarWalletConnect();
    const [arg] = kit.init.mock.calls[0] ?? [];
    expect(arg.modules).toEqual(["default-modules"]);
    expect(arg.selectedWalletId).toBeUndefined();
  });

  it("connectFordefi reports a missing extension and does not connect", async () => {
    kit.available = false;
    const onMissing = vi.fn();
    const { result } = renderHook(() => useStellarConnectors());
    await result.current.connectFordefi(onMissing);
    expect(onMissing).toHaveBeenCalledOnce();
    expect(kit.fetchAddress).not.toHaveBeenCalled();
  });

  it("connectFordefi connects when the extension is there", async () => {
    const onMissing = vi.fn();
    const { result } = renderHook(() => useStellarConnectors());
    await result.current.connectFordefi(onMissing);
    expect(onMissing).not.toHaveBeenCalled();
    expect(kit.setWallet).toHaveBeenCalledWith(FORDEFI_ID);
    expect(kit.fetchAddress).toHaveBeenCalledOnce();
  });
});
