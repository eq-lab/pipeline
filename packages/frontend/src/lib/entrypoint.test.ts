// @vitest-environment node
// Spec: docs/product-specs/dashboards-balance-sheet-sources.md (wallet 1 env, #2524).
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const SCRIPT = new URL(
  "../../../../docker/frontend/entrypoint.sh",
  import.meta.url,
).pathname;
const ZERO = "0x0000000000000000000000000000000000000000";

function run(env: Record<string, string>) {
  return spawnSync("sh", [SCRIPT], {
    env: { PATH: process.env.PATH ?? "", ...env },
    encoding: "utf8",
    timeout: 30_000,
  });
}

describe("frontend entrypoint wallet-1 check", { timeout: 30_000 }, () => {
  it.each([
    ["empty", ""],
    ["zero address", ZERO],
  ])("refuses to start on EVM with %s wallet 1", (_n, wallet) => {
    const r = run({
      VITE_DEPOSIT_MANAGER_ADDRESS:
        "0x00000000000000000000000000000000000000d1",
      VITE_EVM_CLEAN_WALLET_ADDRESS: wallet,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("VITE_EVM_CLEAN_WALLET_ADDRESS");
  });

  it("refuses to start on Stellar without wallet 1", () => {
    const r = run({ VITE_STELLAR_DEPOSIT_MANAGER_ID: "CDEPOSIT" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("VITE_STELLAR_CLEAN_WALLET_ID");
  });

  // Past the wallet-1 check the script writes into the nginx html root, which
  // does not exist here; only the absence of the wallet-1 error is asserted.
  it.each<[string, Record<string, string>]>([
    ["no chain served", {}],
    [
      "EVM DepositManager at the zero address",
      { VITE_DEPOSIT_MANAGER_ADDRESS: ZERO },
    ],
    [
      "both chains served with wallet 1 set",
      {
        VITE_DEPOSIT_MANAGER_ADDRESS:
          "0x00000000000000000000000000000000000000d1",
        VITE_EVM_CLEAN_WALLET_ADDRESS:
          "0x00000000000000000000000000000000000000c1",
        VITE_STELLAR_DEPOSIT_MANAGER_ID: "CDEPOSIT",
        VITE_STELLAR_CLEAN_WALLET_ID: "GCLEAN",
      },
    ],
  ])("passes the wallet-1 check with %s", (_n, env) => {
    const r = run(env);
    expect(r.stderr).not.toContain("is required");
  });
});
