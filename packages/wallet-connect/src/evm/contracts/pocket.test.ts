// @vitest-environment node
// spec: docs/product-specs/staking.md#default-pockets
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  decodeFunctionResult,
  encodeFunctionData,
  toFunctionSelector,
} from "viem";
import { describe, expect, it } from "vitest";
import { pocketAbi } from "./pocket";

const SOURCE = fileURLToPath(
  new URL(
    "../../../../shared/vendor/pipeline-contracts/src/pocket/PocketUpgradeable.sol",
    import.meta.url,
  ),
);

describe("pocketAbi against PocketUpgradeable@0bbec7b", () => {
  it("takes (loanId, holder) on claimable / claimed and only loanId on claim", () => {
    expect(
      encodeFunctionData({
        abi: pocketAbi,
        functionName: "claimable",
        args: [2n, "0x00000000000000000000000000000000000000aa"],
      }).slice(0, 10),
    ).toBe(toFunctionSelector("claimable(uint256,address)"));
    expect(
      encodeFunctionData({
        abi: pocketAbi,
        functionName: "claimed",
        args: [2n, "0x00000000000000000000000000000000000000aa"],
      }).slice(0, 10),
    ).toBe(toFunctionSelector("claimed(uint256,address)"));
    expect(
      encodeFunctionData({ abi: pocketAbi, functionName: "claim", args: [2n] }),
    ).toMatch(new RegExp(`^${toFunctionSelector("claim(uint256)")}`));
  });

  it("decodes pocket() with the PocketData fields in source order", () => {
    const body = /struct\s+PocketData\s*\{([^}]*)\}/.exec(
      readFileSync(SOURCE, "utf8"),
    )?.[1];
    const fields = (body ?? "")
      .split(";")
      .map((f) => f.trim().split(/\s+/)[1])
      .filter(Boolean);
    const item = pocketAbi.find(
      (i) => i.type === "function" && i.name === "pocket",
    );
    const components =
      item && item.type === "function"
        ? (item.outputs[0] as { components: readonly { name: string }[] })
            .components
        : [];
    expect(components.map((c) => c.name)).toEqual(fields);

    const words = [7n, 5n, 0n, 0n, 1_000_000n, 1_000_000n, 0n, 0n]
      .map((v) => v.toString(16).padStart(64, "0"))
      .join("");
    const decoded = decodeFunctionResult({
      abi: pocketAbi,
      functionName: "pocket",
      data: `0x${words}`,
    });
    expect(decoded.releasedTotal).toBe(1_000_000n);
    expect(decoded.snapshotBlock).toBe(7n);
  });
});
