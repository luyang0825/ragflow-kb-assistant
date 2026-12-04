#!/usr/bin/env bash
# ============================================================
# S3 兼容存储配置与连通性检查
#
# 当前环境的 S3（已配置进 k8s/secret.yaml 与 k8s/configmap-env.yaml）:
#   endpoint: http://s3.example.com:8060
#   bucket:   kb-artifacts
#   prefix:   ragflow-storage
#   style:    path + SigV4
#
# 本脚本只做匿名可达性检查；带签名的读写验证需要 AK/SK，
# 由 RAGFlow 启动后上传文档完成端到端确认。
#
# 用法:
#   bash 06-s3-storage-config.sh
#   S3_ENDPOINT=http://...:8060 S3_BUCKET=xxx bash 06-s3-storage-config.sh
# ============================================================
set -uo pipefail

S3_ENDPOINT="${S3_ENDPOINT:-http://s3.example.com:8060}"
S3_BUCKET="${S3_BUCKET:-kb-artifacts}"
S3_PREFIX_PATH="${S3_PREFIX_PATH:-ragflow-storage}"

ok()   { echo "  [OK]   $*"; }
warn() { echo "  [WARN] $*"; }

echo "=== S3 兼容存储检查 ==="
echo "endpoint: ${S3_ENDPOINT}"
echo "bucket:   ${S3_BUCKET}"
echo "prefix:   ${S3_PREFIX_PATH}"
echo ""

code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "${S3_ENDPOINT}/" 2>/dev/null || echo 000)
case "${code}" in
    200|403|401) ok "endpoint 可达 (HTTP ${code})" ;;
    000)         warn "endpoint 不可达，检查 DNS 与端口" ; exit 1 ;;
    *)           warn "endpoint 返回 HTTP ${code}" ;;
esac

code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "${S3_ENDPOINT}/${S3_BUCKET}/" 2>/dev/null || echo 000)
case "${code}" in
    200|403|401) ok "bucket ${S3_BUCKET} 存在 (HTTP ${code}，401/403 表示匿名无权限，属正常)" ;;
    404)         warn "bucket ${S3_BUCKET} 返回 404" ;;
    *)           warn "bucket 检查返回 HTTP ${code}" ;;
esac

echo ""
echo "RAGFlow 必须同时配置以下两处，且值一致:"
echo "  k8s/configmap-env.yaml:   STORAGE_IMPL=s3"
echo "  service_conf.yaml:        general.storage_engine: s3"
echo ""
echo "对象 key 形如:"
echo "  ${S3_PREFIX_PATH}/<内部bucket>/<文件名>"
