#!/usr/bin/env bash
# ============================================================
# Infinity 0.7.5 向量数据库部署 (RPM / systemd)
#
# 兼容性: 官方预编译二进制要求 glibc >= 2.30（依赖 GLIBC_2.26~2.30 符号），
#   CentOS 7（glibc 2.17）无法运行，脚本在开头直接报错。
#   适用于 RHEL/CentOS 8+ 或已升级 glibc 的机器。
#   包内 RPM 自带 /usr/lib/systemd/system/infinity.service
#
# CPU 变体:
#   v4 = AVX-512, v3 = AVX2, v2 = 老 CPU 兜底
#   脚本默认按 /proc/cpuinfo 自动选择，可用 INFINITY_VARIANT 覆盖
#
# 对象存储:
#   Infinity 0.7.5 没有 S3 prefix 配置，脚本在本机起 rclone S3 网关，
#   把桶内的一个目录暴露成独立桶，实现“同桶不同目录”:
#
#      Infinity --(bucket=ragflow-infinity-storage, 127.0.0.1:9005)--> rclone
#               --(kb-artifacts/ragflow-infinity-storage/)--> 企业 S3
#
#   RAGFlow 直连 S3 写 kb-artifacts/ragflow-storage/，两者互不覆盖。
#   真实 AK/SK 只落到 /etc/rclone/s3-gateway.conf (600)；
#   Infinity 配置里用的是网关本地生成的凭据。
#   INFINITY_S3_PREFIX= 可关闭网关，让 Infinity 直连桶根（不推荐）。
#
# 离线部署:
#   把 infinity-x86_64-<variant>.rpm 和 rclone-v<版本>-linux-amd64.zip
#   放进 PKG_DIR，脚本不会联网。
#
# 用法:
#   S3_ACCESS_KEY=xxx S3_SECRET_KEY=yyy bash 05-infinity-deploy.sh
#   INFINITY_S3_PREFIX=audit-repository-infinity bash 05-infinity-deploy.sh
#   INFINITY_S3_BUCKET=audit-repository bash 05-infinity-deploy.sh
#   INFINITY_VARIANT=v2 bash 05-infinity-deploy.sh
#   INFINITY_USE_S3=0 bash 05-infinity-deploy.sh   # 回落本地盘
# ============================================================
set -euo pipefail

# Infinity 0.7.5 的预编译二进制依赖 GLIBC_2.26~2.30，CentOS 7 无法加载
glibc_ver=$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{print $2}' || true)
if [ -z "${INFINITY_SKIP_GLIBC_CHECK:-}" ] && [ -n "${glibc_ver}" ]; then
    if ! awk -v v="${glibc_ver}" 'BEGIN { split(v, a, "."); if (a[1] > 2 || (a[1] == 2 && a[2]+0 >= 30)) exit 0; exit 1 }'; then
        echo "ERROR: Infinity 0.7.5 需要 glibc >= 2.30，当前 ${glibc_ver}"
        echo "  CentOS 7（glibc 2.17）无法运行 Infinity 0.7.5，请改用 Elasticsearch:"
        echo "  DOC_ENGINE=elasticsearch bash install-all.sh"
        echo "  如确认二进制兼容，可跳过检查: INFINITY_SKIP_GLIBC_CHECK=1 bash $0"
        exit 1
    fi
fi

INFINITY_VERSION="${INFINITY_VERSION:-0.7.5}"
PKG_DIR="${PKG_DIR:-/opt/packages}"
BIND_HOST="${BIND_HOST:-0.0.0.0}"
CLIENT_PORT="${CLIENT_PORT:-23817}"
HTTP_PORT="${HTTP_PORT:-23820}"
PSQL_PORT="${PSQL_PORT:-5432}"
INFINITY_BUFFER="${INFINITY_BUFFER:-4GB}"

# Infinity 0.7.5 的 [storage.object_storage] 只有 5 个字段，多写会报
# "Unrecognized config parameter"，也没有 prefix 选项。
USE_S3="${INFINITY_USE_S3:-1}"
S3_ENDPOINT="${S3_ENDPOINT:-http://s3.example.com:8060}"
S3_BUCKET="${INFINITY_S3_BUCKET:-${S3_BUCKET:-kb-artifacts}}"
S3_PREFIX="${INFINITY_S3_PREFIX-ragflow-infinity-storage}"
S3_REGION="${S3_REGION:-us-east-1}"
S3_ACCESS_KEY="${S3_ACCESS_KEY:-}"
S3_SECRET_KEY="${S3_SECRET_KEY:-}"

GATEWAY_HOST="${GATEWAY_HOST:-127.0.0.1}"
GATEWAY_PORT="${GATEWAY_PORT:-9005}"
RCLONE_VERSION="${RCLONE_VERSION:-1.76.0}"
RCLONE_BIN=/usr/local/bin/rclone
RCLONE_CONF=/etc/rclone/s3-gateway.conf
RCLONE_ENV=/etc/rclone/gateway.env
RCLONE_WRAPPER=/usr/local/sbin/rclone-s3-gateway
RCLONE_UNIT=/etc/systemd/system/rclone-s3-gateway.service

case "${S3_ENDPOINT}" in
    https://*) S3_SCHEME="https"; S3_URL="${S3_ENDPOINT#https://}" ;;
    http://*)  S3_SCHEME="http";  S3_URL="${S3_ENDPOINT#http://}" ;;
    *)         S3_SCHEME="http";  S3_URL="${S3_ENDPOINT}" ;;
esac
S3_URL="${S3_URL%/}"
if [ "${S3_SCHEME}" = "https" ]; then S3_HTTPS="true"; else S3_HTTPS="false"; fi

USE_GATEWAY=0
if [ "${USE_S3}" = "1" ] && [ -n "${S3_PREFIX}" ]; then
    USE_GATEWAY=1
fi

detect_variant() {
    if grep -qm1 '\bavx512f\b' /proc/cpuinfo 2>/dev/null; then
        echo v4
    elif grep -qm1 '\bavx2\b' /proc/cpuinfo 2>/dev/null; then
        echo v3
    else
        echo v2
    fi
}

VARIANT="${INFINITY_VARIANT:-$(detect_variant)}"

echo "=== 部署 Infinity ${INFINITY_VERSION} (${VARIANT}, systemd) ==="

if [ "$(id -u)" -ne 0 ]; then
    echo "ERROR: 需要 root 执行"
    exit 1
fi

# Infinity 把网关暴露的目录当作桶名，需满足 minio-cpp 的桶名校验。
validate_name() {
    local value="$1" label="$2"
    if ! [[ "${value}" =~ ^[A-Za-z0-9][A-Za-z0-9._:-]{1,61}[A-Za-z0-9]$ ]]; then
        echo "ERROR: ${label} 非法: '${value}'"
        echo "  要求 3-63 个字符，以字母/数字开头结尾，可含 . _ : -"
        exit 1
    fi
}

if [ "${USE_S3}" = "1" ]; then
    if [ -z "${S3_ACCESS_KEY}" ] || [ -z "${S3_SECRET_KEY}" ]; then
        echo "ERROR: Infinity 默认使用 S3 对象存储，需要提供 AK/SK"
        echo "  示例: S3_ACCESS_KEY=xxx S3_SECRET_KEY=yyy bash $0"
        echo "  不用 S3（落本地盘）: INFINITY_USE_S3=0 bash $0"
        exit 1
    fi
    if [[ "${S3_BUCKET}" == */* ]]; then
        echo "ERROR: INFINITY_S3_BUCKET 必须是 S3 桶名，不能带 '/'"
        echo "  目录用 INFINITY_S3_PREFIX 指定（默认 ragflow-infinity-storage）"
        exit 1
    fi
    validate_name "${S3_BUCKET}" "INFINITY_S3_BUCKET"
    [ "${USE_GATEWAY}" = "1" ] && validate_name "${S3_PREFIX}" "INFINITY_S3_PREFIX"

    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "${S3_SCHEME}://${S3_URL}/" 2>/dev/null || true)
    case "${code}" in
        200|401|403) echo "S3 endpoint 可达: ${S3_SCHEME}://${S3_URL} (HTTP ${code})" ;;
        000) echo "ERROR: 无法连接 ${S3_SCHEME}://${S3_URL}，先检查本机到对象存储的网络"
             exit 1 ;;
        *) echo "WARN: S3 endpoint 返回 HTTP ${code}，继续安装" ;;
    esac
fi

mkdir -p "${PKG_DIR}"
RPM="infinity-x86_64-${VARIANT}.rpm"
RPM_PATH="${PKG_DIR}/${RPM}"
BASE_URL="https://github.com/infiniflow/infinity/releases/download/v${INFINITY_VERSION}"

download() {
    local name="$1"
    local dest="$2"
    if [ -f "${dest}" ]; then
        echo "使用本地包: ${dest}"
        return 0
    fi
    echo "下载 ${name} ..."
    curl -fSL --retry 3 -o "${dest}.part" "${BASE_URL}/${name}"
    mv "${dest}.part" "${dest}"
}

download_rclone() {
    if [ -x "${RCLONE_BIN}" ]; then
        echo "使用已安装的 rclone: $("${RCLONE_BIN}" version 2>/dev/null | head -1)"
        return 0
    fi

    local zip="rclone-v${RCLONE_VERSION}-linux-amd64.zip"
    local path="${PKG_DIR}/${zip}"
    if [ ! -f "${path}" ]; then
        echo "下载 rclone ${RCLONE_VERSION} ..."
        curl -fSL --retry 3 -o "${path}.part" \
            "https://downloads.rclone.org/v${RCLONE_VERSION}/${zip}"
        mv "${path}.part" "${path}"
    else
        echo "使用本地包: ${path}"
    fi

    if ! command -v unzip >/dev/null 2>&1; then
        echo "rclone 包需要 unzip，尝试安装 ..."
        yum install -y unzip >/dev/null 2>&1 || true
    fi
    if ! command -v unzip >/dev/null 2>&1; then
        echo "ERROR: 缺少 unzip，无法解压 rclone"
        echo "  CentOS 7: bash 00-prereq-check.sh --fix-repos --install-tools"
        exit 1
    fi

    local tmp
    tmp=$(mktemp -d)
    unzip -q -o "${path}" -d "${tmp}"
    install -m 0755 "${tmp}/rclone-v${RCLONE_VERSION}-linux-amd64/rclone" "${RCLONE_BIN}"
    rm -rf "${tmp}"
    echo "已安装 $("${RCLONE_BIN}" version | head -1)"
}

rand_hex() {
    local bytes="$1"
    if command -v openssl >/dev/null 2>&1; then
        openssl rand -hex "${bytes}"
    else
        head -c "${bytes}" /dev/urandom | od -An -tx1 | tr -d ' \n'
    fi
}

setup_gateway() {
    download_rclone

    echo "配置 rclone S3 网关: ${S3_SCHEME}://${S3_URL}/${S3_BUCKET}/${S3_PREFIX}/"
    mkdir -p /etc/rclone
    chmod 700 /etc/rclone
    umask 077
    cat > "${RCLONE_CONF}" <<EOF
[oss]
type = s3
provider = Other
endpoint = ${S3_SCHEME}://${S3_URL}
access_key_id = ${S3_ACCESS_KEY}
secret_access_key = ${S3_SECRET_KEY}
region = ${S3_REGION}
force_path_style = true
EOF

    # 网关自身的凭据与真实 S3 凭据分离，只给 Infinity 使用
    local generate_env=0
    [ -f "${RCLONE_ENV}" ] || generate_env=1
    if [ "${generate_env}" = "1" ]; then
        cat > "${RCLONE_ENV}" <<EOF
GW_AK=ragflow-infinity-$(rand_hex 8)
GW_SK=$(rand_hex 24)
EOF
    fi
    chmod 600 "${RCLONE_CONF}" "${RCLONE_ENV}"

    local gw_ak gw_sk
    gw_ak=$(sed -n 's/^GW_AK=//p' "${RCLONE_ENV}" | head -1)
    gw_sk=$(sed -n 's/^GW_SK=//p' "${RCLONE_ENV}" | head -1)
    if [ -z "${gw_ak}" ] || [ -z "${gw_sk}" ]; then
        echo "ERROR: ${RCLONE_ENV} 内容不完整，删除后重跑以重新生成"
        exit 1
    fi
    GW_AK="${gw_ak}"
    GW_SK="${gw_sk}"

    # 用真实凭据验证 AK/SK 与桶访问，避免装完 Infinity 才发现认证失败
    if ! "${RCLONE_BIN}" --config "${RCLONE_CONF}" lsd "oss:${S3_BUCKET}" >/dev/null 2>&1; then
        echo "ERROR: 无法列出 S3 桶 ${S3_BUCKET}，检查 AK/SK、桶名与网络"
        exit 1
    fi

    cat > "${RCLONE_WRAPPER}" <<EOF
#!/bin/sh
set -eu
. ${RCLONE_ENV}
RCLONE_AUTH_KEY="\"\${GW_AK},\${GW_SK}\""
export RCLONE_AUTH_KEY
exec ${RCLONE_BIN} serve s3 'oss:${S3_BUCKET}' --addr '${GATEWAY_HOST}:${GATEWAY_PORT}' --config '${RCLONE_CONF}' --log-level INFO
EOF
    chmod 700 "${RCLONE_WRAPPER}"

    cat > "${RCLONE_UNIT}" <<EOF
[Unit]
Description=rclone S3 prefix gateway for Infinity
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${RCLONE_WRAPPER}
Restart=on-failure
RestartSec=5
LimitNOFILE=500000

[Install]
WantedBy=multi-user.target
EOF

    systemctl daemon-reload
    systemctl enable rclone-s3-gateway >/dev/null 2>&1 || true
    systemctl restart rclone-s3-gateway

    local i
    for i in $(seq 1 30); do
        if systemctl is-active --quiet rclone-s3-gateway \
            && (exec 3<>"/dev/tcp/${GATEWAY_HOST}/${GATEWAY_PORT}") 2>/dev/null; then
            exec 3>&- 2>/dev/null || true
            break
        fi
        sleep 1
    done
    if ! systemctl is-active --quiet rclone-s3-gateway; then
        echo "ERROR: rclone-s3-gateway 启动失败"
        journalctl -u rclone-s3-gateway --no-pager --lines=20 2>/dev/null || true
        exit 1
    fi
    if ! (exec 3<>"/dev/tcp/${GATEWAY_HOST}/${GATEWAY_PORT}") 2>/dev/null; then
        echo "ERROR: rclone-s3-gateway 未监听 ${GATEWAY_HOST}:${GATEWAY_PORT}"
        journalctl -u rclone-s3-gateway --no-pager --lines=20 2>/dev/null || true
        exit 1
    fi
    exec 3>&- 2>/dev/null || true

    # Infinity 启动时会 HeadBucket 这个“桶”，先创建 0 字节目录标记。
    # S3 没有真实目录，rclone mkdir 默认是空操作。
    if ! "${RCLONE_BIN}" --config "${RCLONE_CONF}" --s3-directory-markers \
        mkdir "oss:${S3_BUCKET}/${S3_PREFIX}" >/dev/null 2>&1; then
        echo "WARN: 目录标记创建失败；若 ${S3_PREFIX}/ 已存在可忽略"
    fi

    umask 022
}

configure_infinity_unit_dependency() {
    local dir=/etc/systemd/system/infinity.service.d
    if [ "${USE_GATEWAY}" = "1" ]; then
        mkdir -p "${dir}"
        cat > "${dir}/10-s3-gateway.conf" <<EOF
[Unit]
Wants=rclone-s3-gateway.service
After=rclone-s3-gateway.service
EOF
    else
        rm -f "${dir}/10-s3-gateway.conf"
        rmdir "${dir}" 2>/dev/null || true
        if [ -f "${RCLONE_UNIT}" ]; then
            systemctl disable --now rclone-s3-gateway >/dev/null 2>&1 || true
        fi
    fi
}

remove_object_storage_section() {
    local conf="$1" tmp
    tmp=$(mktemp)
    awk '
        /^\[storage\.object_storage\]/ { skip = 1; next }
        skip && /^\[/ { skip = 0 }
        !skip { print }
    ' "${conf}" > "${tmp}"
    mv "${tmp}" "${conf}"
}

apply_conf() {
    local conf="$1"
    [ -f "${conf}" ] || return 0
    sed -i \
        -e "s|^server_address.*|server_address           = \"${BIND_HOST}\"|" \
        -e "s|^http_port.*|http_port                = ${HTTP_PORT}|" \
        -e "s|^client_port.*|client_port              = ${CLIENT_PORT}|" \
        -e "s|^postgres_port.*|postgres_port            = ${PSQL_PORT}|" \
        -e "s|^buffer_manager_size.*|buffer_manager_size      = \"${INFINITY_BUFFER}\"|" \
        "${conf}"

    local storage_type
    if [ "${USE_S3}" = "1" ]; then
        storage_type=minio
    else
        storage_type=local
    fi
    if grep -q '^storage_type' "${conf}"; then
        sed -i "s|^storage_type.*|storage_type             = \"${storage_type}\"|" "${conf}"
    else
        sed -i "/^\[storage\]/a storage_type             = \"${storage_type}\"" "${conf}"
    fi

    remove_object_storage_section "${conf}"
    if [ "${USE_S3}" = "1" ]; then
        if [ "${USE_GATEWAY}" = "1" ]; then
            cat >> "${conf}" <<EOF

[storage.object_storage]
url                      = "${GATEWAY_HOST}:${GATEWAY_PORT}"
bucket_name              = "${S3_PREFIX}"
access_key               = "${GW_AK}"
secret_key               = "${GW_SK}"
enable_https             = false
EOF
        else
            cat >> "${conf}" <<EOF

[storage.object_storage]
url                      = "${S3_URL}"
bucket_name              = "${S3_BUCKET}"
access_key               = "${S3_ACCESS_KEY}"
secret_key               = "${S3_SECRET_KEY}"
enable_https             = ${S3_HTTPS}
EOF
        fi
    fi

    # 配置里有凭据：只有 root 与服务用户可读
    if id -u infinity >/dev/null 2>&1; then
        chown "root:infinity" "${conf}" 2>/dev/null || true
    else
        chown root:root "${conf}" 2>/dev/null || true
    fi
    if [ "${USE_S3}" = "1" ]; then
        chmod 640 "${conf}"
    else
        chmod 644 "${conf}"
    fi
}

start_service() {
    systemctl daemon-reload
    systemctl enable infinity >/dev/null 2>&1 || true
    systemctl restart infinity

    for i in $(seq 1 120); do
        if systemctl is-active --quiet infinity; then
            # 用 /dev/tcp 探测，避免依赖 ss
            if (exec 3<>"/dev/tcp/127.0.0.1/${CLIENT_PORT}") 2>/dev/null; then
                exec 3>&- 2>/dev/null || true
                return 0
            fi
        fi
        sleep 1
    done
    return 1
}

install_from_rpm() {
    download "${RPM}" "${RPM_PATH}"
    echo "安装 RPM ..."
    if ! yum -y localinstall "${RPM_PATH}" >/dev/null 2>&1; then
        echo "yum localinstall 失败，尝试 rpm -Uvh ..."
        rpm -Uvh --replacepkgs "${RPM_PATH}"
    fi
    apply_conf /usr/etc/infinity_conf.toml
    start_service
}

install_from_tarball() {
    local archive="infinity-x86_64-${VARIANT}.tar.gz"
    local path="${PKG_DIR}/${archive}"
    download "${archive}" "${path}"

    local dir=/opt/infinity
    rm -rf "${dir}"
    mkdir -p "${dir}"
    tar -xzf "${path}" -C "${dir}" --strip-components=1

    local bin
    bin=$(find "${dir}" -maxdepth 3 -type f -name infinity | head -1)
    if [ -z "${bin}" ]; then
        echo "ERROR: tar 包内未找到 infinity 可执行文件"
        return 1
    fi
    chmod +x "${bin}"

    local conf="${dir}/etc/infinity_conf.toml"
    if [ ! -f "${conf}" ]; then
        echo "ERROR: tar 包内未找到 infinity_conf.toml"
        return 1
    fi
    apply_conf "${conf}"

    id -u infinity >/dev/null 2>&1 || useradd --create-home --home-dir /var/infinity --skel /dev/null infinity
    mkdir -p /var/infinity
    chown -R infinity:infinity /var/infinity "${dir}"
    if [ "${USE_S3}" = "1" ]; then
        chown "root:infinity" "${conf}"
        chmod 640 "${conf}"
    fi

    cat > /etc/systemd/system/infinity.service <<EOF
[Unit]
Description=Infinity db
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=infinity
WorkingDirectory=/var/infinity
Environment=HOME=/var/infinity
ExecStart=${bin} -f ${conf}
Restart=on-failure
RestartSec=30
LimitCORE=1G
LimitNOFILE=500000

[Install]
WantedBy=multi-user.target
EOF
    start_service
}

GW_AK=""
GW_SK=""
if [ "${USE_GATEWAY}" = "1" ]; then
    setup_gateway
fi
configure_infinity_unit_dependency

if ! install_from_rpm; then
    echo ""
    echo "RPM 方式启动失败，尝试 tar.gz 回退 ..."
    systemctl --no-pager --lines=20 status infinity 2>/dev/null || true
    install_from_tarball
fi

echo ""
echo "=== Infinity 部署成功 ==="
echo "Thrift/Client 端口: ${CLIENT_PORT} (RAGFlow 使用)"
echo "HTTP 端口:          ${HTTP_PORT}"
echo "PostgreSQL 端口:    ${PSQL_PORT}"
echo "数据目录:           /var/infinity"
echo "状态: systemctl status infinity"
echo ""
echo "K8s 配置对应关系:"
echo "  DOC_ENGINE=infinity"
echo "  INFINITY_HOST=<本机IP>"
echo "  INFINITY_PORT=${CLIENT_PORT}"
echo ""
if [ "${USE_S3}" = "1" ] && [ "${USE_GATEWAY}" = "1" ]; then
    echo "对象存储: ${S3_SCHEME}://${S3_URL}/${S3_BUCKET}/${S3_PREFIX}/ (storage_type=minio)"
    echo "  Infinity 认为桶名是 ${S3_PREFIX}，经由 rclone 网关 ${GATEWAY_HOST}:${GATEWAY_PORT} 写入"
    echo "  网关服务: systemctl status rclone-s3-gateway"
    echo "  真实 S3 凭据: ${RCLONE_CONF} (600)，网关凭据: ${RCLONE_ENV} (600)"
    echo "  Infinity 的 WAL、catalog、临时文件仍在 /var/infinity"
elif [ "${USE_S3}" = "1" ]; then
    echo "对象存储: ${S3_SCHEME}://${S3_URL}/${S3_BUCKET} (storage_type=minio，直连桶根)"
    echo "  Infinity 的索引/段文件落 S3；WAL、catalog、临时文件仍在 /var/infinity"
else
    echo "对象存储: 未启用，Infinity 数据全部落本地 /var/infinity"
fi
