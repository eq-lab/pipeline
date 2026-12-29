// Kubernetes adapter of `Cluster` (docs/design-docs/mcp-test-env.md, checklist
// item 3): GET (get/list) of deployments, pods, configmaps, events, and DELETE
// of one pod. Secrets are never requested.
import { hostname } from "node:os";
import { Config, Effect, Layer, Option, Schema } from "effect";
import { Cluster, type EnvFrom } from "./cluster.js";
import { ToolError } from "./errors.js";
import {
  ConfigMap,
  Deployment,
  EventList,
  logLines,
  type Method,
  PodList,
  type Reply,
  send,
} from "./k8s-api.js";

export type Transport = (
  method: Method,
  path: string,
) => Effect.Effect<Reply, unknown>;

export const kubeCluster = (
  transport: Transport,
  namespaceName: string,
  self: string,
) => {
  const namespace = encodeURIComponent(namespaceName);
  const call = <A>(
    method: Method,
    path: string,
    read: (reply: Reply) => Effect.Effect<A, unknown>,
  ) =>
    transport(method, path).pipe(
      Effect.flatMap(read),
      Effect.tapError((cause) => Effect.logWarning("k8s", cause)),
      Effect.mapError(() => new ToolError({ reason: "cluster_unavailable" })),
    );
  const failed = (method: Method, path: string, status: number) =>
    Effect.fail(new Error(`${method} ${path}: HTTP ${String(status)}`));
  const get = <A>(path: string, schema: Schema.Decoder<A>) =>
    call("GET", path, ({ status, body }) =>
      status === 404
        ? Effect.succeedNone
        : status === 200
          ? Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(
              body,
            ).pipe(Effect.map(Option.some))
          : failed("GET", path, status),
    );
  const list = <A>(path: string, schema: Schema.Decoder<{ items: A }>) =>
    get(path, schema).pipe(
      Effect.map(Option.match({ onNone: () => [], onSome: (l) => l.items })),
    );
  return Cluster.of({
    self,
    // A pod that is already gone is deleted.
    deletePod: (name) => {
      const path = `/api/v1/namespaces/${namespace}/pods/${encodeURIComponent(name)}`;
      return call("DELETE", path, ({ status }) =>
        status === 200 || status === 202 || status === 404
          ? Effect.void
          : failed("DELETE", path, status),
      );
    },
    // 400 is the API's answer for a container with no log to give.
    podLog: (pod, { container, sinceSeconds, tailLines, previous }) => {
      const params = new URLSearchParams({
        container,
        sinceSeconds: String(sinceSeconds),
        tailLines: String(tailLines),
        timestamps: "true",
        previous: String(previous),
      });
      const path = `/api/v1/namespaces/${namespace}/pods/${encodeURIComponent(pod)}/log?${params.toString()}`;
      return call("GET", path, ({ status, body }) =>
        status === 200
          ? Effect.succeed(logLines(body))
          : status === 400 || status === 404
            ? Effect.succeed([])
            : failed("GET", path, status),
      );
    },
    deployment: (name) =>
      get(
        `/apis/apps/v1/namespaces/${namespace}/deployments/${encodeURIComponent(name)}`,
        Deployment,
      ).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeedNone,
            onSome: ({ spec }) =>
              list(
                `/api/v1/namespaces/${namespace}/pods?labelSelector=${encodeURIComponent(
                  Object.entries(spec.selector.matchLabels)
                    .map(([key, value]) => `${key}=${value}`)
                    .join(","),
                )}`,
                PodList,
              ).pipe(
                Effect.map((pods) =>
                  Option.some({
                    container: spec.template.spec.containers[0].name,
                    image: spec.template.spec.containers[0].image,
                    env: (spec.template.spec.containers[0].env ?? []).map(
                      ({ valueFrom, ...v }) => ({ ...v, ...valueFrom }),
                    ),
                    envFrom: (
                      spec.template.spec.containers[0].envFrom ?? []
                    ).flatMap<EnvFrom>(({ configMapRef, secretRef }) =>
                      secretRef !== undefined
                        ? [{ secret: secretRef.name }]
                        : configMapRef !== undefined
                          ? [{ configMap: configMapRef.name }]
                          : [],
                    ),
                    pods: pods.map(({ metadata, status }) => ({
                      name: metadata.name,
                      terminating: metadata.deletionTimestamp !== undefined,
                      phase: status.phase,
                      ready: (status.conditions ?? []).some(
                        (c) => c.type === "Ready" && c.status === "True",
                      ),
                      restarts: (status.containerStatuses ?? []).reduce(
                        (sum, c) => sum + c.restartCount,
                        0,
                      ),
                      startedAt: status.startTime ?? metadata.creationTimestamp,
                    })),
                  }),
                ),
              ),
          }),
        ),
      ),
    configMap: (name) =>
      get(
        `/api/v1/namespaces/${namespace}/configmaps/${encodeURIComponent(name)}`,
        ConfigMap,
      ).pipe(Effect.map(Option.map((c) => c.data ?? {}))),
    events: list(`/api/v1/namespaces/${namespace}/events`, EventList).pipe(
      Effect.map((events) =>
        events.map((e) => ({
          object: e.involvedObject.name ?? "",
          reason: e.reason ?? "",
          message: e.message ?? "",
          ts: e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp,
        })),
      ),
    ),
  });
};

export const k8s = Layer.effect(
  Cluster,
  Effect.gen(function* () {
    const host = yield* Config.NonEmptyString("KUBERNETES_SERVICE_HOST");
    const port = yield* Config.NonEmptyString("KUBERNETES_SERVICE_PORT");
    const namespace = yield* Config.NonEmptyString("MCP_K8S_NAMESPACE");
    return kubeCluster(
      (method, path) =>
        Effect.tryPromise((signal) => send(host, port, method, path, signal)),
      namespace,
      hostname(),
    );
  }),
);
