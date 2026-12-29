// The Kubernetes source of `logs` (specs/mcp/logs.md): the logs of a
// Deployment's current pods, merged by time.
import { Effect, Option } from "effect";
import { Cluster } from "./cluster.js";
import type { LogLine, LogQuery } from "./logs.js";

export interface Found {
  readonly lines: ReadonlyArray<LogLine>;
  readonly capped: boolean;
}

// shortcut: `grep` filters the newest 5000 lines of each pod (the API has no
// filter); raise it if a match is older than that.
const grepScanLines = 5000;

// Newest first, at most `limit`; none when there is no pod to read. `capped`
// says `grep` did not see the whole window.
export const podLogs = Effect.fnUntraced(function* (
  { container: workload, sinceSeconds, contains, limit }: LogQuery,
  previous: boolean,
) {
  const cluster = yield* Cluster;
  const found = yield* cluster.deployment(workload);
  if (Option.isNone(found) || found.value.pods.length === 0)
    return Option.none<Found>();
  const { container, pods } = found.value;
  const tailLines = contains === undefined ? limit : grepScanLines;
  const perPod = yield* Effect.forEach(
    pods,
    (pod) =>
      cluster.podLog(pod.name, {
        container,
        sinceSeconds: Math.max(1, sinceSeconds),
        tailLines,
        previous,
      }),
    { concurrency: "unbounded" },
  );
  return Option.some<Found>({
    lines: perPod
      .flat()
      .filter((l) => contains === undefined || l.line.includes(contains))
      .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))
      .reverse()
      .slice(0, limit),
    capped:
      contains !== undefined && perPod.some((l) => l.length === tailLines),
  });
});
