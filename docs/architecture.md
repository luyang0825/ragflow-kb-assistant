# Architecture

> How a thin control plane turns RAGFlow into a permission-aware enterprise product.

## 1. Context and constraints

The system serves a multi-project organisation. Three facts shaped the design:

1. **RAGFlow's API key is tenant-scoped.** Anyone who holds it can reach every dataset in
   the tenant. It therefore cannot be shipped to a browser, a mobile client or a partner.
2. **RAGFlow's native ACL is coarse** (`me` / `team`). The business needs readers,
   contributors and administrators across system-, department- and project-scoped knowledge.
3. **RAGFlow should not be forked.** The deployment must stay on the upstream image so that
   security fixes and new parser versions can be adopted without maintaining a patched fork.

The result is a **Backend-for-Frontend (BFF)** that owns identity, authorisation, session
bookkeeping and every call to RAGFlow. The browser talks to the BFF only.

| Actor | Responsibility |
| --- | --- |
| Business user | Asks questions, searches, uploads project documents |
| Knowledge administrator | Maintains datasets, assistants, groups, grants and project bindings |
| BFF | Authenticates, authorises, filters, proxies, caches, audits |
| RAGFlow | Parsing, embedding, hybrid retrieval, answer generation |
| Data plane | MySQL, Redis, NATS, Elasticsearch, S3-compatible storage |

## 2. System context

```mermaid
flowchart TB
    subgraph Users
        U1["Business user"]
        U2["Knowledge administrator"]
    end

    subgraph Edge["Same-origin edge"]
        NG["Nginx / Ingress<br/>TLS · static · /api · SSE"]
    end

    subgraph App["Application plane"]
        WEB["React 19 SPA<br/>widget · search · admin"]
        BFF["Spring Boot BFF<br/>auth · permissions · proxy"]
    end

    subgraph Engine["Retrieval plane"]
        RF["RAGFlow v1.0.0"]
        DOC["DeepDoc parsers"]
    end

    subgraph Platform["Data plane"]
        DB[("MySQL<br/>RAGFlow + kbx_*")]
        RD[("Redis 7.2")]
        NATS[("NATS 2.11")]
        ES[("Elasticsearch 8.17")]
        S3[("S3-compatible storage")]
    end

    U1 --> NG
    U2 --> NG
    NG --> WEB
    NG -->|"/api /health"| BFF
    BFF -->|"Bearer API key"| RF
    RF --> DOC
    RF --> DB
    RF --> RD
    RF --> NATS
    RF --> ES
    RF --> S3
    BFF --> DB
```

The edge is deliberately boring: one origin, two upstreams, no CORS in production. The BFF
is the only component with network access to the RAGFlow API and the only holder of the API
key.

## 3. Components

### 3.1 Web application

- React 19 + Vite 6 + TypeScript, hash-based routes:
  - `#/` — full-page assistant and floating widget;
  - `#/search` — retrieval workbench with AI summary, recommendations and mind map;
  - `#/kb` — knowledge-base catalogue and assistant settings;
  - `#/admin` — permission matrix (administrators only).
- Markdown is rendered with `markdown-it` and sanitised with `DOMPurify`.
- Citation images are fetched with `fetch` (so the `X-User-Id` header can be attached),
  converted to `blob:` URLs and revoked on unmount.
- Identity is a small hook (`useIdentity`) backed by `localStorage` and a `CustomEvent`, so
  the full-page and floating instances stay in sync.

### 3.2 BFF

| Unit | Responsibility |
| --- | --- |
| `AuthFilter` | Resolves the caller (demo: `X-User-Id`; production: replace with SSO/JWT) |
| `PermissionService` | Effective role, grants, `canView` / `canUpload` / `canCreateDataset` |
| `PermissionRepository` | `kbx_*` persistence; optional, with static YAML seed fallback |
| `DatasetService` | Merges the RAGFlow dataset list with the BFF catalogue; enforces visibility |
| `SessionService` | Session ownership and citation cache; DB or in-memory fallback |
| `RagflowGateway` | Typed RAGFlow client; streams SSE without re-encoding |
| `ImageController` | Authenticated document-image proxy with ID whitelist |

### 3.3 RAGFlow

Upstream `infiniflow/ragflow:v1.0.0`, unmodified. The BFF uses its native HTTP API:
datasets, documents, chunks, chat assistants, chat completions, retrieval and document
images. The deployment blueprint is documented in
[deployment-ragflow.md](deployment-ragflow.md).

## 4. Request flows

### 4.1 Identity

```mermaid
sequenceDiagram
    participant U as Browser
    participant B as BFF
    participant P as PermissionService
    participant D as kbx_* / YAML seed

    U->>B: POST /api/auth/login {account, password}
    B->>D: load user, groups, grants
    D-->>B: profile + effective role
    B-->>U: {id, displayName, role, groups}
    U->>B: subsequent /api/* with X-User-Id
    B->>P: resolveUser(id)
    P-->>B: CurrentUser or 401
```

In the reference implementation the client sends `X-User-Id`. This is a **demo contract**.
In production, `AuthFilter` should validate an OIDC/JWT token or a signature produced by the
edge gateway. No controller or permission rule needs to change.

### 4.2 Dataset discovery

`GET /api/datasets` returns only visible entries. The BFF merges three sources:

1. the BFF catalogue (`kbx_dataset` or YAML seed);
2. live RAGFlow datasets (so newly created ones appear without manual registration);
3. runtime entries created through the assistant.

Datasets that exist in RAGFlow but not in the catalogue are treated as `system` scope and
auto-registered on the next admin overview. This is a deliberate fail-safe: unknown datasets
are visible to everyone but writable only by administrators.

### 4.3 Chat

```mermaid
sequenceDiagram
    participant W as Widget
    participant C as ChatController
    participant D as DatasetService
    participant A as ChatService
    participant R as RAGFlow
    participant S as SessionService

    W->>C: POST /api/chat {question, datasetIds, sessionId?}
    C->>D: resolveVisible(user, datasetIds)
    D-->>C: authorised datasets or 403
    C->>A: validate assistant (must be unique)
    A->>R: native chat/completions (SSE)
    R-->>A: token stream
    A-->>W: raw SSE bytes
    R-->>A: final frame: answer, reference, usage, elapsed
    A->>S: save ownership + citation cache
```

Why the **native** endpoint rather than the OpenAI-compatible one: the OpenAI-compatible
endpoint is stateless and discards prior messages. Multi-turn context therefore uses RAGFlow
sessions: the first turn omits `session_id`, RAGFlow creates one and returns it in the
stream; subsequent turns send only the current question plus that ID.

### 4.4 Retrieval and enhancements

`POST /api/search` maps UI controls to RAGFlow retrieval parameters:

| UI control | RAGFlow parameter | Notes |
| --- | --- | --- |
| Top N | `top_n` | 1–100 |
| Similarity threshold | `similarity_threshold` | 0–1 |
| Keyword weight | `vector_similarity_weight = 1 − weight` | UI thinks in keywords; RAGFlow thinks in vectors |
| Candidate pool | `top_k` | 1–2048 |
| Rerank | `rerank_id` | Model ID from RAGFlow |
| Keyword analysis | `keyword` | LLM-assisted query analysis |

The returned `chunks[].similarity` in RAGFlow 1.0 is a composite value with a base offset.
The BFF recomputes a display score:

```text
score = clamp01(vectorWeight × vector_similarity + keywordWeight × term_similarity)
```

AI summary, recommended questions and mind map reuse the same authorised dataset set. The
mind map is generated by retrieving the top 12 chunks and asking a streaming helper with
RAGFlow's own prompt, because the upstream non-streaming endpoint is cut off by a 10-second
edge timeout in this deployment.

### 4.5 Citation images

```mermaid
sequenceDiagram
    participant W as Widget
    participant I as ImageController
    participant G as RagflowGateway
    participant R as RAGFlow

    W->>I: GET /api/kb/images/{documentId}/{imageId}
    I->>I: validate [A-Za-z0-9_-]{1,128}
    I->>G: documentImage(documentId, imageId)
    G->>R: Bearer API key
    R-->>G: image/*
    G-->>I: bytes + content type
    I-->>W: image/* + Cache-Control: private, max-age=86400
```

`<img>` cannot attach a custom header, so the widget fetches the image, creates an object URL
and revokes it when the component unmounts. The API key never appears in a URL, a response
body or the DOM.

### 4.6 History and citation replay

RAGFlow does not return `reference` for messages loaded from history. During live streaming,
the BFF intercepts the final SSE frame and stores the references keyed by
`(session_id, md5(question))` in `kbx_chat_refs`. When a conversation is reopened, the BFF
loads the messages from RAGFlow and reattaches the cached references.

Session ownership is recorded in `kbx_chat_session`. Each user keeps at most
`KB_CHAT_MAX_SESSIONS` conversations (default 10) across all datasets; the oldest is evicted.
Without a permission database the cache degrades to process memory and disappears on restart.

### 4.7 Administration

The admin overview combines `kbx_group*` data with the live RAGFlow dataset list. The UI
exposes a matrix (datasets × groups), group CRUD, member search, dataset scope/project
binding and direct user grants. Every write endpoint calls `requireAdmin`.

## 5. Permission model

### 5.1 Role lattice

```text
KB_READER  <  KB_CONTRIBUTOR  <  KB_ADMIN
```

| Role | Capabilities |
| --- | --- |
| `KB_READER` | Chat and retrieval on granted datasets |
| `KB_CONTRIBUTOR` | Reader + upload and parse on granted non-system datasets |
| `KB_ADMIN` | Full catalogue, create datasets, manage assistants and permissions |

Multiple groups resolve to the **highest** role. Grants are the **union** of group grants and
direct user grants; `*` means every dataset.

### 5.2 Scopes

| Scope | Read | Write | Project binding |
| --- | --- | --- | --- |
| `system` | Everyone | Admin only | Not applicable |
| `general` | Grants | Contributor+ on granted datasets | None |
| `project` | Grants | Contributor+ on granted datasets | Required (`project_code`) |

A user who is not in any group but has a direct dataset grant is resolved as `KB_READER`.
This supports one-off reviewers without creating a new group.

### 5.3 Enforcement points

1. **Catalogue filter** — `GET /api/datasets` only returns visible entries.
2. **Request filter** — `resolveVisible` rejects the whole request with `403` if any dataset
   ID is unknown or unauthorised. It fails closed; partial execution is not allowed.
3. **Upload filter** — system datasets are admin-only; otherwise the caller needs
   `KB_CONTRIBUTOR` and a grant.
4. **Project filter** — when all selected datasets belong to the same project, retrieval
   adds a `metadata_condition` on `project_id`.
5. **Assistant binding** — selecting datasets bound to different assistants is rejected,
   because a RAGFlow chat assistant has a fixed dataset binding.

## 6. Data model

```mermaid
erDiagram
    KBX_GROUP ||--o{ KBX_GROUP_MEMBER : contains
    KBX_GROUP ||--o{ KBX_GROUP_DATASET : grants
    KBX_DATASET ||--o{ KBX_GROUP_DATASET : granted_to
    KBX_DATASET ||--o{ KBX_DATASET_USER : direct_grant
    KBX_DATASET ||--o{ KBX_CHAT_SESSION : scopes
    KBX_CHAT_SESSION ||--o{ KBX_CHAT_REFS : caches

    KBX_GROUP {
        string id PK
        string name UK
        string role
        string description
    }
    KBX_GROUP_MEMBER {
        string group_id PK
        string user_code PK
    }
    KBX_GROUP_DATASET {
        string group_id PK
        string dataset_id PK
    }
    KBX_DATASET {
        string id PK
        string name
        string scope
        string project_code
        string assistant_id
    }
    KBX_DATASET_USER {
        string dataset_id PK
        string user_code PK
    }
    KBX_CHAT_SESSION {
        string session_id PK
        string chat_id
        string dataset_ids
        string user_code
        string title
    }
    KBX_CHAT_REFS {
        string session_id PK
        string question_md5 PK
        longtext refs_json
    }
```

Imported from the source business database and kept under the `kbx_` prefix:
`kbx_project`, `kbx_sys_user`, `kbx_project_part`, `kbx_project_member`. The prefix makes the
boundary between RAGFlow's own tables and the control plane explicit.

## 7. RAGFlow integration contracts

| Capability | Endpoint | Notes |
| --- | --- | --- |
| Dataset list | `GET /api/v1/datasets` | Auto-catalogued; unknown → `system` |
| Document upload | `POST /api/v1/datasets/{id}/documents` | Multipart |
| Parse trigger | `POST /api/v1/datasets/{id}/chunks` | Path configurable per RAGFlow version |
| Chat assistant | `POST/PATCH /api/v1/chats` | Created per dataset, settings mirrored |
| Chat completion | `POST /api/v1/chat/completions` | Native, session-aware, SSE |
| Retrieval | `POST /api/v1/retrieval` | Hybrid search + optional rerank |
| AI summary | `POST /api/v1/searches/{id}/completions` | Internal search app |
| Recommendations | `POST /api/v1/chat/recommendation` | Internal app |
| Document image | `GET /api/v1/documents/{doc}/images/{img}` | Proxied, never exposed key |

Error mapping: RAGFlow `401` becomes a `502` with an actionable "check API key" message;
other non-2xx responses are wrapped into the BFF's JSON error envelope. During streaming,
business errors returned as HTTP 200 + JSON are converted into an SSE error frame so the
client can render them consistently.

## 8. Failure modes and guards

| Failure | Behaviour | Guard |
| --- | --- | --- |
| RAGFlow unreachable | API returns `502`; SSE emits an error frame | Health endpoint exposes `mock` flag; edge alerts |
| Invalid API key | `502` with "check API key" | Key rotation runbook |
| Unauthorised dataset in request | `403`, no partial retrieval | Fail-closed `resolveVisible` |
| Dataset deleted in RAGFlow | Disappears from the catalogue | Live list merge; no stale grants |
| Different assistants selected | `400` before RAGFlow call | Assistant uniqueness check |
| Permission DB down | Control-plane reads fail; no silent fallback once a URL is configured | Monitor DB; static seed only when URL is empty |
| BFF restart without DB | In-memory session cache lost | Production requires `KB_DB_URL` |
| Edge buffering breaks SSE | Tokens arrive in one chunk or time out | `proxy_buffering off`; documented in deployment guide |
| Mind-map timeout | Non-streaming endpoint cut at 10 s | Streaming helper + Markdown parser |

## 9. Tradeoffs

- **BFF instead of direct RAGFlow access** — adds a hop and a service to operate, but is the
  only way to keep a tenant key server-side and implement business ACLs.
- **BFF catalogue in addition to RAGFlow** — duplication, but RAGFlow has no place to store
  scope, project binding or business grants.
- **Native sessions instead of OpenAI compatibility** — ties the integration to RAGFlow's
  session semantics, but preserves multi-turn context.
- **Fail-closed authorisation** — a misconfigured dataset becomes inaccessible instead of
  leaking. This is the right default for knowledge containing client or engagement data.
- **Elasticsearch for this deployment** — chosen for the target OS (glibc 2.17). The
  Infinity migration path is documented rather than hidden.

## 10. Source map

| Concern | File |
| --- | --- |
| Identity | [`AuthFilter.java`](../app/kb-assistant/server/src/main/java/com/kbdemo/kbassistant/auth/AuthFilter.java) |
| Permission rules | [`PermissionService.java`](../app/kb-assistant/server/src/main/java/com/kbdemo/kbassistant/permission/PermissionService.java) |
| Visibility enforcement | [`DatasetService.java`](../app/kb-assistant/server/src/main/java/com/kbdemo/kbassistant/service/DatasetService.java) |
| Chat + assistant checks | [`ChatController.java`](../app/kb-assistant/server/src/main/java/com/kbdemo/kbassistant/api/ChatController.java) |
| RAGFlow client | [`HttpRagflowGateway.java`](../app/kb-assistant/server/src/main/java/com/kbdemo/kbassistant/ragflow/HttpRagflowGateway.java) |
| Image proxy | [`ImageController.java`](../app/kb-assistant/server/src/main/java/com/kbdemo/kbassistant/api/ImageController.java) |
| Session + citation cache | [`SessionService.java`](../app/kb-assistant/server/src/main/java/com/kbdemo/kbassistant/session/SessionService.java) |
| Search normalisation | [`SearchService.java`](../app/kb-assistant/server/src/main/java/com/kbdemo/kbassistant/service/SearchService.java) |
| Widget and rendering | [`Widget.tsx`](../app/kb-assistant/web/src/Widget.tsx) |
| Permission matrix UI | [`AdminPage.tsx`](../app/kb-assistant/web/src/AdminPage.tsx) |
