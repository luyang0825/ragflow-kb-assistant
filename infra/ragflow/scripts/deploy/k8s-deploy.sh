#!/usr/bin/env bash
#
# RAGFlow K8s 部署入口：推镜像 → 建 Harbor 拉取凭据 → apply 清单。
#
# 用法:
#   bash k8s-deploy.sh push     # 推送镜像到 Harbor（需要 docker）
#   bash k8s-deploy.sh secret   # 创建 harbor-secret（需要 kubectl 和集群凭据）
#   bash k8s-deploy.sh apply    # kubectl apply -k k8s/
#   bash k8s-deploy.sh all      # 同一台机器依次执行以上三步
#
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT_DIR=$(cd "${SCRIPT_DIR}/../.." && pwd)
K8S_DIR="${ROOT_DIR}/k8s"

# shellcheck disable=SC1091
if [ -f "${SCRIPT_DIR}/deploy.conf" ]; then
    source "${SCRIPT_DIR}/deploy.conf"
fi

HARBOR_HOST="${HARBOR_HOST:-harbor.example.com}"
NAMESPACE="${NAMESPACE:-ragflow}"
PULL_SECRET="${PULL_SECRET:-harbor-secret}"

need() {
    command -v "$1" >/dev/null 2>&1 || { echo "ERROR: 需要 $1" >&2; exit 1; }
}

push_image() {
    bash "${SCRIPT_DIR}/push-image.sh"
}

create_secret() {
    need kubectl
    if [ -z "${HARBOR_USER:-}" ] || [ -z "${HARBOR_PASSWORD:-}" ]; then
        echo "ERROR: deploy.conf 缺少 HARBOR_USER / HARBOR_PASSWORD" >&2
        exit 1
    fi
    kubectl create namespace "${NAMESPACE}" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
    kubectl -n "${NAMESPACE}" create secret docker-registry "${PULL_SECRET}" \
        --docker-server="${HARBOR_HOST}" \
        --docker-username="${HARBOR_USER}" \
        --docker-password="${HARBOR_PASSWORD}" \
        --dry-run=client -o yaml | kubectl apply -f -
    echo "拉取凭据 ${NAMESPACE}/${PULL_SECRET} 已就绪"
}

apply_k8s() {
    need kubectl
    kubectl apply -k "${K8S_DIR}"
    kubectl -n "${NAMESPACE}" rollout status deploy/ragflow --timeout=600s
}

case "${1:-help}" in
    push) push_image ;;
    secret) create_secret ;;
    apply) apply_k8s ;;
    all)
        push_image
        create_secret
        apply_k8s
        ;;
    *)
        sed -n '2,10p' "$0"
        exit 1
        ;;
esac