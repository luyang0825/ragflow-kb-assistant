<div align="center">

<img src="assets/hero.jpg" alt="KB Assistant — 让企业知识有据可依" width="100%" />

<h1>KB&nbsp;Assistant</h1>

<p><strong>让企业知识，有据可依。</strong></p>

<p>一个生产级 RAG 知识助手：把权限感知的检索、流式回答与可追溯引用，<br/>
嵌入到人们每天使用的业务系统之中。</p>

<p>
  <img src="https://img.shields.io/badge/Java-21-2F74C0?style=flat-square&logo=openjdk&logoColor=white" alt="Java 21" />
  <img src="https://img.shields.io/badge/Spring_Boot-3.5-6DB33F?style=flat-square&logo=springboot&logoColor=white" alt="Spring Boot 3.5" />
  <img src="https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white" alt="React 19" />
  <img src="https://img.shields.io/badge/RAGFlow-v1.0.0-6C5CE7?style=flat-square" alt="RAGFlow v1.0.0" />
  <img src="https://img.shields.io/badge/Kubernetes-ready-326CE5?style=flat-square&logo=kubernetes&logoColor=white" alt="Kubernetes ready" />
  <img src="https://img.shields.io/badge/类型-个人案例库-8E9AAF?style=flat-square" alt="个人案例库" />
</p>

<p>
  <a href="README.md">English</a> ·
  <a href="docs/architecture.md">架构设计</a> ·
  <a href="docs/security.md">安全模型</a> ·
  <a href="docs/deployment-app.md">应用部署</a> ·
  <a href="docs/deployment-ragflow.md">RAGFlow 蓝图</a> ·
  <a href="infra/ragflow/README.md">部署资产</a>
</p>

</div>

---

> **这不是一个演示，而是一次真实交付的完整复盘。**
> 本仓库把一个可嵌入业务系统的知识助手，与它背后的检索引擎部署方案放在一起：
> RAGFlow v1.0.0 运行于 Kubernetes，外接 MySQL、Redis、NATS、Elasticsearch
> 与 S3 兼容对象存储。发布前，所有真实凭据、内网地址与组织标识均已替换为占位符。

## 为什么做这个项目

企业级 RAG 的失败，往往不是因为检索效果不够好，而是因为**检索与业务的知识治理方式脱节**：
谁能看到哪个知识库？文档属于哪个项目？答案产生之后如何核验？审计人员如何追溯证据？

RAGFlow 是一个优秀的检索引擎，但原生权限只有 `me / team` 两档，API Key 是**租户级**的。
这无法直接映射到「多项目组织 + 只读 / 贡献者 / 管理员」的真实权限体系；让浏览器直接调用
RAGFlow，还会把 Key 暴露给前端。

KB Assistant 补齐了缺失的**控制平面**：

- **BFF 权限网关**：身份、鉴权与所有 RAGFlow 调用都在服务端完成；
- **三层角色模型** 与 **系统 / 普通 / 项目** 三类知识库范围；
- **证据优先的问答体验**：引用卡片、来源缩略图、图片预览全部经服务端代理；
- **可复用的部署蓝图**：不改造 RAGFlow 源码，把它从单机 Compose 带到私有 Kubernetes 集群。

## 一眼看懂

| 维度 | 交付内容 |
| --- | --- |
| **产品体验** | 悬浮助手 + 全屏工作台：流式对话、Token / 耗时遥测、引用卡片、图片预览、检索工作台、AI 总结、推荐追问、思维导图、历史会话 |
| **权限体系** | `KB_READER` → `KB_CONTRIBUTOR` → `KB_ADMIN`；组授权 ∪ 指定人员；系统 / 普通 / 项目三级范围；每次检索均在服务端过滤 |
| **知识隔离** | 项目级检索自动注入 `project_id` 元数据条件；跨项目越权在调用 RAGFlow 之前即被拒绝 |
| **引用还原** | 完整保留 RAGFlow 片段引用；文档图片经带 ID 白名单的 BFF 代理流出，API Key 永不进入浏览器 |
| **会话状态** | 使用 RAGFlow 原生会话维持多轮上下文；会话归属与引用回放缓存于 `kbx_*` 表 |
| **工程交付** | RAGFlow v1.0.0、K8s 清单、中间件初始化脚本、Harbor 镜像晋级、健康检查、备份与升级说明 |
| **安全姿态** | 密钥全部留在服务端；本地配置被 `.gitignore` 排除；公开副本完成脱敏；附威胁模型与加固清单 |

## 架构总览

```mermaid
flowchart LR
    subgraph Browser["浏览器 · 同源"]
        W["React 19 组件<br/>对话 · 检索 · 管理"]
    end

    subgraph BFF["Java 21 · Spring Boot BFF"]
        A["身份过滤器<br/>X-User-Id / 可替换 SSO"]
        P["权限服务<br/>角色 · 组 · 范围"]
        S["会话与引用缓存"]
        G["RAGFlow 网关<br/>SSE 透传"]
        I["图片代理<br/>ID 白名单"]
    end

    subgraph RAG["RAGFlow v1.0.0 · Kubernetes"]
        API["检索 / 对话 API"]
        DOC["DeepDoc 解析"]
    end

    subgraph Data["数据平面"]
        MYSQL[("MySQL<br/>RAGFlow 元数据 + kbx_* 控制表")]
        CACHE[("Redis 7.2")]
        MQ[("NATS 2.11")]
        ES[("Elasticsearch 8.17")]
        S3[("S3 兼容存储")]
    end

    W -->|"HTTPS · /api"| A
    A --> P --> G
    A --> S
    W -->|"GET /api/kb/images"| I --> G
    G -->|"Bearer API Key<br/>仅服务端持有"| API
    API --> DOC
    API --> MYSQL
    API --> CACHE
    API --> MQ
    API --> ES
    API --> S3
    S --> MYSQL
```

Web、BFF 与健康检查位于同一域名之下；RAGFlow 只在集群内可见；API Key 只有 BFF 知道。
更完整的请求流、数据模型与故障分析见 [docs/architecture.md](docs/architecture.md)。

## 核心能力

### 1. 权限感知检索：在 RAGFlow 之前完成裁决

每个请求都携带知识库 ID 集合。BFF 先计算当前用户可见的目录；只要包含越权 ID，
直接返回 `403`，绝不让 RAGFlow 代替业务做授权判断。

```text
浏览器 → BFF：问题 + [知识库 A，知识库 C]
BFF：可见集合 = 系统级 ∪ 组授权 ∪ 指定人员 ∪ 项目范围
BFF → RAGFlow：仅发送授权交集
```

### 2. 三类知识范围，一套统一目录

| 范围 | 可见性 | 典型场景 |
| --- | --- | --- |
| `system` | 全员可见，非管理员只读 | 制度、手册、平台操作指南 |
| `general` | 组授权 ∪ 指定人员 | 部门或团队知识 |
| `project` | 同上，且必须绑定项目号 | 项目底稿、交付物、过程资料 |

项目级检索会附加 `project_id` 元数据过滤。即便两个项目共用同一助手，A 项目成员也无法
检索到 B 项目内容。

### 3. 证据优先的问答体验

回答支持 Markdown、表格、代码块与深链；正文中的 `[ID:n]` 标记与引用卡片一一对应。
引用图片经 BFF 获取、转成 object URL，组件卸载时立即释放。

```mermaid
sequenceDiagram
    participant U as 用户
    participant B as BFF
    participant R as RAGFlow
    participant S as 对象存储

    U->>B: POST /api/chat（SSE）
    B->>R: 原生 chat/completions + session_id
    R-->>B: 流式 token … 最终 reference + usage
    B-->>U: token，随后引用列表
    U->>B: GET /api/kb/images/{doc}/{img}
    B->>R: 文档图片接口（Bearer Key）
    R->>S: 读取对象
    S-->>R: 字节流
    R-->>B: 图片
    B-->>U: image/* · private 缓存 · 24 小时
```

### 4. 检索工作台，而不只是一个聊天框

- 混合检索参数：top-N、相似度阈值、关键词权重、top-K、rerank；
- 基于「已授权结果集」生成 AI 总结；
- 生成可点击的推荐追问；
- 查询思维导图：使用辅助助手流式生成，绕开网关对非流式接口的 10 秒截断；
- 将 RAGFlow 的复合相似度重算为可解释的 `0–1` 分数。

### 5. 有归属、可回放的历史会话

RAGFlow 的历史消息不会回传引用。BFF 在透传 SSE 时截留最终帧，以
`(session_id, question_md5)` 为键缓存引用，用户重新打开会话时按提问回填。
会话按知识库分组、按创建者过滤；每个用户保留最近 N 个会话（可配置）。

### 6. 矩阵化的权限管理

管理端实时读取 RAGFlow 知识库清单并自动登记；管理员可在矩阵中维护组成员、知识库授权、
范围与项目绑定。指定人员授权让一次性访问无需新建权限组。

## 仓库结构

```text
.
├── app/kb-assistant/          # 应用主体
│   ├── web/                   # React 19 + Vite 6 + TypeScript
│   ├── server/                # Java 21 + Spring Boot 3.5 BFF
│   └── scripts/               # kbx_* 表结构与种子数据迁移
├── infra/ragflow/             # RAGFlow v1.0.0 部署蓝图
│   ├── k8s/                   # Namespace、Secret、ConfigMap、Deployment、Ingress
│   └── scripts/deploy/        # 中间件初始化、镜像晋级、部署检查
├── docs/                      # 架构 · 安全 · 部署深度文档
└── assets/                    # README 视觉资产
```

## 快速开始：Mock 模式，零外部依赖

环境要求：**JDK 21+**、**Node.js 18+**、**Maven 3.9+**。

```bash
# 1) BFF：默认 mock 模式，无需 RAGFlow 与数据库
cd app/kb-assistant/server
mvn spring-boot:run

# 2) Web：Vite 将 /api 代理到 http://localhost:8080
cd ../web
npm install
npm run dev          # http://localhost:5173
```

演示账号（密码统一为 `kb-demo-2026`）：

| 账号 | 角色 |
| --- | --- |
| `A1001` / `A1002` | 管理员 |
| `demo-admin` | 管理员 |
| `demo-contributor` | 项目组成员（上传 + 解析） |
| `demo-reader` | 只读 |

> Mock 模式仅用于评估体验。连接真实 RAGFlow 时设置 `RAGFLOW_MOCK=false` 并提供连接信息。

## 连接真实 RAGFlow

1. 参考 [RAGFlow 部署蓝图](docs/deployment-ragflow.md) 部署，或使用现有实例；
2. 创建知识库并解析至少一份文档，再创建绑定该库的聊天助手；
3. 在与助手相同的租户下生成 API Key；
4. 复制本地配置模板并填写真实值：

   ```bash
   cd app/kb-assistant/server
   cp config/application-local.example.yml config/application-local.yml
   ```

5. 构建并以 `local` profile 启动：

   ```bash
   mvn -DskipTests package
   java -jar target/kb-assistant-server-0.1.0.jar --spring.profiles.active=local
   ```

`application-local.yml` 已被 git 忽略，永远不离开服务器；需要时可用环境变量覆盖。
若要启用数据库权限平面，运行 `scripts/migrate_kbx.py`（凭据通过 `SRC_*` / `DST_*`
环境变量传入）。

## 配置项

| 变量 | 用途 | 是否敏感 |
| --- | --- | --- |
| `RAGFLOW_BASE_URL` | BFF 可访问的 RAGFlow API 地址 | 否 |
| `RAGFLOW_API_KEY` | 租户级 RAGFlow 密钥 | **是** |
| `RAGFLOW_DEFAULT_ASSISTANT_ID` | 知识库未配置助手时的兜底助手 | 否 |
| `KB_DB_URL` / `KB_DB_USERNAME` / `KB_DB_PASSWORD` | 权限库（`kbx_*`）连接 | **口令敏感** |
| `KB_DEMO_PASSWORD` | 演示登录密码；接入 SSO 后应替换或关闭 | 生产环境**是** |
| `KB_CHAT_MAX_SESSIONS` | 每用户历史会话上限（默认 10） | 否 |

RAGFlow Key 与聊天助手必须属于**同一租户**，更换时需成套更新。
完整说明见 [应用部署指南](docs/deployment-app.md)。

## 生产拓扑

```text
互联网 / 内网
        │  HTTPS
        ▼
   Nginx / Ingress ──────────────► 静态前端产物
        │  /api、/health
        ▼
   KB Assistant BFF（Java） ─────► RAGFlow Service :9380（集群内）
        │
        └── MySQL（kbx_* 控制平面）
```

Nginx 必须为 SSE 关闭响应缓冲，并允许长连接。可直接复用的配置片段、上线检查清单与
回滚步骤见 [docs/deployment-app.md](docs/deployment-app.md)。

## RAGFlow 部署蓝图

`infra/ragflow/` 是应用背后的运维对照组：

- 上游 `infiniflow/ragflow:v1.0.0`，经私有 Harbor 项目晋级；
- Kubernetes Deployment，`ConfigMap` + `Secret` 注入，含就绪探针与资源限制；
- 外置 MySQL、Redis 7.2（RAGFlow 配置段仍沿用历史名称 `kvrocks`）、
  NATS 2.11 + JetStream、Elasticsearch 8.17.3 与 S3 兼容对象存储；
- 中间件初始化、镜像推送、部署校验脚本，以及一份真实的部署记录；
- 一个关键取舍：**用 Elasticsearch 而不是 Infinity** —— 目标 CentOS 7 宿主的
  glibc 2.17 无法满足 Infinity 0.7.5 要求的 glibc ≥ 2.30。

入口：[infra/ragflow/README.md](infra/ragflow/README.md) 或完整
[RAGFlow 部署蓝图](docs/deployment-ragflow.md)。

## 安全设计

- **API Key 永不离开服务端。** 本参考实现中，浏览器只持有一个不透明的 `X-User-Id` 会话标识。
- **身份是可替换的契约。** 生产环境把演示用 Header 过滤器替换为 SSO / OIDC / JWT，
  控制器与权限规则无需改动。
- **每个知识库 ID 都经服务端授权。** 越权 ID 一律失败关闭。
- **图片与文档 ID 先过白名单**（`[A-Za-z0-9_-]{1,128}`）再拼入 RAGFlow URL；
  响应使用 `private` 缓存一天。
- **密钥只存在于 git 忽略的本地配置**或 Kubernetes `Secret`；公开仓库仅含占位符。
- **已知限制如实记录**：演示密码、Header 身份、未内置限流。详见
  [安全与威胁模型](docs/security.md)。

## 值得一读的工程笔记

| 挑战 | 决策 |
| --- | --- |
| RAGFlow 的 OpenAI 兼容端点无状态、会丢弃历史 | 改用原生 `chat/completions` + RAGFlow 会话，每轮只发送当前问题 |
| `chunk.similarity` 是复合分数，不是 `0–1` 相似度 | 按本次请求权重，从 `vector_similarity` / `term_similarity` 重新计算 |
| Mindmap 端点被 10 秒代理超时截断 | 检索 Top-12 片段，调用流式辅助助手 + RAGFlow 同款 Prompt，再把 Markdown 解析成树 |
| 引用图片需要租户 API Key | 通过带 ID 白名单与私有缓存的 BFF 代理流出 |
| CentOS 7 无法运行 Infinity 0.7.5（glibc） | 本次部署使用 Elasticsearch 8.17.3，并记录迁移到 Infinity 的路径 |
| RAGFlow 不回放历史引用 | 按「会话 + 提问哈希」截留并缓存最终 SSE 帧 |

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [架构设计](docs/architecture.md) | 组件、请求流、权限模型、数据模型、故障模式 |
| [安全模型](docs/security.md) | 威胁模型、密钥生命周期、鉴权、加固清单 |
| [应用部署](docs/deployment-app.md) | 构建、配置、Nginx、SSE、运维、回滚 |
| [RAGFlow 蓝图](docs/deployment-ragflow.md) | 集群拓扑、中间件、镜像晋级、验证、排障 |
| [运维手册](infra/ragflow/scripts/deploy/README.md) | 中间件与 K8s 逐步操作（中文） |
| [部署实录](infra/ragflow/k8s/deploy-record-20261127.md) | 真实部署过程与经验复盘（中文，已脱敏） |

## 路线图

- OIDC / SAML 单点登录与网关签名身份；
- 文档级 ACL 与按答案的脱敏策略；
- 检索评测集、黄金问题与 rerank 基准；
- OpenTelemetry 链路追踪、结构化审计日志与租户级限流；
- 异步入库任务与解析状态 Webhook；
- 针对一次性 RAGFlow 实例的自动化集成测试。

## 使用与许可

本仓库作为**个人工程案例库**发布，用于展示与知识分享。RAGFlow 本身采用 Apache-2.0
许可；部署资产来自真实运维实践，仅作参考。商业复用前请联系作者。

## 致谢

感谢 [RAGFlow](https://github.com/infiniflow/ragflow) 与整个开源生态：Spring Boot、
React、Vite、MySQL、Redis、NATS、Elasticsearch 与 S3 兼容存储。
也感谢每一位坚持「没有证据的答案只是另一种观点」的评审者。
