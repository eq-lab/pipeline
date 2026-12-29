Status: approved

# `logs`: recent log lines of a service

`logs` takes `service`, `since` (a duration such as `15m`), optional `grep`, `limit` and `previous`, and returns `{lines: [{ts, line}], truncated}`: the most recent `limit` lines of the service within `since`, oldest first. Lines come from Loki through Grafana, selected by the label `container`; the `service → container` map is configuration. `grep` is a literal line filter, never raw LogQL, so a caller cannot reach another container.

When the Loki call fails, the lines come from the Kubernetes API instead: the logs of the current pods of the service's Deployment (named as its container), merged by time, with the same output and limits. Kubernetes keeps no logs of deleted pods, which is why Loki stays first. `previous: true` reads the previous (crashed) container of each current pod, from Kubernetes only. A pod without such a log contributes nothing. With `grep`, only the newest 5000 lines of each pod are searched, and a pod that returned that many sets `truncated: true`. If Kubernetes cannot answer either, or the service has no pod, the Loki error is reported.

Limits: `since` ≤ 24 h, `limit` ≤ 500 (default 100), a line ≤ 2048 bytes (a longer line keeps its first 2048). A clamped input, a cut line, or more lines than `limit` sets `truncated: true`.

The scenarios are queries against the `Logs` fake: `ServiceContainer: { service, container }` is the configured map, `LokiLine: { container, ts, line }` a stored line (`line: { repeat, times }` stands for the text repeated that many times), `SourceDown` makes Grafana (`grafana`) or the Kubernetes API (`k8s`) fail. `Deployment`, `Pod` and `PodLog: { pod, ts, line, previous? }` feed the `Cluster` fake (`specs/mcp/deployment.md`). `KubePodLog` runs the real adapter's log request over a recorded transport that answers from `replies` (path → body; any other path is 404). Calls reach the tool already authenticated (`specs/mcp/transport.md`).

## Lines of the service within the window, oldest first

```spec
now: 2026-11-21T12:00:00Z
given:
  - ServiceContainer: { service: worker, container: pipeline-worker-test-main }
  - LokiLine: { container: pipeline-worker-test-main, ts: 2026-11-21T11:30:00Z, line: "too old" }
  - LokiLine: { container: pipeline-worker-test-main, ts: 2026-11-21T11:50:00Z, line: "indexed block 1200" }
  - LokiLine: { container: pipeline-worker-test-main, ts: 2026-11-21T11:55:00Z, line: "indexed block 1201" }
  - LokiLine: { container: pipeline-api-test-main, ts: 2026-11-21T11:56:00Z, line: "GET /health" }
query:
  Logs: { service: worker, since: 15m }
then:
  lines:
    - { ts: 2026-11-21T11:50:00Z, line: "indexed block 1200" }
    - { ts: 2026-11-21T11:55:00Z, line: "indexed block 1201" }
  truncated: false
```

## Grep keeps only matching lines

```spec
now: 2026-11-21T12:00:00Z
given:
  - ServiceContainer: { service: worker, container: pipeline-worker-test-main }
  - LokiLine: { container: pipeline-worker-test-main, ts: 2026-11-21T11:50:00Z, line: "indexed block 1200" }
  - LokiLine: { container: pipeline-worker-test-main, ts: 2026-11-21T11:51:00Z, line: "ERROR rpc timeout" }
query:
  Logs: { service: worker, since: 15m, grep: "rpc timeout" }
then:
  lines:
    - { ts: 2026-11-21T11:51:00Z, line: "ERROR rpc timeout" }
  truncated: false
```

## Grep is a literal filter, not LogQL

A grep that looks like a selector matches only lines containing that exact text; it never selects another container.

```spec
now: 2026-11-21T12:00:00Z
given:
  - ServiceContainer: { service: worker, container: pipeline-worker-test-main }
  - LokiLine: { container: pipeline-worker-test-main, ts: 2026-11-21T11:50:00Z, line: "indexed block 1200" }
  - LokiLine: { container: pipeline-api-test-main, ts: 2026-11-21T11:51:00Z, line: "password reset for x@example.com" }
query:
  Logs: { service: worker, since: 15m, grep: "\"} or {container=\"pipeline-api-test-main\"} |= \"" }
then:
  lines: []
  truncated: false
```

## More lines than the limit keeps the most recent and flags it

```spec
now: 2026-11-21T12:00:00Z
given:
  - ServiceContainer: { service: worker, container: pipeline-worker-test-main }
  - LokiLine: { container: pipeline-worker-test-main, ts: 2026-11-21T11:50:00Z, line: "a" }
  - LokiLine: { container: pipeline-worker-test-main, ts: 2026-11-21T11:51:00Z, line: "b" }
  - LokiLine: { container: pipeline-worker-test-main, ts: 2026-11-21T11:52:00Z, line: "c" }
query:
  Logs: { service: worker, since: 15m, limit: 2 }
then:
  lines:
    - { ts: 2026-11-21T11:51:00Z, line: "b" }
    - { ts: 2026-11-21T11:52:00Z, line: "c" }
  truncated: true
```

## A limit above 500 is clamped and flagged

```spec
now: 2026-11-21T12:00:00Z
given:
  - ServiceContainer: { service: worker, container: pipeline-worker-test-main }
  - LokiLine: { container: pipeline-worker-test-main, ts: 2026-11-21T11:50:00Z, line: "a" }
query:
  Logs: { service: worker, since: 15m, limit: 5000 }
then:
  lines:
    - { ts: 2026-11-21T11:50:00Z, line: "a" }
  truncated: true
```

## A window over 24 hours is clamped to 24 hours and flagged

```spec
now: 2026-11-21T12:00:00Z
given:
  - ServiceContainer: { service: worker, container: pipeline-worker-test-main }
  - LokiLine: { container: pipeline-worker-test-main, ts: 2026-11-19T12:00:00Z, line: "two days ago" }
  - LokiLine: { container: pipeline-worker-test-main, ts: 2026-11-21T11:00:00Z, line: "an hour ago" }
query:
  Logs: { service: worker, since: 72h }
then:
  lines:
    - { ts: 2026-11-21T11:00:00Z, line: "an hour ago" }
  truncated: true
```

## A line of 2048 bytes is kept whole

```spec
now: 2026-11-21T12:00:00Z
given:
  - ServiceContainer: { service: worker, container: pipeline-worker-test-main }
  - LokiLine: { container: pipeline-worker-test-main, ts: 2026-11-21T11:50:00Z, line: { repeat: "a", times: 2048 } }
query:
  Logs: { service: worker, since: 15m }
then:
  lines:
    - ts: 2026-11-21T11:50:00Z
      line: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  truncated: false
```

## A line over 2048 bytes is cut and flagged

```spec
now: 2026-11-21T12:00:00Z
given:
  - ServiceContainer: { service: worker, container: pipeline-worker-test-main }
  - LokiLine: { container: pipeline-worker-test-main, ts: 2026-11-21T11:50:00Z, line: { repeat: "a", times: 2049 } }
query:
  Logs: { service: worker, since: 15m }
then:
  lines:
    - ts: 2026-11-21T11:50:00Z
      line: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\
        aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  truncated: true
```

## An unknown service is rejected

Only configured services map to a container; nothing else is queried.

```spec
given:
  - ServiceContainer: { service: worker, container: pipeline-worker-test-main }
query:
  Logs: { service: postgres, since: 15m }
then:
  rejected: unknown_service
```

## A malformed window is invalid input

```spec
given:
  - ServiceContainer: { service: worker, container: pipeline-worker-test-main }
query:
  Logs: { service: worker, since: "yesterday" }
then:
  rejected: invalid_input
```

## Unreachable Grafana is reported, not hidden

```spec
given:
  - ServiceContainer: { service: worker, container: pipeline-worker-test-main }
  - SourceDown: { source: grafana, error: connection refused }
query:
  Logs: { service: worker, since: 15m }
then:
  rejected: logs_unavailable
```

## When Loki fails, the logs of the current pods are merged by time

```spec
now: 2026-11-21T12:00:00Z
given:
  - ServiceContainer: { service: worker, container: pipeline-worker }
  - Deployment: { name: pipeline-worker, image: "worker:1" }
  - Pod: { name: worker-a, deployment: pipeline-worker, phase: Running, ready: true }
  - Pod: { name: worker-b, deployment: pipeline-worker, phase: Running, ready: true }
  - SourceDown: { source: grafana, error: token expired }
  - PodLog: { pod: worker-a, ts: 2026-11-21T11:30:00Z, line: "too old" }
  - PodLog: { pod: worker-a, ts: 2026-11-21T11:50:00Z, line: "first" }
  - PodLog: { pod: worker-a, ts: 2026-11-21T11:54:00Z, line: "third" }
  - PodLog: { pod: worker-b, ts: 2026-11-21T11:52:00Z, line: "second" }
query:
  Logs: { service: worker, since: 15m }
then:
  lines:
    - { ts: 2026-11-21T11:50:00Z, line: "first" }
    - { ts: 2026-11-21T11:52:00Z, line: "second" }
    - { ts: 2026-11-21T11:54:00Z, line: "third" }
  truncated: false
```

## Pod logs keep the most recent matching lines up to the limit

```spec
now: 2026-11-21T12:00:00Z
given:
  - ServiceContainer: { service: worker, container: pipeline-worker }
  - Deployment: { name: pipeline-worker, image: "worker:1" }
  - Pod: { name: worker-a, deployment: pipeline-worker, phase: Running, ready: true }
  - Pod: { name: worker-b, deployment: pipeline-worker, phase: Running, ready: true }
  - SourceDown: { source: grafana, error: token expired }
  - PodLog: { pod: worker-a, ts: 2026-11-21T11:50:00Z, line: "ERROR a" }
  - PodLog: { pod: worker-a, ts: 2026-11-21T11:53:00Z, line: "ERROR c" }
  - PodLog: { pod: worker-b, ts: 2026-11-21T11:51:00Z, line: "ERROR b" }
  - PodLog: { pod: worker-b, ts: 2026-11-21T11:54:00Z, line: "indexed block 1" }
query:
  Logs: { service: worker, since: 15m, grep: ERROR, limit: 2 }
then:
  lines:
    - { ts: 2026-11-21T11:51:00Z, line: "ERROR b" }
    - { ts: 2026-11-21T11:53:00Z, line: "ERROR c" }
  truncated: true
```

## Pod logs are clamped to 24 hours and 500 lines

```spec
now: 2026-11-21T12:00:00Z
given:
  - ServiceContainer: { service: worker, container: pipeline-worker }
  - Deployment: { name: pipeline-worker, image: "worker:1" }
  - Pod: { name: worker-a, deployment: pipeline-worker, phase: Running, ready: true }
  - Pod: { name: worker-b, deployment: pipeline-worker, phase: Running, ready: true }
  - SourceDown: { source: grafana, error: token expired }
  - PodLog: { pod: worker-a, ts: 2026-11-19T12:00:00Z, line: "two days ago" }
  - PodLog: { pod: worker-a, ts: 2026-11-21T11:00:00Z, line: "an hour ago" }
query:
  Logs: { service: worker, since: 72h, limit: 5000 }
then:
  lines:
    - { ts: 2026-11-21T11:00:00Z, line: "an hour ago" }
  truncated: true
```

## The previous container is read from Kubernetes, not Loki

```spec
now: 2026-11-21T12:00:00Z
given:
  - ServiceContainer: { service: worker, container: pipeline-worker }
  - Deployment: { name: pipeline-worker, image: "worker:1" }
  - Pod: { name: worker-a, deployment: pipeline-worker, phase: Running, ready: true }
  - Pod: { name: worker-b, deployment: pipeline-worker, phase: Running, ready: true }
  - LokiLine: { container: pipeline-worker, ts: 2026-11-21T11:55:00Z, line: "from loki" }
  - PodLog: { pod: worker-a, ts: 2026-11-21T11:50:00Z, line: "panic: boom", previous: true }
  - PodLog: { pod: worker-a, ts: 2026-11-21T11:56:00Z, line: "started" }
query:
  Logs: { service: worker, since: 15m, previous: true }
then:
  lines:
    - { ts: 2026-11-21T11:50:00Z, line: "panic: boom" }
  truncated: false
```

## Without a previous container there are no lines

```spec
given:
  - ServiceContainer: { service: worker, container: pipeline-worker }
  - Deployment: { name: pipeline-worker, image: "worker:1" }
  - Pod: { name: worker-a, deployment: pipeline-worker, phase: Running, ready: true }
  - Pod: { name: worker-b, deployment: pipeline-worker, phase: Running, ready: true }
query:
  Logs: { service: worker, since: 15m, previous: true }
then:
  lines: []
  truncated: false
```

## Loki and Kubernetes both failing is reported

```spec
given:
  - ServiceContainer: { service: worker, container: pipeline-worker }
  - Deployment: { name: pipeline-worker, image: "worker:1" }
  - Pod: { name: worker-a, deployment: pipeline-worker, phase: Running, ready: true }
  - Pod: { name: worker-b, deployment: pipeline-worker, phase: Running, ready: true }
  - SourceDown: { source: grafana, error: token expired }
  - SourceDown: { source: k8s, error: connection refused }
query:
  Logs: { service: worker, since: 15m }
then:
  rejected: logs_unavailable
```

## The pod log request is a timestamped GET

A line the kubelet writes itself carries no timestamp and is left out.

```spec
query:
  KubePodLog:
    pod: web-1
    container: web
    sinceSeconds: 900
    tailLines: 101
    previous: true
    replies:
      "/api/v1/namespaces/pipeline-test/pods/web-1/log?container=web&sinceSeconds=900&tailLines=101&timestamps=true&previous=true": "2026-11-21T11:50:00.123456789Z panic: boom\nunable to retrieve container logs\n"
then:
  requests:
    - { method: GET, path: "/api/v1/namespaces/pipeline-test/pods/web-1/log?container=web&sinceSeconds=900&tailLines=101&timestamps=true&previous=true" }
  lines:
    - { ts: "2026-11-21T11:50:00.123Z", line: "panic: boom" }
```
