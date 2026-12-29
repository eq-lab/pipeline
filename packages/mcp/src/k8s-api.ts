// The HTTPS transport and response shapes of the Kubernetes adapter (`k8s.ts`):
// in-cluster ServiceAccount token and CA.
import { readFileSync } from "node:fs";
import { request } from "node:https";
import { Schema } from "effect";

const account = "/var/run/secrets/kubernetes.io/serviceaccount";

export type Method = "GET" | "DELETE";

export interface Reply {
  readonly status: number;
  readonly body: string;
}

export const send = (
  host: string,
  port: string,
  method: Method,
  path: string,
  signal: AbortSignal,
) =>
  new Promise<Reply>((resolve, reject) => {
    const req = request(
      {
        host,
        port,
        path,
        method,
        signal,
        timeout: 5_000,
        ca: readFileSync(`${account}/ca.crt`),
        headers: {
          accept: "application/json",
          authorization: `Bearer ${readFileSync(`${account}/token`, "utf8").trim()}`,
        },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (body += chunk));
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, body });
        });
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });

const Ref = Schema.optionalKey(
  Schema.Struct({ name: Schema.String, key: Schema.String }),
);

const Name = Schema.optionalKey(Schema.Struct({ name: Schema.String }));

// shortcut: other `valueFrom` kinds (fieldRef, resourceFieldRef) are shown as ***; resolve them when a chart uses them.
export const Deployment = Schema.Struct({
  spec: Schema.Struct({
    // shortcut: only `matchLabels` selectors; add `matchExpressions` if a chart uses them.
    selector: Schema.Struct({
      matchLabels: Schema.Record(Schema.String, Schema.String),
    }),
    template: Schema.Struct({
      spec: Schema.Struct({
        // shortcut: the first container's image; list every container if a service gets sidecars.
        containers: Schema.NonEmptyArray(
          Schema.Struct({
            name: Schema.String,
            image: Schema.String,
            env: Schema.optionalKey(
              Schema.Array(
                Schema.Struct({
                  name: Schema.String,
                  value: Schema.optionalKey(Schema.String),
                  valueFrom: Schema.optionalKey(
                    Schema.Struct({
                      configMapKeyRef: Ref,
                      secretKeyRef: Ref,
                    }),
                  ),
                }),
              ),
            ),
            envFrom: Schema.optionalKey(
              Schema.Array(
                Schema.Struct({ configMapRef: Name, secretRef: Name }),
              ),
            ),
          }),
        ),
      }),
    }),
  }),
});

export const ConfigMap = Schema.Struct({
  data: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

export const PodList = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      metadata: Schema.Struct({
        name: Schema.String,
        creationTimestamp: Schema.String,
        deletionTimestamp: Schema.optionalKey(Schema.String),
      }),
      status: Schema.Struct({
        phase: Schema.String,
        startTime: Schema.optionalKey(Schema.String),
        conditions: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({ type: Schema.String, status: Schema.String }),
          ),
        ),
        containerStatuses: Schema.optionalKey(
          Schema.Array(Schema.Struct({ restartCount: Schema.Number })),
        ),
      }),
    }),
  ),
});

// A `timestamps=true` log: `<RFC 3339> <line>`; anything else is the kubelet's
// own message and is left out.
export const logLines = (body: string) =>
  body.split("\n").flatMap((entry) => {
    const space = entry.indexOf(" ");
    const at = new Date(entry.slice(0, space));
    return space < 0 || Number.isNaN(at.getTime())
      ? []
      : [{ ts: at.toISOString(), line: entry.slice(space + 1) }];
  });

const Timestamp = Schema.optionalKey(Schema.NullOr(Schema.String));

export const EventList = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      metadata: Schema.Struct({ creationTimestamp: Schema.String }),
      involvedObject: Schema.Struct({
        name: Schema.optionalKey(Schema.String),
      }),
      reason: Schema.optionalKey(Schema.String),
      message: Schema.optionalKey(Schema.String),
      lastTimestamp: Timestamp,
      eventTime: Timestamp,
    }),
  ),
});
