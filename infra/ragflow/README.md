# RAGFlow v1.0.0 — deployment assets

This directory is the operational half of the case study: everything required to run the
upstream `infiniflow/ragflow:v1.0.0` image on Kubernetes with external MySQL, Redis, NATS,
Elasticsearch and S3-compatible storage.

> All addresses, domain names and credentials are placeholders. Replace `CHANGE_ME_*`
> values before deploying. `scripts/deploy/deploy.conf` is intentionally **not** included;
> copy the example and fill it locally.

## Layout

```text
infra/ragflow/
├── k8s/
│   ├── namespace.yaml
│   ├── secret.yaml                 # placeholder credentials
│   ├── configmap-env.yaml          # engine + endpoints
│   ├── configmap-service-conf.yaml # service_conf.yaml.template
│   ├── deployment.yaml             # upstream image, probes, resources
│   ├── service.yaml
│   ├── ingress.yaml
│   ├── kustomization.yaml
│   └── deploy-record-20261127.md   # sanitised real deployment log (Chinese)
└── scripts/deploy/
    ├── 00-prereq-check.sh          # repositories, tools, kernel settings
    ├── 01-mysql-init.sql           # database + user bootstrap
    ├── 02-cache-redis.sh
    ├── 03-nats-deploy.sh
    ├── 04-es-deploy.sh
    ├── 05-infinity-deploy.sh       # optional; requires glibc ≥ 2.30
    ├── 06-s3-storage-config.sh
    ├── install-all.sh
    ├── push-image.sh               # Harbor promotion, crane-first
    ├── k8s-deploy.sh               # kubectl path
    ├── check-deploy.sh
    ├── deploy.conf.example
    ├── README.md                   # detailed middleware runbook (Chinese)
    └── k8s-deploy.md               # KubeSphere walkthrough (Chinese)
```

## Deployment order

1. **Configure** — `cp deploy.conf.example deploy.conf && chmod 600 deploy.conf`, fill in
   middleware/S3/Harbor values.
2. **Pre-flight** — `bash 00-prereq-check.sh --fix-repos --install-tools`.
3. **Middleware** — `bash install-all.sh` (pre-flight → Redis → NATS → ES → S3 checks).
4. **Firewall** — allow only cluster nodes to `6379`, `4222`, `9200` (and `23817` if
   Infinity is enabled). NATS has no authentication; never allow `0.0.0.0/0`.
5. **Image** — from a machine that can reach Harbor: `bash push-image.sh`.
6. **Kubernetes** — `NAMESPACE=ragflow bash k8s-deploy.sh all`, or import the six resources
   through KubeSphere in the order documented in
   [scripts/deploy/k8s-deploy.md](scripts/deploy/k8s-deploy.md).
7. **Verify** — `bash check-deploy.sh`; then confirm `/health` and the RAGFlow login page.

Full narrative, design decisions and troubleshooting:
[docs/deployment-ragflow.md](../../docs/deployment-ragflow.md).

## Key choices

- **Elasticsearch 8.17.3, not Infinity.** The original middleware host is CentOS 7
  (glibc 2.17); Infinity 0.7.5 requires glibc ≥ 2.30. The migration path is documented.
- **Upstream image, no fork.** RAGFlow is promoted from Docker Hub through a Harbor proxy
  project and copied with `crane`; old Docker daemons cannot parse OCI media types.
- **External middleware.** MySQL, Redis, NATS, ES and S3 live outside the cluster; the
  application Deployment is stateless apart from logs.
- **Single replica + Recreate.** Sized for the internal platform; upgrades cause a short
  outage until the state model is ready for concurrency.

## Security

- Put real credentials only in `k8s/secret.yaml` (private copy) and `deploy.conf` (0600,
  git-ignored). Both files are excluded from the public repository.
- Change the RAGFlow superuser password immediately after first login.
- Enable TLS on the Ingress and on Elasticsearch before exposing the platform.
- Restrict middleware ports at the firewall; NATS is unauthenticated in this topology.
- See the [security model](../../docs/security.md) for the application side.

## License

RAGFlow is Apache-2.0 licensed. The Apache-2.0 text in this directory is retained from the
upstream distribution. Deployment scripts and manifests are published as part of this
personal case study; contact the author before commercial reuse.
