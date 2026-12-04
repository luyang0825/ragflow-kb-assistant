# KB Assistant — 应用工程

> 本目录是个人案例库中的**应用主体**：一个嵌入业务系统的 RAG 知识助手。
> 总体介绍、架构与部署文档见仓库根目录的 [README](../../README.zh-CN.md)。

## 组成

| 目录 | 技术栈 | 职责 |
| --- | --- | --- |
| `web/` | React 19 · Vite 6 · TypeScript | 悬浮助手、检索工作台、知识库管理、权限矩阵 |
| `server/` | Java 21 · Spring Boot 3.5 | 身份、权限、RAGFlow 代理、SSE、会话与引用缓存、图片代理 |
| `scripts/` | Python 3 · PyMySQL | `kbx_*` 权限表迁移与种子数据 |

## 本地运行（Mock 模式）

Mock 模式不依赖 RAGFlow 与 MySQL，适合快速评估交互与权限模型。

```bash
# BFF（默认 RAGFLOW_MOCK=true）
cd server
mvn spring-boot:run

# Web
cd ../web
npm install
npm run dev          # http://localhost:5173
```

演示账号（密码 `kb-demo-2026`）：

| 账号 | 角色 |
| --- | --- |
| `A1001` / `A1002` | 管理员 |
| `demo-admin` | 管理员 |
| `demo-contributor` | 项目组成员 |
| `demo-reader` | 只读 |

## 连接真实 RAGFlow

```bash
cp server/config/application-local.example.yml server/config/application-local.yml
# 填入 RAGFlow 地址、API Key、助手 ID 与权限库连接
cd server
mvn -DskipTests package
java -jar target/kb-assistant-server-0.1.0.jar --spring.profiles.active=local
```

要点：

- `application-local.yml` 已被 `.gitignore` 排除，**不要提交**；
- API Key 与聊天助手（`chat_id`）必须属于同一 RAGFlow 租户，更换时成套更新；
- 知识库需至少有一份解析完成的文档，才能绑定聊天助手；
- 未配置 `kb.db.url` 时使用 `application.yml` 的静态种子，历史会话退化为进程内存。

## 接口概览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/auth/login` | 演示登录 |
| GET | `/api/me` | 当前用户与角色 |
| GET | `/api/datasets` | 权限过滤后的知识库目录 |
| POST | `/api/chat` | SSE 流式对话（RAGFlow 原生会话） |
| POST | `/api/search` | 混合检索（服务端重算 0–1 分数） |
| POST | `/api/search/answer` | AI 总结（SSE） |
| POST | `/api/search/recommendations` | 推荐追问 |
| POST | `/api/search/mindmap` | 查询思维导图 |
| GET | `/api/kb/images/{documentId}/{imageId}` | 引用图片代理（ID 白名单） |
| GET | `/api/sessions/grouped` | 按知识库分组的历史会话 |
| GET / PUT | `/api/datasets/{id}/settings` | 助手配置读取 / 保存（管理员） |
| GET | `/api/admin/permissions` | 权限总览（管理员） |
| GET | `/health` | 健康检查（含 mock 标记） |

完整接口、权限规则与数据模型见 [架构文档](../../docs/architecture.md)。

## 权限模型

- 角色：`KB_READER` → `KB_CONTRIBUTOR` → `KB_ADMIN`；
- 授权：组成员关系 ∪ 知识库指定人员；多组取最高角色；
- 范围：`system`（全员只读）/ `general`（按授权）/ `project`（授权 + 项目绑定）；
- 每次检索先经 `resolveVisible` 过滤，任一越权 ID 直接 `403`；
- 项目级检索附加 `project_id` 元数据条件，做纵深防御。

## 值得注意的实现

- **原生会话**：RAGFlow 的 OpenAI 兼容端点无状态，多轮上下文必须走
  `chat/completions` + `session_id`；
- **分数归一化**：RAGFlow 1.0 的 `similarity` 含基础分偏移，BFF 按本次权重重算；
- **引用回放**：SSE 最终帧被截留，按 `(session_id, question_md5)` 写入 `kbx_chat_refs`；
- **图片代理**：`<img>` 无法携带自定义头，前端 fetch → blob → objectURL，
  卸载时 revoke；
- **Mindmap**：非流式接口会被网关 10 秒截断，改为检索 Top-12 + 流式辅助助手 +
  Markdown 解析。

## 安全提示

本工程默认的 `X-User-Id` 身份与演示密码仅用于本地评估。**不要直接暴露到不可信网络。**
生产环境请替换为 OIDC/JWT 或由网关签名注入身份，并参考
[安全模型](../../docs/security.md) 完成加固。

## 许可

个人工程案例库，商业复用前请联系作者。RAGFlow 本身采用 Apache-2.0 许可。
