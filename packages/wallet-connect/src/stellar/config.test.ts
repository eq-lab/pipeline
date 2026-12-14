/** spec: GitHub issue #2746 */
import { describe, expect, it, vi } from "vitest";

const kit = vi.hoisted(() => ({ selected: undefined as string | undefined }));

vi.mock("@creit.tech/stellar-wallets-kit", () => ({
  StellarWalletsKit: {
    init: vi.fn(),
    get selectedModule() {
      if (kit.selected === undefined) {
        throw { code: -3, message: "Please set the wallet first" };
      }
      return { productId: kit.selected };
    },
  },
}));
vi.mock("@creit.tech/stellar-wallets-kit/modules/utils", () => ({
  defaultModules: () => [],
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

import { FORDEFI_ID } from "./config";
import { selectedStellarWalletBroadcasts } from "./contracts/submitSigned";

describe("selected wallet broadcast capability (#2746)", () => {
  it("is true only while the kit's Fordefi module is selected", () => {
    kit.selected = undefined;
    expect(selectedStellarWalletBroadcasts()).toBe(false);
    kit.selected = "freighter";
    expect(selectedStellarWalletBroadcasts()).toBe(false);
    kit.selected = FORDEFI_ID;
    expect(selectedStellarWalletBroadcasts()).toBe(true);
  });
});
