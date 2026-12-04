-- ============================================================
-- RAGFlow v1.0.0  MySQL 数据库初始化脚本
-- 用途: 创建元数据库和用户，不包含 MySQL 服务安装
-- 执行: mysql -u root -p < 01-mysql-init.sql
--
-- 说明:
--   - 密码必须与 K8s Secret 的 MYSQL_PASSWORD 一致（当前 CHANGE_ME_PASSWORD）
--     生产环境请同时修改本文件与 k8s/secret.yaml
--   - MySQL 8 默认 caching_sha2_password 可直接使用
--     (go-sql-driver/mysql v1.7.0 支持)
--   - 表结构由 RAGFlow 启动时自动迁移，这里只建库建用户
-- ============================================================

CREATE DATABASE IF NOT EXISTS rag_flow
    DEFAULT CHARACTER SET utf8mb4
    DEFAULT COLLATE utf8mb4_unicode_ci;

CREATE USER IF NOT EXISTS 'rag'@'%' IDENTIFIED BY 'CHANGE_ME_PASSWORD';

GRANT ALL PRIVILEGES ON rag_flow.* TO 'rag'@'%';

FLUSH PRIVILEGES;

SELECT 'Database rag_flow created' AS status;
SHOW DATABASES LIKE 'rag_flow';
SHOW GRANTS FOR 'rag'@'%';
