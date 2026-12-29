// Tool queries by tag (specs/README.md, "Queries"): each handler takes the raw
// fields of the query, decoded like a tool call's arguments.
import { Effect, Schema } from "effect";
import { configView } from "./configview.js";
import { dbQuery, queues, schema } from "./db.js";
import { deployment, DeploymentInput } from "./deployment.js";
import { errorsQuery } from "./error-groups.js";
import { ToolError } from "./errors.js";
import { health } from "./health.js";
import { indexerLag } from "./indexer-lag.js";
import { kubeAdapterQuery, kubePodLogQuery } from "./kube-probe.js";
import { logsQuery } from "./logs.js";
import { restartQuery } from "./restart.js";

export const queries = {
  Config: () => configView,
  Deployment: (input: unknown) =>
    Schema.decodeUnknownEffect(DeploymentInput)(input).pipe(
      Effect.mapError(() => new ToolError({ reason: "invalid_query" })),
      Effect.flatMap(deployment),
    ),
  Errors: errorsQuery,
  Health: () => health,
  IndexerLag: () => indexerLag,
  KubeAdapter: kubeAdapterQuery,
  KubePodLog: kubePodLogQuery,
  Logs: logsQuery,
  Queues: () => queues,
  Query: dbQuery,
  RestartService: restartQuery,
  Schema: () => schema,
};
