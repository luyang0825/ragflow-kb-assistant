package com.kbdemo.kbassistant.api;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.kbdemo.kbassistant.auth.CurrentUser;
import com.kbdemo.kbassistant.auth.UserContext;
import com.kbdemo.kbassistant.config.KbProperties.KbDataset;
import com.kbdemo.kbassistant.config.RagflowProperties;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.ChatCommand;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.ChatMessage;
import com.kbdemo.kbassistant.ragflow.RagflowGateway;
import com.kbdemo.kbassistant.service.DatasetService;
import com.kbdemo.kbassistant.session.SessionService;
import com.kbdemo.kbassistant.session.SessionService.SessionMeta;
import jakarta.servlet.http.HttpServletRequest;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import reactor.core.publisher.Flux;
import reactor.core.publisher.SignalType;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;

@RestController
@RequestMapping("/api")
public class ChatController {

    private static final Logger log = LoggerFactory.getLogger(ChatController.class);

    private static final int MAX_MESSAGE_CHARS = 8000;
    private static final int MAX_CAPTURE_BYTES = 4 * 1024 * 1024;

    private final DatasetService datasetService;
    private final RagflowGateway ragflowGateway;
    private final RagflowProperties ragflowProperties;
    private final SessionService sessionService;
    private final ObjectMapper objectMapper;

    public ChatController(DatasetService datasetService, RagflowGateway ragflowGateway,
                          RagflowProperties ragflowProperties, SessionService sessionService,
                          ObjectMapper objectMapper) {
        this.datasetService = datasetService;
        this.ragflowGateway = ragflowGateway;
        this.ragflowProperties = ragflowProperties;
        this.sessionService = sessionService;
        this.objectMapper = objectMapper;
    }

    @PostMapping("/chat")
    public ResponseEntity<StreamingResponseBody> chat(@RequestBody ChatRequest body, HttpServletRequest request) {
        CurrentUser user = UserContext.get(request);
        String question = body.question() == null ? "" : body.question().trim();
        if (!StringUtils.hasText(question)) {
            throw ApiException.badRequest("question 不能为空");
        }
        List<String> datasetIds = body.datasetIds() == null ? List.of() : body.datasetIds();
        if (datasetIds.isEmpty()) {
            throw ApiException.badRequest("请先选择知识库");
        }
        List<KbDataset> selected = datasetService.resolveVisible(user, datasetIds);

        Set<String> assistantIds = new LinkedHashSet<>();
        for (KbDataset dataset : selected) {
            String assistantId = StringUtils.hasText(dataset.assistantId())
                    ? dataset.assistantId()
                    : ragflowProperties.defaultAssistantId();
            if (StringUtils.hasText(assistantId)) {
                assistantIds.add(assistantId);
            }
        }
        if (assistantIds.size() > 1) {
            throw ApiException.badRequest("所选知识库绑定了不同的对话助手，请分开提问");
        }
        String chatId = assistantIds.stream().findFirst().orElse(null);
        if (chatId == null && !ragflowProperties.mock()) {
            throw ApiException.badRequest("所选知识库未配置对话助手（assistantId）");
        }
        datasetService.ensureBound(chatId, selected.stream().map(KbDataset::id).toList());

        String projectId = selected.stream().map(KbDataset::projectId)
                .filter(Objects::nonNull).distinct().count() == 1 ? selected.get(0).projectId() : null;

        List<String> selectedIds = selected.stream().map(KbDataset::id).toList();
        String questionContent = truncate(question);
        String title = sessionTitle(question);
        String sessionChatId = StringUtils.hasText(chatId) ? chatId : "mock-default";
        String userCode = user.id();

        // 首轮先创建带标题的会话（该版本 RAGFlow 不支持重命名），并登记归属
        String sessionId = body.sessionId();
        boolean sessionCreated = false;
        if (!StringUtils.hasText(sessionId)) {
            try {
                sessionId = ragflowGateway.createSession(chatId, title);
                sessionCreated = true;
                sessionService.bind(sessionChatId, sessionId, selectedIds, userCode, title);
            } catch (RuntimeException e) {
                log.warn("创建会话失败，交由 RAGFlow 自动建会话: {}", e.getMessage());
            }
        } else {
            SessionMeta meta = sessionService.metaOf(sessionId);
            if (meta != null && !userCode.equals(meta.userCode())) {
                throw ApiException.forbidden("无权访问该会话");
            }
            if (meta == null) {
                // 无归属记录的旧会话：首次续聊者认领
                sessionService.bind(sessionChatId, sessionId, selectedIds, userCode, title);
            }
        }

        // 多轮上下文由 RAGFlow 会话（session_id）在服务端维护，这里只发送当前问题
        List<ChatMessage> messages = List.of(new ChatMessage("user", questionContent));

        ChatCommand command = new ChatCommand(
                chatId,
                messages,
                projectId,
                sessionId,
                selected.stream().map(KbDataset::name).toList());
        Flux<byte[]> upstream = ragflowGateway.streamChat(command);

        String knownSessionId = sessionId;
        boolean created = sessionCreated;
        // 顺带截留本次回答的引用与 session_id：RAGFlow 历史会话接口不回传 reference
        ByteArrayOutputStream captured = new ByteArrayOutputStream();
        StreamingResponseBody stream = outputStream -> upstream
                .doOnNext(chunk -> {
                    try {
                        outputStream.write(chunk);
                        outputStream.flush();
                    } catch (IOException e) {
                        throw new UncheckedIOException("SSE 转发中断", e);
                    }
                    synchronized (captured) {
                        if (captured.size() < MAX_CAPTURE_BYTES) {
                            captured.writeBytes(chunk);
                        }
                    }
                })
                .doFinally(signal -> finishSession(sessionChatId, knownSessionId, selectedIds, userCode,
                        title, questionContent, created, signal, captured))
                .blockLast();
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType("text/event-stream;charset=UTF-8"))
                .header(HttpHeaders.CACHE_CONTROL, "no-cache")
                .header("X-Accel-Buffering", "no")
                .body(stream);
    }

    private record Capture(String sessionId, JsonNode refs) {
    }

    /** 流结束后登记会话归属（RAGFlow 自动建会话时从 SSE 补取 session_id）并缓存引用。 */
    private void finishSession(String chatId, String knownSessionId, List<String> datasetIds, String userCode,
                               String title, String question, boolean created, SignalType signal,
                               ByteArrayOutputStream captured) {
        String sse;
        synchronized (captured) {
            sse = new String(captured.toByteArray(), StandardCharsets.UTF_8);
        }
        Capture capture = parseCapture(sse);
        String sessionId = StringUtils.hasText(knownSessionId) ? knownSessionId : capture.sessionId();
        if (created && sse.isEmpty() && signal == SignalType.ON_ERROR) {
            // 上游未返回任何内容即失败：清理预建的会话，避免留下空会话
            if (StringUtils.hasText(sessionId)) {
                try {
                    ragflowGateway.deleteSessions(chatId, List.of(sessionId));
                } catch (RuntimeException e) {
                    log.warn("清理未使用的会话失败: {}", e.getMessage());
                }
                sessionService.delete(chatId, List.of(sessionId));
            }
            return;
        }
        if (!StringUtils.hasText(sessionId)) {
            return;
        }
        if (!StringUtils.hasText(knownSessionId)) {
            sessionService.bind(chatId, sessionId, datasetIds, userCode, title);
        }
        sessionService.saveRefs(chatId, sessionId, question, capture.refs());
    }

    /** 从透传的 SSE 事件流中提取 session_id 与最后一次 reference。 */
    private Capture parseCapture(String sse) {
        String sessionId = null;
        JsonNode refs = null;
        if (!StringUtils.hasText(sse)) {
            return new Capture(null, null);
        }
        for (String line : sse.split("\n")) {
            String trimmed = line.trim();
            if (!trimmed.startsWith("data:")) {
                continue;
            }
            String payload = trimmed.substring(5).trim();
            if (payload.isEmpty() || "[DONE]".equals(payload) || "true".equals(payload)) {
                continue;
            }
            try {
                JsonNode node = objectMapper.readTree(payload);
                String topSessionId = node.path("session_id").asText("");
                if (StringUtils.hasText(topSessionId)) {
                    sessionId = topSessionId;
                }
                JsonNode data = node.path("data");
                if (data.isObject()) {
                    String dataSessionId = data.path("session_id").asText("");
                    if (StringUtils.hasText(dataSessionId)) {
                        sessionId = dataSessionId;
                    }
                    JsonNode chunks = normalizeChunks(data.path("reference"));
                    if (chunks != null) {
                        refs = chunks;
                    }
                }
            } catch (Exception ignore) {
                // 非 JSON 事件行直接跳过
            }
        }
        return new Capture(sessionId, refs);
    }

    /** RAGFlow 1.0 的 reference 是 {"0": chunk, ...} 的 Map；mock/旧版是 { chunks: [...] }。统一为数组便于回放引用。 */
    private JsonNode normalizeChunks(JsonNode reference) {
        if (reference == null || reference.isMissingNode() || reference.isNull()) {
            return null;
        }
        if (reference.isArray()) {
            return reference.isEmpty() ? null : reference;
        }
        if (!reference.isObject()) {
            return null;
        }
        JsonNode chunks = reference.path("chunks");
        if (chunks.isArray()) {
            return chunks.isEmpty() ? null : chunks;
        }
        ArrayNode collected = objectMapper.createArrayNode();
        for (JsonNode value : reference) {
            if (value.isObject() && value.has("content")) {
                collected.add(value);
            }
        }
        return collected.isEmpty() ? null : collected;
    }

    private String sessionTitle(String question) {
        String title = question.replaceAll("\\s+", " ").trim();
        return title.length() > 30 ? title.substring(0, 30) : title;
    }

    private String truncate(String text) {
        return text.length() <= MAX_MESSAGE_CHARS ? text : text.substring(0, MAX_MESSAGE_CHARS);
    }

    public record ChatRequest(String question, List<String> datasetIds, String sessionId) {
    }
}
