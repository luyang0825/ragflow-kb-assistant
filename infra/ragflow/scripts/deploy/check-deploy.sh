#!/usr/bin/env bash
# ============================================================
# RAGFlow 部署现状检查
#
# 只读脚本，不修改系统。用于确认服务器上还残留哪些服务、
# 中间件是否在跑、数据库是否已初始化。
#
# 用法:
#   bash check-deploy.sh
#   MYSQL_PASSWORD='xxx' ELASTIC_PASSWORD='xxx' REDIS_PASSWORD='xxx' bash check-deploy.sh
# ============================================================
set -uo pipefail

MYSQL_USER="${MYSQL_USER:-rag}"
MYSQL_PASSWORD="${MYSQL_PASSWORD:-}"
ELASTIC_PASSWORD="${ELASTIC_PASSWORD:-CHANGE_ME_MIDDLEWARE_PASSWORD}"
REDIS_PASSWORD="${REDIS_PASSWORD:-CHANGE_ME_MIDDLEWARE_PASSWORD}"

ok()   { echo "  [OK]   $*"; }
miss() { echo "  [MISS] $*"; }
warn() { echo "  [WARN] $*"; }
item() { echo ""; echo "--- $* ---"; }

is_root() { [ "$(id -u)" -eq 0 ]; }

port_listening() {
    if command -v ss >/dev/null 2>&1; then
        ss -tln 2>/dev/null | grep -q ":$1 "
    else
        netstat -tln 2>/dev/null | grep -q ":$1 "
    fi
}

port_proc() {
    if is_root && command -v ss >/dev/null 2>&1; then
        ss -tlnp 2>/dev/null | grep ":$1 " | sed -n 's/.*users:((\"\([^"]*\)\".*/\1/p' | head -1
    fi
}

echo "============================================"
echo " RAGFlow 部署现状检查"
echo " 时间: $(date '+%Y-%m-%d %H:%M:%S')"
echo " 主机: $(hostname)  IP: $(hostname -I 2>/dev/null | awk '{print $1}')"
if [ -r /etc/os-release ]; then
    echo " 系统: $(grep '^PRETTY_NAME=' /etc/os-release | cut -d'"' -f2)"
fi
echo " 内核: $(uname -r)"
echo "============================================"

# ---------------- 端口 ----------------
item "端口监听"
found_port=0
for port in 80 443 3306 6379 9200 9300 9380 9381 23817 23820 4222 8222 9000 9001 9005; do
    if port_listening "${port}"; then
        found_port=1
        proc=$(port_proc "${port}")
        if [ -n "${proc}" ]; then
            ok "端口 ${port} ← ${proc}"
        else
            ok "端口 ${port}"
        fi
    fi
done
[ "${found_port}" -eq 0 ] && warn "未发现任何相关端口在监听"

# ---------------- RAGFlow ----------------
item "RAGFlow 服务"

if command -v docker >/dev/null 2>&1; then
    while read -r name status; do
        case "${status}" in
            Up*) ok "Docker 容器 ${name} — 运行中" ;;
            *)   warn "Docker 容器 ${name} — 已停止 (${status})" ;;
        esac
    done < <(docker ps -a --format '{{.Names}} {{.Status}}' 2>/dev/null | grep -i ragflow || true)
fi

for dir in /opt/ragflow /root/ragflow /home/*/ragflow /data/ragflow; do
    if [ -f "${dir}/docker-compose.yml" ] || [ -f "${dir}/docker/docker-compose.yml" ]; then
        ok "发现 compose 项目: ${dir}"
    fi
done

for svc in ragflow ragflow-server ragflow-api ragflow-executor ragflow-web; do
    if systemctl is-enabled "${svc}" >/dev/null 2>&1; then
        if systemctl is-active --quiet "${svc}"; then
            ok "systemd ${svc} — 运行中"
        else
            warn "systemd ${svc} — $(systemctl is-active "${svc}" 2>/dev/null)"
        fi
    fi
done

for proc in ragflow_server ragflow task_executor; do
    if pgrep -f "${proc}" >/dev/null 2>&1; then
        ok "进程 ${proc} — PID $(pgrep -f "${proc}" | head -1)"
    fi
done

# ---------------- MySQL ----------------
item "MySQL"

if systemctl is-active --quiet mysqld 2>/dev/null || systemctl is-active --quiet mysql 2>/dev/null; then
    ok "systemd MySQL 运行中"
fi

if ! command -v mysql >/dev/null 2>&1; then
    warn "未安装 mysql 客户端，跳过数据库检查"
else
    candidates=()
    [ -n "${MYSQL_PASSWORD}" ] && candidates+=("${MYSQL_USER}:${MYSQL_PASSWORD}")
    candidates+=("rag:CHANGE_ME_PASSWORD" "rag:CHANGE_ME_MIDDLEWARE_PASSWORD" "root:")

    for host in 127.0.0.1 localhost; do
        for port in 3306 5455; do
            if ! port_listening "${port}"; then
                continue
            fi
            for cred in "${candidates[@]}"; do
                user="${cred%%:*}"
                pass="${cred#*:}"
                if [ "${user}" = "root" ] && [ -z "${pass}" ]; then
                    mysql -h "${host}" -P "${port}" -u root --connect-timeout=3 -e 'SELECT 1' >/dev/null 2>&1 || continue
                else
                    mysql -h "${host}" -P "${port}" -u "${user}" -p"${pass}" --connect-timeout=3 -e 'SELECT 1' >/dev/null 2>&1 || continue
                fi

                ok "MySQL 可连接: ${user}@${host}:${port}"
                if [ "${user}" = "root" ]; then
                    mysql_args=(-h "${host}" -P "${port}" -u root)
                else
                    mysql_args=(-h "${host}" -P "${port}" -u "${user}" -p"${pass}")
                fi

                if mysql "${mysql_args[@]}" -N -e "SELECT 1 FROM information_schema.schemata WHERE schema_name='rag_flow'" 2>/dev/null | grep -q 1; then
                    tables=$(mysql "${mysql_args[@]}" -N -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='rag_flow'" 2>/dev/null)
                    rows=$(mysql "${mysql_args[@]}" -N -e "SELECT COALESCE(SUM(table_rows),0) FROM information_schema.tables WHERE table_schema='rag_flow'" 2>/dev/null)
                    ok "数据库 rag_flow 存在 (${tables:-?} 张表，约 ${rows:-?} 行)"
                    mysql "${mysql_args[@]}" -N -e "SELECT CONCAT('    ', table_name, ' rows=', table_rows) FROM information_schema.tables WHERE table_schema='rag_flow' ORDER BY table_rows DESC LIMIT 10" 2>/dev/null
                else
                    warn "数据库 rag_flow 不存在 (${host}:${port})"
                fi
                break 3
            done
        done
    done
fi

# ---------------- Elasticsearch ----------------
item "Elasticsearch"
es_found=0
for url in "http://127.0.0.1:9200" "http://127.0.0.1:1200"; do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "${url}" 2>/dev/null || true)
    if [ "${code}" = "200" ] || [ "${code}" = "401" ]; then
        es_found=1
        ok "ES 响应: ${url} (HTTP ${code})"
        health=$(curl -s --max-time 3 -u "elastic:${ELASTIC_PASSWORD}" "${url}/_cluster/health" 2>/dev/null \
            | sed -n 's/.*"status"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
        [ -n "${health}" ] && ok "集群状态: ${health}" || warn "无法用当前密码读取集群状态"
        curl -s --max-time 3 -u "elastic:${ELASTIC_PASSWORD}" \
            "${url}/_cat/indices?h=index,docs.count,store.size&s=store.size:desc" 2>/dev/null \
            | head -10 | sed 's/^/         /'
        break
    fi
done
[ "${es_found}" -eq 0 ] && miss "未发现 Elasticsearch"

# ---------------- Redis / Kvrocks ----------------
item "Redis / Kvrocks"
if port_listening 6379; then
    ok "6379 端口在监听"
    cli=""
    [ -x /opt/redis/bin/redis-cli ] && cli=/opt/redis/bin/redis-cli
    [ -z "${cli}" ] && command -v redis-cli >/dev/null 2>&1 && cli=$(command -v redis-cli)
    if [ -n "${cli}" ]; then
        if [ "$("${cli}" -p 6379 -a "${REDIS_PASSWORD}" --no-auth-warning ping 2>/dev/null)" = "PONG" ]; then
            ok "认证通过，key 数量: $("${cli}" -p 6379 -a "${REDIS_PASSWORD}" --no-auth-warning dbsize 2>/dev/null)"
        else
            warn "无法认证，请用 REDIS_PASSWORD 指定口令"
        fi
    else
        warn "未找到 redis-cli"
    fi
else
    miss "6379 未监听"
fi

# ---------------- NATS ----------------
item "NATS"
if port_listening 4222; then
    ok "4222 端口在监听"
    if curl -fsS --max-time 3 http://127.0.0.1:8222/healthz 2>/dev/null | grep -q ok; then
        ok "监控端点正常"
        curl -s --max-time 3 http://127.0.0.1:8222/varz 2>/dev/null \
            | sed -n 's/.*"connections"[[:space:]]*:[[:space:]]*\([0-9]*\).*/         connections=\1/p'
    fi
else
    miss "4222 未监听"
fi

# ---------------- Infinity（可选引擎） ----------------
item "Infinity（可选引擎，需 glibc >= 2.30）"
if port_listening 23817; then
    ok "23817 端口在监听"
    pgrep -f '/infinity' >/dev/null 2>&1 && ok "Infinity 进程 PID $(pgrep -f '/infinity' | head -1)"
else
    miss "23817 未监听"
fi

if [ -f /etc/systemd/system/rclone-s3-gateway.service ]; then
    if systemctl is-active --quiet rclone-s3-gateway; then
        ok "rclone S3 网关 — 运行中 (127.0.0.1:9005)"
    else
        warn "rclone S3 网关 — $(systemctl is-active rclone-s3-gateway 2>/dev/null)"
    fi
    if [ -f /etc/rclone/s3-gateway.conf ]; then
        ok "rclone S3 配置: $(stat -c '%a %U:%G' /etc/rclone/s3-gateway.conf 2>/dev/null)"
    fi
fi

# ---------------- 对象存储 ----------------
item "对象存储 (MinIO/S3)"
for port in 9000 9001; do
    port_listening "${port}" && ok "端口 ${port} 在监听"
done

# ---------------- 目录与磁盘 ----------------
item "数据目录"
for d in /opt/redis /opt/nats /opt/elasticsearch /opt/infinity /var/infinity /data/redis /data/nats /data/elasticsearch; do
    if [ -d "${d}" ]; then
        ok "$(du -sh "${d}" 2>/dev/null | awk '{print $1}')  ${d}"
    fi
done

item "磁盘"
df -h / 2>/dev/null | sed 's/^/  /'
[ -d /data ] && df -h /data 2>/dev/null | sed 's/^/  /'

# ---------------- Docker 镜像 ----------------
item "Docker 镜像"
if command -v docker >/dev/null 2>&1; then
    images=$(docker images --format '{{.Repository}}:{{.Tag}}  {{.Size}}' 2>/dev/null | grep -iE 'ragflow|infinity|infini' || true)
    if [ -n "${images}" ]; then
        echo "${images}" | sed 's/^/  /'
    else
        warn "未发现 RAGFlow/Infinity 相关镜像"
    fi
else
    warn "未安装 Docker"
fi

echo ""
echo "检查完成 — $(date '+%H:%M:%S')"
