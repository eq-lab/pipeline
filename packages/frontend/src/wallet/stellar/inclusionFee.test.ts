// spec: docs/frontend/wallet-flows.md#stellar-inclusion-fee-2783
import { describe, expect, it, vi } from "vitest";

const { mockChooseInclusionFee } = vi.hoisted(() => ({
  mockChooseInclusionFee: vi.fn().mockResolvedValue("450"),
}));

vi.mock("@pipeline/wallet-connect", () => ({
  chooseInclusionFee: mockChooseInclusionFee,
}));

vi.mock("./chain", () => ({
  sorobanRpcUrl: "https://soroban-testnet.stellar.org",
}));

import { classicInclusionFee } from "./inclusionFee";

describe("classicInclusionFee", () => {
  it("bids the classic inclusion fee from the app's RPC", async () => {
    expect(await classicInclusionFee()).toBe("450");
    expect(mockChooseInclusionFee).toHaveBeenCalledWith(
      expect.anything(),
      "classic",
    );
  });
});
