// The `KubeAdapter` (specs/mcp/restart-service.md) and `KubePodLog`
// (specs/mcp/logs.md) queries: the real adapter over a recording transport.
import { Effect, Schema } from "effect";
import type { PodLogQuery } from "./cluster.js";
import { ToolError } from "./errors.js";
import { kubeCluster } from "./k8s.js";

const Replies = Schema.Record(Schema.String, Schema.Unknown);

const Adapter = Schema.Struct({ replies: Replies });

const Log = Schema.Struct({
  replies: Replies,
  pod: Schema.String,
  container: Schema.String,
  sinceSeconds: Schema.Int,
  tailLines: Schema.Int,
  previous: Schema.Boolean,
});

const decode = <A>(schema: Schema.Decoder<A>, input: unknown) =>
  Schema.decodeUnknownEffect(schema)(input).pipe(
    Effect.mapError(() => new ToolError({ reason: "invalid_query" })),
  );

// A text reply is the body as it is; a path with no reply is 404.
const recorded = (replies: typeof Replies.Type) => {
  const requests: Array<{ method: string; path: string }> = [];
  const cluster = kubeCluster(
    (method, path) =>
      Effect.sync(() => {
        requests.push({ method, path });
        const reply = replies[path];
        return reply === undefined
          ? { status: 404, body: "" }
          : {
              status: 200,
              body: typeof reply === "string" ? reply : JSON.stringify(reply),
            };
      }),
    "pipeline-test",
    "self",
  );
  return { cluster, requests };
};

const podLog: PodLogQuery = {
  container: "web",
  sinceSeconds: 60,
  tailLines: 10,
  previous: false,
};

export const kubeAdapterQuery = Effect.fnUntraced(function* (input: unknown) {
  const { replies } = yield* decode(Adapter, input);
  const { cluster, requests } = recorded(replies);
  yield* cluster.deployment("web");
  yield* cluster.configMap("web");
  yield* cluster.events;
  yield* cluster.podLog("web-1", podLog);
  yield* cluster.deletePod("web-1");
  return { requests };
});

export const kubePodLogQuery = Effect.fnUntraced(function* (input: unknown) {
  const { replies, pod, ...query } = yield* decode(Log, input);
  const { cluster, requests } = recorded(replies);
  const lines = yield* cluster.podLog(pod, query);
  return { requests, lines };
});
