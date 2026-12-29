Status: approved

# `restart_service`: recreate the pods of a service

`restart_service` takes `service` (a key of the configured map) and a non-empty `reason` (at most 500 characters), and returns `{service, oldPods, newPods: [{name, ready}], ready, stopped?, durationSeconds}`. It deletes the pods of the service's Deployment one at a time, in name order, and deletes the next one only when as many new pods are Ready as old ones were deleted. Pods already terminating or finished (`Failed`, `Succeeded`) are left alone. `oldPods` lists the deleted pods. If a replacement is not Ready within 5 minutes (`stopped: timeout`), or a later delete fails (`stopped: cluster_unavailable`), the restart stops with `ready: false` and the remaining pods are not touched.

One restart per service per window (`MCP_RESTART_INTERVAL_MINUTES`, default 5), counted from the start of the last one; a call inside it is `rate_limited` and the message says when the next is allowed. A call while the service's restart is still running is `restart_in_progress`. The window is held in memory. The server refuses to restart the Deployment its own pod belongs to (`own_service`). Each accepted restart logs one line with the token id, service and reason; the audit record is unchanged (`specs/mcp/transport.md`).

The only write to Kubernetes is `DELETE` of one pod of the test namespace; Deployments are never patched or updated.

The scenarios are queries against the `Cluster` fake (`specs/mcp/deployment.md`): `Replacement: { of, name, ready }` is the pod that appears once `of` is deleted, `DeleteFails: { pod }` makes that delete fail, `OwnPod: { name }` is the server's own pod, `Restarted: { service, ts }` an earlier restart and `RestartPolicy: { readyTimeoutMs }` shortens the wait. `KubeAdapter` runs the real adapter, calling every operation once over a recorded transport that answers from `replies` (path → body; any other path is 404).

## Pods are replaced one by one

```spec
now: 2026-11-21T12:00:00Z
given:
  - ServiceContainer: { service: worker, container: pipeline-worker }
  - Deployment: { name: pipeline-worker, image: "worker:1" }
  - Pod: { name: worker-b, deployment: pipeline-worker, phase: Running, ready: true }
  - Pod: { name: worker-a, deployment: pipeline-worker, phase: Running, ready: true }
  - Replacement: { of: worker-a, name: worker-c, ready: true }
  - Replacement: { of: worker-b, name: worker-d, ready: true }
query:
  RestartService: { service: worker, reason: "secret rotated" }
then:
  service: worker
  oldPods: [worker-a, worker-b]
  newPods:
    - { name: worker-c, ready: true }
    - { name: worker-d, ready: true }
  ready: true
  durationSeconds: 0
```

## A replacement that never becomes Ready stops the restart

```spec
given:
  - ServiceContainer: { service: worker, container: pipeline-worker }
  - Deployment: { name: pipeline-worker, image: "worker:1" }
  - Pod: { name: worker-a, deployment: pipeline-worker, phase: Running, ready: true }
  - Pod: { name: worker-b, deployment: pipeline-worker, phase: Running, ready: true }
  - Replacement: { of: worker-a, name: worker-c, ready: false }
  - RestartPolicy: { readyTimeoutMs: 20 }
query:
  RestartService: { service: worker, reason: "secret rotated" }
then:
  oldPods: [worker-a]
  newPods:
    - { name: worker-c, ready: false }
  ready: false
  stopped: timeout
```

## A later delete that fails reports what was already restarted

```spec
given:
  - ServiceContainer: { service: worker, container: pipeline-worker }
  - Deployment: { name: pipeline-worker, image: "worker:1" }
  - Pod: { name: worker-a, deployment: pipeline-worker, phase: Running, ready: true }
  - Pod: { name: worker-b, deployment: pipeline-worker, phase: Running, ready: true }
  - Replacement: { of: worker-a, name: worker-c, ready: true }
  - DeleteFails: { pod: worker-b }
query:
  RestartService: { service: worker, reason: "secret rotated" }
then:
  oldPods: [worker-a]
  ready: false
  stopped: cluster_unavailable
```

## A first delete that fails is an error

```spec
given:
  - ServiceContainer: { service: worker, container: pipeline-worker }
  - Deployment: { name: pipeline-worker, image: "worker:1" }
  - Pod: { name: worker-a, deployment: pipeline-worker, phase: Running, ready: true }
  - DeleteFails: { pod: worker-a }
query:
  RestartService: { service: worker, reason: "secret rotated" }
then:
  rejected: cluster_unavailable
```

## An unknown service is rejected

```spec
given:
  - ServiceContainer: { service: worker, container: pipeline-worker }
query:
  RestartService: { service: postgres, reason: "secret rotated" }
then:
  rejected: unknown_service
```

## The server's own service is rejected

```spec
given:
  - ServiceContainer: { service: mcp, container: pipeline-mcp }
  - Deployment: { name: pipeline-mcp, image: "mcp:1" }
  - Pod: { name: mcp-a, deployment: pipeline-mcp, phase: Running, ready: true }
  - OwnPod: { name: mcp-a }
query:
  RestartService: { service: mcp, reason: "secret rotated" }
then:
  rejected: own_service
```

## A second restart inside the window is rejected

```spec
now: 2026-11-21T12:00:00Z
given:
  - ServiceContainer: { service: worker, container: pipeline-worker }
  - Deployment: { name: pipeline-worker, image: "worker:1" }
  - Restarted: { service: worker, ts: 2026-11-21T11:55:01Z }
query:
  RestartService: { service: worker, reason: "secret rotated" }
then:
  rejected: rate_limited
```

## A restart is allowed once the window has passed

```spec
now: 2026-11-21T12:00:00Z
given:
  - ServiceContainer: { service: worker, container: pipeline-worker }
  - Deployment: { name: pipeline-worker, image: "worker:1" }
  - Restarted: { service: worker, ts: 2026-11-21T11:55:00Z }
query:
  RestartService: { service: worker, reason: "secret rotated" }
then:
  oldPods: []
  ready: true
```

## A restart without a reason is invalid input

```spec
given:
  - ServiceContainer: { service: worker, container: pipeline-worker }
query:
  RestartService: { service: worker, reason: " " }
then:
  rejected: invalid_input
```

## The only mutating request is the delete of a pod

```spec
query:
  KubeAdapter:
    replies:
      /apis/apps/v1/namespaces/pipeline-test/deployments/web:
        spec:
          selector: { matchLabels: { app: web } }
          template: { spec: { containers: [{ name: web, image: "web:1" }] } }
then:
  requests:
    - { method: GET, path: /apis/apps/v1/namespaces/pipeline-test/deployments/web }
    - { method: GET, path: "/api/v1/namespaces/pipeline-test/pods?labelSelector=app%3Dweb" }
    - { method: GET, path: /api/v1/namespaces/pipeline-test/configmaps/web }
    - { method: GET, path: /api/v1/namespaces/pipeline-test/events }
    - { method: GET, path: "/api/v1/namespaces/pipeline-test/pods/web-1/log?container=web&sinceSeconds=60&tailLines=10&timestamps=true&previous=false" }
    - { method: DELETE, path: /api/v1/namespaces/pipeline-test/pods/web-1 }
```
