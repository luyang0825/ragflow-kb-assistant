package com.kbdemo.kbassistant.session;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 历史会话归属与引用缓存。
 * DB 模式落 kbx_chat_session / kbx_chat_refs；未配置权限库时退化为进程内缓存（重启后旧会话不再可见）。
 */
@Service
public class SessionService {

    private static final Logger log = LoggerFactory.getLogger(SessionService.class);

    public record SessionMeta(String sessionId, String chatId, String userCode, List<String> datasetIds) {
    }

    private final Optional<SessionRepository> repository;
    private final ObjectMapper objectMapper;
    private final Map<String, SessionMeta> memoryMeta = new ConcurrentHashMap<>();
    /** sessionId -> (提问摘要 -> chunks JSON 数组) */
    private final Map<String, Map<String, String>> memoryRefs = new ConcurrentHashMap<>();

    public SessionService(Optional<SessionRepository> repository, ObjectMapper objectMapper) {
        this.repository = repository;
        this.objectMapper = objectMapper;
    }

    public void bind(String chatId, String sessionId, List<String> datasetIds, String userCode, String title) {
        if (!StringUtils.hasText(sessionId) || !StringUtils.hasText(userCode)) {
            return;
        }
        String safeChatId = chatId == null ? "" : chatId;
        List<String> ids = datasetIds == null ? List.of() : List.copyOf(datasetIds);
        if (repository.isPresent()) {
            try {
                repository.get().insert(sessionId, safeChatId, String.join(",", ids), userCode,
                        title == null ? "" : title, System.currentTimeMillis() / 1000);
            } catch (RuntimeException e) {
                log.warn("记录会话归属失败: {}", e.getMessage());
            }
            return;
        }
        memoryMeta.putIfAbsent(sessionId, new SessionMeta(sessionId, safeChatId, userCode, ids));
    }

    public SessionMeta metaOf(String sessionId) {
        if (!StringUtils.hasText(sessionId)) {
            return null;
        }
        if (repository.isPresent()) {
            try {
                SessionRepository.SessionRow row = repository.get().byId(sessionId);
                return row == null ? null
                        : new SessionMeta(row.sessionId(), row.chatId(), row.userCode(), row.datasetIds());
            } catch (RuntimeException e) {
                log.warn("读取会话归属失败: {}", e.getMessage());
                return null;
            }
        }
        return memoryMeta.get(sessionId);
    }

    public Map<String, SessionMeta> byChat(String chatId) {
        Map<String, SessionMeta> result = new LinkedHashMap<>();
        if (!StringUtils.hasText(chatId)) {
            return result;
        }
        if (repository.isPresent()) {
            for (SessionRepository.SessionRow row : repository.get().byChat(chatId)) {
                result.put(row.sessionId(), new SessionMeta(row.sessionId(), row.chatId(),
                        row.userCode(), row.datasetIds()));
            }
            return result;
        }
        for (SessionMeta meta : memoryMeta.values()) {
            if (chatId.equals(meta.chatId())) {
                result.put(meta.sessionId(), meta);
            }
        }
        return result;
    }

    public void delete(String chatId, List<String> sessionIds) {
        if (sessionIds == null || sessionIds.isEmpty()) {
            return;
        }
        for (String sessionId : sessionIds) {
            if (repository.isPresent()) {
                try {
                    repository.get().delete(sessionId);
                } catch (RuntimeException e) {
                    log.warn("清理会话归属失败: {}", e.getMessage());
                }
            }
            memoryMeta.remove(sessionId);
            memoryRefs.remove(sessionId);
        }
    }

    public void saveRefs(String chatId, String sessionId, String question, JsonNode refs) {
        if (!StringUtils.hasText(sessionId) || refs == null || !refs.isArray() || refs.isEmpty()) {
            return;
        }
        String field = md5(question == null ? "" : question.trim());
        if (repository.isPresent()) {
            try {
                repository.get().saveRefs(sessionId, field, refs.toString());
            } catch (RuntimeException e) {
                log.warn("缓存历史引用失败: {}", e.getMessage());
            }
            return;
        }
        memoryRefs.computeIfAbsent(sessionId, key -> new ConcurrentHashMap<>()).put(field, refs.toString());
    }

    public JsonNode loadRefs(String chatId, String sessionId, String question) {
        if (!StringUtils.hasText(sessionId)) {
            return null;
        }
        String field = md5(question == null ? "" : question.trim());
        String raw = null;
        if (repository.isPresent()) {
            try {
                raw = repository.get().loadRefs(sessionId, field);
            } catch (RuntimeException e) {
                log.warn("读取历史引用失败: {}", e.getMessage());
            }
        } else {
            Map<String, String> refs = memoryRefs.get(sessionId);
            raw = refs == null ? null : refs.get(field);
        }
        if (!StringUtils.hasText(raw)) {
            return null;
        }
        try {
            JsonNode node = objectMapper.readTree(raw);
            return node != null && node.isArray() && !node.isEmpty() ? node : null;
        } catch (Exception e) {
            log.warn("解析历史引用失败: {}", e.getMessage());
            return null;
        }
    }

    /** 问答与引用按「提问内容」关联：RAGFlow 历史消息不返回引用，回放时用最近一条用户提问匹配。 */
    static String md5(String text) {
        try {
            MessageDigest digest = MessageDigest.getInstance("MD5");
            byte[] bytes = digest.digest(text.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(bytes.length * 2);
            for (byte b : bytes) {
                sb.append(String.format("%02x", b));
            }
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(text.hashCode());
        }
    }
}
