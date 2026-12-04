#!/usr/bin/env bash
# ============================================================
# CentOS 7 部署前环境检查
#
# 用法:
#   bash 00-prereq-check.sh                 # 只检查，不改系统
#   bash 00-prereq-check.sh --fix-repos     # 把 yum 源切到 vault.centos.org
#   bash 00-prereq-check.sh --install-tools # yum 安装 curl/tar/gcc/make
#   bash 00-prereq-check.sh --fix-repos --install-tools
#
# 背景: CentOS 7 已于 2024-06-30 EOL，官方 mirrorlist 失效，
#       yum 会报 "Could not retrieve mirrorlist"。需要切到 vault 源。
# ============================================================
set -uo pipefail

FIX_REPOS=0
INSTALL_TOOLS=0

for arg in "$@"; do
    case "${arg}" in
        --fix-repos)     FIX_REPOS=1 ;;
        --install-tools) INSTALL_TOOLS=1 ;;
        -h|--help)       sed -n '2,14p' "$0"; exit 0 ;;
        *) echo "未知参数: ${arg}"; exit 2 ;;
    esac
done

ok()   { echo "  [OK]   $*"; }
miss() { echo "  [MISS] $*"; }
warn() { echo "  [WARN] $*"; }
item() { echo ""; echo "--- $* ---"; }

echo "============================================"
echo " CentOS 7 部署前检查"
echo " 时间: $(date '+%Y-%m-%d %H:%M:%S')"
echo "============================================"

# ---------- 系统信息 ----------
item "系统"
if [ -r /etc/os-release ]; then
    os_pretty=$(grep '^PRETTY_NAME=' /etc/os-release | cut -d'"' -f2)
    echo "  系统: ${os_pretty}"
    if ! grep -q 'VERSION_ID="7' /etc/os-release; then
        warn "本脚本针对 CentOS/RHEL 7，当前系统不是 7.x"
    fi
else
    warn "无法读取 /etc/os-release"
fi
echo "  内核: $(uname -r)"
echo "  架构: $(uname -m)"

if [ "$(uname -m)" != "x86_64" ]; then
    warn "中间件脚本只验证了 x86_64，其他架构需换对应包"
fi

# ---------- glibc ----------
item "glibc"
if command -v getconf >/dev/null 2>&1; then
    glibc_ver=$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{print $2}')
    echo "  glibc: ${glibc_ver:-未知}"
    case "${glibc_ver:-0}" in
        2.1[7-9]*|2.[2-9]*) ok "glibc >= 2.17，满足 Elasticsearch/NATS/Redis 要求（Infinity 需 2.30+）" ;;
        *) warn "glibc 低于 2.17，Elasticsearch 自带 JDK 与 NATS 可能无法运行" ;;
    esac
else
    warn "找不到 getconf"
fi

# ---------- CPU 能力 ----------
item "CPU"
cpu_model=$(awk -F': ' '/model name/{print $2; exit}' /proc/cpuinfo 2>/dev/null)
cpu_cores=$(grep -c '^processor' /proc/cpuinfo 2>/dev/null)
echo "  型号: ${cpu_model:-未知}"
echo "  逻辑核数: ${cpu_cores:-未知}"

if grep -qm1 '\bavx512f\b' /proc/cpuinfo 2>/dev/null; then
    infinity_variant=v4
    ok "支持 AVX-512（Infinity 对应 v4 包）"
elif grep -qm1 '\bavx2\b' /proc/cpuinfo 2>/dev/null; then
    infinity_variant=v3
    ok "支持 AVX2（Infinity 对应 v3 包）"
else
    infinity_variant=v2
    warn "不支持 AVX2（Infinity 只能用 v2 包，性能较低）"
fi

# ---------- 内存与磁盘 ----------
item "内存"
mem_mb=$(awk '/MemTotal/{printf "%d", $2/1024}' /proc/meminfo 2>/dev/null)
echo "  总内存: ${mem_mb:-未知} MB"
if [ -n "${mem_mb:-}" ] && [ "${mem_mb}" -lt 8000 ]; then
    warn "内存 < 8GB，ES 与 Infinity 建议至少 8GB；可考虑加大 swap 或只用其中一项"
fi

item "磁盘"
df -h / /data 2>/dev/null | sed 's/^/  /'
for d in /data /opt; do
    if [ -d "$d" ]; then
        avail_gb=$(df -BG "$d" 2>/dev/null | awk 'NR==2{gsub("G","",$4); print $4}')
        if [ -n "${avail_gb:-}" ] && [ "${avail_gb}" -lt 50 ]; then
            warn "${d} 可用空间 ${avail_gb}GB，ES/Infinity 数据盘建议 >= 100GB"
        fi
    fi
done

# ---------- systemd ----------
item "systemd"
if command -v systemctl >/dev/null 2>&1; then
    ok "systemd $(systemctl --version | head -1 | awk '{print $2}')"
else
    warn "没有 systemd，脚本的 systemd unit 安装部分不适用"
fi

# ---------- 基础工具 ----------
item "基础工具"
missing_tools=""
for t in curl tar gcc make ss unzip openssl; do
    if command -v "$t" >/dev/null 2>&1; then
        ok "$t"
    else
        miss "$t"
        missing_tools="${missing_tools} ${t}"
    fi
done

if [ -n "${missing_tools}" ]; then
    warn "缺失工具:${missing_tools}"
    echo "        可执行: bash $0 --fix-repos --install-tools"
fi

# ---------- yum 源 ----------
item "yum 源"
if command -v yum >/dev/null 2>&1; then
    if timeout 25 yum -q makecache >/dev/null 2>&1; then
        ok "yum 源可用"
    else
        warn "yum makecache 失败：CentOS 7 已 EOL，mirrorlist 通常已失效"
        echo "        修复: bash $0 --fix-repos"
    fi
else
    warn "没有 yum"
fi

# ---------- 端口占用 ----------
item "常用端口占用"
for port in 3306 6379 4222 8222 9200 23817 9005 9380 9381; do
    if command -v ss >/dev/null 2>&1 && ss -tln 2>/dev/null | grep -q ":${port} "; then
        warn "端口 ${port} 已被占用"
    fi
done

# ---------- 可选的源修复 ----------
fix_repos() {
    local ts
    ts=$(date +%Y%m%d%H%M%S)
    local repo=/etc/yum.repos.d/CentOS-Base.repo

    if [ -f "$repo" ]; then
        cp -a "$repo" "${repo}.bak.${ts}"
        echo "  已备份: ${repo}.bak.${ts}"
    fi

    cat > "$repo" <<'EOF'
[base]
name=CentOS-7 - Base - vault
baseurl=https://vault.centos.org/7.9.2009/os/$basearch/
gpgcheck=1
enabled=1
gpgkey=file:///etc/pki/rpm-gpg/RPM-GPG-KEY-CentOS-7

[updates]
name=CentOS-7 - Updates - vault
baseurl=https://vault.centos.org/7.9.2009/updates/$basearch/
gpgcheck=1
enabled=1
gpgkey=file:///etc/pki/rpm-gpg/RPM-GPG-KEY-CentOS-7

[extras]
name=CentOS-7 - Extras - vault
baseurl=https://vault.centos.org/7.9.2009/extras/$basearch/
gpgcheck=1
enabled=1
gpgkey=file:///etc/pki/rpm-gpg/RPM-GPG-KEY-CentOS-7

[centosplus]
name=CentOS-7 - Plus - vault
baseurl=https://vault.centos.org/7.9.2009/centosplus/$basearch/
gpgcheck=1
enabled=0
gpgkey=file:///etc/pki/rpm-gpg/RPM-GPG-KEY-CentOS-7
EOF

    # EPEL 7 也已归档，补一个可用源
    local epel=/etc/yum.repos.d/epel.repo
    if [ -f "$epel" ]; then
        cp -a "$epel" "${epel}.bak.${ts}"
    fi
    cat > "$epel" <<'EOF'
[epel]
name=EPEL-7 - Archive
baseurl=https://archives.fedoraproject.org/pub/archive/epel/7/$basearch/
enabled=1
gpgcheck=1
gpgkey=file:///etc/pki/rpm-gpg/RPM-GPG-KEY-EPEL-7
EOF

    if [ ! -f /etc/pki/rpm-gpg/RPM-GPG-KEY-EPEL-7 ]; then
        curl -fsSL -o /etc/pki/rpm-gpg/RPM-GPG-KEY-EPEL-7 \
            https://archives.fedoraproject.org/pub/archive/epel/RPM-GPG-KEY-EPEL-7 2>/dev/null || true
    fi

    echo "  已切换到 vault.centos.org 与 EPEL 归档源"
    yum clean all >/dev/null 2>&1 || true
    if timeout 60 yum -q makecache >/dev/null 2>&1; then
        ok "yum 源修复完成"
    else
        warn "yum 仍然失败，请检查服务器到 vault.centos.org 的网络"
    fi
}

if [ "${FIX_REPOS}" = "1" ]; then
    item "修复 yum 源"
    fix_repos
fi

# ---------- 可选安装工具 ----------
if [ "${INSTALL_TOOLS}" = "1" ]; then
    item "安装基础工具"
    if yum install -y curl tar gcc gcc-c++ make iproute unzip openssl >/dev/null 2>&1; then
        ok "基础工具安装完成"
    else
        warn "安装失败，请先修复 yum 源"
    fi
fi

# ---------- 建议 ----------
item "部署建议"
echo "  文档引擎二选一（install-all.sh 默认 Elasticsearch）:"
echo "    - Elasticsearch 8.17.3: 自带 JDK 23（glibc 2.17+ 可用），"
echo "      脚本会先做 JDK 预检，失败时可用 ES_JAVA_HOME 指定 Corretto 21"
echo "    - Infinity 0.7.5: 预编译二进制要求 glibc >= 2.30，CentOS 7 无法运行；"
echo "      仅 RHEL/CentOS 8+ 可用"
echo "    - 当前 CPU: ${cpu_cores:-?} 核，支持 ${infinity_variant} 指令集包"
if [ "${infinity_variant}" = "v2" ] || [ "${infinity_variant}" = "v3" ] || [ "${infinity_variant}" = "v4" ]; then
    echo "      （05-infinity-deploy.sh 会自动选择 ${infinity_variant} 包，可用 INFINITY_VARIANT 覆盖）"
fi
echo "  Infinity S3 落盘（仅 glibc 2.30+ 时需要）: 默认经本机 rclone 网关写"
echo "    kb-artifacts/ragflow-infinity-storage/（网关只监听 127.0.0.1:9005）"
echo "  缓存/队列后端:"
echo "    - Kvrocks 官方没有二进制 release，CentOS 7 需源码编译（GCC 8+）"
echo "    - 02-cache-redis.sh 部署 Redis 7.2，与 RAGFlow Go 的 KVROCKS 配置段协议兼容"
echo ""
echo "检查完成"
