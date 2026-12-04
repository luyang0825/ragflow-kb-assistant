# RAGFlow K8s 部署（Harbor + KubeSphere）

应用镜像走 `harbor.example.com/ragflow/ragflow:v1.0.0`，K8s 清单在 `k8s/`。
中间件（MySQL/Redis/NATS/ES/S3）已就绪时，只做以下三步。

本次生产环境的完整实施记录（镜像复制、KubeSphere 操作、踩坑与验证证据）见
[k8s/deploy-record-20261127.md](../../k8s/deploy-record-20261127.md)。

## 前置

- 推镜像机器：已装 Docker，能访问 `harbor.example.com`
- 部署机器：已装 kubectl，kubeconfig 有目标集群权限（或改用 KubeSphere 控制台，见下文）
- K8s 节点网段需放行到中间件服务器 `198.51.100.11` 的 `9200 / 6379 / 4222`

## 1. 推送镜像

有现成镜像（推荐）：

```bash
bash scripts/deploy/k8s-deploy.sh push
# 默认：infiniflow/ragflow:v1.0.0 → harbor.example.com/ragflow/ragflow:v1.0.0
```

Docker Hub 直连超时（服务器常见）时，脚本自动改走 Harbor 的 Docker Hub
代理缓存 `<HARBOR_HOST>/docker/infiniflow/ragflow:v1.0.0`；代理项目名可用
`HARBOR_PROXY_PROJECT` 覆盖（Harbor 上另有 `library` 也是代理）:

```bash
HARBOR_PROXY_PROJECT=library bash scripts/deploy/k8s-deploy.sh push
```

服务器 Docker 较老（CentOS 7 常见的 19.03/20.10）还会报
`mediaType in manifest list should be 'application/vnd.docker.distribution.manifest.list.v2+json' not 'application/vnd.oci.image.index.v1+json'`
——该镜像在 Harbor 里是 OCI 格式，旧 daemon 解析不了。此时任选其一：

- 在有新版 Docker（≥ 23）的机器上执行 `push`；
- 用 `crane` 直接在 Harbor 内复制（不经过 Docker daemon，无需在服务器装 Docker 新版本）：

```bash
crane copy --platform linux/amd64 \
  harbor.example.com/docker/infiniflow/ragflow:v1.0.0 \
  harbor.example.com/ragflow/ragflow:v1.0.0
```

复制出来的是 OCI 镜像，K8s 节点用 containerd 拉取完全正常；只有老 Docker
daemon 拉不了，仅影响 `push` 这一步。

离线导入（机器完全拉不到 Docker Hub 且 Harbor 代理不可用）：

```bash
IMAGE_TAR=/path/ragflow-v1.0.0.tar bash scripts/deploy/k8s-deploy.sh push
```

没有现成镜像时，用离线 `docker save` 的 tar 包按上面的 `IMAGE_TAR` 方式导入。

## 2. 创建拉取凭据

```bash
bash scripts/deploy/k8s-deploy.sh secret
```

KubeSphere 项目已把 Harbor 设为默认镜像仓库时可跳过（Pod 会自动注入凭据）。

## 3. 应用清单

```bash
bash scripts/deploy/k8s-deploy.sh apply
# 等价于 kubectl apply -k k8s/，并等待 rollout 完成（600s 超时）
```

docker 和 kubectl 同机可一步执行：`bash scripts/deploy/k8s-deploy.sh all`。

## 验证

```bash
kubectl -n ragflow get pods
kubectl -n ragflow logs -f deploy/ragflow
kubectl -n ragflow get ingress
```

- 健康检查：`http://<节点IP>:9380/health`
- 登录：`admin@example.com / CHANGE_ME_PASSWORD`（见 `k8s/secret.yaml`，生产务必修改）
- Ingress 域名 `ragflow.example.com` 是占位，按实际域名改 `k8s/ingress.yaml`

## KubeSphere 控制台部署（不用 kubectl）

按顺序导入（工作负载 / 配置 → 从 YAML 创建），`kustomization.yaml` 不需要导入：

```text
namespace.yaml → secret.yaml → configmap-env.yaml → configmap-service-conf.yaml
→ deployment.yaml → service.yaml → ingress.yaml
```

镜像拉取凭据：项目「配置中心 → 镜像仓库」添加 `harbor.example.com` 并设为默认。

## 注意事项

- 改 ConfigMap / Secret 后需重启：`kubectl -n ragflow rollout restart deploy/ragflow`。
- 镜像必须先推到 Harbor，否则 Pod 报 `ImagePullBackOff`。
- 单副本 + `Recreate` 策略；日志在 emptyDir，Pod 重建后丢失，`kubectl logs` 可看 stdout。
- `k8s/secret.yaml` 含真实凭据，仅限内部流转。