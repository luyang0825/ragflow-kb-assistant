package com.kbdemo.kbassistant.session;

import org.springframework.jdbc.core.JdbcTemplate;

import java.util.ArrayList;
import java.util.List;

/** 历史会话归属与引用缓存（kbx_chat_session / kbx_chat_refs）。由 DbConfig 在配置 kb.db.url 时装配。 */
public class SessionRepository {

    private final JdbcTemplate jdbc;

    public SessionRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public record SessionRow(String sessionId, String chatId, String userCode, List<String> datasetIds) {
    }

    /** 首次写入归属；已存在时只刷新更新时间，绝不覆盖归属人。 */
    public void insert(String sessionId, String chatId, String datasetIds, String userCode, String title, long updateTime) {
        jdbc.update("INSERT INTO kbx_chat_session (session_id, chat_id, dataset_ids, user_code, title, update_time) "
                        + "VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE update_time = VALUES(update_time)",
                sessionId, chatId, datasetIds, userCode, title, updateTime);
    }

    public List<SessionRow> byChat(String chatId) {
        return jdbc.query("SELECT session_id, chat_id, user_code, dataset_ids FROM kbx_chat_session WHERE chat_id = ?",
                (rs, i) -> new SessionRow(rs.getString("session_id"), rs.getString("chat_id"),
                        rs.getString("user_code"), splitIds(rs.getString("dataset_ids"))), chatId);
    }

    public SessionRow byId(String sessionId) {
        List<SessionRow> rows = jdbc.query(
                "SELECT session_id, chat_id, user_code, dataset_ids FROM kbx_chat_session WHERE session_id = ?",
                (rs, i) -> new SessionRow(rs.getString("session_id"), rs.getString("chat_id"),
                        rs.getString("user_code"), splitIds(rs.getString("dataset_ids"))), sessionId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public void delete(String sessionId) {
        jdbc.update("DELETE FROM kbx_chat_refs WHERE session_id = ?", sessionId);
        jdbc.update("DELETE FROM kbx_chat_session WHERE session_id = ?", sessionId);
    }

    public void saveRefs(String sessionId, String questionMd5, String refsJson) {
        jdbc.update("INSERT INTO kbx_chat_refs (session_id, question_md5, refs) VALUES (?,?,?) "
                + "ON DUPLICATE KEY UPDATE refs = VALUES(refs)", sessionId, questionMd5, refsJson);
    }

    public String loadRefs(String sessionId, String questionMd5) {
        List<String> rows = jdbc.queryForList(
                "SELECT refs FROM kbx_chat_refs WHERE session_id = ? AND question_md5 = ?",
                String.class, sessionId, questionMd5);
        return rows.isEmpty() ? null : rows.get(0);
    }

    private List<String> splitIds(String csv) {
        if (csv == null || csv.isBlank()) {
            return List.of();
        }
        List<String> ids = new ArrayList<>();
        for (String id : csv.split(",")) {
            if (!id.isBlank()) {
                ids.add(id.trim());
            }
        }
        return ids;
    }
}
