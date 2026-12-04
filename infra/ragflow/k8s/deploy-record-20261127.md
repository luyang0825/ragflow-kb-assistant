# RAGFlow Go v1.0.0 部署实施记录（2026-11-27）

本文记录本公司环境（Harbor + KubeSphere + 裸机中间件）的一次完整上线：
镜像如何进入 Harbor、容器启动时读取哪些配置文件、K8s 资源如何在 KubeSphere
控制台逐步创建、配置如何注入、如何验证，以及过程中遇到的全部问题和处理方式。
通用脚本步骤见 [scripts/deploy/k8s-deploy.md](../scripts/deploy/k8s-deploy.md)。

文中不包含任何口令 / AK / SK：凭据只存在于 `k8s/secret.yaml`（私有仓库）
和 `scripts/deploy/deploy.conf`（已 gitignore，600 权限）。

## 1. 环境与拓扑

| 组件 | 地址 / 标识 | 说明 |
| --- | --- | --- |
| Harbor | `harbor.example.com` | 目标项目 `ragflow`；另有 Docker Hub 代理项目 `docker`、`library` |
| 应用镜像 | `harbor.example.com/ragflow/ragflow:v1.0.0` | linux/amd64 单平台 OCI 镜像 |
| 镜像 Digest | `sha256:REPLACE_WITH_IMAGE_DIGEST` | 与上游 amd64 镜像一致 |
| K8s / KubeSphere | 项目 `ragflow` | 本次实际部署位置 |
| MySQL | `192.0.2.12:3306`，库 `rag_flow`，用户 `rag` | 外部实例，已提前建库授权 |
| 缓存（Redis 7.2） | `198.51.100.11:6379`，db 1 | RAGFlow 配置段名固定为 `kvrocks`，协议为 Redis |
| 消息队列（NATS 2.11） | `198.51.100.11:4222` | JetStream，无认证，靠防火墙限制来源 |
| Elasticsearch 8.17.3 | `http://198.51.100.11:9200`，用户 `elastic` | 内网 HTTP，未开 TLS |
| S3 兼容存储 | `http://s3.example.com:8060` | 桶 `kb-artifacts`，前缀 `ragflow-storage`，region `us-east-1` |
| 引擎配置 | `DOC_ENGINE=elasticsearch`、`STORAGE_IMPL=s3` | 必须与 service_conf 模板中的 `doc_engine` / `storage_engine` 一致 |

中间件由 `scripts/deploy/install-all.sh` 在 CentOS 7 裸机上以 systemd 部署；
MySQL 为外置实例。应用侧只需要 K8s 清单，不依赖中间件机器上的 Docker。

网络要求（已放行）：

- K8s 节点 → MySQL `192.0.2.12:3306`、Redis `198.51.100.11:6379`、
  NATS `198.51.100.11:4222`、ES `198.51.100.11:9200`、S3 `s3.example.com:8060`；
- K8s 节点 → Harbor（镜像拉取）。

## 2. 镜像入库（Harbor）

**本次部署的镜像是上游原版，按需现拉取，未使用本仓库源码构建。**
上游 `infiniflow/ragflow:v1.0.0` 由 Harbor 的 Docker Hub 代理项目 `docker`
在首次请求时拉取并缓存，再用 `crane` 原样复制到 `ragflow` 项目。
镜像里已经内置 Go 服务端、前端 dist、DeepDoc 模型、cl100k/tokenizer 资源，
本仓库只提供 K8s 清单和部署脚本，源码没有参与构建。

### 2.1 为什么不在服务器上 docker push

推镜像服务器（CentOS 7，老版本 Docker）遇到两个问题：

1. **Docker Hub 直连超时**：
   ```text
   Get "https://registry-1.docker.io/v2/": net/http: request canceled ...
   Client.Timeout exceeded
   ```
   改走 Harbor 的 Docker Hub 代理缓存
   `harbor.example.com/docker/infiniflow/ragflow:v1.0.0`
   （Harbor 服务端去拉取上游并缓存，manifest 请求返回 200）。

2. **老 Docker daemon 解析不了 OCI 镜像**：
   ```text
   Error response from daemon: mediaType in manifest list should be
   'application/vnd.docker.distribution.manifest.list.v2+json' not
   'application/vnd.oci.image.index.v1+json'
   ```
   `infiniflow/ragflow:v1.0.0` 在上游是 OCI image index（amd64+arm64），
   子 manifest 也是 OCI 格式；CentOS 7 时代的 Docker 只认 Docker media type。
   注意：**这只影响推镜像的旧 Docker，不影响 K8s**——节点 containerd
   拉取 OCI 镜像完全正常。

### 2.2 用 crane 在 Harbor 内部复制（本次采用）

`crane`（go-containerregistry）做 registry → registry 复制，不经过任何
Docker daemon，blob 在 Harbor 内部直接 mount/复制。在能访问 Harbor 的
外网机器（本次为 Windows，crane v0.22.1）执行：

```bash
crane auth login harbor.example.com -u "$HARBOR_USER" --password-stdin
crane copy --platform linux/amd64 \
  harbor.example.com/docker/infiniflow/ragflow:v1.0.0 \
  harbor.example.com/ragflow/ragflow:v1.0.0
```

结果：

- 目标镜像 `harbor.example.com/ragflow/ragflow:v1.0.0`；
- Digest `sha256:REPLACE_WITH_IMAGE_DIGEST`，
  与上游 linux/amd64 子 manifest 完全一致——即镜像内容与上游原版逐层相同；
- 从镜像配置确认：`WorkingDir=/ragflow`、`Entrypoint=["./entrypoint.sh"]`，
  没有本地构建层。

### 2.3 重试与注意

第一次复制中途被网络打断：

```text
Error: Patch "https://harbor.example.com/v2/ragflow/ragflow/blobs/uploads/...":
error verifying size; got 46603615, want 134266110
```

直接**重跑同一条命令**即可：已上传的 blob 会显示 `existing blob` /
`mounted blob` 并跳过，本次重试一次成功。两个经验：

- crane 复制是幂等的，失败重试不会重复传已完成的层；
- 脚本里不要把 crane 输出用 `| tail` / `| head` 截断——管道的退出码会
  掩盖 crane 的真实失败（第一次失败曾被误判为成功）。

### 2.4 其它备用路径（本次未使用）

- 更新版 Docker（≥ 23）机器上执行 `bash scripts/deploy/k8s-deploy.sh push`；
- 完全离线：`IMAGE_TAR=/path/ragflow-v1.0.0.tar bash scripts/deploy/k8s-deploy.sh push`。

## 3. K8s 配置步骤（KubeSphere 控制台，本次实际执行）

### 3.0 前置检查

1. 已有项目 **`ragflow`**，当前账号有项目管理员权限
   （本次直接部署在业务项目里，没有新建 `ragflow` 命名空间）。
2. 项目已启用**网关**（应用路由依赖 `ingressClassName: nginx`）。
3. 镜像已推入 Harbor（第 2 节完成）。
4. 镜像拉取凭据二选一：
   - 项目「配置中心 → 镜像仓库」里把 `harbor.example.com` 设为默认，
     Pod 自动注入凭据；
   - 或手工创建 `harbor-secret`（Deployment 的 `imagePullSecrets` 已引用）。
5. 能打开控制台左侧「配置」「应用负载」菜单。

### 3.1 统一命名空间

仓库清单默认写的是 `namespace: ragflow`，控制台创建时**每一份 YAML 的
`metadata.namespace` 都要改成 `ragflow`**，否则报：

```text
BadRequest: the namespace of the provided object does not match the namespace sent on the request
```

可以逐份手改，也可以在部署机批量改后再复制：

```bash
sed -i 's/namespace: ragflow/namespace: ragflow/' k8s/*.yaml
```

注意：`k8s/kustomization.yaml` 里仍然是 `namespace: ragflow`，并且会创建
`ragflow` 命名空间；那是给 `kubectl apply -k` 路径用的。控制台路径**不需要**
导入 `namespace.yaml` 和 `kustomization.yaml`，两种路径不要混用。

### 3.2 第 1 步：创建 Secret `ragflow-credentials`

1. 左侧 **配置 → 保密字典 → 创建**；
2. 弹窗右上切到 **编辑 YAML**；
3. 粘贴 `k8s/secret.yaml` 内容，确认第 5 行已改为
   `namespace: ragflow`；
4. 点「创建」，列表出现 `ragflow-credentials` 即成功。

Key 清单（值只在 secret 里，本文不记录）：

| Key | 用途 |
| --- | --- |
| `MYSQL_PASSWORD` | MySQL `rag` 用户口令 |
| `REDIS_PASSWORD` | Redis 口令（模板 `kvrocks.password`） |
| `ELASTIC_PASSWORD` | ES `elastic` 用户口令 |
| `ACCESS_KEY` / `SECRET_KEY` | S3 凭据（注意不是 `S3_` 前缀） |
| `DEFAULT_SUPERUSER_EMAIL` | 首个超管邮箱 `admin@example.com` |
| `DEFAULT_SUPERUSER_PASSWORD` | 首个超管初始口令，上线后必须修改 |

注意：这是**保密字典**页面，只能建 Secret；贴 ConfigMap 会因 kind 不匹配
而点「创建」没反应。

### 3.3 第 2 步：创建 ConfigMap `ragflow-env`

1. 左侧 **配置 → 配置字典 → 创建**（不是保密字典）；
2. 切到 **编辑 YAML**；
3. 粘贴 `k8s/configmap-env.yaml`，确认 namespace 已改；
4. 「创建」，列表出现 `ragflow-env`。

Key 清单（19 个）：

`DOC_ENGINE`、`STORAGE_IMPL`、`TZ`、`MYSQL_HOST/PORT/USER/DBNAME`、
`KVROCKS_HOST/PORT/USERNAME`、`NATS_HOST/PORT`、`ES_HOST/PORT/USER`、
`S3_ENDPOINT/REGION/BUCKET/PREFIX_PATH`。

- `DOC_ENGINE` 必须与模板 `general.doc_engine` 一致（本次均为 `elasticsearch`）；
- `STORAGE_IMPL` 必须与 `general.storage_engine` 一致（本次均为 `s3`），
  不一致启动即报错；
- 中间件换服务器时只改 `KVROCKS_HOST`、`NATS_HOST`、`ES_HOST` 三处
  （MySQL 在 `192.0.2.12`，单独改 `MYSQL_HOST`）。

### 3.4 第 3 步：创建 ConfigMap `ragflow-service-conf`

1. 同 3.3 入口：**配置字典 → 创建 → 编辑 YAML**；
2. 粘贴 `k8s/configmap-service-conf.yaml`（内容较长，注意不要截断）；
3. 「创建」，列表出现 `ragflow-service-conf`。

验证：点开该配置字典，应只有一个 key `service_conf.yaml.template`，
值以 `general:` 开头、以 `log:` 段结尾。关键字段：

- `mysql`：`name/user/password/host/port`，`max_connections: 900`，
  `max_allowed_packet: 536870912`（与 MySQL 服务器 512MB 配置一致）；
- `s3`：字段名是 `region_name`（不是 `region`），
  `signature_version: v4`、`addressing_style: path`；
- `es`：`hosts: http://${ES_HOST:-198.51.100.11}:${ES_PORT:-9200}`，
  模板默认值已指向当前中间件 IP；
- `kvrocks`：`db: 1`，实际连的是 Redis；
- `nats`：host/port 无认证；
- `general`：`cache_engine: redis`、`queue_engine: nats`。

### 3.5 第 4 步：更新 Deployment `ragflow`

本次环境里 Deployment 已提前用控制台建过（当时是默认配置，Pod 起不来），
所以是**更新**而不是新建：

1. 左侧 **应用负载 → 工作负载**，找到 `ragflow`；
2. 行尾 **⋮ → 编辑 YAML**（Deployment 的编辑器只接受 Deployment）；
3. 用 `k8s/deployment.yaml` 的内容整段替换（namespace 已改）；
4. 点「更新/保存」，控制台生成新的 ReplicaSet（本次为
   `ragflow-77f754f8b8`）。

如果是从零新建：**应用负载 → 工作负载 → 创建 → 编辑 YAML** → 粘贴
`deployment.yaml` → 创建。

必须核对的关键字段：

| 字段 | 值 |
| --- | --- |
| `image` | `harbor.example.com/ragflow/ragflow:v1.0.0` |
| `args` | `--enable-adminserver`、`--init-superuser` |
| `envFrom` | ConfigMap `ragflow-env` + Secret `ragflow-credentials` 两个引用都要在 |
| `volumes/volumeMounts` | `ragflow-service-conf` 的 `service_conf.yaml.template` 挂到 `/ragflow/conf/service_conf.yaml.template`（subPath 同名） |
| 日志卷 | emptyDir 挂 `/ragflow/logs` |
| `imagePullSecrets` | `harbor-secret`（或项目默认镜像仓库等效） |
| 端口 | 80 / 9380 / 9381 |
| 探针 | `/health`@9380，liveness 初始延迟 60s，readiness 初始延迟 30s |
| 资源 | requests 2 CPU/4Gi，limits 8 CPU/16Gi |
| 策略 | `replicas: 1`、`Recreate` |

保存后的状态解读：

- 出现「可用=False / 未达到最小可用副本数量」+「ReplicaSet ... is progressing」
  → Recreate 更新的正常中间态，旧 Pod 已删、新 Pod 在启动，继续等；
- Pod `CreateContainerConfigError` → `ragflow-env`/`ragflow-credentials`
  没建或不在本项目；
- Pod `ImagePullBackOff` → 镜像不在 Harbor 或拉取凭据缺失；
- Pod CrashLoop 且日志里是 `mysql`、`es01` 等默认主机名 → envFrom 或
  service-conf 挂载没生效，回上表逐项核对。

### 3.6 第 5 步：创建 Service `ragflow`

1. 左侧 **应用负载 → 服务 → 创建 → 编辑 YAML**；
2. 粘贴 `k8s/service.yaml`（namespace 已改）；
3. 「创建」。

验证：类型 `ClusterIP`，端口 80（http-web）/ 9380（http-api）/
9381（http-admin），selector 为 `app.kubernetes.io/name=ragflow` +
`app.kubernetes.io/component=server`；Pod 就绪后端点上应出现 Pod IP。

### 3.7 第 6 步：创建 Ingress `ragflow`

1. 左侧 **应用负载 → 应用路由 → 创建 → 编辑 YAML**；
2. 粘贴 `k8s/ingress.yaml`（namespace 已改）；
3. 「创建」。

验证：`ingressClassName: nginx`，host `ragflow.example.com`（占位），
规则 `/` Prefix → Service `ragflow:80`（前端页面）。域名未定时，
先在本机 hosts 里加 `<网关入口IP> ragflow.example.com` 访问验证；
正式域名确定后只改 host（需要 HTTPS 再加 `tls` 段）。

### 3.8 导入顺序速查

| 顺序 | 资源 | 控制台路径 | 文件 |
| --- | --- | --- | --- |
| 1 | Secret `ragflow-credentials` | 配置 → 保密字典 | `k8s/secret.yaml` |
| 2 | ConfigMap `ragflow-env` | 配置 → 配置字典 | `k8s/configmap-env.yaml` |
| 3 | ConfigMap `ragflow-service-conf` | 配置 → 配置字典 | `k8s/configmap-service-conf.yaml` |
| 4 | Deployment `ragflow` | 应用负载 → 工作负载 → ⋮ → 编辑 YAML | `k8s/deployment.yaml` |
| 5 | Service `ragflow` | 应用负载 → 服务 | `k8s/service.yaml` |
| 6 | Ingress `ragflow` | 应用负载 → 应用路由 | `k8s/ingress.yaml` |

### 3.9 控制台操作踩坑（均已在本次解决）

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `BadRequest: ConfigMap in version "v1" cannot be handled as a Deployment: converting (v1.ConfigMap) to (apps.Deployment): unknown conversion` | 把 ConfigMap YAML 贴进了 Deployment 的「编辑 YAML」 | ConfigMap 走「配置 → 配置字典」新建；Deployment 编辑器只接受 Deployment |
| `Invalid Deployment.apps "": metadata.name Required ... containers Required` | 把 Secret YAML 贴进了「创建部署」向导 | Secret 走「配置 → 保密字典」 |
| `BadRequest: the namespace of the provided object does not match the namespace sent on the request` | YAML 里 `namespace: ragflow` 与项目 `ragflow` 不一致 | 改成项目名（见 3.1） |
| 在「保密字典」页贴 ConfigMap 点创建没反应 | kind 与向导不匹配，静默失败 | ConfigMap 必须去「配置字典」页 |
| Pod CrashLoop，日志显示默认主机名（`mysql`、`es01:9200`、`kvrocks:6379`）并报 `dial tcp: lookup mysql on 169.254.25.10:53: no such host` | Deployment 未挂 `envFrom` / 模板（用了镜像内默认配置） | 按 3.5 核对并补全后新 ReplicaSet 启动 |
| Deployment 显示 `可用=False，未达到最小可用副本数量`，同时 `ReplicaSet ... is progressing` | Recreate 更新中：旧 Pod 已删、新 Pod 未就绪 | 正常过程，等迁移/启动完成；持续不恢复再看 Pod 日志 |
| `k8s-deploy.sh secret` 报 `ERROR: 需要 kubectl` | 该机只是 Docker 主机，没有安装 kubectl | 改用 KubeSphere 控制台创建 Secret |

## 4. 镜像内配置文件与配置注入机制

### 4.1 容器启动实际读取的文件（从镜像配置确认）

镜像 `WorkingDir=/ragflow`、`Entrypoint=["./entrypoint.sh"]`（由 `crane config`
直接读取镜像配置确认）。下表涉及的文件与行为已从 Harbor 镜像层实际抽取核对：
`entrypoint.sh`、`conf/service_conf.yaml.template`、`/etc/nginx/nginx.conf`、
`/etc/nginx/proxy.conf`、`/etc/nginx/conf.d/ragflow.conf` 与仓库内同名文件
逐字一致（仅 CRLF/LF 换行差异）。启动流程：

1. 打印 `/ragflow/VERSION` 版本；
2. 删除旧的 `/ragflow/conf/service_conf.yaml`，用
   `/ragflow/conf/service_conf.yaml.template` 重新渲染生成；
3. 执行 `bin/ragflow_server --migrate` 跑数据库迁移；
4. 按参数拉起各进程：`--admin`（9381，本次开启）、
   `--api`（9380 + nginx 80）、`--syncer`、`--ingestor`（默认各 1 个）。

| 文件 / 项 | 作用 | 本次来源 |
| --- | --- | --- |
| `/ragflow/entrypoint.sh` | 入口脚本：渲染配置、跑迁移、拉起进程 | 镜像内置（上游原版） |
| `/ragflow/conf/service_conf.yaml.template` | 配置模板，含 `${VAR}` / `${VAR:-默认值}` 占位 | 镜像内置，本次被 ConfigMap **同路径覆盖挂载** |
| `/ragflow/conf/service_conf.yaml` | 渲染产物，Go 服务真正读取的配置 | entrypoint 每次启动重新生成 |
| `/ragflow/VERSION` | 启动日志里的版本号 | 镜像内置 |
| `/etc/nginx/nginx.conf`、`/etc/nginx/proxy.conf`、`/etc/nginx/conf.d/ragflow.conf` | nginx 主配置与站点：80 端口托管 `/ragflow/web/dist` 前端，`/api/v1` → `127.0.0.1:9380`，`/api/v1/admin` → `127.0.0.1:9381` | 镜像内置，本次未做任何定制 |
| `/ragflow/web/dist` | 前端静态文件 | 镜像内置 |
| `/ragflow/logs` | 应用日志目录 | emptyDir 挂载，Pod 重建即丢 |
| 环境变量 | 模板替换的数据源；Go 也支持 `RAGFLOW_` 前缀环境变量覆盖（viper） | K8s ConfigMap + Secret（envFrom） |

几点说明：

- Go 服务找配置的顺序是 `./conf` → `.` → `/etc/ragflow/`（配置名
  `service_conf`，工作目录 `/ragflow`），所以实际读的是
  `/ragflow/conf/service_conf.yaml`；
- 镜像内自带的 `service_conf.yaml.template` 是上游默认模板；本次部署通过
  ConfigMap 把同一路径覆盖为自己的模板，实际生效的是
  `k8s/configmap-service-conf.yaml`（启动日志已印证）；
- entrypoint 每次启动先删旧文件再渲染，改 ConfigMap 后重启即可生效，
  不会残留上一次的配置；
- K8s 部署**不使用** docker-compose 的 `docker/.env`（那是 compose 变量文件），
  **也不执行** `docker/init.sql`（MySQL 表结构由启动时的迁移自动创建）；
- 镜像 `conf/` 下其余内置文件（如 `llm_factories.json`）是程序资源，
  不是环境配置，不需要改。

### 4.2 注入机制

1. 读取 `/ragflow/conf/service_conf.yaml.template`；
2. 逐行处理 `${VAR}` / `${VAR:-default}`：环境变量存在则替换为环境值，
   否则用 `:-` 后的默认值；
3. 写入 `/ragflow/conf/service_conf.yaml`，再启动迁移和各服务。

变量来源只有两处：ConfigMap `ragflow-env`（host/port/用户名等）和
Secret `ragflow-credentials`（各类口令）。因此：

- 用 stock 上游镜像即可，环境差异全部在部署期注入，无需改镜像；
- **改配置 = 改 ConfigMap/Secret + 重启 Deployment**（`rollout restart`
  或在控制台「重新部署」）；
- 模板替换使用 `eval echo`，口令建议只用字母/数字/下划线，避免
  `$`、反引号、引号等字符引发解析异常。

## 5. 启动验证

### 5.1 配置注入证据（已确认）

Pod 启动日志中的 `=== All Configurations ===` 段（口令已脱敏）：

```text
config key nats     {"host":"198.51.100.11","port":4222}
config key kvrocks  {"db":1,"host":"198.51.100.11:6379","password":"******","username":""}
config key es       {"hosts":"http://198.51.100.11:9200","password":"******","username":"elastic"}
config key mysql    {"host":"192.0.2.12","port":3306,"name":"rag_flow","user":"rag","password":"******",...}
config key s3       {"endpoint_url":"http://s3.example.com:8060","bucket":"kb-artifacts",
                     "prefix_path":"ragflow-storage","region_name":"us-east-1",...}
config key general  {"cache_engine":"redis","doc_engine":"elasticsearch",
                     "queue_engine":"nats","storage_engine":"s3"}
```

地址、库名、用户与规划完全一致，说明 ConfigMap/Secret 注入链路生效。
若这里出现 `mysql`、`es01`、`kvrocks` 等默认值，说明 Deployment 的
envFrom / 模板挂载没生效，回到 3.5 / 3.9 处理。

### 5.2 数据库迁移证据（已确认）

首次启动先跑 `migrate_server`（与 API 同容器，日志前缀 `migrate_server`），
以下操作均在目标 MySQL `192.0.2.12` 上执行成功：

- `tenant_llm` 主键迁移：`Dropping legacy primary key` → `primary key migration completed`；
- `user.email` 加唯一索引；`knowledgebase` 时间字段 `varchar` → `datetime`；
- `knowledgebase` 生成列 `name_ci`、唯一索引 `(tenant_id, name_ci)`、
  `user_canvas (user_id, canvas_category, title)`；
- 基础模型表迁移（step `v0.26.0`）：迁移 `tenant_llm` 记录 26/26/25 条；
- 从 `llm_factories.json` 播种 `tenant_model` 1584 条；
- 各表补 `tenant_*_id` 列，回填 79 行。

结论：MySQL 连通性、建表/改表权限均验证通过。首次迁移耗时数分钟属正常，
**迁移期间不要重启 Pod**，等日志切到 API 服务启动。

### 5.3 就绪与访问判定

- Pod 1/1 Running，且控制台「容器组就绪」为 True；
- 日志出现 API 服务启动（9380）输出；
- 集群内 `curl http://<PodIP>:9380/health` 返回 200；
- 浏览器访问 Ingress：先给 `ragflow.example.com` 加 hosts 指向 Ingress
  入口 IP，出现 RAGFlow 登录页即全链路通；
- 登录账号为 `DEFAULT_SUPERUSER_EMAIL`（`admin@example.com`），口令见
  `k8s/secret.yaml` 的 `DEFAULT_SUPERUSER_PASSWORD`，**首次登录后立即修改**。

### 5.4 常用验证命令

```bash
kubectl -n ragflow get pods -o wide
kubectl -n ragflow logs deploy/ragflow -f
kubectl -n ragflow rollout status deploy/ragflow --timeout=600s
kubectl -n ragflow get svc,ingress
curl -s http://<PodIP>:9380/health
```

没有 kubectl 时，控制台「容器组 → 日志 / 详情」等价可用。

## 6. 日常运维

- **改配置**：控制台编辑 ConfigMap/Secret → 工作负载 `ragflow` →
  重新部署（或 `kubectl rollout restart deploy/ragflow`）。
  Recreate 策略下会有短暂中断（单副本）。
- **升级镜像**：
  1. 按第 2 节把新 tag 的镜像复制进 Harbor；
  2. **先备份 MySQL**（新版本启动会自动跑迁移，迁移可能不可逆）；
  3. 改 Deployment 的 `image`（或 `k8s/deployment.yaml` 后重新编辑）；
  4. 等待迁移与滚动完成，按 5.3 验证。
- **回滚**：把 `image` 改回旧 tag 重新部署。注意数据库迁移一般向前兼容，
  但回滚前必须以备份为准。
- **日志**：容器 stdout 可直接看；`/ragflow/logs` 是 emptyDir，Pod 重建即丢。
  长期留存需接入日志平台（后续项）。
- **副本**：当前单副本 + Recreate，符合 POC/单机中间件现状；扩副本前先评估
  Redis/ES/NATS 与日志挂载方式。

## 7. 安全边界与上线后待办

已遵守的边界：

- 凭据只放 `k8s/secret.yaml`（私有仓库）与 `scripts/deploy/deploy.conf`
  （gitignored、600）；脚本、文档、聊天记录都不出现口令/AK/SK；
- NATS 无认证（Go 客户端不支持），只能用防火墙/安全组限制来源；
- Redis 口令与 Secret 一致，且只放行 RAGFlow 所在网段；
- S3 凭据只存在于 Secret，Harbor 凭据只存在于 deploy.conf/crane 本地配置。

待办（生产前）：

1. 修改首个超管口令（Secret 里的默认值只在首次创建超管时生效，
   之后改 Secret 不会改已有账号，需在页面修改）；
2. 修改 Harbor 推送账号口令，并按需拆分只读拉取账号；
3. ES 目前是内网 HTTP 无 TLS，生产建议开启 `xpack.security.http.ssl`；
4. MySQL / Redis / ES / S3 的备份与保留策略（MySQL 全备、ES 快照到 S3）；
5. Ingress 换成正式域名 + HTTPS 证书（改 `k8s/ingress.yaml` 的 host、
   增加 `tls` 段）；
6. 日志与监控接入（`/health` 探针已就绪，可接 Prometheus/告警）；
7. 若项目未把 Harbor 设为默认镜像仓库，确认 `harbor-secret` 存在，
   否则 Pod 报 `ImagePullBackOff`。

## 8. 交付物与相关文件

- K8s 清单：`k8s/secret.yaml`、`configmap-env.yaml`、
  `configmap-service-conf.yaml`、`deployment.yaml`、`service.yaml`、
  `ingress.yaml`（`namespace.yaml` / `kustomization.yaml` 供 kubectl 路径用）；
- 脚本：`scripts/deploy/install-all.sh`（中间件）、`push-image.sh`（含
  Harbor 代理回退）、`k8s-deploy.sh`（push/secret/apply/all）、
  `check-deploy.sh`（中间件体检）；
- 文档：本文、`scripts/deploy/README.md`、`scripts/deploy/k8s-deploy.md`；
- 交付包（构建机本地）：`ragflow-deploy-20261127.tar.gz`，
  平铺目录（解压即得 `DEPLOY.md`、`k8s/`、`scripts/`），**不含源码与镜像 tar**
  （镜像已在 Harbor，源码不参与构建），sha256 见包旁
  `ragflow-deploy-20261127.tar.gz.sha256`；
- 镜像：`harbor.example.com/ragflow/ragflow:v1.0.0`，
  上游原版，digest `sha256:REPLACE_WITH_IMAGE_DIGEST`。