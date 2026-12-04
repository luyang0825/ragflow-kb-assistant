# Application deployment guide

> Deploying the KB Assistant BFF and web bundle into a real environment.

## 1. Topology

```text
                    HTTPS
Client ─────────────────────────► Nginx / Ingress
                                     ├── /            static web bundle
                                     ├── /api/*       → BFF :8080
                                     └── /health      → BFF :8080

BFF ─────────────────────────────► RAGFlow service :9380   (cluster / private network)
BFF ─────────────────────────────► MySQL (kb_assistant)    (optional but recommended)
```

- One public origin. No CORS in production; `CORS` in the sample only serves local Vite.
- The BFF is **stateful only for the in-memory fallback**. With `KB_DB_URL` configured,
  sessions and citations persist in MySQL.
- The web bundle is static; it can be served by Nginx, an object store or a CDN.

## 2. Prerequisites

| Component | Version / notes |
| --- | --- |
| JDK | 21+ (the project targets Java 21) |
| Maven | 3.9+ |
| Node.js | 18+ (build machine only) |
| MySQL | 8.0+ for the `kb_assistant` permission database (optional for evaluation) |
| RAGFlow | v1.0.0 API reachable from the BFF |
| Edge | Nginx or an Ingress controller with SSE support |

## 3. Build

```bash
# BFF
cd app/kb-assistant/server
mvn -DskipTests package
# → target/kb-assistant-server-0.1.0.jar

# Web
cd ../web
npm ci
npm run build
# → dist/
```

The web build uses the site root (`/assets/...`). If you host it under a sub-path, set the
Vite `base` option and rebuild.

## 4. Configuration

### 4.1 Local profile (recommended)

```bash
cd app/kb-assistant/server
cp config/application-local.example.yml config/application-local.yml
chmod 600 config/application-local.yml
```

Fill in:

| Setting | Meaning |
| --- | --- |
| `ragflow.base-url` | RAGFlow API base, e.g. `http://ragflow.ragflow.svc.cluster.local:9380` |
| `ragflow.api-key` | Tenant API key; **never** commit |
| `ragflow.default-assistant-id` | Fallback assistant (optional if every dataset has one) |
| `ragflow.search-app-name` / `helper-chat-name` | Internal apps for AI summary / mind map (auto-created) |
| `kb.db.url/username/password` | Permission database; omit to use the YAML seed |
| `kb.demo-password` | Change before any shared environment |

Run from a directory where `config/application-local.yml` is visible:

```bash
java -jar target/kb-assistant-server-0.1.0.jar --spring.profiles.active=local
```

### 4.2 Environment variables (containers)

| Variable | Required | Notes |
| --- | --- | --- |
| `RAGFLOW_BASE_URL` | Yes | Internal service URL |
| `RAGFLOW_API_KEY` | Yes | From a K8s `Secret` |
| `RAGFLOW_DEFAULT_ASSISTANT_ID` | Optional | Fallback assistant |
| `RAGFLOW_MOCK` | No | `false` in production |
| `KB_DB_URL` / `KB_DB_USERNAME` / `KB_DB_PASSWORD` | Recommended | Enables durable permissions and history |
| `KB_DEMO_PASSWORD` | Recommended | Override the demo password; disable behind SSO |
| `KB_CHAT_MAX_SESSIONS` | No | Default 10 |
| `PORT` | No | Default 8080 |

Environment variables take precedence over the YAML profile.

### 4.3 API key and assistant coupling

The RAGFlow API key and the chat assistant (`chat_id`) belong to the same tenant. Rotate
them as a pair. A dataset can only be bound to an assistant if it contains at least one
parsed document.

## 5. Permission database (optional)

The BFF can start with the static seed in `application.yml`. For durable permissions,
sessions and citation replay, create a MySQL database and run the migration:

```bash
export SRC_HOST=... SRC_PORT=3306 SRC_DB=... SRC_USER=... SRC_PASSWORD=...
export DST_HOST=... DST_PORT=3306 DST_DB=kb_assistant DST_USER=... DST_PASSWORD=...

python app/kb-assistant/scripts/migrate_kbx.py --with-seed
```

The script:

- imports project, person and membership tables under the `kbx_` prefix;
- creates the permission, session and citation tables;
- is idempotent for permission tables and seeds;
- takes credentials from environment variables only.

Once `kb.db.url` is set, the YAML seed is no longer used. If the database is down, the BFF
does **not** silently fall back to the seed; this avoids granting unintended access.

## 6. Edge configuration

```nginx
server {
    listen 443 ssl http2;
    server_name kb.example.com;

    root /opt/kb-assistant/web;
    index index.html;

    # SPA routes
    location / {
        try_files $uri $uri/ /index.html;
    }

    # API + SSE
    location /api/ {
        proxy_pass http://kb-assistant-bff:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;

        # Identity: the demo contract is X-User-Id. In production, inject a
        # signed identity here or replace the BFF AuthFilter with OIDC/JWT.
        proxy_set_header X-User-Id $http_x_user_id;

        # SSE must not be buffered or cached
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        add_header X-Accel-Buffering no;

        # Do not gzip event streams
        gzip off;
    }

    location = /health {
        proxy_pass http://kb-assistant-bff:8080/health;
    }
}
```

Notes:

- `proxy_buffering off` is mandatory. Without it, tokens may arrive only when the stream
  closes, or the request may time out.
- Keep the request body limit below the BFF's 50 MB multipart limit.
- Terminate TLS at the edge; the BFF itself speaks HTTP inside the trusted network.

## 7. Run with systemd (VM / bare metal)

```ini
# /etc/systemd/system/kb-assistant.service
[Unit]
Description=KB Assistant BFF
After=network.target

[Service]
User=kbdemo
WorkingDirectory=/opt/kb-assistant/server
ExecStart=/usr/lib/jvm/java-21/bin/java -Xms512m -Xmx1g \
  -jar /opt/kb-assistant/server/kb-assistant-server-0.1.0.jar \
  --spring.profiles.active=local
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```bash
chown -R kbdemo:kbdemo /opt/kb-assistant
chmod 600 /opt/kb-assistant/server/config/application-local.yml
systemctl daemon-reload
systemctl enable --now kb-assistant
```

## 8. Verification checklist

| Check | Expected |
| --- | --- |
| `GET /health` | `{"status":"ok","mock":false}` |
| Login with a valid account | `200` + profile |
| Login with a bad account | `401` |
| `GET /api/datasets` | Only visible datasets |
| Request with a foreign dataset ID | `403` before any RAGFlow call |
| Chat | SSE tokens; final usage/reference frame |
| Citation image | `200 image/*`, `Cache-Control: private` |
| History | Session appears after first turn; citations replayed |
| Admin endpoint as non-admin | `403` |
| Edge buffering | Tokens visible incrementally, not in one burst |

## 9. Upgrade and rollback

1. Back up `application-local.yml`, the current jar and the `kb_assistant` database.
2. Build or receive the new jar and web bundle.
3. Drain traffic or deploy a second replica behind the edge.
4. Replace the jar and static files; restart.
5. Run the verification checklist, especially chat streaming and image citations.
6. Keep the previous jar and bundle until the new version has served real traffic.

Database migrations are additive and idempotent; still take a backup before running them.

## 10. Capacity guidance

| Component | Starting point |
| --- | --- |
| BFF | 2 vCPU, 2–4 GB RAM, 1–2 replicas |
| Static web | negligible; cache at the edge |
| MySQL | small instance; the control plane stores metadata, not documents |
| RAGFlow | size for parsing and embedding; see the RAGFlow blueprint |

The BFF is I/O-bound: most of its time is spent streaming RAGFlow responses. Scale replicas
horizontally; with the database configured, no sticky sessions are required.

## 11. Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `401 未知用户或无角色` | Missing/invalid `X-User-Id`; user not in DB/groups | Check identity; add group membership or direct grant |
| `403 知识库不存在或无权访问` | Dataset not visible to the caller | Review grants, scope and project binding |
| `502` with "check API key" | Wrong/expired RAGFlow key | Rotate key and matching assistant |
| Chat answers "未配置对话助手" | Dataset has no assistant | Create/bind an assistant in the admin page |
| Selecting two datasets fails | Different assistants | Query them separately or bind the same assistant |
| Tokens arrive all at once | Edge buffering | `proxy_buffering off`; verify `X-Accel-Buffering: no` |
| Images blank | BFF cannot reach RAGFlow; ID invalid | Check BFF logs, key tenant, document ID |
| History disappears after restart | No `KB_DB_URL` | Configure the permission database |
| Admin page empty | RAGFlow unreachable; no DB | Check `/health`, network and DB |
| PDF/image citation 404 | Document image no longer exists | Re-parse the document; verify RAGFlow storage |

For RAGFlow-side failures, see [deployment-ragflow.md](deployment-ragflow.md).
