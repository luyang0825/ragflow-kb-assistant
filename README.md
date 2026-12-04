<div align="center">

<img src="assets/hero.jpg" alt="KB Assistant — enterprise knowledge, grounded in evidence" width="100%" />

<h1>KB&nbsp;Assistant</h1>

<p><strong>Enterprise knowledge, grounded in evidence.</strong></p>

<p>A production-grade RAG knowledge assistant that brings permission-aware retrieval,<br/>
streaming answers and traceable citations into the tools people already use.</p>

<p>
  <img src="https://img.shields.io/badge/Java-21-2F74C0?style=flat-square&logo=openjdk&logoColor=white" alt="Java 21" />
  <img src="https://img.shields.io/badge/Spring_Boot-3.5-6DB33F?style=flat-square&logo=springboot&logoColor=white" alt="Spring Boot 3.5" />
  <img src="https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white" alt="React 19" />
  <img src="https://img.shields.io/badge/RAGFlow-v1.0.0-6C5CE7?style=flat-square" alt="RAGFlow v1.0.0" />
  <img src="https://img.shields.io/badge/Kubernetes-ready-326CE5?style=flat-square&logo=kubernetes&logoColor=white" alt="Kubernetes ready" />
  <img src="https://img.shields.io/badge/License-Portfolio_case_study-8E9AAF?style=flat-square" alt="Portfolio case study" />
</p>

<p>
  <a href="README.zh-CN.md">中文</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="docs/security.md">Security</a> ·
  <a href="docs/deployment-app.md">App deployment</a> ·
  <a href="docs/deployment-ragflow.md">RAGFlow blueprint</a> ·
  <a href="infra/ragflow/README.md">Infra assets</a>
</p>

</div>

---

> **A real-world case study, not a demo.**
> This repository combines an embeddable knowledge assistant with the complete deployment
> blueprint of the retrieval engine behind it — RAGFlow v1.0.0 on Kubernetes, with external
> MySQL, Redis, NATS, Elasticsearch and S3-compatible storage.
> Every credential, internal address and organisation identifier has been replaced with a
> placeholder before publication.

## Why this project exists

Enterprise RAG rarely fails because retrieval is weak. It fails because **retrieval is
disconnected from the way a business actually governs knowledge**: who may see which
repository, which project a document belongs to, what happens after an answer is produced,
and how a reviewer can verify it.

RAGFlow is an excellent retrieval engine, but its native permission model has two levels
(`me` / `team`) and a **tenant-scoped API key**. That does not map to a multi-project
organisation with readers, contributors and administrators. Calling RAGFlow directly from
the browser would also expose the key.

KB Assistant adds the missing **control plane**:

- a **BFF (Backend-for-Frontend)** that owns identity, authorisation and every RAGFlow call;
- a **three-tier role model** with project-, general- and system-scoped knowledge bases;
- an **evidence-first answer experience** — citations, source thumbnails and image previews,
  all proxied through the server;
- a **deployment blueprint** that takes RAGFlow from a Docker Compose file to a private
  Kubernetes cluster without modifying RAGFlow itself.

## At a glance

| Dimension | What was built |
| --- | --- |
| **Experience** | Floating assistant + full-page workspace: streaming chat, token/latency telemetry, citation cards, image preview, search studio, AI summary, suggested follow-ups, mind map, history |
| **Access control** | `KB_READER` → `KB_CONTRIBUTOR` → `KB_ADMIN`; group grants ∪ direct user grants; system / general / project scopes; server-side filtering on every retrieval |
| **Knowledge isolation** | Project-scoped retrieval injects a `project_id` metadata filter; cross-project leakage is rejected before RAGFlow is called |
| **Citation fidelity** | RAGFlow chunk references are preserved; document images are streamed through an authenticated BFF proxy with an ID whitelist — the API key never reaches the browser |
| **Conversation state** | RAGFlow native sessions for multi-turn context; per-user session ownership and citation replay cached in `kbx_*` tables |
| **Operations** | RAGFlow v1.0.0, K8s manifests, middleware bootstrap scripts, image promotion via Harbor, health checks, backup/upgrade notes |
| **Security posture** | All secrets server-side; `.gitignore`-protected local profile; sanitised public copy; threat model and hardening checklist documented |

## Architecture

```mermaid
flowchart LR
    subgraph Browser["Browser · same origin"]
        W["React 19 widget<br/>chat · search · admin"]
    end

    subgraph BFF["Java 21 · Spring Boot BFF"]
        A["Auth filter<br/>X-User-Id / SSO-ready"]
        P["Permission service<br/>roles · groups · scopes"]
        S["Session &amp; citation cache"]
        G["RAGFlow gateway<br/>SSE pass-through"]
        I["Image proxy<br/>ID whitelist"]
    end

    subgraph RAG["RAGFlow v1.0.0 · Kubernetes"]
        API["Retrieval / chat API"]
        DOC["DeepDoc parsing"]
    end

    subgraph Data["Data plane"]
        MYSQL[("MySQL<br/>RAGFlow metadata + kbx_* control tables")]
        CACHE[("Redis 7.2")]
        MQ[("NATS 2.11")]
        ES[("Elasticsearch 8.17")]
        S3[("S3-compatible storage")]
    end

    W -->|"HTTPS · /api"| A
    A --> P --> G
    A --> S
    W -->|"GET /api/kb/images"| I --> G
    G -->|"Bearer API key<br/>(server only)"| API
    API --> DOC
    API --> MYSQL
    API --> CACHE
    API --> MQ
    API --> ES
    API --> S3
    S --> MYSQL
```

A single origin serves the web app, the BFF and the health endpoint. The BFF is the only
component that knows the RAGFlow API key. See [docs/architecture.md](docs/architecture.md)
for request flows, data model and failure analysis.

## Signature capabilities

### 1. Permission-aware retrieval, enforced before RAGFlow

Every request carries a set of dataset IDs. The BFF resolves the caller's visible catalogue
and rejects the request with `403` if any requested dataset is outside it. RAGFlow itself is
never asked to make an authorisation decision.

```text
browser → BFF: question + [dataset A, dataset C]
BFF: visible(user) = system ∪ group grants ∪ direct grants ∪ project scope
BFF → RAGFlow: only the authorised intersection
```

### 2. Three knowledge scopes, one coherent catalogue

| Scope | Visibility | Typical use |
| --- | --- | --- |
| `system` | Everyone; read-only for non-admins | Policies, handbooks, platform manuals |
| `general` | Group grants ∪ direct user grants | Department or team knowledge |
| `project` | Same, plus a mandatory project binding | Engagement files, project deliverables |

Project-scoped retrieval adds a `project_id` metadata filter, so a member of project A cannot
retrieve project B content even if both datasets share the same assistant.

### 3. Evidence-first answers

Answers render with Markdown, tables, code blocks and deep links. Each `[ID:n]` marker maps
to a citation card. Citation images are fetched **through the BFF**, converted to object URLs
and released when the widget unmounts.

```mermaid
sequenceDiagram
    participant U as User
    participant B as BFF
    participant R as RAGFlow
    participant S as Object storage

    U->>B: POST /api/chat (SSE)
    B->>R: native chat/completions + session_id
    R-->>B: stream tokens … final reference + usage
    B-->>U: tokens, then references
    U->>B: GET /api/kb/images/{doc}/{img}
    B->>R: document image endpoint (Bearer key)
    R->>S: read object
    S-->>R: bytes
    R-->>B: image
    B-->>U: image/* · private cache · 24 h
```

### 4. Search studio, not just a chat box

- hybrid retrieval controls: top-N, similarity threshold, keyword weight, top-K, rerank;
- AI summary generated over the authorised result set;
- recommended follow-up questions;
- query mind map generated through a helper stream (workaround for the gateway timeout on
  RAGFlow's non-streaming mind-map endpoint);
- normalised `0–1` scores recomputed from vector/term components.

### 5. History with ownership and replay

RAGFlow does not return citations for historical messages. The BFF intercepts the final SSE
frame, caches citations under `(session_id, question_md5)` and replays them when the user
reopens a conversation. Sessions are grouped by knowledge base and filtered by creator;
each user keeps the most recent N sessions (configurable).

### 6. Administration as a matrix

The admin console reads the live RAGFlow dataset list, auto-registers new datasets, and lets
an administrator edit group membership, dataset grants, scope and project binding. Direct
grants support one-off access without creating a new group.

## Repository map

```text
.
├── app/kb-assistant/          # The application (this project)
│   ├── web/                   # React 19 + Vite 6 + TypeScript
│   ├── server/                # Java 21 + Spring Boot 3.5 BFF
│   └── scripts/               # kbx_* schema migration & seed
├── infra/ragflow/             # Deployment blueprint for RAGFlow v1.0.0
│   ├── k8s/                   # Namespace, Secret, ConfigMaps, Deployment, Ingress
│   └── scripts/deploy/        # Middleware bootstrap, image promotion, checks
├── docs/                      # Architecture · security · deployment deep dives
└── assets/                    # README artwork
```

## Quick start — mock mode, zero dependencies

Requirements: **JDK 21+**, **Node.js 18+**, **Maven 3.9+**.

```bash
# 1) BFF — mock mode is the default; no RAGFlow or database required
cd app/kb-assistant/server
mvn spring-boot:run

# 2) Web — Vite proxies /api to http://localhost:8080
cd ../web
npm install
npm run dev          # http://localhost:5173
```

Demo accounts (password `kb-demo-2026`):

| Account | Role |
| --- | --- |
| `A1001` / `A1002` | Administrator |
| `demo-admin` | Administrator |
| `demo-contributor` | Project contributor (upload + parse) |
| `demo-reader` | Read-only |

> Mock mode is for evaluation only. Set `RAGFLOW_MOCK=false` and provide the real connection
> settings to use a live RAGFlow.

## Connect a real RAGFlow

1. Deploy RAGFlow using [the blueprint](docs/deployment-ragflow.md) or use an existing instance.
2. Create a dataset, parse at least one document, then create a chat assistant bound to it.
3. Generate an API key from the same tenant as the assistant.
4. Copy the local profile template and fill in the real values:

   ```bash
   cd app/kb-assistant/server
   cp config/application-local.example.yml config/application-local.yml
   ```

5. Build and run with the `local` profile:

   ```bash
   mvn -DskipTests package
   java -jar target/kb-assistant-server-0.1.0.jar --spring.profiles.active=local
   ```

`application-local.yml` is git-ignored and never leaves the server. Environment variables
override it when needed. If you want the database-backed permission plane, run
`scripts/migrate_kbx.py` (credentials via `SRC_*` / `DST_*` environment variables).

## Configuration

| Variable | Purpose | Secret? |
| --- | --- | --- |
| `RAGFLOW_BASE_URL` | RAGFlow API base URL reachable from the BFF | No |
| `RAGFLOW_API_KEY` | Tenant-scoped RAGFlow key | **Yes** |
| `RAGFLOW_DEFAULT_ASSISTANT_ID` | Fallback chat assistant when a dataset has none | No |
| `KB_DB_URL` / `KB_DB_USERNAME` / `KB_DB_PASSWORD` | Permission database (`kbx_*`) | **Yes** (password) |
| `KB_DEMO_PASSWORD` | Demo login password; replace or disable behind SSO | **Yes** in production |
| `KB_CHAT_MAX_SESSIONS` | History retention per user (default 10) | No |

The RAGFlow key and the chat assistant must belong to the **same tenant**. Rotate them as a
pair. Full reference: [app deployment guide](docs/deployment-app.md).

## Production topology

```text
Internet / intranet
        │  HTTPS
        ▼
   Nginx / Ingress ──────────────► static web bundle
        │  /api, /health
        ▼
   KB Assistant BFF (Java)  ──────► RAGFlow service :9380 (cluster-internal)
        │
        └── MySQL (kbx_* control plane)
```

Nginx must disable response buffering for SSE and allow long-lived requests. A ready-to-use
snippet, rollout checklist and rollback procedure live in
[docs/deployment-app.md](docs/deployment-app.md).

## RAGFlow platform blueprint

The `infra/ragflow/` directory is the operational counterpart of the application:

- upstream `infiniflow/ragflow:v1.0.0`, promoted through a private Harbor project;
- Kubernetes Deployment with `ConfigMap` + `Secret` injection, readiness and resource limits;
- external MySQL, Redis 7.2 (still configured under RAGFlow's legacy `kvrocks` section),
  NATS 2.11 with JetStream, Elasticsearch 8.17.3 and S3-compatible object storage;
- middleware bootstrap scripts, image push scripts, verification scripts and a real
  deployment log;
- an important design decision: **Elasticsearch instead of Infinity** because the target
  CentOS 7 host has glibc 2.17 and Infinity 0.7.5 requires glibc ≥ 2.30.

Start with [infra/ragflow/README.md](infra/ragflow/README.md) or the full
[RAGFlow deployment blueprint](docs/deployment-ragflow.md).

## Security by design

- **The API key never leaves the server.** The browser only receives an opaque `X-User-Id`
  session marker in this reference implementation.
- **Identity is a replaceable contract.** Swap the demo header filter for SSO/OIDC/JWT in
  production without changing any controller or permission rule.
- **Every dataset ID is authorised server-side.** Unauthorised IDs fail closed.
- **Image and document IDs are whitelisted** (`[A-Za-z0-9_-]{1,128}`) before being placed in
  a RAGFlow URL; responses are cached `private` for one day.
- **Secrets live in a git-ignored profile** or a Kubernetes `Secret`; the public repository
  contains placeholders only.
- **Known limitations are documented** — demo password, header-based identity, no built-in
  rate limiting. See the full [security & threat model](docs/security.md).

## Engineering notes worth reading

| Challenge | Decision |
| --- | --- |
| RAGFlow's OpenAI-compatible endpoint is stateless and drops history | Use native `chat/completions` with RAGFlow sessions; send only the current question |
| `chunk.similarity` is a composite score, not a `0–1` similarity | Recompute from `vector_similarity` and `term_similarity` using the request weights |
| Mind-map endpoint is cut off by a 10 s proxy timeout | Retrieve top-12 chunks, call a streaming helper with RAGFlow's own prompt, parse Markdown into a tree |
| Citation images require the tenant API key | Stream them through a BFF proxy with an ID whitelist and private cache |
| CentOS 7 cannot run Infinity 0.7.5 (glibc) | Use Elasticsearch 8.17.3 for this deployment; document the Infinity migration path |
| RAGFlow does not replay historical citations | Intercept and cache the final SSE frame by session + question hash |

## Documentation

| Document | Contents |
| --- | --- |
| [Architecture](docs/architecture.md) | Components, request flows, permission model, data model, failure modes |
| [Security](docs/security.md) | Threat model, secret lifecycle, authorisation, hardening checklist |
| [App deployment](docs/deployment-app.md) | Build, configure, Nginx, SSE, operations, rollback |
| [RAGFlow blueprint](docs/deployment-ragflow.md) | Cluster topology, middleware, image promotion, verification, troubleshooting |
| [Infra runbooks](infra/ragflow/scripts/deploy/README.md) | Step-by-step middleware and K8s procedures (Chinese) |
| [Deployment log](infra/ragflow/k8s/deploy-record-20261127.md) | Real deployment record and lessons learned (Chinese, sanitised) |

## Roadmap

- OIDC / SAML single sign-on and signed gateway identity;
- document-level ACL and per-answer redaction policies;
- retrieval evaluation harness with golden questions and rerank benchmarks;
- OpenTelemetry traces, structured audit logs and per-tenant rate limits;
- asynchronous ingestion jobs and webhook-driven parse status;
- automated integration tests against a disposable RAGFlow instance.

## Usage & licensing

This repository is published as a **personal engineering case study** for portfolio and
knowledge-sharing purposes. RAGFlow itself is Apache-2.0 licensed; the deployment assets are
derived from real operational practice and are provided as reference. Please contact the
author before commercial reuse.

## Acknowledgements

Built on the shoulders of [RAGFlow](https://github.com/infiniflow/ragflow) and the wider
open-source ecosystem: Spring Boot, React, Vite, MySQL, Redis, NATS, Elasticsearch and
S3-compatible storage. Thanks to every reviewer who insisted that an answer without evidence
is just another opinion.
