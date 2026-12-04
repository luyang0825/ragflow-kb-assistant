#!/usr/bin/env bash
# ============================================================
# 缓存/锁/队列后端部署 (Redis 7.2, systemd)
#
# 为什么不是 Kvrocks:
#   Kvrocks 官方 release 没有发布二进制包，CentOS 7 上需要
#   GCC 8+/CMake 3.18+ 从源码编译（SCL devtoolset）。
#   RAGFlow Go 侧只需要 Redis 协议（SET/GET/LUA/Streams），
#   配置段名仍为 kvrocks，标准 Redis 7 可直接接管。
#
# 离线部署: 把 redis-<版本>.tar.gz 放进 PKG_DIR（默认 /opt/packages）
#
# 用法:
#   bash 02-cache-redis.sh
#   REDIS_PASSWORD='xxx' BIND_HOST=198.51.100.11 bash 02-cache-redis.sh
# ============================================================
set -euo pipefail

REDIS_VERSION="${REDIS_VERSION:-7.2.9}"
PKG_DIR="${PKG_DIR:-/opt/packages}"
INSTALL_DIR="${INSTALL_DIR:-/opt/redis}"
DATA_DIR="${DATA_DIR:-/data/redis}"
BIND_HOST="${BIND_HOST:-0.0.0.0}"
BIND_PORT="${BIND_PORT:-6379}"
REDIS_PASSWORD="${REDIS_PASSWORD:-CHANGE_ME_MIDDLEWARE_PASSWORD}"
MAXMEMORY="${REDIS_MAXMEMORY:-8gb}"

echo "=== 部署 Redis ${REDIS_VERSION} (systemd) ==="

if [ "$(id -u)" -ne 0 ]; then
    echo "ERROR: 需要 root 执行"
    exit 1
fi

for t in gcc make tar; do
    if ! command -v "$t" >/dev/null 2>&1; then
        echo "ERROR: 缺少 ${t}，先执行: bash 00-prereq-check.sh --fix-repos --install-tools"
        exit 1
    fi
done

id -u redis >/dev/null 2>&1 || useradd -r -s /sbin/nologin -d "${DATA_DIR}" redis
mkdir -p "${INSTALL_DIR}" "${DATA_DIR}" "${PKG_DIR}"

TARBALL="redis-${REDIS_VERSION}.tar.gz"
PKG="${PKG_DIR}/${TARBALL}"

if [ -f "${PKG}" ]; then
    echo "使用本地包: ${PKG}"
else
    echo "下载 ${TARBALL} ..."
    curl -fSL --retry 3 -o "${PKG}.part" "https://download.redis.io/releases/${TARBALL}"
    mv "${PKG}.part" "${PKG}"
fi

BUILD_DIR=$(mktemp -d /tmp/redis-build.XXXXXX)
trap 'rm -rf "${BUILD_DIR}"' EXIT

tar -xzf "${PKG}" -C "${BUILD_DIR}" --strip-components=1
echo "编译中（CentOS 7 单核约 1-3 分钟）..."
make -C "${BUILD_DIR}" -j"$(nproc)" >/dev/null
make -C "${BUILD_DIR}" install PREFIX="${INSTALL_DIR}" >/dev/null

cat > "${INSTALL_DIR}/redis.conf" <<EOF
bind ${BIND_HOST}
protected-mode yes
port ${BIND_PORT}
daemonize no
supervised no
pidfile /run/redis/redis.pid
loglevel notice
logfile ${DATA_DIR}/redis.log
dir ${DATA_DIR}

# RAGFlow 配置段名为 kvrocks，连接口令与该值保持一致
requirepass ${REDIS_PASSWORD}

# 持久化: AOF 为主，RDB 兜底
appendonly yes
appendfsync everysec
save 900 1
save 300 10

# 缓存淘汰: 只淘汰带 TTL 的 key，避免误删锁/令牌桶
maxmemory ${MAXMEMORY}
maxmemory-policy volatile-lru
EOF

mkdir -p /run/redis
chown -R redis:redis "${INSTALL_DIR}" "${DATA_DIR}" /run/redis

cat > /etc/systemd/system/redis.service <<EOF
[Unit]
Description=Redis (RAGFlow cache backend)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=redis
Group=redis
ExecStart=${INSTALL_DIR}/bin/redis-server ${INSTALL_DIR}/redis.conf
RuntimeDirectory=redis
Restart=always
RestartSec=5
LimitNOFILE=65535
TimeoutStopSec=30

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable redis >/dev/null
systemctl restart redis || true

for i in $(seq 1 20); do
    if "${INSTALL_DIR}/bin/redis-cli" -p "${BIND_PORT}" -a "${REDIS_PASSWORD}" \
        --no-auth-warning ping 2>/dev/null | grep -q PONG; then
        echo ""
        echo "=== Redis 部署成功 ==="
        echo "地址: ${BIND_HOST}:${BIND_PORT}"
        echo "密码: ${REDIS_PASSWORD}"
        echo "数据目录: ${DATA_DIR}"
        echo "配置文件: ${INSTALL_DIR}/redis.conf"
        echo "状态: systemctl status redis"
        echo ""
        echo "K8s 配置对应关系:"
        echo "  KVROCKS_HOST=<本机IP>"
        echo "  KVROCKS_PORT=${BIND_PORT}"
        echo "  REDIS_PASSWORD=${REDIS_PASSWORD}"
        exit 0
    fi
    sleep 1
done

echo "ERROR: Redis 启动失败"
systemctl --no-pager --lines=30 status redis || true
exit 1
