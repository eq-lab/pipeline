import { describe, it, expect, vi, beforeEach } from "vitest";
import { REQUEST_QUEUE_BUSY_MESSAGE } from "@/utils/userError";
import { submitRequestWithRetry } from "./submitRequest";

const builtIds = new Map<string, bigint>();
vi.mock("./requestFootprint", () => ({
  MAX_REQUEST_ATTEMPTS: 3,
  builtRequestId: (x: string) => builtIds.get(x),
}));

const failed = { hash: "h", failed: true };
const ok = { hash: "h", failed: false };

function run(ids: bigint[], outcomes: { hash: string; failed: boolean }[]) {
  let b = 0;
  const build = vi.fn(async () => {
    const x = `tx${b}`;
    builtIds.set(x, ids[b++]!);
    return x;
  });
  const signAndSend = vi.fn();
  outcomes.forEach((o) => signAndSend.mockResolvedValueOnce(o));
  const onRetry = vi.fn();
  const promise = submitRequestWithRetry({
    contractId: "C",
    build,
    signAndSend,
    failure: () => new Error("original"),
    onRetry,
  });
  return { promise, signAndSend, onRetry };
}

describe("submitRequestWithRetry", () => {
  beforeEach(() => builtIds.clear());

  it("re-signs when the id moved, then succeeds", async () => {
    const { promise, signAndSend, onRetry } = run([5n, 9n], [failed, ok]);
    await expect(promise).resolves.toBe(ok);
    expect(signAndSend).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("does not retry when the id did not move", async () => {
    const { promise, signAndSend } = run([5n, 5n], [failed]);
    await expect(promise).rejects.toThrow("original");
    expect(signAndSend).toHaveBeenCalledTimes(1);
  });

  it("stops after 3 moved-id failures with a readable error", async () => {
    const { promise, signAndSend } = run(
      [5n, 9n, 13n, 17n],
      [failed, failed, failed],
    );
    await expect(promise).rejects.toThrow(REQUEST_QUEUE_BUSY_MESSAGE);
    expect(signAndSend).toHaveBeenCalledTimes(3);
  });
});
