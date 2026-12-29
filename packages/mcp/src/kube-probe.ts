// The `KubeAdapter` query (specs/mcp/restart-service.md): the real adapter over
// a recording transport, so a spec sees every request it can make.
import { Effect, Schema } from "effect";
import { ToolError } from "./errors.js";
import { kubeCluster } from "./k8s.js";

const Input = Schema.Struct({
  replies: Schema.Record(Schema.String, Schema.Unknown),
});

export const kubeAdapterQuery = Effect.fnUntraced(function* (input: unknown) {
  const { replies } = yield* Schema.decodeUnknownEffect(Input)(input).pipe(
    Effect.mapError(() => new ToolError({ reason: "invalid_query" })),
  );
  const requests: Array<{ method: string; path: string }> = [];
  const cluster = kubeCluster(
    (method, path) =>
      Effect.sync(() => {
        requests.push({ method, path });
        const reply = replies[path];
        return reply === undefined
          ? { status: 404, body: "" }
          : { status: 200, body: JSON.stringify(reply) };
      }),
    "pipeline-test",
    "self",
  );
  yield* cluster.deployment("web");
  yield* cluster.configMap("web");
  yield* cluster.events;
  yield* cluster.deletePod("web-1");
  return { requests };
});
