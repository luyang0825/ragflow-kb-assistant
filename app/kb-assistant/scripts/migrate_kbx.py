#!/usr/bin/env python3
"""从业务库（SRC_DB）迁移 项目/附属单位/人员/项目组成员 到 kb_assistant 库（kbx_ 前缀）。

可重复执行：kbx_ 业务表先 DROP 再建（结构与源表 SHOW CREATE 原样一致，仅改表名）；
权限表与种子数据用 CREATE IF NOT EXISTS / INSERT IGNORE，不会重复插入。

凭据走环境变量（勿写入仓库）：
  SRC_HOST SRC_PORT SRC_DB SRC_USER SRC_PASSWORD   # 源业务库
  DST_HOST DST_PORT DST_DB DST_USER DST_PASSWORD   # 目标库 kb_assistant
用法：
  python scripts/migrate_kbx.py [--with-seed]
"""
import os
import re
import sys

import pymysql
from pymysql.cursors import SSCursor

# 按依赖顺序：被引用表先建
TABLES = [
    ("project", "kbx_project"),
    ("sys_user", "kbx_sys_user"),
    ("project_part", "kbx_project_part"),
    ("project_member", "kbx_project_member"),
]
BATCH = 1000

PERMISSION_DDL = [
    """
    CREATE TABLE IF NOT EXISTS `kbx_dataset` (
      `id` varchar(64) NOT NULL COMMENT '目录ID；live 模式等于 RAGFlow dataset_id',
      `name` varchar(255) NOT NULL COMMENT '知识库名称',
      `scope` varchar(16) NOT NULL DEFAULT 'system' COMMENT 'system=系统级 project=项目级',
      `project_code` varchar(255) NULL COMMENT '项目级时关联 kbx_project.project_code',
      `assistant_id` varchar(64) NULL COMMENT 'RAGFlow 聊天助手 chat_id',
      `description` varchar(500) NULL,
      `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (`id`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='知识库目录（BFF 权限目录）'
    """,
    """
    CREATE TABLE IF NOT EXISTS `kbx_group` (
      `id` int NOT NULL AUTO_INCREMENT,
      `name` varchar(100) NOT NULL COMMENT '组名',
      `role` varchar(20) NOT NULL COMMENT 'READER/CONTRIBUTOR/ADMIN',
      `description` varchar(500) NULL,
      `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (`id`),
      UNIQUE KEY `uk_kbx_group_name` (`name`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='权限组'
    """,
    """
    CREATE TABLE IF NOT EXISTS `kbx_group_member` (
      `group_id` int NOT NULL,
      `user_code` varchar(50) NOT NULL COMMENT '人员编号，对应 kbx_sys_user.user_code',
      PRIMARY KEY (`group_id`,`user_code`),
      KEY `idx_kbx_gm_user` (`user_code`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='组-人员'
    """,
    """
    CREATE TABLE IF NOT EXISTS `kbx_group_dataset` (
      `group_id` int NOT NULL,
      `dataset_id` varchar(64) NOT NULL COMMENT 'kbx_dataset.id；* 表示全部知识库（管理员组）',
      PRIMARY KEY (`group_id`,`dataset_id`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='组-知识库授权'
    """,
    """
    CREATE TABLE IF NOT EXISTS `kbx_dataset_user` (
      `dataset_id` varchar(64) NOT NULL COMMENT 'kbx_dataset.id',
      `user_code` varchar(50) NOT NULL COMMENT '人员编号，对应 kbx_sys_user.user_code',
      PRIMARY KEY (`dataset_id`,`user_code`),
      KEY `idx_kbx_du_user` (`user_code`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='知识库-指定人员授权'
    """,
    """
    CREATE TABLE IF NOT EXISTS `kbx_chat_session` (
      `session_id` varchar(64) NOT NULL COMMENT 'RAGFlow 会话 ID',
      `chat_id` varchar(64) NOT NULL COMMENT 'RAGFlow 聊天助手 ID',
      `dataset_ids` varchar(512) NULL COMMENT '创建会话时选中的知识库 ID（逗号分隔）',
      `user_code` varchar(50) NOT NULL COMMENT '会话归属人',
      `title` varchar(255) NULL COMMENT '会话标题（首条提问摘要）',
      `update_time` bigint NOT NULL DEFAULT 0 COMMENT '最近更新时间（秒）',
      `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (`session_id`),
      KEY `idx_kbx_cs_chat` (`chat_id`),
      KEY `idx_kbx_cs_user` (`user_code`,`update_time`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='历史会话归属'
    """,
    """
    CREATE TABLE IF NOT EXISTS `kbx_chat_refs` (
      `session_id` varchar(64) NOT NULL,
      `question_md5` char(32) NOT NULL COMMENT '提问内容 MD5（历史消息不回传引用，按提问关联）',
      `refs` mediumtext NOT NULL COMMENT '引用片段 JSON 数组',
      `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (`session_id`,`question_md5`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='历史引用缓存'
    """,
]

SEED_DATASETS = [
    ("system-handbook", "综合系统制度手册", "system", None, None),
    ("project-a-docs", "审计项目A底稿资料", "project", "proj-a", "mock-assistant-a"),
    ("project-b-docs", "审计项目B底稿资料", "project", "proj-b", "mock-assistant-b"),
    ("platform-handbook", "平台操作手册", "system", None,
     "demo-assistant"),
]
SEED_GROUPS = [
    ("audit-team", "READER", "审计项目组（只读）"),
    ("project-a-team", "CONTRIBUTOR", "项目A组（可上传解析）"),
    ("kb-admins", "ADMIN", "知识库管理员"),
]
SEED_MEMBERS = [
    ("audit-team", "demo-reader"),
    ("audit-team", "demo-contributor"),
    ("project-a-team", "demo-contributor"),
    ("kb-admins", "demo-admin"),
    # 演示管理员（迁移人员编号：A1001 陈示例 / A1002 林示例）
    ("kb-admins", "A1001"),
    ("kb-admins", "A1002"),
]
SEED_GROUP_DATASETS = [
    ("audit-team", "system-handbook"),
    ("audit-team", "project-a-docs"),
    ("audit-team", "platform-handbook"),
    ("project-a-team", "project-a-docs"),
    ("kb-admins", "*"),
]


def require_env(name):
    value = os.environ.get(name)
    if not value:
        sys.exit(f"缺少环境变量 {name}")
    return value


def connect(prefix):
    return pymysql.connect(
        host=require_env(f"{prefix}_HOST"),
        port=int(os.environ.get(f"{prefix}_PORT", "3306")),
        user=require_env(f"{prefix}_USER"),
        password=require_env(f"{prefix}_PASSWORD"),
        database=require_env(f"{prefix}_DB"),
        charset="utf8mb4",
        connect_timeout=10,
    )


def show_create(src, table):
    with src.cursor() as cur:
        cur.execute("SHOW CREATE TABLE `%s`" % table)
        return cur.fetchone()[1]


def create_migrated_table(src, dst, source_table, target_table):
    ddl = show_create(src, source_table)
    ddl = re.sub(r"^CREATE TABLE `" + re.escape(source_table) + "`",
                 "CREATE TABLE `" + target_table + "`", ddl)
    with dst.cursor() as cur:
        cur.execute("DROP TABLE IF EXISTS `%s`" % target_table)
        try:
            cur.execute(ddl)
        except pymysql.err.MySQLError as exc:
            msg = str(exc)
            if "foreign key" not in msg.lower():
                raise
            cleaned = re.sub(r",\n\s+CONSTRAINT [^\n]+FOREIGN KEY[^\n]+", "", ddl)
            cur.execute(cleaned)
            print("  [warn] %s：目标库缺少被引用表，已去掉外键约束" % target_table)
    dst.commit()
    print("  created %s" % target_table)


def copy_rows(src, dst, source_table, target_table):
    with src.cursor(SSCursor) as cur:
        cur.execute("SELECT * FROM `%s`" % source_table)
        cols = [d[0] for d in cur.description]
        placeholders = ",".join(["%s"] * len(cols))
        col_list = ",".join("`%s`" % c for c in cols)
        sql = "INSERT INTO `%s` (%s) VALUES (%s)" % (target_table, col_list, placeholders)
        total = 0
        with dst.cursor() as writer:
            while True:
                rows = cur.fetchmany(BATCH)
                if not rows:
                    break
                writer.executemany(sql, rows)
                dst.commit()
                total += len(rows)
    print("  copied %s -> %s: %d rows" % (source_table, target_table, total))
    return total


def create_permission_tables(dst):
    with dst.cursor() as cur:
        for ddl in PERMISSION_DDL:
            cur.execute(ddl)
    dst.commit()
    print("  permission tables ready: kbx_dataset/kbx_group/kbx_group_member/kbx_group_dataset"
          "/kbx_chat_session/kbx_chat_refs")


def seed_permissions(dst):
    with dst.cursor() as cur:
        cur.executemany(
            "INSERT IGNORE INTO kbx_dataset (id, name, scope, project_code, assistant_id) "
            "VALUES (%s,%s,%s,%s,%s)", SEED_DATASETS)
        cur.executemany(
            "INSERT IGNORE INTO kbx_group (name, role, description) VALUES (%s,%s,%s)", SEED_GROUPS)
        cur.execute("SELECT id, name FROM kbx_group")
        group_ids = {name: gid for gid, name in cur.fetchall()}
        cur.executemany(
            "INSERT IGNORE INTO kbx_group_member (group_id, user_code) VALUES (%s,%s)",
            [(group_ids[n], u) for n, u in SEED_MEMBERS if n in group_ids])
        cur.executemany(
            "INSERT IGNORE INTO kbx_group_dataset (group_id, dataset_id) VALUES (%s,%s)",
            [(group_ids[n], d) for n, d in SEED_GROUP_DATASETS if n in group_ids])
    dst.commit()
    print("  seed data ready")


def verify(dst):
    with dst.cursor() as cur:
        cur.execute(
            "SELECT TABLE_NAME, TABLE_ROWS FROM information_schema.TABLES "
            "WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME")
        for name, rows in cur.fetchall():
            cur.execute("SELECT COUNT(*) FROM `%s`" % name)
            print("  %-22s %d" % (name, cur.fetchone()[0]))


def main():
    with_seed = "--with-seed" in sys.argv
    src = connect("SRC")
    dst = connect("DST")
    with dst.cursor() as cur:
        # 宽松模式，兼容源库可能存在的零值日期
        cur.execute("SET SESSION sql_mode = ''")
    print("[1/4] 建迁移表（结构原样，仅加 kbx_ 前缀）")
    for source_table, target_table in TABLES:
        create_migrated_table(src, dst, source_table, target_table)
    print("[2/4] 迁移数据")
    for source_table, target_table in TABLES:
        copy_rows(src, dst, source_table, target_table)
    print("[3/4] 建权限表")
    create_permission_tables(dst)
    if with_seed:
        print("[3.5/4] 写入种子数据")
        seed_permissions(dst)
    print("[4/4] 校验行数")
    verify(dst)
    src.close()
    dst.close()
    print("done")


if __name__ == "__main__":
    main()
