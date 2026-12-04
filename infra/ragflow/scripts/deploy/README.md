# RAGFlow v1.0.0 部署脚本说明（中间件 + K8s）

本目录是 RAGFlow v1.0.0 在「CentOS 7 裸机中间件 + K8s/KubeSphere」环境下的
全部部署资产：中间件安装脚本、镜像推送脚本、K8s 部署入口和检查脚本。

- 应用镜像使用**上游原版**（`infiniflow/ragflow:v1.0.0`），不在本机构建；
- MySQL 使用外部实例，S3 由企业对象存储提供；
- 中间件直接跑在 Linux 上，由 systemd 管理，不使用 Docker；
- 所有口令 / AK / SK 只写在 `deploy.conf`（已 gitignore，600）和
  `k8s/secret.yaml`（私有仓库），脚本和文档不出现明文。

## 0. 部署全景（严格按顺序执行）

| 阶段 | 在哪执行 | 命令 / 操作 | 完成标志 |
| --- | --- | --- | --- |
| 0. 准备配置 | 中间件服务器 | `cp deploy.conf.example deploy.conf && chmod 600 deploy.conf`，按实际环境修改 | `deploy.conf` 与 K8s Secret 中的口令一致 |
| 1. 环境预检 | 中间件服务器 | `bash 00-prereq-check.sh --fix-repos --install-tools` | 检查项全部 `[OK]`，yum 可用 |
| 2. 中间件 | 中间件服务器 | `bash install-all.sh` | 打印中间件连接信息，`systemctl status` 正常 |
| 3. 防火墙 | 中间件服务器 | 放行 K8s 节点网段的 6379 / 4222 / 9200（或 Infinity 的 23817） | K8s 节点可连通 |
| 4. 镜像入库 | 能访问 Harbor 的构建机 | `bash push-image.sh` | Harbor 出现 `ragflow/ragflow:v1.0.0` |
| 5. 应用部署 | K8s / KubeSphere | 控制台按 `k8s-deploy.md` 六步导入，或 `bash k8s-deploy.sh all` | Pod `1/1 Running` |
| 6. 验证 | 任意 | `bash check-deploy.sh`；浏览器登录 | `/health` 返回 200，能登录并上传文档 |

MySQL 需提前建库授权（可选脚本 `01-mysql-init.sql`）；S3 由企业提供，
`06-s3-storage-config.sh` 只做连通性检查。

## 1. 目标环境

| 项 | 要求 |
| --- | --- |
| 系统 | CentOS 7 / RHEL 7（文档引擎只能选 Elasticsearch；Infinity 需 glibc ≥ 2.30） |
| 架构 | x86_64 |
| 权限 | root |
| 网络 | 能访问 GitHub / Elastic / Redis / rclone 下载站；离线部署见第 9 节 |

CentOS 7 已于 2024-06-30 EOL，默认 yum mirrorlist 失效。
首次执行先跑预检：

```bash
bash 00-prereq-check.sh                      # 只检查
bash 00-prereq-check.sh --fix-repos --install-tools
```

`--fix-repos` 会把 yum 切到 `vault.centos.org` 与 EPEL 归档源，并备份原文件。

## 2. 文件清单

| 文件 | 作用 | 关键输入 / 输出 |
| --- | --- | --- |
| `deploy.conf.example` | 配置模板，复制为 `deploy.conf` 后使用 | 口令、S3 凭据、Harbor 账号、引擎选择 |
| `install-all.sh` | 一键顺序安装中间件（预检 → Redis → NATS → 文档引擎 → S3 检查） | 读 `deploy.conf`；任一步失败即停止 |
| `00-prereq-check.sh` | 环境预检：glibc / CPU / 内存 / 磁盘 / yum / 端口 / 工具 | 可选 `--fix-repos`、`--install-tools` |
| `01-mysql-init.sql` | 外部 MySQL 建库授权（可选，`install-all.sh` 不执行） | 在 MySQL 实例上手工执行 |
| `02-cache-redis.sh` | 部署 Redis 7.2（RAGFlow 的 `kvrocks` 配置段） | 端口 6379，systemd `redis.service` |
| `03-nats-deploy.sh` | 部署 NATS 2.11 + JetStream | 端口 4222 / 8222，systemd `nats.service` |
| `04-es-deploy.sh` | 部署 Elasticsearch 8.17.3（默认文档引擎） | 端口 9200 / 9300，systemd `elasticsearch.service` |
| `05-infinity-deploy.sh` | 部署 Infinity 0.7.5（可选，需 glibc ≥ 2.30） | 端口 23817 / 23820；S3 模式含 rclone 网关 |
| `06-s3-storage-config.sh` | S3 连通性检查与配置说明 | 只读检查，不修改 S3 |
| `check-deploy.sh` | 现状检查：服务、端口、数据库、残留容器 | 只读，不修改系统 |
| `push-image.sh` | 拉取/导入上游镜像并推送到 Harbor | 支持代理缓存、离线 tar |
| `k8s-deploy.sh` | K8s 部署入口：`push` / `secret` / `apply` / `all` | 需要 kubectl 与集群凭据 |
| `README.md` | 本文：脚本、选型、顺序、参数 | — |
| `k8s-deploy.md` | KubeSphere 控制台完整导入步骤与排障 | — |

## 3. 中间件选型说明（本次 ES，生产规划 Infinity）

### 3.1 结论

本次部署（审计业务上线）的中间件组合：

- MySQL：外部实例 `192.0.2.12:3306`，库 `rag_flow`；
- 缓存：Redis 7.2（RAGFlow 配置段名固定为 `kvrocks`，走 Redis 协议）；
- 消息队列：NATS 2.11 + JetStream；
- 文档引擎：**Elasticsearch 8.17.3**；
- 对象存储：企业 S3（`kb-artifacts` / `ragflow-storage`）。

生产目标组合：在新服务器（RHEL/CentOS 8+，glibc ≥ 2.30）上把文档引擎
换成 **Infinity 0.7.5**，其余组件不变。

**本次用 ES 不是长期选型，而是被中间件服务器的操作系统限制**：
当前中间件服务器是 CentOS 7（glibc 2.17），而 Infinity 0.7.5 的预编译
二进制依赖 GLIBC_2.26~2.30，加载阶段就会失败；`05-infinity-deploy.sh`
开头会做 glibc 检查并直接报错。ES 8.17.3 自带 JDK 23，可以在 CentOS 7
上运行，因此本次先上 ES 保证业务可用。

### 3.2 组件选型对照

| 组件 | 本次选型 | 生产规划 | 理由与约束 |
| --- | --- | --- | --- |
| 元数据库 | MySQL（外部实例） | MySQL 主从/云数据库 | RAGFlow 启动时自动建表迁移；只需提前建库授权，迁移可能不可逆，升级前先备份 |
| 缓存/锁 | Redis 7.2 | Redis（或 Kvrocks） | 配置段名固定 `kvrocks`，Go 侧只用 Redis 协议；Kvrocks 官方不发二进制、CentOS 7 的 GCC 4.8 无法编译；需要 RocksDB 持久化时再替换，配置项不变 |
| 消息队列 | NATS 2.11 + JetStream | 同左 | Go ingestor 使用；客户端不发送认证信息，NATS 不能开 authorization，只能用防火墙/安全组限制来源 |
| 文档引擎 | Elasticsearch 8.17.3 | Infinity 0.7.5 | ES 自带 JDK 23，CentOS 7 可用；Infinity 需 glibc ≥ 2.30，更轻量、内置中文全文、不需要 JDK；生产迁到新系统后切换 |
| 对象存储 | 企业 S3 | 同左 | 应用侧 `STORAGE_IMPL=s3`；Infinity 使用 S3 时由 rclone 网关写 `kb-artifacts/ragflow-infinity-storage/`，与 RAGFlow 的 `ragflow-storage/` 同桶隔离 |

### 3.3 为什么 CentOS 7 只能用 Elasticsearch

- Infinity 0.7.5 预编译二进制要求 GLIBC_2.26~2.30，CentOS 7 是 glibc 2.17，
  无法加载；`05-infinity-deploy.sh` 已前置检查（`INFINITY_SKIP_GLIBC_CHECK=1`
  可强制继续，不建议）。
- ES 8.17.3 自带 JDK 23；`04-es-deploy.sh` 解压后、写 systemd 前会运行
  `jdk/bin/java -version` 预检。若自带 JDK 不可用，用 `ES_JAVA_HOME`
  指定兼容 JDK（如 Amazon Corretto 21）后重试。
- 资源：ES 默认 2GB 堆，整机建议 ≥ 8GB；Infinity 默认 buffer 4GB，可调。
  **切换引擎前先确认新服务器内存/磁盘满足要求。**

### 3.4 生产切换 Infinity 的检查清单

1. 准备 RHEL/CentOS 8+（或任意 glibc ≥ 2.30）的中间件服务器；
2. `deploy.conf` 设 `DOC_ENGINE=infinity`，填写 `S3_ACCESS_KEY` / `S3_SECRET_KEY`，
   执行 `bash install-all.sh`；`05-infinity-deploy.sh` 会自动部署 Infinity 和
   `rclone-s3-gateway`（只监听 127.0.0.1:9005）；
3. K8s 侧同步修改：
   - `k8s/configmap-env.yaml`：`DOC_ENGINE=infinity`，新增
     `INFINITY_HOST` / `INFINITY_PORT=23817`（ES 变量可保留或删除）；
   - `k8s/configmap-service-conf.yaml`：`general.doc_engine: infinity`，
     增加 `infinity.uri: <host>:23817`；
4. 重新部署应用（ConfigMap 变更后必须重启）；
5. **旧 ES 的索引数据不会自动迁移**：切换后需要在 Infinity 上重新解析、
   重新入库知识库；切换前先备份 MySQL 与原始文档；
6. 验证 `/health`、登录、上传文档与检索链路。

注意：Infinity 的 S3 前缀能力依赖本机 rclone 网关；网关停止时 Infinity
无法读写远端索引（本地 WAL/catalog 仍在）。排查先看
`journalctl -u rclone-s3-gateway -n 50`。

## 4. 一键部署中间件

推荐用配置文件，不要每次带一长串环境变量：

```bash
cd scripts/deploy
cp deploy.conf.example deploy.conf
chmod 600 deploy.conf
vi deploy.conf          # 按需改 ES_PASSWORD / ES_HEAP / S3 凭据 / Harbor 账号

bash install-all.sh
```

`deploy.conf` 已在 `.gitignore` 中排除；同名环境变量优先于配置文件。
装完会打印中间件连接信息，用于填写 K8s 的 ConfigMap / Secret。

也可以全部用环境变量：

```bash
# 默认 Elasticsearch 8.17.3
bash install-all.sh
ES_HEAP=4g bash install-all.sh                   # 调大 ES 堆
ES_PASSWORD='xxx' bash install-all.sh            # 指定 elastic 密码
DOC_ENGINE=infinity bash install-all.sh          # 改用 Infinity（需 glibc ≥ 2.30）
```

安装完成后的本机服务：

| 服务 | systemd unit | 端口 | 安装目录 | 数据目录 |
| --- | --- | --- | --- | --- |
| Redis 7.2 | `redis.service` | 6379 | `/opt/redis` | `/data/redis` |
| NATS 2.11 | `nats.service` | 4222 / 8222 | `/opt/nats` | `/data/nats` |
| Elasticsearch 8.17.3 | `elasticsearch.service` | 9200 / 9300 | `/opt/elasticsearch` | `/data/elasticsearch` |
| Infinity 0.7.5 | `infinity.service` | 23817 / 23820 | `/opt/infinity` | RPM 默认 |
| rclone 网关（仅 Infinity+S3） | `rclone-s3-gateway.service` | 127.0.0.1:9005 | `/usr/local/bin/rclone` | 配置 `/etc/rclone/` |

## 5. 分步部署与脚本细节

手动逐个执行时可以按下面顺序；一键脚本内部也是这个顺序。

### 5.1 `00-prereq-check.sh` 环境预检

检查 glibc 版本、CPU 核数、内存、磁盘、yum 源、端口占用、基础工具。
CentOS 7 已 EOL，`--fix-repos` 会把 yum 切到 `vault.centos.org` 与 EPEL
归档源（自动备份原文件）；`--install-tools` 安装 `curl/tar/gcc/make` 等。

```bash
bash 00-prereq-check.sh --fix-repos --install-tools
```

### 5.2 `01-mysql-init.sql` 建库授权（可选）

在外部 MySQL 上执行，创建 `rag_flow` 库和 `rag` 用户并授权。
RAGFlow 启动时会自动建表 / 迁移，所以首次启动迁移耗时数分钟属正常，
**迁移期间不要重启 Pod**。

### 5.3 `02-cache-redis.sh` 缓存

- 为什么不是 Kvrocks：Kvrocks 官方 Release 不提供二进制，CentOS 7 的
  GCC 4.8.5 无法编译（需要 C++17、GCC 8+、CMake 3.18+）；RAGFlow Go
  只用 SET/GET/DEL/EXPIRE/Lua/Streams，标准 Redis 7 全部支持。
- 安装路径 `/opt/redis`，数据 `/data/redis`，systemd `redis.service`，
  默认端口 6379，`REDIS_PASSWORD` 与 K8s Secret 保持一致。
- 常用变量：`REDIS_PASSWORD`、`REDIS_MAXMEMORY`（默认 `8gb`）、
  `BIND_HOST`（默认 `0.0.0.0`，用防火墙限制来源）。

### 5.4 `03-nats-deploy.sh` 消息队列

- 安装路径 `/opt/nats`，数据 `/data/nats`，systemd `nats.service`；
  客户端端口 4222，监控端口 8222，JetStream 文件存储默认 `10GB`。
- **RAGFlow Go 的 NATS 客户端不发送认证信息，NATS 不能开 authorization**，
  只能用 firewalld / 安全组限制来源 IP。
- 常用变量：`NATS_MAX_FILE_STORE`、`NATS_MAX_MEM_STORE`。

### 5.5 `04-es-deploy.sh` 文档引擎（本次使用）

- 官方 tar.gz，安装到 `/opt/elasticsearch`，数据 `/data/elasticsearch`，
  systemd `elasticsearch.service`；HTTP 9200，Transport 9300。
- 自带 JDK 23，启动前会做 `java -version` 预检；失败时用
  `ES_JAVA_HOME=/path/to/jdk` 指定兼容 JDK。
- `ES_HEAP` 默认 `2g`；`ES_PASSWORD` 为 `elastic` 用户密码，必须与
  `k8s/secret.yaml` 的 `ELASTIC_PASSWORD` 一致；`ES_RESET_PASSWORD=1`
  可强制重置已有密码；`ES_VERIFY=1` 校验 sha512。
- 脚本只**打印**防火墙命令，不会自动改 firewalld。

### 5.6 `05-infinity-deploy.sh` 文档引擎（生产备选）

- 使用官方 RPM，包内自带 systemd unit，安装到 `/opt/infinity`；
  客户端端口 23817，HTTP 23820。
- 要求 glibc ≥ 2.30（RHEL/CentOS 8+）；CentOS 7 会在脚本开头直接报错。
- 默认把索引/段文件写到 S3：脚本启动 `rclone-s3-gateway.service`，
  把桶内目录暴露成独立桶，Infinity 配置指向 `127.0.0.1:9005`；真实 S3
  AK/SK 只写 `/etc/rclone/s3-gateway.conf`（600）。
- 常用变量：`INFINITY_BUFFER`（默认 `4GB`）、`INFINITY_USE_S3`（默认 `1`）、
  `INFINITY_S3_BUCKET`、`INFINITY_S3_PREFIX`（默认 `ragflow-infinity-storage`）、
  `GATEWAY_PORT`、`RCLONE_VERSION`。

### 5.7 `06-s3-storage-config.sh` 对象存储检查

只做匿名可达性检查（endpoint 与 bucket），带签名的读写由 RAGFlow 启动后
上传文档完成端到端确认。必须保证两处一致：
`k8s/configmap-env.yaml` 的 `STORAGE_IMPL=s3` 与 `service_conf` 的
`general.storage_engine: s3`。

### 5.8 `check-deploy.sh` 现状检查

只读检查端口监听、systemd 服务、数据库初始化、残留 Docker 容器等；
排查环境问题时先跑它。

## 6. 防火墙与安全边界

中间件服务器开启 firewalld 时，K8s 节点访问中间件会被拒绝，典型报错：

```text
failed to ping Elasticsearch: dial tcp 198.51.100.11:9200: connect: no route to host
```

`no route to host` 是网络层拒绝，不是口令错误。按实际网段放行：

```bash
firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=<K8S_NODE_CIDR> port port=6379 protocol=tcp accept'
firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=<K8S_NODE_CIDR> port port=4222 protocol=tcp accept'
firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=<K8S_NODE_CIDR> port port=9200 protocol=tcp accept'
# Infinity 环境改为 23817 / 23820
firewall-cmd --reload
```

- NATS 不能开认证，防火墙是唯一保护；绝不能放行 `0.0.0.0/0`；
- Redis 口令必须与 K8s Secret 一致，只放行 RAGFlow 所在网段；
- ES 当前关闭 HTTP TLS（内网 POC 简化），生产建议启用
  `xpack.security.http.ssl.enabled` 并配置证书；
- S3 的 AK/SK 只放 K8s Secret；Infinity 侧真实凭据只落在
  `/etc/rclone/s3-gateway.conf`（600）。

## 7. 与 K8s 配置对齐

`k8s/configmap-env.yaml` 与 `k8s/configmap-service-conf.yaml` 已按本目录
脚本统一为 **Elasticsearch**，装完无需再改引擎配置（换服务器时只改 HOST）：

| K8s 变量 | 本次值 | 来源 |
| --- | --- | --- |
| `image` | `harbor.example.com/ragflow/ragflow:v1.0.0` | `push-image.sh` |
| `DOC_ENGINE` / `general.doc_engine` | `elasticsearch` | `install-all.sh` 默认引擎 |
| `ES_HOST` / `ES_PORT` | 中间件服务器 IP / `9200` | `04-es-deploy.sh` 输出 |
| `ES_USER` | `elastic` | `04-es-deploy.sh` 输出 |
| `ELASTIC_PASSWORD` | 见 `k8s/secret.yaml` | 与 `ES_PASSWORD` 一致 |
| `KVROCKS_HOST` / `KVROCKS_PORT` | 同一台服务器 / `6379` | `02-cache-redis.sh` |
| `NATS_HOST` / `NATS_PORT` | 同一台服务器 / `4222` | `03-nats-deploy.sh` |
| `STORAGE_IMPL` / `general.storage_engine` | `s3` / `s3` | 企业 S3 |

生产切换 Infinity 时按 3.4 节同步修改两个 ConfigMap（`DOC_ENGINE=infinity`、
`INFINITY_HOST/PORT`、`general.doc_engine: infinity`、`infinity.uri`）。

## 8. 推镜像与 K8s 部署

```bash
cd scripts/deploy
# 在 deploy.conf 填 HARBOR_USER / HARBOR_PASSWORD（已 gitignore）
bash push-image.sh
```

- Docker Hub 直连失败时，脚本自动改走 Harbor 的 Docker Hub 代理缓存
  （`<HARBOR_HOST>/docker/infiniflow/ragflow:v1.0.0`，可用
  `HARBOR_PROXY_PROJECT` 覆盖）；
- 离线环境先在有外网的机器 `docker save`，再
  `IMAGE_TAR=/path/ragflow-v1.0.0.tar bash push-image.sh`；
- 推送完成后 `k8s/deployment.yaml` 的 `image` 必须与推送地址一致。

K8s 应用部署两种方式：

1. **KubeSphere 控制台**：按 [k8s-deploy.md](k8s-deploy.md) 六步导入
   （Secret → 两个 ConfigMap → Deployment → Service → Ingress）；
2. **kubectl**：`bash k8s-deploy.sh all`（依次 push → 创建拉取凭据 →
   `kubectl apply -k k8s/`）。

控制台部署时 namespace 要改成实际项目（如 `ragflow`）；
`k8s-deploy.sh` 默认 `NAMESPACE=ragflow`，用 `NAMESPACE=<项目> bash k8s-deploy.sh all`
覆盖，且 `k8s/kustomization.yaml` 的 namespace 也要一致。

## 9. 离线部署

所有下载脚本都支持 `PKG_DIR`（默认 `/opt/packages`）。提前把包放进去，
脚本会直接使用本地文件：

```bash
mkdir -p /opt/packages
# redis-7.2.9.tar.gz
# nats-server-v2.11.4-linux-amd64.tar.gz
# elasticsearch-8.17.3-linux-x86_64.tar.gz（默认引擎）
# infinity-x86_64-v2.rpm（可选，RHEL/CentOS 8+；或 v3/v4）
# rclone-v1.76.0-linux-amd64.zip（Infinity 使用 S3 网关时需要）

PKG_DIR=/opt/packages bash 03-nats-deploy.sh
```

ES 可加 `ES_VERIFY=1` 做 sha512 校验。

## 10. 常见覆盖参数

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DOC_ENGINE` | `elasticsearch` | 文档引擎；CentOS 7 只能选 `elasticsearch` |
| `PKG_DIR` | `/opt/packages` | 离线包目录 |
| `REDIS_PASSWORD` | `CHANGE_ME_MIDDLEWARE_PASSWORD` | 与 K8s Secret 中 `REDIS_PASSWORD` 一致 |
| `REDIS_MAXMEMORY` | `8gb` | 缓存上限 |
| `NATS_MAX_FILE_STORE` | `10GB` | JetStream 文件存储上限 |
| `ES_HEAP` | `2g` | ES 堆大小 |
| `ES_PASSWORD` | `CHANGE_ME_MIDDLEWARE_PASSWORD` | elastic 用户密码，与 K8s Secret 中 `ELASTIC_PASSWORD` 一致 |
| `ES_RESET_PASSWORD` | `0` | 设为 1 时强制重置已有 ES 密码 |
| `ES_VERIFY` | `0` | 设为 1 时校验 ES 包 sha512 |
| `ES_JAVA_HOME` | 空 | 自带 JDK 不可用时指定 JDK（如 Corretto 21） |
| `INFINITY_VARIANT` | 自动 | `v2`/`v3`/`v4` |
| `INFINITY_BUFFER` | `4GB` | Infinity buffer manager 大小 |
| `INFINITY_USE_S3` | `1` | Infinity 是否使用 S3 对象存储 |
| `INFINITY_S3_BUCKET` | `kb-artifacts` | Infinity 对象存储桶 |
| `INFINITY_S3_PREFIX` | `ragflow-infinity-storage` | 桶内目录；为空则直连桶根 |
| `GATEWAY_PORT` | `9005` | rclone 网关端口 |
| `RCLONE_VERSION` | `1.76.0` | rclone 版本 |
| `S3_ENDPOINT` | `http://s3.example.com:8060` | 对象存储地址 |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | 无 | S3 凭据，Infinity 使用 S3 时必填 |

## 11. 已知残余风险

- Infinity 0.7.5 的预编译二进制要求 glibc ≥ 2.30，CentOS 7（glibc 2.17）
  无法运行；`05-infinity-deploy.sh` 已前置检查并直接报错，
  `INFINITY_SKIP_GLIBC_CHECK=1` 可强制继续（不建议）。
- Infinity 走 S3 时多一个 `rclone-s3-gateway` 进程；它停止时 Infinity 无法
  读写远端索引（本地 WAL/catalog 仍在）。网关异常先看
  `journalctl -u rclone-s3-gateway -n 50`。
- ES 8.17 自带 JDK 23；`04-es-deploy.sh` 解压后、写 systemd 前会运行
  `jdk/bin/java -version` 预检，失败时按提示用 `ES_JAVA_HOME` 指定兼容
  JDK（如 Amazon Corretto 21）后重试。
- Redis 7.2 在 CentOS 7 上以源码编译，需要 `gcc`、`make`（预检脚本可安装）。
- 切换文档引擎（ES ↔ Infinity）不会迁移已有索引，需要重新解析入库。
