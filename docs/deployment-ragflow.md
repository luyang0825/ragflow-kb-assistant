# RAGFlow v1.0.0 deployment blueprint

> Running upstream RAGFlow on Kubernetes with external MySQL, Redis, NATS, Elasticsearch and
> S3-compatible storage — without forking the engine.

## 1. What this blueprint delivers

The `infra/ragflow/` directory contains the operational assets used to take RAGFlow from a
single-machine Compose setup to a private Kubernetes cluster:

- Kubernetes manifests for `Namespace`, `Secret`, `ConfigMap`s, `Deployment`, `Service` and
  `Ingress`;
- middleware bootstrap scripts for Redis, NATS and Elasticsearch on bare metal;
- an image-promotion script with a Harbor proxy fallback and a `crane` registry-to-registry
  path for old Docker hosts;
- verification, smoke-test and troubleshooting runbooks;
- a sanitised record of a real deployment, including the failures encountered.

The application image is the **upstream** `infiniflow/ragflow:v1.0.0`. This repository does
not build or patch RAGFlow.

## 2. Reference topology

```mermaid
flowchart LR
    subgraph K8s["Kubernetes · namespace ragflow"]
        ING["Ingress<br/>ragflow.example.com"]
        SVC["Service ragflow<br/>80 / 9380 / 9381"]
        POD["Deployment ragflow<br/>single replica · Recreate"]
    end

    subgraph MW["Middleware host · 198.51.100.11"]
        RD[("Redis 7.2<br/>:6379 db 1")]
        NATS[("NATS 2.11<br/>:4222")]
        ES[("Elasticsearch 8.17<br/>:9200")]
    end

    subgraph Data["Data services"]
        DB[("MySQL 8<br/>192.0.2.12:3306<br/>rag_flow")]
        S3[("S3-compatible<br/>s3.example.com:8060<br/>kb-artifacts/ragflow-storage")]
        HAR["Harbor<br/>harbor.example.com"]
    end

    ING --> SVC --> POD
    POD --> DB
    POD --> RD
    POD --> NATS
    POD --> ES
    POD --> S3
    POD -.->|"image pull"| HAR
```

| Component | Placeholder in this repository | Notes |
| --- | --- | --- |
| Namespace / KubeSphere project | `ragflow` | Change if your platform enforces another name |
| RAGFlow image | `harbor.example.com/ragflow/ragflow:v1.0.0` | linux/amd64 upstream image |
| MySQL | `192.0.2.12:3306`, database `rag_flow`, user `rag` | External instance |
| Redis | `198.51.100.11:6379`, db 1 | RAGFlow still calls this section `kvrocks` |
| NATS | `198.51.100.11:4222` | JetStream, no auth; firewall-restricted |
| Elasticsearch | `http://198.51.100.11:9200` | 8.17.3, no TLS in this deployment |
| S3 | `http://s3.example.com:8060` | Bucket `kb-artifacts`, prefix `ragflow-storage` |
| Ingress host | `ragflow.example.com` | Add TLS before production |

## 3. Design decisions

### 3.1 Elasticsearch instead of Infinity

The target middleware host runs CentOS 7 with glibc 2.17. Infinity 0.7.5 ships prebuilt
binaries that require glibc ≥ 2.30, so it cannot start. Elasticsearch 8.17.3 bundles its own
JDK and runs on the same host.

The trade-off is documented rather than hidden: after moving to RHEL/CentOS 8+ (glibc ≥ 2.30),
set `DOC_ENGINE=infinity`, update the ConfigMap and `service_conf.yaml.template`, and re-ingest
the knowledge bases. There is no in-place index migration across engines.

### 3.2 External middleware, stateless application

MySQL, Redis, NATS, ES and S3 live outside the cluster. RAGFlow's Deployment is therefore
stateless (apart from an `emptyDir` log volume) and can be recreated freely. This matches the
operational reality: the database and object storage have independent backup and scaling
policies.

### 3.3 Upstream image, no fork

Security fixes and parser improvements are adopted by promoting a new upstream tag. The only
external inputs are ConfigMaps and Secrets. This keeps the maintenance surface small.

### 3.4 Single replica with `Recreate`

The reference deployment uses one replica and the `Recreate` strategy because the middleware
is a single host and the deployment is sized for an internal platform. This means a short
outage during upgrades; move to `RollingUpdate` only after making session and ingestion state
safe for concurrent replicas.

## 4. Prerequisites

- Kubernetes 1.24+ (the original deployment used KubeSphere with a `ragflow` project);
- an Ingress controller with SSE-capable Nginx;
- a Harbor project (or any OCI registry) reachable from cluster nodes;
- a CentOS/RHEL host for middleware with systemd; root or sudo;
- MySQL 8 with a database and user provisioned;
- S3-compatible storage with a bucket and credentials;
- network openings: cluster nodes → MySQL/Redis/NATS/ES/S3 and Harbor.

> NATS has no authentication in this deployment. Never expose port 4222 to `0.0.0.0/0`;
> restrict it to the RAGFlow node/pod network at the firewall.

## 5. Step-by-step

### 5.1 Configure the middleware installer

```bash
cd infra/ragflow/scripts/deploy
cp deploy.conf.example deploy.conf
chmod 600 deploy.conf
vi deploy.conf
```

Set the middleware password, S3 credentials if Infinity is used, and the Harbor account.
`deploy.conf` is git-ignored and must never be committed. All values in the public example
are placeholders.

### 5.2 Pre-flight and middleware

```bash
# Repositories, tools, kernel parameters
bash 00-prereq-check.sh --fix-repos --install-tools

# Redis → NATS → Elasticsearch (and Infinity if enabled)
bash install-all.sh
```

The scripts install services under systemd, set listen addresses and passwords, and print
verification commands. Elasticsearch heap defaults to 2 GB; adjust `ES_HEAP` for the host.

### 5.3 Firewall

Allow only the cluster node network to reach:

| Port | Service |
| --- | --- |
| 6379 | Redis |
| 4222 | NATS (JetStream) |
| 9200 | Elasticsearch |
| 23817 | Infinity, only if enabled |
| 3306 | MySQL, from the cluster |

### 5.4 Promote the image

```bash
# From a machine that can reach Harbor
bash push-image.sh
```

The script prefers `crane copy`, which performs a registry-to-registry copy without a Docker
daemon. This matters on old hosts: RAGFlow's image is an OCI image index, and CentOS 7-era
Docker rejects OCI media types. Kubernetes/containerd pulls it without issue.

Fallback path when Docker Hub is unreachable: pull through Harbor's proxy project
(`harbor.example.com/docker/infiniflow/ragflow:v1.0.0`), then copy into
`harbor.example.com/ragflow/ragflow:v1.0.0`.

### 5.5 Create Kubernetes resources

If you have `kubectl`:

```bash
NAMESPACE=ragflow bash k8s-deploy.sh all
```

On KubeSphere, import in this order (the console is picky about which page accepts which
kind):

| Order | Resource | KubeSphere path | File |
| --- | --- | --- | --- |
| 1 | Secret `ragflow-credentials` | 配置 → 保密字典 | `k8s/secret.yaml` |
| 2 | ConfigMap `ragflow-env` | 配置 → 配置字典 | `k8s/configmap-env.yaml` |
| 3 | ConfigMap `ragflow-service-conf` | 配置 → 配置字典 | `k8s/configmap-service-conf.yaml` |
| 4 | Deployment `ragflow` | 应用负载 → 工作负载 → 编辑 YAML | `k8s/deployment.yaml` |
| 5 | Service `ragflow` | 应用负载 → 服务 | `k8s/service.yaml` |
| 6 | Ingress `ragflow` | 应用负载 → 应用路由 | `k8s/ingress.yaml` |

Before applying, replace every `CHANGE_ME_*` value in `secret.yaml` and change
`DEFAULT_SUPERUSER_PASSWORD` immediately after the first login.

### 5.6 Verify

```bash
kubectl -n ragflow get pods -o wide
kubectl -n ragflow logs deploy/ragflow -f
kubectl -n ragflow rollout status deploy/ragflow --timeout=600s
kubectl -n ragflow get svc,ingress
```

Expected:

- Pod `1/1 Running`, readiness `True`;
- startup log shows `=== All Configurations ===` with the intended MySQL/Redis/ES/NATS/S3
  hosts (not `mysql`, `es01` or `kvrocks` defaults);
- migration logs complete; API listens on 9380; `/health` returns 200;
- browser opens the login page at the Ingress host;
- first login uses the superuser email/password from the Secret and is changed immediately.

```bash
# From inside the cluster
curl -s http://<pod-ip>:9380/health
```

### 5.7 Connect the KB Assistant

Point the BFF at the in-cluster Service:

```yaml
ragflow:
  base-url: http://ragflow.ragflow.svc.cluster.local:9380
```

Keep the API key in a Kubernetes `Secret` or the git-ignored local profile. See
[deployment-app.md](deployment-app.md).

## 6. Configuration contract

RAGFlow renders `service_conf.yaml` from a mounted template at startup. Two consistency
rules are non-negotiable:

1. `DOC_ENGINE` in `configmap-env.yaml` must equal `general.doc_engine` in the template.
2. `STORAGE_IMPL` must equal `general.storage_engine`.

Otherwise the container starts with a configuration mismatch and fails health checks.

Additional details that caused real incidents:

- the S3 section uses `region_name`, not `region`, and `addressing_style: path`;
- the Redis section is still named `kvrocks`; it speaks the Redis protocol;
- the service-config template references `${ES_HOST:-...}`; if the template is mounted
  incorrectly, RAGFlow silently falls back to the default host names;
- env values containing `$`, backticks or quotes break `eval echo` during template
  rendering. Prefer alphanumeric passwords for middleware.

## 7. Operations

### 7.1 Change configuration

Edit the ConfigMap/Secret, then restart:

```bash
kubectl -n ragflow rollout restart deploy/ragflow
```

With `Recreate` and one replica, expect a brief outage.

### 7.2 Upgrade

1. Promote the new image tag into Harbor.
2. **Back up MySQL first** — RAGFlow runs migrations on startup and they are not always
   reversible.
3. Update the image in the Deployment.
4. Watch migration logs and verify `/health`, login and retrieval.
5. Keep the previous tag for rollback.

### 7.3 Rollback

Change the image back to the previous tag. Database migrations may be forward-only; restore
from backup if the schema is incompatible.

### 7.4 Backups

| Data | Method |
| --- | --- |
| MySQL `rag_flow` | Logical or physical backup; test restore |
| Elasticsearch | Snapshot repository on S3 |
| S3 bucket | Bucket versioning + lifecycle policy |
| Config | Git for manifests; K8s Secrets encrypted at rest |

## 8. Troubleshooting

| Symptom | Root cause | Fix |
| --- | --- | --- |
| `CreateContainerConfigError` | Secret/ConfigMap missing or in another namespace | Create both in the project namespace |
| `ImagePullBackOff` | Image absent from Harbor, or `harbor-secret` missing | Check the image tag and pull secret |
| CrashLoop with `lookup mysql ... no such host` | `envFrom` or the service-conf template was not mounted | Fix the Deployment; the defaults are baked into the image |
| `ConfigMap ... cannot be handled as a Deployment` | ConfigMap pasted into the Deployment editor | Use 配置 → 配置字典 |
| `namespace of the provided object does not match...` | YAML namespace differs from the KubeSphere project | Align namespaces |
| Old Docker rejects the image | OCI media type unsupported | Use `crane`; it does not affect Kubernetes |
| Readiness never turns green | Migration still running or middleware unreachable | Watch logs; verify firewall and credentials |
| Login page loads but API fails | Ingress only routes the frontend; API service/port wrong | Verify Service ports 80/9380 |
| Retrieval returns nothing | Documents not parsed, or wrong embedding model | Check parse status and model configuration |

The sanitised [deployment record](../infra/ragflow/k8s/deploy-record-20261127.md) contains the
full incident log in Chinese, including console-specific pitfalls.

## 9. Production hardening

- [ ] Replace the superuser password and store it outside Git.
- [ ] Issue TLS certificates; enable HTTPS on the Ingress and inside Elasticsearch.
- [ ] Split Harbor push and pull accounts; use image digests, not mutable tags.
- [ ] Restrict NATS, Redis, ES and MySQL to the cluster network only.
- [ ] Enable MySQL, ES and S3 backups; schedule restore drills.
- [ ] Add resource requests/limits and PodDisruptionBudget as replicas grow.
- [ ] Export logs and metrics; alert on `/health`, 5xx rate and ingestion failures.
- [ ] Decide the Infinity migration date and re-ingestion window.
- [ ] Pin the upstream image digest and scan it in CI.

## 10. File map

| Path | Purpose |
| --- | --- |
| `infra/ragflow/k8s/configmap-env.yaml` | Engine selection, database/cache/queue/storage endpoints |
| `infra/ragflow/k8s/configmap-service-conf.yaml` | Full `service_conf.yaml.template` |
| `infra/ragflow/k8s/secret.yaml` | Placeholder credentials |
| `infra/ragflow/k8s/deployment.yaml` | RAGFlow container, probes, resources |
| `infra/ragflow/k8s/service.yaml` / `ingress.yaml` | Internal service and external route |
| `infra/ragflow/scripts/deploy/README.md` | Detailed middleware runbook (Chinese) |
| `infra/ragflow/scripts/deploy/k8s-deploy.md` | KubeSphere console walkthrough (Chinese) |
| `infra/ragflow/k8s/deploy-record-20261127.md` | Real deployment record (Chinese, sanitised) |
