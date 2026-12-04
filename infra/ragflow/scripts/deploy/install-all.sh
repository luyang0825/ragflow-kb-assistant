#!/usr/bin/env bash
# ============================================================
# 一键按顺序部署中间件（CentOS 7 裸机，systemd）
#
# 安装顺序:
#   1. 环境预检（可选修复 EOL yum 源 + 装基础工具）
#   2. Redis 7.2（RAGFlow 的 kvrocks 配置段）
#   3. NATS 2.11 + JetStream（ingestor 消息队列）
#   4. 文档引擎二选一：Elasticsearch 8.17.3（默认）或 Infinity 0.7.5
#      Infinity 预编译二进制要求 glibc >= 2.30，CentOS 7 只能选 Elasticsearch
#   5. S3 存储配置说明（服务由用户提供）
#
# 只部署中间件；MySQL 与 RAGFlow 应用部署不在本脚本范围。
#
# 用法:
#   cp deploy.conf.example deploy.conf
#   chmod 600 deploy.conf
#   bash install-all.sh                  # 一键装完中间件
#
# 也可以继续用环境变量（会覆盖 deploy.conf 中的同名项）:
#   ES_PASSWORD=xxx bash install-all.sh                      # 指定 elastic 密码
#   ES_HEAP=4g bash install-all.sh                           # 加大 ES 堆
#   DOC_ENGINE=infinity bash install-all.sh                  # 改用 Infinity（需 glibc >= 2.30）
#   FIX_REPOS=0 bash install-all.sh                          # 不自动切 vault 源
#   DEPLOY_CONF=/path/to/deploy.conf bash install-all.sh     # 换配置文件
#
# 每个安装脚本都自带验证；任一步失败会立即停止。
# ============================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONF_FILE="${DEPLOY_CONF:-${SCRIPT_DIR}/deploy.conf}"

load_config() {
    local file="$1"
    local line key value lineno=0
    while IFS= read -r line || [ -n "${line}" ]; do
        lineno=$((lineno + 1))
        line="${line%$'\r'}"
        case "${line}" in
            ''|'#'*) continue ;;
        esac
        if [[ "${line}" != *=* ]]; then
            echo "WARN: deploy.conf 第 ${lineno} 行不是 KEY=value，已忽略"
            continue
        fi
        key="${line%%=*}"
        value="${line#*=}"
        key="${key#"${key%%[![:space:]]*}"}"
        key="${key%"${key##*[![:space:]]}"}"
        case "${value}" in
            \"*\") value="${value#\"}"; value="${value%\"}" ;;
            \'*\') value="${value#\'}"; value="${value%\'}" ;;
            *) value="${value#"${value%%[![:space:]]*}"}"
               value="${value%"${value##*[![:space:]]}"}" ;;
        esac
        case "${key}" in
            DOC_ENGINE|FIX_REPOS|INSTALL_TOOLS|\
            REDIS_PASSWORD|NATS_MAX_FILE_STORE|ES_PASSWORD|ES_HEAP|ES_VERIFY|ES_JAVA_HOME|PKG_DIR|\
            INFINITY_VERSION|INFINITY_VARIANT|INFINITY_BUFFER|INFINITY_USE_S3|\
            INFINITY_S3_BUCKET|INFINITY_S3_PREFIX|S3_ENDPOINT|S3_REGION|\
            S3_ACCESS_KEY|S3_SECRET_KEY|GATEWAY_PORT|RCLONE_VERSION)
                if declare -p "${key}" >/dev/null 2>&1; then
                    echo "  ${key} 已由环境变量设置，保留环境值"
                else
                    printf -v "${key}" '%s' "${value}"
                fi
                export "${key}"
                ;;
            *)
                echo "WARN: deploy.conf 未支持的配置项 ${key}，已忽略"
                ;;
        esac
    done < "${file}"
}

if [ -n "${DEPLOY_CONF:-}" ] && [ ! -f "${CONF_FILE}" ]; then
    echo "ERROR: 指定的配置文件不存在: ${CONF_FILE}"
    exit 1
fi
if [ -f "${CONF_FILE}" ]; then
    echo "读取部署配置: ${CONF_FILE}"
    load_config "${CONF_FILE}"
    conf_perms=$(stat -c '%a' "${CONF_FILE}" 2>/dev/null || echo unknown)
    case "${conf_perms}" in
        600|400) ;;
        *) echo "WARN: ${CONF_FILE} 权限为 ${conf_perms}，文件含 S3 凭据，请执行 chmod 600" ;;
    esac
else
    echo "未找到 ${CONF_FILE}，使用环境变量/默认值"
fi

DOC_ENGINE="${DOC_ENGINE:-elasticsearch}"
case "${DOC_ENGINE}" in
    elasticsearch|infinity) ;;
    *)
        echo "ERROR: DOC_ENGINE 只能是 elasticsearch 或 infinity，当前: ${DOC_ENGINE}"
        exit 1
        ;;
esac
FIX_REPOS="${FIX_REPOS:-1}"
INSTALL_TOOLS="${INSTALL_TOOLS:-1}"

step() {
    echo ""
    echo "############################################################"
    echo "# $1"
    echo "############################################################"
}

run() {
    bash "$1"
}

if [ "$(id -u)" -ne 0 ]; then
    echo "ERROR: 需要 root 执行"
    exit 1
fi

# Infinity 默认把索引/段文件写到 S3，凭据只通过环境变量传入
if [ "${DOC_ENGINE}" != "elasticsearch" ] && [ "${INFINITY_USE_S3:-1}" = "1" ]; then
    if [ -z "${S3_ACCESS_KEY:-}" ] || [ -z "${S3_SECRET_KEY:-}" ]; then
        echo "ERROR: Infinity 默认使用 S3 对象存储，需要 S3_ACCESS_KEY / S3_SECRET_KEY"
        echo "  示例: S3_ACCESS_KEY=xxx S3_SECRET_KEY=yyy bash $0"
        echo "  Infinity 落本地盘: INFINITY_USE_S3=0 bash $0"
        exit 1
    fi
fi

echo "安装顺序确认:"
echo "  1. 环境预检"
echo "  2. Redis 7.2"
echo "  3. NATS 2.11"
if [ "${DOC_ENGINE}" = "elasticsearch" ]; then
    echo "  4. Elasticsearch 8.17.3"
else
    echo "  4. Infinity 0.7.5"
fi
echo "  5. S3 配置说明"
echo ""

# ---------- 1. 环境预检 ----------
step "1/5 环境预检"
prereq_args=()
[ "${FIX_REPOS}" = "1" ] && prereq_args+=("--fix-repos")
[ "${INSTALL_TOOLS}" = "1" ] && prereq_args+=("--install-tools")
bash "${SCRIPT_DIR}/00-prereq-check.sh" "${prereq_args[@]}"

# ---------- 2. Redis ----------
step "2/5 部署 Redis 7.2"
run "${SCRIPT_DIR}/02-cache-redis.sh"

# ---------- 3. NATS ----------
step "3/5 部署 NATS"
run "${SCRIPT_DIR}/03-nats-deploy.sh"

# ---------- 4. 文档引擎 ----------
if [ "${DOC_ENGINE}" = "elasticsearch" ]; then
    step "4/5 部署 Elasticsearch 8.17.3"
    run "${SCRIPT_DIR}/04-es-deploy.sh"
else
    step "4/5 部署 Infinity 0.7.5"
    run "${SCRIPT_DIR}/05-infinity-deploy.sh"
fi

# ---------- 5. S3 说明 ----------
step "5/5 S3 存储配置说明"
S3_BUCKET="${INFINITY_S3_BUCKET:-kb-artifacts}" bash "${SCRIPT_DIR}/06-s3-storage-config.sh"

# ---------- 汇总 ----------
echo ""
echo "============================================"
echo " 中间件安装完成"
echo "============================================"
ip=$(hostname -I 2>/dev/null | awk '{print $1}')
echo "本机 IP: ${ip}"
echo ""
echo "中间件连接信息（RAGFlow 应用部署时使用）:"
echo "  KVROCKS_HOST=${ip}"
echo "  KVROCKS_PORT=6379"
echo "  NATS_HOST=${ip}"
echo "  NATS_PORT=4222"
if [ "${DOC_ENGINE}" = "elasticsearch" ]; then
    echo "  DOC_ENGINE=elasticsearch"
    echo "  ES_HOST=${ip}"
    echo "  ES_PORT=9200"
    echo "  ES_USER=elastic"
    echo "  ELASTIC_PASSWORD=${ES_PASSWORD:-CHANGE_ME_MIDDLEWARE_PASSWORD}   # 放 k8s/secret.yaml"
else
    echo "  DOC_ENGINE=infinity"
    echo "  INFINITY_HOST=${ip}"
    echo "  INFINITY_PORT=23817"
    if [ "${INFINITY_USE_S3:-1}" = "1" ]; then
        s3_bucket="${INFINITY_S3_BUCKET:-kb-artifacts}"
        s3_prefix="${INFINITY_S3_PREFIX-ragflow-infinity-storage}"
        if [ -n "${s3_prefix}" ]; then
            echo "  Infinity S3 路径: ${s3_bucket}/${s3_prefix}/ (经 rclone 网关)"
        else
            echo "  Infinity S3 路径: ${s3_bucket}/ (直连桶根)"
        fi
    fi
fi
echo ""
echo "最后自查: bash ${SCRIPT_DIR}/check-deploy.sh"
