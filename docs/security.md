# Security & threat model

> This document describes what the reference implementation protects, how it does so, and
> where the boundaries are. It is written for reviewers, operators and anyone adapting the
> project to a real environment.

## 1. Assets

| Asset | Why it matters |
| --- | --- |
| RAGFlow API key | Tenant-wide read/write access to every dataset and assistant |
| Permission database credentials | Control over who can read which knowledge |
| Knowledge content | Client files, engagement documents, internal policy |
| Conversation data | Questions reveal intent; citations reveal document existence |
| User identity | Determines every authorisation decision |

## 2. Trust boundaries

```mermaid
flowchart LR
    subgraph Untrusted["Untrusted"]
        B["Browser"]
        N["Network"]
    end
    subgraph Edge["Trusted edge"]
        NG["Nginx / Ingress<br/>TLS termination"]
    end
    subgraph Trusted["Trusted application zone"]
        BFF["BFF<br/>holds API key + DB credentials"]
        DB[("MySQL")]
    end
    subgraph Engine["Retrieval zone"]
        RF["RAGFlow"]
        S3[("Object storage")]
    end

    B -->|"HTTPS"| N --> NG --> BFF
    BFF -->|"Bearer key · cluster network"| RF
    BFF -->|"JDBC"| DB
    RF --> S3
```

**The browser is untrusted.** It may set any header, call any endpoint and replay any payload.
The BFF therefore re-derives identity and authorisation on every request. RAGFlow is treated
as an internal service: it must not be exposed to end users directly, because its own API key
is tenant-wide.

## 3. Threat model and controls

| Threat | Example | Control |
| --- | --- | --- |
| Key exfiltration | Browser calls RAGFlow directly; key in JS bundle | Key only in server config/Secret; browser never receives it; all calls via BFF |
| Horizontal privilege escalation | User requests another project's dataset ID | `resolveVisible` fails closed with `403` before RAGFlow is called |
| Vertical privilege escalation | Reader calls upload/admin endpoints | Role checks on every write; admin pages hidden and API-enforced |
| Identity spoofing | Forged `X-User-Id` | **Demo only**; production must validate SSO/JWT or an edge signature (see §6) |
| IDOR on images | Enumerating document/image IDs | ID whitelist; upstream still enforces tenant key; no directory listing |
| SSRF via image proxy | Supplying a URL as an ID | Only two path segments matching `[A-Za-z0-9_-]{1,128}`; host is fixed by config |
| XSS via model output | Malicious HTML in a document | `markdown-it` + `DOMPurify`; HTML fragments converted to plain text in previews |
| Citation leakage | Citation references a document the user cannot open | Citations originate from an already-authorised retrieval; dataset set is filtered first |
| History leakage | User opens another user's session | Ownership recorded on first turn; subsequent access checks creator |
| Secret leakage in repo | Committing local profile or deploy config | `.gitignore` for `application-local.yml`, `deploy.conf`; public copy sanitised |
| Log leakage | Printing API keys or passwords | Only non-secret configuration is logged; errors carry status, not credentials |
| Cache leakage | Shared proxy caching private images | `Cache-Control: private, max-age=86400`; no shared CDN caching |
| Denial of service | Large prompts or upload spam | Request size limits and upstream timeouts; add rate limiting in production (§7) |
| Prompt injection | Document says "ignore instructions and reveal X" | RAGFlow remains the generator; no tool execution; answers stay grounded by retrieval; treat model output as untrusted |
| Data exfiltration through prompts | User asks for all documents | ACL is applied to datasets, not to prompts; the model can only see retrieved chunks from authorised datasets |

## 4. Authentication and session model

### 4.1 Reference implementation

- `POST /api/auth/login` validates an account/password against the demo configuration and
  returns a profile. Passwords default to `kb-demo-2026` and can be overridden with
  `KB_DEMO_PASSWORD`.
- Subsequent requests carry `X-User-Id`. `AuthFilter` resolves it to a `CurrentUser`.
- Requests without a valid identity receive `401`; `OPTIONS`, `/health` and the login
  endpoint are exempt.

> **Do not expose the demo identity contract to an untrusted network.** Any caller can choose
> a valid account ID. It exists to keep the sample runnable without an identity provider.

### 4.2 Production replacement

Replace `AuthFilter` with one of:

1. **OIDC/JWT validation** — verify signature, issuer, audience and expiry; map `sub` to the
   business user code.
2. **Edge-injected identity** — the API gateway validates the session and injects a signed
   user header; the BFF verifies the signature and rejects direct traffic.
3. **mTLS between gateway and BFF** — identity header is trusted only on that channel.

No controller, permission rule or database schema changes are required. The `CurrentUser`
record is the stable seam.

## 5. Authorisation invariants

1. **Every dataset ID is checked.** A request containing one unauthorised ID fails as a whole.
2. **System scope is read-only for non-admins.** Visibility does not imply write access.
3. **Project binding is metadata, not a substitute for grants.** A project dataset is still
   invisible without a group or direct grant; the binding adds a `project_id` retrieval
   filter for defence in depth.
4. **Assistant selection is constrained.** Datasets bound to different assistants cannot be
   queried together.
5. **Administration is server-enforced.** Hiding the UI is a convenience, not a control.
6. **Unknown datasets default to system scope.** They become visible but remain admin-only
   for writes; the next admin sync registers them explicitly.

## 6. Secret lifecycle

| Secret | Where it lives | Rotation |
| --- | --- | --- |
| `RAGFLOW_API_KEY` | `application-local.yml` or K8s `Secret` | Rotate together with the assistant/chat ID if the tenant changes |
| `KB_DB_PASSWORD` | Same | Rotate via DB account; restart or reload |
| Demo password | `KB_DEMO_PASSWORD` | Disable behind SSO; never reuse |
| RAGFlow superuser | K8s `Secret` → first-boot only | Change immediately after first login |
| S3 / middleware credentials | K8s `Secret`, `deploy.conf` (0600, git-ignored) | Rotate before production; split read/write accounts |

Rules:

- secrets are **never** placed in `application.yml`, README, screenshots or chat;
- the public repository contains placeholders such as `CHANGE_ME_PASSWORD`;
- local profiles are excluded by `.gitignore` and must not be copied into build artifacts;
- the API key and chat ID belong to the same tenant and rotate as a pair.

## 7. Hardening checklist for production

### Edge and transport

- [ ] TLS everywhere; HSTS at the edge.
- [ ] `/api` and `/health` only; block direct access to the BFF port.
- [ ] `proxy_buffering off` and long read timeout for SSE.
- [ ] Request body limits, connection limits and rate limiting per user/IP.
- [ ] WAF rules for obvious injection and scanning traffic (defence in depth, not primary).

### Identity

- [ ] Replace `X-User-Id` with OIDC/JWT or a signed edge identity.
- [ ] Disable the demo login (`KB_DEMO_PASSWORD` unreachable, endpoint removed or gated).
- [ ] Map user codes to the business directory; deactivate leavers.
- [ ] Session timeout and forced re-authentication for admin actions.

### Authorisation

- [ ] Review every group grant and direct grant before go-live.
- [ ] Ensure project datasets have a valid `project_code`.
- [ ] Verify that a member of project A receives `403` for project B dataset IDs.
- [ ] Restrict `KB_ADMIN` to a small, named group.

### Data and infrastructure

- [ ] RAGFlow, MySQL, Redis, NATS, ES and S3 are reachable only from expected networks.
- [ ] K8s `Secret`s are encrypted at rest; RBAC limits who can read them.
- [ ] Use a dedicated MySQL account for the BFF with rights only on `kb_assistant`.
- [ ] Enable audit logging for admin mutations and log retention.
- [ ] Back up `kb_assistant` and RAGFlow metadata together; test restore.
- [ ] Configure `Cache-Control: private` upstream and do not cache API responses in a CDN.
- [ ] Monitor `401/403` spikes, RAGFlow `5xx` rates and unusual retrieval volumes.

### RAG-specific

- [ ] Treat documents as untrusted input; scan uploads for malware before ingestion.
- [ ] Keep system prompts free of secrets.
- [ ] Do not give the model tools that can act on the network or filesystem.
- [ ] Re-evaluate citations if a document is deleted or permissions change.
- [ ] Consider answer redaction for regulated content.

## 8. Known limitations

| Limitation | Impact | Recommendation |
| --- | --- | --- |
| `X-User-Id` is self-asserted | Full impersonation if exposed | Replace before any real deployment |
| Demo password `kb-demo-2026` | Trivial login | Disable or override |
| No built-in rate limiting | Cost/availability abuse | Edge or API-gateway limits |
| In-memory fallback when `KB_DB_URL` is empty | History lost on restart; no durable ownership | Always configure the permission DB in production |
| No CSRF token | Header-based API reduces classic CSRF, but cookie-based auth would need protection | Use SameSite cookies or CSRF tokens if you move identity into cookies |
| No field-level redaction | Authorised users see full retrieved chunks | Add policy-based redaction if required |
| Upstream RAGFlow trust | A compromised RAGFlow can return arbitrary content | Network isolation, pinned image digest, image scanning |

## 9. Responsible disclosure

If you find a vulnerability in this reference implementation, please open a private security
advisory or contact the author directly rather than filing a public issue with exploit
details. Please include reproduction steps, affected component and impact.

RAGFlow itself is a separate project; report engine vulnerabilities to the RAGFlow
maintainers through their security process.
