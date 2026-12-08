import { describe, it, expect, vi, beforeEach } from "vitest";
import { REQUEST_QUEUE_BUSY_MESSAGE } from "@/utils/userError";
import { pollUntilFinal, submitRequestWithRetry } from "./submitRequest";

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

describe("pollUntilFinal", () => {
  const tx = (maxTime: number) =>
    ({ timeBounds: { maxTime: String(maxTime) } }) as never;
  const now = () => Math.floor(Date.now() / 1000);

  it("keeps polling NOT_FOUND until a terminal status", async () => {
    const pollTransaction = vi
      .fn()
      .mockResolvedValueOnce({ status: "NOT_FOUND" })
      .mockResolvedValueOnce({ status: "SUCCESS" });
    const server = { pollTransaction } as never;
    await expect(pollUntilFinal(server, "h", tx(now() + 60))).resolves.toEqual({
      status: "SUCCESS",
    });
    expect(pollTransaction).toHaveBeenCalledTimes(2);
  });

  it("reports unknown after the timebound, never FAILED", async () => {
    const pollTransaction = vi.fn().mockResolvedValue({ status: "NOT_FOUND" });
    const server = { pollTransaction } as never;
    await expect(pollUntilFinal(server, "h", tx(now() - 60))).rejects.toThrow(
      "was not included",
    );
  });

  it("stops at a fallback deadline when the tx has no maxTime", async () => {
    let clock = 1_000_000_000_000;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => clock);
    try {
      const pollTransaction = vi.fn().mockImplementation(async () => {
        clock += 5_000;
        return { status: "NOT_FOUND" };
      });
      const server = { pollTransaction } as never;
      for (const noMax of [{}, { timeBounds: { maxTime: "0" } }]) {
        pollTransaction.mockClear();
        await expect(
          pollUntilFinal(server, "h", noMax as never),
        ).rejects.toThrow("was not included");
        // 60 s fallback + 10 s grace at 5 s per poll.
        expect(pollTransaction.mock.calls.length).toBeLessThanOrEqual(15);
      }
    } finally {
      spy.mockRestore();
    }
  });
});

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

  it("never rebuilds or re-signs when the outcome is unknown (NOT_FOUND)", async () => {
    let b = 0;
    const build = vi.fn(async () => {
      const x = `tx${b}`;
      builtIds.set(x, [5n, 9n][b++]!);
      return x;
    });
    const signAndSend = vi.fn().mockImplementation(async () =>
      pollUntilFinal(
        {
          pollTransaction: vi.fn().mockResolvedValue({ status: "NOT_FOUND" }),
        } as never,
        "h",
        { timeBounds: { maxTime: "1" } } as never,
      ),
    );
    const onRetry = vi.fn();
    await expect(
      submitRequestWithRetry({
        contractId: "C",
        build,
        signAndSend,
        failure: () => new Error("original"),
        onRetry,
      }),
    ).rejects.toThrow("was not included");
    expect(build).toHaveBeenCalledTimes(1);
    expect(signAndSend).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });
});
