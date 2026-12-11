// spec: docs/product-specs/trustee-actions.md
import { describe, it, expect, beforeEach, vi } from "vitest";

const apiFetch = vi.hoisted(() => vi.fn());
const readOperationSchedule = vi.hoisted(() => vi.fn());
vi.mock("./client", () => ({ apiFetch }));
vi.mock("@/lib/targetChains", () => ({ isStellarTarget: () => true }));
vi.mock("@pipeline/wallet-connect", () => ({ readOperationSchedule }));
vi.mock("@/lib/env", () => ({
  ENV: {
    STELLAR_LOAN_REGISTRY_EXECUTOR_ID: "CAM",
    STELLAR_LOAN_REGISTRY_ID: "CREG",
    STELLAR_RPC_URL: "http://rpc",
    STELLAR_NETWORK_PASSPHRASE: "pass",
  },
}));

import { NotReadyError, sendCouncilCall } from "./useTrusteeActions";

const PARAMS = { loan_id: 4, new_rate_bps: 1250, new_maturity: 9 };
const VAULTS = [
  { role: "trustee", chain_id: 1000, vault_address: "GTRUSTEE" },
  { role: "risk_council", chain_id: 1000, vault_address: "GCOUNCIL" },
];
const same = (p: Record<string, unknown>) => p.loan_id === 4;
const encode = (p: Record<string, unknown>) => [p] as never;
const past = (status: string, mode: string, created_at: string) => ({
  id: created_at,
  chain_id: 1000,
  type: "rollover",
  status,
  created_at,
  params: { ...PARAMS, new_rate_bps: 1000, mode },
});
const now = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  apiFetch.mockReset();
  readOperationSchedule.mockReset();
});

function sent() {
  const post = apiFetch.mock.calls.find((c) => c[1]?.method === "POST");
  return JSON.parse(post![1].body).params;
}

function api(actions: unknown[]) {
  apiFetch.mockImplementation(async (path: string, init?: { method?: string }) => {
    if (init?.method === "POST") return { id: "n" };
    if (path === "/v1/trustee/vaults") return VAULTS;
    return actions;
  });
}

describe("sendCouncilCall", () => {
  it("schedules when nothing is scheduled", async () => {
    api([]);
    await sendCouncilCall("rollover", PARAMS, 1000, same, encode);
    expect(sent()).toEqual({ ...PARAMS, mode: "schedule" });
    expect(readOperationSchedule).not.toHaveBeenCalled();
  });

  it("executes the scheduled params once the operation is ready", async () => {
    api([past("done", "schedule", "2026-12-01")]);
    readOperationSchedule.mockResolvedValue({ operationId: "x", readyAt: now() - 10 });
    await sendCouncilCall("rollover", PARAMS, 1000, same, encode);
    expect(sent()).toEqual({ ...PARAMS, new_rate_bps: 1000, mode: "execute" });
    expect(readOperationSchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        accessManagerId: "CAM",
        caller: "GCOUNCIL",
        target: "CREG",
        fn: "rollover",
        args: [{ ...PARAMS, new_rate_bps: 1000 }],
      }),
    );
  });

  it("refuses to execute before the ready time and sends nothing", async () => {
    api([past("done", "schedule", "2026-12-01")]);
    readOperationSchedule.mockResolvedValue({ operationId: "x", readyAt: now() + 3600 });
    await expect(
      sendCouncilCall("rollover", PARAMS, 1000, same, encode),
    ).rejects.toBeInstanceOf(NotReadyError);
    expect(apiFetch.mock.calls.some((c) => c[1]?.method === "POST")).toBe(false);
  });

  it("schedules the new params when the operation is no longer pending on chain", async () => {
    api([past("done", "schedule", "2026-12-01")]);
    readOperationSchedule.mockResolvedValue({ operationId: "x", readyAt: 0 });
    await sendCouncilCall("rollover", PARAMS, 1000, same, encode);
    expect(sent()).toEqual({ ...PARAMS, mode: "schedule" });
  });

  it("schedules again after an execute", async () => {
    api([
      past("done", "schedule", "2026-12-01"),
      past("done", "execute", "2026-12-02"),
    ]);
    await sendCouncilCall("rollover", PARAMS, 1000, same, encode);
    expect(sent().mode).toBe("schedule");
  });
});
