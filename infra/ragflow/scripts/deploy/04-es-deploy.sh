#!/usr/bin/env bash
# ============================================================
# Elasticsearch 8.17.3 部署 (systemd)
#
# 说明:
#   - ES 官方 tar.gz 自带 JDK 23，不需要系统安装 Java
#   - RAGFlow Go 使用 go-elasticsearch/v8，需要 ES 8.x
#   - CentOS 7 (glibc 2.17) 通常可用；解压后先运行自带 JDK 验证，
#     若自带 JDK 不兼容，可用 ES_JAVA_HOME 指定可用的 JDK（如 Corretto 21）
#   - 内存建议 >= 8GB
#   - 与 Infinity 二选一，DOC_ENGINE=elasticsearch|infinity
#
# 离线部署: 把 elasticsearch-8.17.3-linux-x86_64.tar.gz 放进 PKG_DIR
#
# 用法:
#   bash 04-es-deploy.sh
#   ES_HEAP=4g ES_PASSWORD='xxx' bash 04-es-deploy.sh
#   ES_JAVA_HOME=/usr/lib/jvm/corretto-21 bash 04-es-deploy.sh
#   ES_VERIFY=1 bash 04-es-deploy.sh      # 额外校验 sha512
# ============================================================
set -euo pipefail

ES_VERSION="${ES_VERSION:-8.17.3}"
PKG_DIR="${PKG_DIR:-/opt/packages}"
INSTALL_DIR="${INSTALL_DIR:-/opt/elasticsearch}"
DATA_DIR="${DATA_DIR:-/data/elasticsearch}"
ES_HEAP="${ES_HEAP:-2g}"
ES_PASSWORD="${ES_PASSWORD:-CHANGE_ME_MIDDLEWARE_PASSWORD}"
ES_JAVA_HOME="${ES_JAVA_HOME:-}"
BIND_HOST="${BIND_HOST:-0.0.0.0}"
HTTP_PORT="${HTTP_PORT:-9200}"
ES_VERIFY="${ES_VERIFY:-0}"

echo "=== 部署 Elasticsearch ${ES_VERSION} (systemd) ==="

if [ "$(id -u)" -ne 0 ]; then
    echo "ERROR: 需要 root 执行"
    exit 1
fi

id -u elasticsearch >/dev/null 2>&1 || useradd -r -s /sbin/nologin -d "${DATA_DIR}" elasticsearch
mkdir -p "${INSTALL_DIR}" "${DATA_DIR}/data" "${DATA_DIR}/logs" "${PKG_DIR}"

ARCHIVE="elasticsearch-${ES_VERSION}-linux-x86_64.tar.gz"
PKG="${PKG_DIR}/${ARCHIVE}"

if [ -f "${PKG}" ]; then
    echo "使用本地包: ${PKG}"
else
    echo "下载 ${ARCHIVE} (约 600MB) ..."
    curl -fSL --retry 3 -o "${PKG}.part" \
        "https://artifacts.elastic.co/downloads/elasticsearch/${ARCHIVE}"
    mv "${PKG}.part" "${PKG}"
fi

if [ "${ES_VERIFY}" = "1" ]; then
    echo "校验 sha512 ..."
    expected=$(curl -fsSL "https://artifacts.elastic.co/downloads/elasticsearch/${ARCHIVE}.sha512")
    actual=$(sha512sum "${PKG}" | awk '{print $1}')
    if [ "${expected}" != "${actual}" ]; then
        echo "ERROR: sha512 不匹配"
        echo "  expected: ${expected}"
        echo "  actual:   ${actual}"
        exit 1
    fi
    echo "sha512 OK"
fi

# ES 硬性要求
if [ "$(sysctl -n vm.max_map_count)" -lt 262144 ]; then
    sysctl -w vm.max_map_count=262144 >/dev/null
    echo "vm.max_map_count=262144" > /etc/sysctl.d/99-elasticsearch.conf
    echo "已设置 vm.max_map_count=262144"
fi

FRESH=0
if [ -z "$(ls -A "${DATA_DIR}/data" 2>/dev/null)" ]; then
    FRESH=1
fi

if [ ! -x "${INSTALL_DIR}/bin/elasticsearch" ]; then
    tar -xzf "${PKG}" -C "${INSTALL_DIR}" --strip-components=1
fi

if [ ! -x "${INSTALL_DIR}/bin/elasticsearch" ]; then
    echo "ERROR: 解压后未找到 bin/elasticsearch"
    exit 1
fi

# 自带 JDK 预检：ES 8.17 捆绑 JDK 23，glibc 过旧时在这里直接报错
if [ -n "${ES_JAVA_HOME}" ]; then
    JAVA_BIN="${ES_JAVA_HOME}/bin/java"
    if [ ! -x "${JAVA_BIN}" ]; then
        echo "ERROR: ES_JAVA_HOME 下没有可执行的 bin/java: ${ES_JAVA_HOME}"
        exit 1
    fi
else
    JAVA_BIN="${INSTALL_DIR}/jdk/bin/java"
fi
if ! "${JAVA_BIN}" -version >/tmp/ragflow-es-java-check.log 2>&1; then
    echo "ERROR: JDK 无法在当前系统运行（通常是 glibc 版本过低）"
    cat /tmp/ragflow-es-java-check.log
    echo "可安装兼容 glibc 2.17 的 JDK（如 Amazon Corretto 21）后重试:"
    echo "  ES_JAVA_HOME=/usr/lib/jvm/corretto-21 bash $0"
    exit 1
fi
echo "JDK 预检通过: $("${JAVA_BIN}" -version 2>&1 | head -1)"

# 首次安装时写入配置；重装/升级保留已有配置
if ! grep -q '# >>> ragflow managed settings' "${INSTALL_DIR}/config/elasticsearch.yml" 2>/dev/null; then
    cat >> "${INSTALL_DIR}/config/elasticsearch.yml" <<EOF

# >>> ragflow managed settings
cluster.name: ragflow-es
node.name: es01
path.data: ${DATA_DIR}/data
path.logs: ${DATA_DIR}/logs
network.host: ${BIND_HOST}
http.port: ${HTTP_PORT}
transport.port: 9300
discovery.type: single-node
xpack.security.enabled: true
xpack.security.autoconfiguration.enabled: false
xpack.security.http.ssl.enabled: false
xpack.security.transport.ssl.enabled: false
ingest.geoip.downloader.enabled: false
# <<< ragflow managed settings
EOF
fi

mkdir -p "${INSTALL_DIR}/config/jvm.options.d"
cat > "${INSTALL_DIR}/config/jvm.options.d/heap.options" <<EOF
-Xms${ES_HEAP}
-Xmx${ES_HEAP}
EOF

chown -R elasticsearch:elasticsearch "${INSTALL_DIR}" "${DATA_DIR}"

java_env=""
if [ -n "${ES_JAVA_HOME}" ]; then
    java_env="Environment=ES_JAVA_HOME=${ES_JAVA_HOME}"
fi

cat > /etc/systemd/system/elasticsearch.service <<EOF
[Unit]
Description=Elasticsearch ${ES_VERSION}
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=elasticsearch
Group=elasticsearch
Environment=ES_PATH_CONF=${INSTALL_DIR}/config
${java_env}
ExecStart=${INSTALL_DIR}/bin/elasticsearch
Restart=always
RestartSec=10
LimitNOFILE=65535
LimitNPROC=4096
LimitMEMLOCK=infinity
TimeoutStartSec=180

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable elasticsearch >/dev/null
systemctl restart elasticsearch || true

echo "等待 Elasticsearch 启动..."
for i in $(seq 1 120); do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:${HTTP_PORT}" 2>/dev/null || true)
    if [ "${code}" = "200" ] || [ "${code}" = "401" ]; then
        break
    fi
    sleep 2
done

code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "http://127.0.0.1:${HTTP_PORT}" 2>/dev/null || true)
if [ "${code}" != "200" ] && [ "${code}" != "401" ]; then
    echo "ERROR: Elasticsearch 未就绪 (HTTP ${code})"
    systemctl --no-pager --lines=40 status elasticsearch || true
    echo "--- ES 日志 ---"
    find "${DATA_DIR}/logs" -name '*.log' -type f 2>/dev/null | while read -r log; do
        echo "==> ${log} <=="
        tail -n 40 "${log}"
    done
    exit 1
fi

# 首次安装时设置 elastic 密码。已有数据时不重置，避免打断生产环境。
if [ "${FRESH}" = "1" ] || [ "${ES_RESET_PASSWORD:-0}" = "1" ]; then
    echo "初始化 elastic 用户密码..."
    tmp_line=$(sudo -u elasticsearch "${INSTALL_DIR}/bin/elasticsearch-reset-password" \
        -u elastic -b -s --url "http://127.0.0.1:${HTTP_PORT}" 2>/dev/null | tail -1 | tr -d '\r' || true)
    tmp_pw="${tmp_line#New password: }"

    if [ -z "${tmp_pw}" ]; then
        echo "ERROR: 获取临时密码失败，请手动执行:"
        echo "  sudo -u elasticsearch ${INSTALL_DIR}/bin/elasticsearch-reset-password -u elastic -b -s --url http://127.0.0.1:${HTTP_PORT}"
        exit 1
    fi

    if ! curl -fsS -u "elastic:${tmp_pw}" -X POST \
        "http://127.0.0.1:${HTTP_PORT}/_security/user/elastic/_password" \
        -H 'Content-Type: application/json' \
        -d "{\"password\":\"${ES_PASSWORD}\"}" >/dev/null; then
        echo "ERROR: 设置 elastic 密码失败"
        exit 1
    fi
fi

if curl -fsS -u "elastic:${ES_PASSWORD}" "http://127.0.0.1:${HTTP_PORT}/_cluster/health" >/dev/null; then
    health=$(curl -fsS -u "elastic:${ES_PASSWORD}" "http://127.0.0.1:${HTTP_PORT}/_cluster/health" \
        | sed -n 's/.*"status"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
    echo ""
    echo "=== Elasticsearch 部署成功 ==="
    echo "地址: http://${BIND_HOST}:${HTTP_PORT}"
    echo "用户: elastic / ${ES_PASSWORD}"
    echo "集群状态: ${health:-unknown}"
    echo "数据目录: ${DATA_DIR}/data"
    echo "状态: systemctl status elasticsearch"
    echo ""
    echo "K8s 配置对应关系:"
    echo "  DOC_ENGINE=elasticsearch"
    echo "  ES_HOST=<本机IP>"
    echo "  ES_PORT=${HTTP_PORT}"
    echo "  ES_USER=elastic"
    echo "  ELASTIC_PASSWORD=${ES_PASSWORD}   # 放 k8s/secret.yaml"
    echo ""
    echo "防火墙放行（如启用 firewalld，只放行 RAGFlow/K8s 节点网段）:"
    echo "  firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=<K8S_NODE_CIDR> port port=${HTTP_PORT} protocol=tcp accept'"
    echo "  firewall-cmd --reload"
    echo ""
    echo "中文分词可选(任选其一):"
    echo "  ${INSTALL_DIR}/bin/elasticsearch-plugin install analysis-smartcn"
    echo "  ${INSTALL_DIR}/bin/elasticsearch-plugin install analysis-icu"
else
    echo "ERROR: 密码验证失败 (FRESH=${FRESH})"
    echo "如已手动改过密码，可执行: ES_RESET_PASSWORD=1 bash $0"
    exit 1
fi
