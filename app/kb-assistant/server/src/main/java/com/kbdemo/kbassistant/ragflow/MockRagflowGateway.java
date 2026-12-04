package com.kbdemo.kbassistant.ragflow;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.kbdemo.kbassistant.config.KbProperties;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.ChatCommand;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.ChatMessage;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.ChatSettings;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.ModelInfo;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.RemoteDataset;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.RemoteDocument;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.RemoteImage;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.RemoteMessage;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.RemoteSession;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.SearchCommand;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import org.springframework.web.multipart.MultipartFile;
import reactor.core.publisher.Flux;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 演示模式：不访问 RAGFlow，用本地目录数据模拟数据集列表，用分片文本模拟 SSE 流式回答。
 * 便于在没有集群环境时联调前端交互与权限过滤。
 */
@Component
@ConditionalOnProperty(name = "ragflow.mock", havingValue = "true", matchIfMissing = true)
public class MockRagflowGateway implements RagflowGateway {

    private final KbProperties kbProperties;
    private final ObjectMapper objectMapper;
    private final Map<String, List<RemoteDocument>> documents = new ConcurrentHashMap<>();
    private final List<RemoteDataset> createdDatasets = new CopyOnWriteArrayList<>();
    /** 模拟 RAGFlow 会话：session_id -> 历史消息，用于演示多轮上下文。 */
    private final Map<String, List<ChatMessage>> sessions = new ConcurrentHashMap<>();
    /** 模拟会话元数据：chatId / 名称 / 更新时间。 */
    private final Map<String, MockSessionMeta> sessionMetas = new ConcurrentHashMap<>();

    private record MockSessionMeta(String chatId, String name, long updateTime) {
    }

    public MockRagflowGateway(KbProperties kbProperties, ObjectMapper objectMapper) {
        this.kbProperties = kbProperties;
        this.objectMapper = objectMapper;
        seedDocuments();
    }

    private void seedDocuments() {
        if (kbProperties.datasets() == null) {
            return;
        }
        long now = System.currentTimeMillis();
        for (KbProperties.KbDataset dataset : kbProperties.datasets()) {
            List<RemoteDocument> docs = new CopyOnWriteArrayList<>();
            docs.add(new RemoteDocument("mock-seed-1-" + dataset.id(),
                    dataset.name() + "·制度汇编.pdf", 2_411_724L, "DONE", now - 86_400_000L, 1.0));
            docs.add(new RemoteDocument("mock-seed-2-" + dataset.id(),
                    dataset.name() + "·资料清单.xlsx", 183_502L, "DONE", now - 3_600_000L, 1.0));
            documents.put(dataset.id(), docs);
        }
    }

    @Override
    public List<RemoteDataset> listDatasets() {
        List<KbProperties.KbDataset> datasets = kbProperties.datasets() == null ? List.of() : kbProperties.datasets();
        List<RemoteDataset> result = new ArrayList<>(datasets.stream()
                .map(dataset -> new RemoteDataset(dataset.id(), dataset.name(), "演示数据（mock 模式）", 12))
                .toList());
        result.addAll(createdDatasets);
        return result;
    }

    @Override
    public List<RemoteDocument> listDocuments(String datasetId) {
        return List.copyOf(documents.getOrDefault(datasetId, List.of()));
    }

    @Override
    public List<RemoteSession> listSessions(String chatId) {
        String key = chatId == null ? "" : chatId;
        List<RemoteSession> result = new ArrayList<>();
        for (Map.Entry<String, MockSessionMeta> entry : sessionMetas.entrySet()) {
            if (!key.equals(entry.getValue().chatId())) {
                continue;
            }
            List<RemoteMessage> messages = sessions.getOrDefault(entry.getKey(), List.of()).stream()
                    .map(message -> new RemoteMessage(message.role(), message.content()))
                    .toList();
            result.add(new RemoteSession(entry.getKey(), entry.getValue().name(),
                    entry.getValue().updateTime(), messages));
        }
        return result;
    }

    @Override
    public String createSession(String chatId, String name) {
        String sessionId = "mock-session-" + UUID.randomUUID().toString().substring(0, 8);
        sessionMetas.put(sessionId, new MockSessionMeta(chatId == null ? "" : chatId,
                StringUtils.hasText(name) ? name : "新会话", nowSeconds()));
        sessions.put(sessionId, new CopyOnWriteArrayList<>());
        return sessionId;
    }

    @Override
    public void deleteSessions(String chatId, List<String> sessionIds) {
        for (String sessionId : sessionIds) {
            sessionMetas.remove(sessionId);
            sessions.remove(sessionId);
        }
    }

    private long nowSeconds() {
        return System.currentTimeMillis() / 1000;
    }

    @Override
    public Flux<byte[]> streamChat(ChatCommand command) {
        String question = lastUserContent(command.messages());
        String sessionId = command.sessionId() == null || command.sessionId().isBlank()
                ? "mock-session-" + UUID.randomUUID().toString().substring(0, 8)
                : command.sessionId();
        List<ChatMessage> history = sessions.computeIfAbsent(sessionId, key -> new CopyOnWriteArrayList<>());
        sessionMetas.compute(sessionId, (key, meta) -> meta == null
                ? new MockSessionMeta(command.chatId() == null ? "" : command.chatId(), "新会话", nowSeconds())
                : new MockSessionMeta(meta.chatId(), meta.name(), nowSeconds()));
        int previousTurns = (int) history.stream().filter(message -> "user".equals(message.role())).count();
        history.add(new ChatMessage("user", question));
        String kbNames = command.datasetNames().isEmpty() ? "未选择" : String.join("、", command.datasetNames());
        String answer = "（演示模式）收到问题：「" + question + "」。\n"
                + (previousTurns > 0 ? "本会话已接续前 " + previousTurns + " 轮对话（session_id 维持的多轮上下文）。\n" : "")
                + "当前检索范围：" + kbNames + "。\n"
                + "接上真实 RAGFlow 后，这里会返回基于文档检索的流式回答，并在下方按源文件分组展示引用来源，点开可预览命中的索引片段。";
        history.add(new ChatMessage("assistant", answer));
        AtomicLong sequence = new AtomicLong();
        long startedAt = System.nanoTime();
        // 演示模式按字符数粗略模拟 token 统计
        int promptTokens = Math.max(1, question.length());
        int completionTokens = Math.max(1, answer.length());
        Map<String, Object> usage = Map.of(
                "prompt_tokens", promptTokens,
                "completion_tokens", completionTokens,
                "total_tokens", promptTokens + completionTokens);
        return Flux.fromIterable(splitTokens(answer))
                .delayElements(Duration.ofMillis(35))
                .map(token -> toBytes(chunk(sequence.getAndIncrement(), token, null, sessionId, null, 0)))
                .concatWith(Flux.defer(() -> {
                    long elapsedMs = Math.max(1, (System.nanoTime() - startedAt) / 1_000_000);
                    return Flux.just(toBytes(chunk(-1, null, reference(command), sessionId, usage, elapsedMs)));
                }))
                .concatWithValues(toBytes("data: [DONE]\n\n"));
    }

    @Override
    public Map<String, Object> uploadDocument(String datasetId, MultipartFile file) {
        String documentId = "mock-doc-" + UUID.randomUUID().toString().substring(0, 8);
        String filename = file.getOriginalFilename() == null ? "unnamed" : file.getOriginalFilename();
        documents.computeIfAbsent(datasetId, key -> new CopyOnWriteArrayList<>())
                .add(0, new RemoteDocument(documentId, filename, file.getSize(), "UNSTART", System.currentTimeMillis(), 0));
        return Map.of("code", 0, "message", "（演示模式）文件已模拟上传", "data", List.of(Map.of(
                "id", documentId,
                "name", filename,
                "dataset_id", datasetId,
                "run", "UNSTART")));
    }

    @Override
    public void parseDocuments(String datasetId, List<String> documentIds) {
        List<RemoteDocument> docs = documents.get(datasetId);
        if (docs == null) {
            return;
        }
        for (int i = 0; i < docs.size(); i++) {
            RemoteDocument doc = docs.get(i);
            if (documentIds.contains(doc.id()) && !"DONE".equals(doc.run())) {
                docs.set(i, new RemoteDocument(doc.id(), doc.name(), doc.size(), "DONE", doc.createTime(), 1.0));
            }
        }
    }

    @Override
    public RemoteImage documentImage(String documentId, String imageId) {
        // 演示模式没有真实截图，返回 1x1 像素占位图保证引用卡片不空白
        byte[] png = Base64.getDecoder().decode(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==");
        return new RemoteImage(png, "image/png");
    }

    @Override
    public RemoteDataset createDataset(String name) {
        RemoteDataset dataset = new RemoteDataset("mock-ds-" + UUID.randomUUID().toString().substring(0, 8),
                name, "演示数据（mock 模式）", 0);
        createdDatasets.add(dataset);
        return dataset;
    }

    private final Map<String, ChatSettings> chatSettings = new ConcurrentHashMap<>();

    @Override
    public String createChat(String name, ChatSettings settings) {
        String chatId = "mock-chat-" + UUID.randomUUID().toString().substring(0, 8);
        if (settings != null) {
            chatSettings.put(chatId, settings);
        }
        return chatId;
    }

    @Override
    public ChatSettings getChatSettings(String chatId) {
        return chatSettings.get(chatId);
    }

    @Override
    public void updateChatSettings(String chatId, ChatSettings settings) {
        chatSettings.put(chatId, settings);
    }

    @Override
    public void bindChatDatasets(String chatId, List<String> datasetIds) {
        // mock 模式无需绑定
    }

    @Override
    public List<ModelInfo> listModels() {
        return List.of(
                new ModelInfo("mock-model-chat", "qwen-flash（演示）", "演示服务商", List.of("chat")),
                new ModelInfo("mock-model-rerank", "qwen3-rerank（演示）", "演示服务商", List.of("rerank")));
    }

    @Override
    public Map<String, Object> search(SearchCommand command) {
        int topN = command.topN() == null ? 30 : command.topN();
        List<Map<String, Object>> chunks = new ArrayList<>();
        List<Map<String, Object>> aggs = new ArrayList<>();
        int index = 0;
        for (String datasetId : command.datasetIds()) {
            String datasetName = datasetNameOf(datasetId);
            String documentId = "mock-doc-" + datasetId;
            String documentName = datasetName + "·制度汇编.pdf";
            int count = 0;
            for (int page = 3; page <= 5 && chunks.size() < topN; page++) {
                double similarity = Math.max(0.3, 0.92 - index * 0.06);
                Map<String, Object> chunk = new LinkedHashMap<>();
                chunk.put("id", documentId + "-p" + page);
                chunk.put("document_id", documentId);
                chunk.put("document_name", documentName);
                chunk.put("content", "（演示模式）与「" + command.question() + "」相关的第 " + page + " 章内容："
                        + "系统级知识库对所有审计人员开放查询；项目级知识库仅向授权项目组成员开放；"
                        + "知识库引用需在底稿中注明文档名称、版本日期及命中条款。");
                chunk.put("similarity", similarity);
                chunk.put("positions", List.of(List.of(page)));
                chunks.add(chunk);
                index++;
                count++;
            }
            aggs.add(Map.of("doc_name", documentName, "doc_id", documentId, "count", count));
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("total", chunks.size());
        result.put("chunks", chunks);
        result.put("doc_aggs", aggs);
        return result;
    }

    @Override
    public Flux<byte[]> streamSearchAnswer(String question, List<String> datasetIds) {
        Map<String, Object> result = search(new SearchCommand(
                question, datasetIds, 8, 0.2, 0.3, 1024, null, false, false));
        Map<String, Object> reference = new LinkedHashMap<>();
        reference.put("chunks", result.get("chunks"));
        reference.put("doc_aggs", result.get("doc_aggs"));
        String answer = "（演示模式）根据所选知识库，与「" + question + "」相关的要点如下：\n\n"
                + "1. 系统级知识库对所有审计人员开放查询，项目级知识库仅向授权项目组成员开放；\n"
                + "2. 本次检索的知识库共 " + datasetIds.size() + " 个，命中 " + result.get("total") + " 条知识片段；\n"
                + "3. 引用知识库内容形成结论时，应在底稿中注明文档名称、版本日期及命中条款。\n\n"
                + "接上真实 RAGFlow 后，这里会返回基于检索结果并由大模型生成的总结。";
        List<String> deltas = splitTokens(answer);
        return Flux.fromIterable(deltas)
                .delayElements(Duration.ofMillis(25))
                .map(delta -> searchAnswerChunk(delta, null, false))
                .concatWith(Flux.defer(() -> Flux.just(searchAnswerChunk(answer, reference, true))))
                .concatWithValues(toBytes("data: {\"code\": 0, \"message\": \"success\", \"data\": true}\n\n"));
    }

    @Override
    public List<String> recommendQuestions(String question) {
        return List.of(
                "（演示）「" + question + "」涉及哪些制度依据？",
                "（演示）与「" + question + "」相关的操作步骤在哪里查看？",
                "（演示）「" + question + "」对权限有哪些要求？");
    }

    @Override
    public String completeWithHelper(String prompt) {
        return "# 查询主题 Mindmap（演示）\n\n"
                + "## 权限管理\n\n"
                + "### 系统级知识库\n\n"
                + "- 面向全体审计人员\n"
                + "- 可直接检索和引用\n\n"
                + "### 项目级知识库\n\n"
                + "- 仅授权项目组成员可见\n"
                + "- 上传文档需项目成员角色\n\n"
                + "## 底稿引用\n\n"
                + "### 引用要素\n\n"
                + "- 文档名称\n"
                + "- 版本日期\n"
                + "- 命中条款\n\n"
                + "### 归档要求\n\n"
                + "- 引用结论需可追溯\n"
                + "- 归档前完成复核签字\n";
    }

    private byte[] searchAnswerChunk(String answer, Map<String, Object> reference, boolean isFinal) {
        ObjectNode node = objectMapper.createObjectNode();
        node.put("code", 0);
        node.put("message", "success");
        ObjectNode data = node.putObject("data");
        data.put("answer", answer);
        data.set("reference", objectMapper.valueToTree(reference == null ? Map.of() : reference));
        data.put("final", isFinal);
        return toBytes("data: " + node + "\n\n");
    }

    private String datasetNameOf(String datasetId) {
        if (kbProperties.datasets() != null) {
            for (KbProperties.KbDataset dataset : kbProperties.datasets()) {
                if (dataset.id().equals(datasetId)) {
                    return dataset.name();
                }
            }
        }
        for (RemoteDataset dataset : createdDatasets) {
            if (dataset.id().equals(datasetId)) {
                return dataset.name();
            }
        }
        return "演示文档";
    }

    private String chunk(long sequence, String content, Map<String, Object> reference, String sessionId,
                         Map<String, Object> usage, long elapsedMs) {
        ObjectNode node = objectMapper.createObjectNode();
        node.put("id", "mock-" + Math.max(sequence, 0));
        node.put("object", "chat.completion.chunk");
        node.put("created", System.currentTimeMillis() / 1000);
        node.put("model", "mock");
        // 前端优先读取 data.session_id，mock 走 OpenAI 形状的分支则读取顶层 session_id
        node.put("session_id", sessionId);
        if (usage != null) {
            node.set("usage", objectMapper.valueToTree(usage));
        }
        if (elapsedMs > 0) {
            node.put("elapsed_ms", elapsedMs);
        }
        ObjectNode choice = node.putArray("choices").addObject();
        choice.put("index", 0);
        if (reference == null) {
            choice.putObject("delta").put("content", content);
        } else {
            choice.putObject("delta");
            choice.put("finish_reason", "stop");
            node.set("reference", objectMapper.valueToTree(reference));
        }
        return "data: " + node + "\n\n";
    }

    private Map<String, Object> reference(ChatCommand command) {
        String base = command.datasetNames().isEmpty() ? "演示文档" : command.datasetNames().get(0);
        String handbookId = "mock-doc-handbook";
        String handbookName = base + "·制度汇编.pdf";
        String checklistId = "mock-doc-checklist";
        String checklistName = base + "·资料清单.xlsx";
        List<Map<String, Object>> chunks = List.of(
                refChunk(handbookId, handbookName, 3, 0.92,
                        "第三章 权限管理：系统级知识库对所有审计人员开放查询；项目级知识库仅向授权项目组成员开放。"
                                + "上传与解析操作需具备项目组成员及以上角色。"),
                refChunk(handbookId, handbookName, 5, 0.86,
                        "第四章 底稿引用：审计人员引用知识库内容形成结论时，应在底稿中注明引用文档名称、"
                                + "版本日期及命中条款，确保结论可追溯。"),
                refChunk(checklistId, checklistName, 1, 0.81,
                        "资料清单：年度审计项目应归档的资料包括制度文件、访谈记录、测试底稿、"
                                + "审定表及管理层声明书，归档前需完成复核签字。"));
        Map<String, Object> reference = new LinkedHashMap<>();
        reference.put("total", chunks.size());
        reference.put("chunks", chunks);
        reference.put("doc_aggs", List.of(
                Map.of("doc_name", handbookName, "doc_id", handbookId, "count", 2),
                Map.of("doc_name", checklistName, "doc_id", checklistId, "count", 1)));
        return reference;
    }

    private Map<String, Object> refChunk(String documentId, String documentName, int page, double similarity, String content) {
        Map<String, Object> chunk = new LinkedHashMap<>();
        chunk.put("id", documentId + "-p" + page);
        chunk.put("document_id", documentId);
        chunk.put("document_name", documentName);
        chunk.put("content", content);
        chunk.put("similarity", similarity);
        chunk.put("positions", List.of(List.of(page)));
        return chunk;
    }

    private String lastUserContent(List<ChatMessage> messages) {
        for (int i = messages.size() - 1; i >= 0; i--) {
            if ("user".equals(messages.get(i).role())) {
                return messages.get(i).content();
            }
        }
        return "";
    }

    private List<String> splitTokens(String text) {
        List<String> tokens = new ArrayList<>();
        StringBuilder current = new StringBuilder();
        for (char ch : text.toCharArray()) {
            current.append(ch);
            if (current.length() >= 2) {
                tokens.add(current.toString());
                current.setLength(0);
            }
        }
        if (current.length() > 0) {
            tokens.add(current.toString());
        }
        return tokens;
    }

    private byte[] toBytes(String text) {
        return text.getBytes(StandardCharsets.UTF_8);
    }
}
