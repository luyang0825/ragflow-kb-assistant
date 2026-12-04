#!/usr/bin/env bash
#
# 将 RAGFlow 应用镜像推送到 Harbor，供 K8s/KubeSphere 拉取。
#
# 用法:
#   cp deploy.conf.example deploy.conf && chmod 600 deploy.conf
#   # 在 deploy.conf 填 HARBOR_USER / HARBOR_PASSWORD
#   bash push-image.sh
#
# 常用覆盖:
#   SOURCE_IMAGE=infiniflow/ragflow:v1.0.0 bash push-image.sh   # 上游镜像
#   IMAGE_TAG=v1.0.1 bash push-image.sh                          # 自定义版本
#   IMAGE_TAR=/opt/packages/ragflow-v1.0.0.tar bash push-image.sh # 离线导入
#   HARBOR_PROXY_PROJECT=docker bash push-image.sh               # Docker Hub 代理项目
#
# Docker Hub 直连失败时自动改走 Harbor 的 Docker Hub 代理缓存
# （<HARBOR_HOST>/<HARBOR_PROXY_PROJECT>/infiniflow/ragflow:<tag>）。
#
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck disable=SC1091
if [ -f "${SCRIPT_DIR}/deploy.conf" ]; then
    source "${SCRIPT_DIR}/deploy.conf"
fi

HARBOR_HOST="${HARBOR_HOST:-harbor.example.com}"
HARBOR_PROJECT="${HARBOR_PROJECT:-ragflow}"
IMAGE_NAME="${IMAGE_NAME:-ragflow}"
IMAGE_TAG="${IMAGE_TAG:-v1.0.0}"
SOURCE_IMAGE="${SOURCE_IMAGE:-infiniflow/ragflow:${IMAGE_TAG}}"
TARGET_IMAGE="${HARBOR_HOST}/${HARBOR_PROJECT}/${IMAGE_NAME}:${IMAGE_TAG}"

if ! command -v docker >/dev/null 2>&1; then
    echo "ERROR: 需要 docker（在能访问 Harbor 的构建机上执行）" >&2
    exit 1
fi

if [ -n "${IMAGE_TAR:-}" ]; then
    echo "==> 离线导入 ${IMAGE_TAR}"
    docker load -i "${IMAGE_TAR}"
elif ! docker image inspect "${SOURCE_IMAGE}" >/dev/null 2>&1; then
    echo "==> 拉取 ${SOURCE_IMAGE}"
    if ! docker pull "${SOURCE_IMAGE}"; then
        if [ "${SOURCE_IMAGE}" != "infiniflow/ragflow:${IMAGE_TAG}" ]; then
            echo "ERROR: 拉取 ${SOURCE_IMAGE} 失败" >&2
            exit 1
        fi
        PROXY_IMAGE="${HARBOR_HOST}/${HARBOR_PROXY_PROJECT:-docker}/infiniflow/ragflow:${IMAGE_TAG}"
        echo "!!! Docker Hub 直连失败，改走 Harbor 代理缓存 ${PROXY_IMAGE}" >&2
        if ! docker pull "${PROXY_IMAGE}"; then
            cat >&2 <<EOF

ERROR: ${SOURCE_IMAGE} 与 Harbor 代理均拉取失败。可选方案：
  1) 换代理项目重试（Harbor 上另有 library）:
     HARBOR_PROXY_PROJECT=library bash $0
  2) 给 Docker 配置镜像加速（/etc/docker/daemon.json 的 registry-mirrors）后重试
  3) 外网机器保存镜像后拷入:
     docker save -o /path/ragflow-${IMAGE_TAG}.tar infiniflow/ragflow:${IMAGE_TAG}
     IMAGE_TAR=/path/ragflow-${IMAGE_TAG}.tar bash $0
EOF
            exit 1
        fi
        SOURCE_IMAGE="${PROXY_IMAGE}"
    fi
fi

if [ -n "${HARBOR_USER:-}" ]; then
    if [ -z "${HARBOR_PASSWORD:-}" ]; then
        echo "ERROR: 设置了 HARBOR_USER 但缺少 HARBOR_PASSWORD" >&2
        exit 1
    fi
    echo "==> 登录 ${HARBOR_HOST}"
    printf '%s' "${HARBOR_PASSWORD}" | docker login "${HARBOR_HOST}" -u "${HARBOR_USER}" --password-stdin
fi

echo "==> 打标签 ${TARGET_IMAGE}"
docker tag "${SOURCE_IMAGE}" "${TARGET_IMAGE}"

echo "==> 推送 ${TARGET_IMAGE}"
docker push "${TARGET_IMAGE}"

cat <<EOF

推送完成: ${TARGET_IMAGE}
k8s/deployment.yaml 的 image 应与此一致（仓库默认已配置）。

K8s 命名空间 ragflow 需要有 Harbor 拉取凭据：
  kubectl -n ragflow create secret docker-registry harbor-secret \\
    --docker-server=${HARBOR_HOST} \\
    --docker-username=<账号> --docker-password=<密码>

KubeSphere：在 ragflow 项目的「配置中心 → 镜像仓库」中添加 Harbor
并设为默认，工作负载会自动注入拉取凭据；若已手工创建 harbor-secret，
deployment.yaml 中的 imagePullSecrets 直接引用即可。
EOF