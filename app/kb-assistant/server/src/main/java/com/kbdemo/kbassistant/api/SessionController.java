package com.kbdemo.kbassistant.api;

import com.fasterxml.jackson.databind.JsonNode;
import com.kbdemo.kbassistant.auth.CurrentUser;
import com.kbdemo.kbassistant.auth.UserContext;
import com.kbdemo.kbassistant.config.ChatProperties;
import com.kbdemo.kbassistant.config.KbProperties.KbDataset;
import com.kbdemo.kbassistant.config.RagflowProperties;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.RemoteMessage;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.RemoteSession;
import com.kbdemo.kbassistant.ragflow.RagflowGateway;
import com.kbdemo.kbassistant.service.DatasetService;
import com.kbdemo.kbassistant.session.SessionService;
import com.kbdemo.kbassistant.session.SessionService.SessionMeta;
import jakarta.servlet.http.HttpServletRequest;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 历史会话：只展示当前用户自己创建的会话（归属记录在 kbx_chat_session）。
 * 数据来源为 RAGFlow 会话接口；引用在问答时由后端截留缓存（kbx_chat_refs），回放时按提问回填。
 */
@RestController
@RequestMapping("/api/sessions")
public class SessionController {

    private static final Logger log = LoggerFactory.getLogger(SessionController.class);

    private final DatasetService datasetService;
    private final RagflowGateway ragflowGateway;
    private final RagflowProperties ragflowProperties;
    private final SessionService sessionService;
    private final ChatProperties chatProperties;

    public SessionController(DatasetService datasetService, RagflowGateway ragflowGateway,
                             RagflowProperties ragflowProperties, SessionService sessionService,
                             ChatProperties chatProperties) {
        this.datasetService = datasetService;
        this.ragflowGateway = ragflowGateway;
        this.ragflowProperties = ragflowProperties;
        this.sessionService = sessionService;
        this.chatProperties = chatProperties;
    }

    private record Group(long latest, String datasetId, String datasetName, List<Map<String, Object>> sessions) {
    }

    private record OwnedSession(String chatId, String sessionId, long updateTime) {
    }

    private static final class GroupBuilder {
        private final String datasetId;
        private final String datasetName;
        private final List<Map<String, Object>> sessions = new ArrayList<>();
        private long latest;

        private GroupBuilder(String datasetId, String datasetName) {
            this.datasetId = datasetId;
            this.datasetName = datasetName;
        }

        private void add(Map<String, Object> session, long updateTime) {
            sessions.add(session);
            latest = Math.max(latest, updateTime);
        }
    }

    /** 当前用户的全部历史会话，按会话实际使用的知识库分组；跨知识库超过上限时清理最旧会话。 */
    @GetMapping("/grouped")
    public Map<String, Object> grouped(HttpServletRequest request) {
        CurrentUser user = UserContext.get(request);
        int max = chatProperties.maxSessionsOrDefault();
        List<KbDataset> catalog = datasetService.visibleCatalog(user);
        Map<String, KbDataset> catalogById = new LinkedHashMap<>();
        for (KbDataset dataset : catalog) {
            catalogById.put(dataset.id(), dataset);
        }
        Map<String, GroupBuilder> groups = new LinkedHashMap<>();
        List<OwnedSession> owned = new ArrayList<>();
        // 一个助手可能绑定多个知识库：同一助手只拉取一次会话，归属按登记时的 dataset_ids 判断
        Set<String> usedChats = new HashSet<>();
        for (KbDataset dataset : catalog) {
            String chatId = chatIdOf(dataset);
            if (!StringUtils.hasText(chatId) || !usedChats.add(chatId)) {
                continue;
            }
            Map<String, SessionMeta> metas;
            try {
                metas = sessionService.byChat(chatId);
            } catch (RuntimeException e) {
                log.warn("读取知识库 {} 会话归属失败: {}", dataset.id(), e.getMessage());
                continue;
            }
            if (metas.isEmpty()) {
                continue;
            }
            List<RemoteSession> sessions;
            try {
                sessions = ragflowGateway.listSessions(chatId);
            } catch (RuntimeException e) {
                log.warn("获取知识库 {} 历史会话失败: {}", dataset.id(), e.getMessage());
                continue;
            }
            sessions.sort(Comparator.comparingLong(RemoteSession::updateTime).reversed());
            for (RemoteSession session : sessions) {
                SessionMeta meta = metas.get(session.id());
                if (meta == null || !user.id().equals(meta.userCode())) {
                    // 只展示当前用户自己的会话
                    continue;
                }
                Map<String, Object> node = mapSession(chatId, session, meta);
                if (node == null) {
                    // 只有开场白、没有用户提问的会话不展示
                    continue;
                }
                KbDataset target = sessionDataset(meta, dataset, catalogById);
                groups.computeIfAbsent(target.id(), key -> new GroupBuilder(target.id(), datasetName(target)))
                        .add(node, session.updateTime());
                owned.add(new OwnedSession(chatId, session.id(), session.updateTime()));
            }
        }
        List<Group> sorted = new ArrayList<>();
        for (GroupBuilder group : groups.values()) {
            sorted.add(new Group(group.latest, group.datasetId, group.datasetName, group.sessions));
        }
        sorted.sort(Comparator.comparingLong(Group::latest).reversed());
        cleanupOverflow(owned, max);
        List<Map<String, Object>> payload = new ArrayList<>();
        for (Group group : sorted) {
            Map<String, Object> node = new LinkedHashMap<>();
            node.put("datasetId", group.datasetId());
            node.put("datasetName", group.datasetName());
            node.put("sessions", group.sessions());
            payload.add(node);
        }
        return Map.of("groups", payload);
    }

    /** 删除指定历史会话（仅限本人会话）。 */
    @DeleteMapping
    public Map<String, Object> delete(@RequestBody SessionDeleteRequest body, HttpServletRequest request) {
        CurrentUser user = UserContext.get(request);
        if (!StringUtils.hasText(body.datasetId()) || !StringUtils.hasText(body.sessionId())) {
            throw ApiException.badRequest("datasetId 和 sessionId 不能为空");
        }
        KbDataset dataset = datasetService.requireVisible(user, body.datasetId());
        String chatId = chatIdOf(dataset);
        if (!StringUtils.hasText(chatId)) {
            throw ApiException.badRequest("知识库未配置对话助手");
        }
        SessionMeta meta = sessionService.metaOf(body.sessionId());
        if (meta != null && !user.id().equals(meta.userCode())) {
            throw ApiException.forbidden("无权删除该会话");
        }
        try {
            ragflowGateway.deleteSessions(chatId, List.of(body.sessionId()));
        } catch (RuntimeException e) {
            throw ApiException.badGateway("删除会话失败：" + e.getMessage());
        }
        sessionService.delete(chatId, List.of(body.sessionId()));
        return Map.of("ok", true);
    }

    public record SessionDeleteRequest(String datasetId, String sessionId) {
    }

    private String chatIdOf(KbDataset dataset) {
        if (StringUtils.hasText(dataset.assistantId())) {
            return dataset.assistantId();
        }
        if (StringUtils.hasText(ragflowProperties.defaultAssistantId())) {
            return ragflowProperties.defaultAssistantId();
        }
        return ragflowProperties.mock() ? "mock-default" : null;
    }

    /**
     * 会话归属知识库以创建时登记的 dataset_ids 为准：多个库共用同一助手时，
     * 不能按目录里第一个使用该助手的库分组。登记的库都不可见时回退到遍历到的库。
     */
    private KbDataset sessionDataset(SessionMeta meta, KbDataset fallback, Map<String, KbDataset> catalogById) {
        for (String id : meta.datasetIds()) {
            KbDataset dataset = catalogById.get(id);
            if (dataset != null && chatIdOf(dataset).equals(meta.chatId())) {
                return dataset;
            }
        }
        for (String id : meta.datasetIds()) {
            KbDataset dataset = catalogById.get(id);
            if (dataset != null) {
                return dataset;
            }
        }
        return fallback;
    }

    private String datasetName(KbDataset dataset) {
        return StringUtils.hasText(dataset.name()) ? dataset.name() : dataset.id();
    }

    /** 会话历史映射：跳过开场白（第一条用户提问之前的助手欢迎语），引用按提问回填。 */
    private Map<String, Object> mapSession(String chatId, RemoteSession session, SessionMeta meta) {
        List<Map<String, Object>> messages = new ArrayList<>();
        boolean userSeen = false;
        String lastQuestion = "";
        for (RemoteMessage message : session.messages()) {
            String role = message.role() == null ? "" : message.role();
            if ("user".equals(role)) {
                userSeen = true;
            }
            if (!userSeen || (!"user".equals(role) && !"assistant".equals(role))) {
                continue;
            }
            String content = message.content() == null ? "" : message.content();
            if (!StringUtils.hasText(content)) {
                continue;
            }
            if ("user".equals(role)) {
                lastQuestion = content;
            }
            Map<String, Object> node = new LinkedHashMap<>();
            node.put("role", role);
            node.put("content", content);
            if ("assistant".equals(role) && StringUtils.hasText(lastQuestion)) {
                JsonNode refs = sessionService.loadRefs(chatId, session.id(), lastQuestion);
                if (refs != null) {
                    node.put("refs", refs);
                }
            }
            messages.add(node);
        }
        if (messages.isEmpty()) {
            return null;
        }
        String name = session.name();
        if (!StringUtils.hasText(name) || isDefaultSessionName(name)) {
            // 历史会话由 RAGFlow 自动创建时没有标题，用首条用户提问兜底展示
            name = sessionTitle((String) messages.get(0).get("content"));
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("id", session.id());
        result.put("name", name);
        result.put("updateTime", session.updateTime());
        result.put("datasetIds", meta.datasetIds());
        result.put("messages", messages);
        return result;
    }

    private boolean isDefaultSessionName(String name) {
        String trimmed = name.trim();
        return "new session".equalsIgnoreCase(trimmed) || "新会话".equals(trimmed);
    }

    private String sessionTitle(String question) {
        String title = question == null ? "" : question.replaceAll("\\s+", " ").trim();
        return title.length() > 30 ? title.substring(0, 30) : title;
    }

    /** 跨知识库统一计数，超出 max 的最旧会话删除。 */
    private void cleanupOverflow(List<OwnedSession> owned, int max) {
        if (owned.size() <= max) {
            return;
        }
        owned.sort(Comparator.comparingLong(OwnedSession::updateTime).reversed());
        Map<String, List<String>> overflowByChat = new LinkedHashMap<>();
        for (int i = max; i < owned.size(); i++) {
            OwnedSession item = owned.get(i);
            overflowByChat.computeIfAbsent(item.chatId(), key -> new ArrayList<>()).add(item.sessionId());
        }
        for (Map.Entry<String, List<String>> entry : overflowByChat.entrySet()) {
            try {
                ragflowGateway.deleteSessions(entry.getKey(), entry.getValue());
                sessionService.delete(entry.getKey(), entry.getValue());
                log.info("历史会话超过 {} 条，已清理最旧会话 {}", max, entry.getValue());
            } catch (RuntimeException e) {
                log.warn("清理超量历史会话失败: {}", e.getMessage());
            }
        }
    }
}
