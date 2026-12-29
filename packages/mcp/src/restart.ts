// The `restart_service` tool (specs/mcp/restart-service.md): delete a service's
// pods one at a time, each after the previous replacement is Ready.
import { Clock, Console, Context, Effect, Option, Schema } from "effect";
import { TokenId } from "./audit.js";
import { Cluster, type Pod } from "./cluster.js";
import { ToolError } from "./errors.js";
import { ServiceMap } from "./services.js";

// shortcut: the window lives in memory, so an MCP restart forgets it; persist it
// if the server ever runs more than one replica.
export class RestartPolicy extends Context.Service<
  RestartPolicy,
  {
    readonly intervalMs: number;
    readonly readyTimeoutMs: number;
    readonly pollMs: number;
    readonly startedAt: Map<string, number>;
    readonly running: Set<string>;
  }
>()("@pipeline/mcp/RestartPolicy") {}

export const restartPolicy = (intervalMinutes: number) =>
  RestartPolicy.of({
    intervalMs: intervalMinutes * 60_000,
    readyTimeoutMs: 5 * 60_000,
    pollMs: 2_000,
    startedAt: new Map(),
    running: new Set(),
  });

export const RestartParams = Schema.Struct({
  service: Schema.String.annotate({ description: "configured service name" }),
  reason: Schema.String.check(
    Schema.isPattern(/\S/),
    Schema.isMaxLength(500),
  ).annotate({ description: "why the service is restarted; logged" }),
});

export const RestartResult = Schema.Struct({
  service: Schema.String,
  oldPods: Schema.Array(Schema.String),
  newPods: Schema.Array(
    Schema.Struct({ name: Schema.String, ready: Schema.Boolean }),
  ),
  ready: Schema.Boolean,
  stopped: Schema.optionalKey(
    Schema.Literals(["timeout", "cluster_unavailable"]),
  ),
  durationSeconds: Schema.Int,
});

const replaceable = (pod: Pod) =>
  pod.terminating !== true &&
  pod.phase !== "Failed" &&
  pod.phase !== "Succeeded";

const reserve = Effect.fnUntraced(function* (service: string) {
  const policy = yield* RestartPolicy;
  const now = yield* Clock.currentTimeMillis;
  yield* Effect.suspend(() => {
    if (policy.running.has(service))
      return Effect.fail(
        new ToolError({
          reason: "restart_in_progress",
          message: `a restart of '${service}' is still running`,
        }),
      );
    const allowedAt =
      (policy.startedAt.get(service) ?? -Infinity) + policy.intervalMs;
    if (now < allowedAt)
      return Effect.fail(
        new ToolError({
          reason: "rate_limited",
          message: `'${service}' was restarted recently; allowed again at ${new Date(allowedAt).toISOString()}`,
        }),
      );
    policy.running.add(service);
    policy.startedAt.set(service, now);
    return Effect.void;
  });
});

const replace = Effect.fnUntraced(function* (
  service: string,
  workload: string,
  pods: ReadonlyArray<Pod>,
) {
  const cluster = yield* Cluster;
  const policy = yield* RestartPolicy;
  const start = yield* Clock.currentTimeMillis;
  const before = new Set(pods.map((pod) => pod.name));
  const oldPods: Array<string> = [];
  let newPods: Array<{ name: string; ready: boolean }> = [];
  let stopped: "timeout" | "cluster_unavailable" | undefined;

  // A failed read while waiting is retried until the timeout.
  const replaced = Effect.suspend(() => cluster.deployment(workload)).pipe(
    Effect.map((found) => {
      if (Option.isNone(found)) return false;
      newPods = found.value.pods
        .filter((pod) => !before.has(pod.name) && pod.terminating !== true)
        .map(({ name, ready }) => ({ name, ready }));
      return newPods.filter((pod) => pod.ready).length >= oldPods.length;
    }),
    Effect.orElseSucceed(() => false),
  );
  const wait: Effect.Effect<void> = Effect.flatMap(replaced, (done) =>
    done
      ? Effect.void
      : Effect.flatMap(Effect.sleep(policy.pollMs), () => wait),
  );

  for (const pod of pods
    .filter(replaceable)
    .map((p) => p.name)
    .sort()) {
    const failure = yield* cluster.deletePod(pod).pipe(
      Effect.as(undefined),
      Effect.catch((error) => Effect.succeed(error)),
    );
    if (failure !== undefined) {
      if (oldPods.length === 0) return yield* failure;
      stopped = "cluster_unavailable";
      break;
    }
    oldPods.push(pod);
    const ready = yield* wait.pipe(Effect.timeoutOption(policy.readyTimeoutMs));
    if (Option.isNone(ready)) {
      stopped = "timeout";
      break;
    }
  }

  return {
    service,
    oldPods,
    newPods,
    ready: stopped === undefined,
    ...(stopped !== undefined && { stopped }),
    durationSeconds: Math.round(
      ((yield* Clock.currentTimeMillis) - start) / 1000,
    ),
  };
});

export const restartService = Effect.fnUntraced(function* ({
  service,
  reason,
}: typeof RestartParams.Type) {
  const services = yield* ServiceMap;
  const workload = services.get(service);
  if (workload === undefined)
    return yield* new ToolError({
      reason: "unknown_service",
      message: `unknown service '${service}'; configured: ${[...services.keys()].sort().join(", ")}`,
    });
  const cluster = yield* Cluster;
  const found = yield* cluster.deployment(workload);
  if (Option.isNone(found))
    return yield* new ToolError({
      reason: "not_found",
      message: `no Deployment '${workload}'`,
    });
  const { pods } = found.value;
  if (pods.some((pod) => pod.name === cluster.self))
    return yield* new ToolError({
      reason: "own_service",
      message: `'${service}' is this MCP server: restarting it would cut this request`,
    });
  const policy = yield* RestartPolicy;
  return yield* Effect.acquireUseRelease(
    reserve(service),
    () =>
      Effect.gen(function* () {
        const tokenId = yield* TokenId;
        yield* Console.log(
          JSON.stringify({ restart: { tokenId, service, reason } }),
        );
        return yield* replace(service, workload, pods);
      }),
    () => Effect.sync(() => void policy.running.delete(service)),
  );
});

export const restartQuery = (input: unknown) =>
  Schema.decodeUnknownEffect(RestartParams)(input).pipe(
    Effect.mapError(
      (error) =>
        new ToolError({ reason: "invalid_input", message: error.message }),
    ),
    Effect.flatMap(restartService),
  );
