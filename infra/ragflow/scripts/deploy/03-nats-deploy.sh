#!/usr/bin/env bash
# ============================================================
# NATS Server 部署 (systemd, JetStream)
#
# 版本: 2.11.4（官方 release 只提供 linux-amd64.tar.gz）
# 安全: RAGFlow Go 的 NATS 客户端不传认证信息，
#       因此 NATS 侧不能开 authorization，只能靠网络隔离。
#       务必用 firewalld / 安全组只放行 RAGFlow 所在主机。
#
# 离线部署: 把 nats-server-v<版本>-linux-amd64.tar.gz 放进 PKG_DIR
#
# 用法:
#   bash 03-nats-deploy.sh
#   NATS_MAX_FILE_STORE=100GB bash 03-nats-deploy.sh
# ============================================================
set -euo pipefail

NATS_VERSION="${NATS_VERSION:-2.11.4}"
PKG_DIR="${PKG_DIR:-/opt/packages}"
INSTALL_DIR="${INSTALL_DIR:-/opt/nats}"
DATA_DIR="${DATA_DIR:-/data/nats}"
BIND_HOST="${BIND_HOST:-0.0.0.0}"
CLIENT_PORT="${CLIENT_PORT:-4222}"
MONITOR_PORT="${MONITOR_PORT:-8222}"
MAX_FILE_STORE="${NATS_MAX_FILE_STORE:-10GB}"
MAX_MEM_STORE="${NATS_MAX_MEM_STORE:-1GB}"

echo "=== 部署 NATS Server ${NATS_VERSION} (systemd) ==="

if [ "$(id -u)" -ne 0 ]; then
    echo "ERROR: 需要 root 执行"
    exit 1
fi

if ! command -v tar >/dev/null 2>&1; then
    echo "ERROR: 缺少 tar，先执行: bash 00-prereq-check.sh --fix-repos --install-tools"
    exit 1
fi

id -u nats >/dev/null 2>&1 || useradd -r -s /sbin/nologin -d "${DATA_DIR}" nats
mkdir -p "${INSTALL_DIR}/bin" "${INSTALL_DIR}/conf" "${DATA_DIR}/jetstream" "${DATA_DIR}/log" "${PKG_DIR}"

ARCHIVE="nats-server-v${NATS_VERSION}-linux-amd64.tar.gz"
PKG="${PKG_DIR}/${ARCHIVE}"

if [ -f "${PKG}" ]; then
    echo "使用本地包: ${PKG}"
else
    echo "下载 ${ARCHIVE} ..."
    curl -fSL --retry 3 -o "${PKG}.part" \
        "https://github.com/nats-io/nats-server/releases/download/v${NATS_VERSION}/${ARCHIVE}"
    mv "${PKG}.part" "${PKG}"
fi

# 包内目录为 nats-server-v<版本>-linux-amd64/，剥离一层
tar -xzf "${PKG}" -C "${INSTALL_DIR}/bin" --strip-components=1
chmod +x "${INSTALL_DIR}/bin/nats-server"

if [ ! -x "${INSTALL_DIR}/bin/nats-server" ]; then
    echo "ERROR: 解压后未找到 nats-server"
    exit 1
fi

cat > "${INSTALL_DIR}/conf/nats.conf" <<EOF
host: ${BIND_HOST}
port: ${CLIENT_PORT}

jetstream {
    store_dir: ${DATA_DIR}/jetstream
    max_memory_store: ${MAX_MEM_STORE}
    max_file_store: ${MAX_FILE_STORE}
}

http: ${BIND_HOST}:${MONITOR_PORT}

log_file: "${DATA_DIR}/log/nats.log"
logtime: true
debug: false
EOF

chown -R nats:nats "${INSTALL_DIR}" "${DATA_DIR}"

if ! "${INSTALL_DIR}/bin/nats-server" -t -c "${INSTALL_DIR}/conf/nats.conf"; then
    echo "ERROR: nats.conf 校验失败"
    exit 1
fi

cat > /etc/systemd/system/nats.service <<EOF
[Unit]
Description=NATS Server (JetStream) for RAGFlow
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=nats
Group=nats
ExecStart=${INSTALL_DIR}/bin/nats-server -c ${INSTALL_DIR}/conf/nats.conf
Restart=always
RestartSec=5
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable nats >/dev/null
systemctl restart nats || true

for i in $(seq 1 30); do
    if curl -fsS --max-time 2 "http://127.0.0.1:${MONITOR_PORT}/healthz" 2>/dev/null | grep -q ok; then
        echo ""
        echo "=== NATS 部署成功 ==="
        echo "Client 端口: ${CLIENT_PORT}"
        echo "Monitor 端口: ${MONITOR_PORT}"
        echo "JetStream: ${DATA_DIR}/jetstream (file store ${MAX_FILE_STORE})"
        echo "配置文件: ${INSTALL_DIR}/conf/nats.conf"
        echo "状态: systemctl status nats"
        echo ""
        echo "K8s 配置对应关系:"
        echo "  NATS_HOST=<本机IP>"
        echo "  NATS_PORT=${CLIENT_PORT}"
        echo ""
        echo "安全提醒: NATS 未启用认证，请只放行 RAGFlow 所在主机:"
        echo "  firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=<RAGFLOW_IP> port port=${CLIENT_PORT} protocol=tcp accept'"
        echo "  firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=<RAGFLOW_IP> port port=${MONITOR_PORT} protocol=tcp accept'"
        echo "  firewall-cmd --reload"
        exit 0
    fi
    sleep 1
done

echo "ERROR: NATS 启动失败"
systemctl --no-pager --lines=30 status nats || true
echo ""
echo "--- /data/nats/log/nats.log (最后 30 行) ---"
tail -n 30 "${DATA_DIR}/log/nats.log" 2>/dev/null || true
echo "--- journalctl -u nats (最后 30 行) ---"
journalctl -u nats -n 30 --no-pager 2>/dev/null || true
exit 1
