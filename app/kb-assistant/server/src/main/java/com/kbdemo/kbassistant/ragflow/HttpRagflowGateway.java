package com.kbdemo.kbassistant.ragflow;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.kbdemo.kbassistant.api.ApiException;
import com.kbdemo.kbassistant.config.RagflowProperties;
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
import io.netty.channel.ChannelOption;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.core.io.buffer.DataBuffer;
import org.springframework.core.io.buffer.DataBufferUtils;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.client.reactive.ReactorClientHttpConnector;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.reactive.function.BodyInserters;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.reactive.function.client.WebClientResponseException;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;
import reactor.netty.http.client.HttpClient;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Component
@ConditionalOnProperty(name = "ragflow.mock", havingValue = "false")
public class HttpRagflowGateway implements RagflowGateway {

    private static final Logger log = LoggerFactory.getLogger(HttpRagflowGateway.class);

    /** 与 RAGFlow 1.0 新建助手的默认 prompt_config 保持一致；用户未填写时用于补全。 */
    private static final String DEFAULT_SYSTEM_PROMPT =
            "你是一个智能助手，请总结知识库的内容来回答问题，请列举知识库中的数据详细回答。"
                    + "当所有知识库内容都与问题无关时，你的回答必须包括\"知识库中未找到您要的答案！\"这句话。"
                    + "回答需要考虑聊天历史。\n        以下是知识库：\n        {knowledge}\n        以上是知识库。";
    private static final String DEFAULT_PROLOGUE = "你好！ 我是你的助理，有什么可以帮到你的吗？";

    private static final String INTERNAL_APP_DESCRIPTION = "kb-assistant 内部检索运行时（自动创建，配置由 BFF 维护）";

    private final RagflowProperties properties;
    private final ObjectMapper objectMapper;
    private final WebClient webClient;
    private final Object searchAppLock = new Object();
    private final Object helperChatLock = new Object();
    private volatile String cachedSearchAppId;
    private volatile String cachedTenantId;
    private volatile String cachedHelperChatId;

    public HttpRagflowGateway(RagflowProperties properties, ObjectMapper objectMapper) {
        if (!StringUtils.hasText(properties.baseUrl())) {
            throw new IllegalStateException("ragflow.base-url 未配置（环境变量 RAGFLOW_BASE_URL）");
        }
        this.properties = properties;
        this.objectMapper = objectMapper;
        HttpClient httpClient = HttpClient.create()
                .option(ChannelOption.CONNECT_TIMEOUT_MILLIS, properties.connectTimeout())
                .responseTimeout(Duration.ofMillis(properties.readTimeout()));
        this.webClient = WebClient.builder()
                .baseUrl(properties.baseUrl())
                .defaultHeader(HttpHeaders.AUTHORIZATION, "Bearer " + (properties.apiKey() == null ? "" : properties.apiKey()))
                .clientConnector(new ReactorClientHttpConnector(httpClient))
                .codecs(config -> config.defaultCodecs().maxInMemorySize(16 * 1024 * 1024))
                .build();
    }

    @Override
    public List<RemoteDataset> listDatasets() {
        // RAGFlow 限制 page_size 在 1~100，超出会返回 code:101
        List<RemoteDataset> datasets = new ArrayList<>();
        int page = 1;
        while (true) {
            final int currentPage = page;
            JsonNode root = webClient.get()
                    .uri(uriBuilder -> uriBuilder.path("/api/v1/datasets")
                            .queryParam("page", currentPage)
                            .queryParam("page_size", 100)
                            .build())
                    .retrieve()
                    .onStatus(HttpStatus.UNAUTHORIZED::equals,
                            response -> Mono.error(ApiException.badGateway("RAGFlow 鉴权失败，请检查 API Key")))
                    .bodyToMono(JsonNode.class)
                    .block(Duration.ofMillis(properties.readTimeout()));
            if (root == null || root.path("code").asInt(-1) != 0) {
                throw ApiException.badGateway("RAGFlow 数据集列表返回异常");
            }
            JsonNode data = root.path("data");
            for (JsonNode node : data) {
                datasets.add(new RemoteDataset(
                        node.path("id").asText(),
                        node.path("name").asText(),
                        node.path("description").asText(""),
                        node.path("document_count").asLong(0)));
            }
            if (data.size() < 100) {
                break;
            }
            page++;
        }
        return datasets;
    }

    @Override
    public List<RemoteDocument> listDocuments(String datasetId) {
        JsonNode root = webClient.get()
                .uri(uriBuilder -> uriBuilder.path("/api/v1/datasets/{datasetId}/documents")
                        .queryParam("page", 1)
                        .queryParam("page_size", 100)
                        .build(datasetId))
                .retrieve()
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 文档列表返回异常");
        }
        List<RemoteDocument> documents = new ArrayList<>();
        for (JsonNode node : root.path("data").path("docs")) {
            documents.add(new RemoteDocument(
                    node.path("id").asText(),
                    node.path("name").asText(),
                    node.path("size").asLong(0),
                    normalizeRun(node.path("run").asText(""), node.path("ingestion_status").asText("")),
                    node.path("create_time").asLong(0),
                    node.path("progress").asDouble(0)));
        }
        return documents;
    }

    /** RAGFlow 1.0 列表不再返回 run，改用 ingestion_status；统一映射为前端使用的状态值。 */
    private String normalizeRun(String run, String ingestionStatus) {
        if (!run.isEmpty()) {
            return run;
        }
        return switch (ingestionStatus) {
            case "COMPLETED" -> "DONE";
            case "RUNNING" -> "RUNNING";
            case "FAILED" -> "FAIL";
            case "CANCELED", "CANCELLED" -> "CANCEL";
            default -> "UNSTART";
        };
    }

    @Override
    public List<RemoteSession> listSessions(String chatId) {
        JsonNode root = webClient.get()
                .uri(uriBuilder -> uriBuilder.path("/api/v1/chats/{chatId}/sessions")
                        .queryParam("page", 1)
                        .queryParam("page_size", 100)
                        .queryParam("orderby", "update_time")
                        .queryParam("desc", true)
                        .build(chatId))
                .retrieve()
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 会话列表返回异常");
        }
        List<RemoteSession> sessions = new ArrayList<>();
        for (JsonNode node : sessionsOf(root)) {
            List<RemoteMessage> messages = new ArrayList<>();
            for (JsonNode message : node.path("messages")) {
                messages.add(new RemoteMessage(
                        message.path("role").asText(""),
                        message.path("content").asText("")));
            }
            sessions.add(new RemoteSession(
                    node.path("id").asText(""),
                    node.path("name").asText(""),
                    node.path("update_time").asLong(0),
                    messages));
        }
        return sessions;
    }

    /** 兼容不同版本的返回包装：data.sessions / data.chats / data 数组。 */
    private JsonNode sessionsOf(JsonNode root) {
        JsonNode data = root.path("data");
        for (String key : List.of("sessions", "chats")) {
            if (data.path(key).isArray()) {
                return data.path(key);
            }
        }
        return data.isArray() ? data : objectMapper.createArrayNode();
    }

    @Override
    public String createSession(String chatId, String name) {
        ObjectNode body = objectMapper.createObjectNode();
        body.put("name", name);
        JsonNode root = webClient.post()
                .uri("/api/v1/chats/{chatId}/sessions", chatId)
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue(body)
                .retrieve()
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 创建会话失败: " + messageOf(root));
        }
        String id = root.path("data").path("id").asText("");
        if (!StringUtils.hasText(id)) {
            throw ApiException.badGateway("RAGFlow 创建会话未返回 ID");
        }
        return id;
    }

    @Override
    public void deleteSessions(String chatId, List<String> sessionIds) {
        ObjectNode body = objectMapper.createObjectNode();
        ArrayNode ids = body.putArray("ids");
        for (String id : sessionIds) {
            ids.add(id);
        }
        JsonNode root = webClient.method(HttpMethod.DELETE)
                .uri("/api/v1/chats/{chatId}/sessions", chatId)
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue(body)
                .retrieve()
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 删除会话失败: " + messageOf(root));
        }
    }

    @Override
    public Flux<byte[]> streamChat(ChatCommand command) {
        // OpenAI 兼容端点（/api/v1/openai/{chat_id}/chat/completions）是无状态的，实测会丢弃历史消息；
        // 改用原生补全接口并以 session_id 维持多轮上下文（首轮不传，由 RAGFlow 自动建会话并回传）
        ObjectNode body = objectMapper.createObjectNode();
        body.put("chat_id", command.chatId());
        body.put("stream", true);
        if (StringUtils.hasText(command.sessionId())) {
            body.put("session_id", command.sessionId());
        }
        ArrayNode messages = body.putArray("messages");
        for (ChatMessage message : command.messages()) {
            messages.addObject().put("role", message.role()).put("content", message.content());
        }
        if (StringUtils.hasText(command.projectId())) {
            ObjectNode condition = body.putObject("metadata_condition");
            condition.put("logic", "and");
            condition.putArray("conditions").addObject()
                    .put("name", "project_id")
                    .put("comparison_operator", "is")
                    .put("value", command.projectId());
        }

        return webClient.post()
                .uri("/api/v1/chat/completions")
                .contentType(MediaType.APPLICATION_JSON)
                .accept(MediaType.TEXT_EVENT_STREAM)
                .bodyValue(body)
                .exchangeToFlux(response -> {
                    if (!response.statusCode().is2xxSuccessful()) {
                        return response.bodyToMono(String.class).defaultIfEmpty("")
                                .flatMapMany(errorBody -> {
                                    log.warn("RAGFlow 对话接口 HTTP {}: {}", response.statusCode().value(), errorBody);
                                    return Flux.error(new ApiException(HttpStatus.BAD_GATEWAY,
                                            "RAGFlow 对话接口返回 " + response.statusCode().value()));
                                });
                    }
                    MediaType contentType = response.headers().contentType().orElse(null);
                    if (contentType != null && contentType.isCompatibleWith(MediaType.TEXT_EVENT_STREAM)) {
                        return response.bodyToFlux(DataBuffer.class).map(this::copyBytes);
                    }
                    // RAGFlow 业务错误有时以 HTTP 200 + JSON 返回，包装成 SSE 数据行交给前端统一处理
                    return response.bodyToMono(String.class).defaultIfEmpty("")
                            .flatMapMany(errorBody -> {
                                log.warn("RAGFlow 对话接口返回非 SSE 响应: {}", errorBody);
                                String message = "RAGFlow 对话接口返回异常响应";
                                try {
                                    JsonNode node = objectMapper.readTree(errorBody);
                                    if (node.hasNonNull("message")) {
                                        message = node.path("message").asText(message);
                                    }
                                } catch (Exception ignored) {
                                    // 非 JSON 响应保留默认提示
                                }
                                ObjectNode error = objectMapper.createObjectNode();
                                error.put("code", 500);
                                error.put("message", message);
                                return Flux.just(("data: " + error + "\n\n").getBytes(StandardCharsets.UTF_8));
                            });
                });
    }

    @Override
    public Map<String, Object> uploadDocument(String datasetId, MultipartFile file) {
        byte[] content;
        try {
            content = file.getBytes();
        } catch (IOException e) {
            throw ApiException.badRequest("读取上传文件失败");
        }
        String filename = file.getOriginalFilename() == null ? "unnamed" : file.getOriginalFilename();
        ByteArrayResource resource = new ByteArrayResource(content) {
            @Override
            public String getFilename() {
                return filename;
            }
        };
        JsonNode node = webClient.post()
                .uri("/api/v1/datasets/{datasetId}/documents", datasetId)
                .contentType(MediaType.MULTIPART_FORM_DATA)
                .body(BodyInserters.fromMultipartData("file", resource))
                .retrieve()
                .onStatus(status -> status.value() == 401,
                        response -> Mono.error(ApiException.badGateway("RAGFlow 鉴权失败，请检查 API Key")))
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (node == null) {
            throw ApiException.badGateway("RAGFlow 上传接口无响应");
        }
        return objectMapper.convertValue(node, new TypeReference<Map<String, Object>>() {
        });
    }

    @Override
    public void parseDocuments(String datasetId, List<String> documentIds) {
        JsonNode node = webClient.post()
                .uri(properties.parsePath(), datasetId)
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue(Map.of("document_ids", documentIds))
                .retrieve()
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (node == null || node.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 触发解析失败");
        }
    }

    @Override
    public RemoteDataset createDataset(String name) {
        ObjectNode body = objectMapper.createObjectNode();
        body.put("name", name);
        // RAGFlow 1.0 建库必须指定 parse_type=1（内置解析器）+ parser_id
        body.put("parse_type", 1);
        body.put("parser_id", "general");
        JsonNode root = webClient.post()
                .uri("/api/v1/datasets")
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue(body)
                .retrieve()
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 创建知识库失败: " + messageOf(root));
        }
        JsonNode data = root.path("data");
        return new RemoteDataset(data.path("id").asText(), data.path("name").asText(name),
                data.path("description").asText(""), data.path("document_count").asLong(0));
    }

    @Override
    public String createChat(String name, ChatSettings settings) {
        ObjectNode body = objectMapper.createObjectNode();
        body.put("name", name);
        body.putArray("dataset_ids");
        if (settings != null) {
            applyChatSettings(body, settings);
        }
        JsonNode root = webClient.post()
                .uri("/api/v1/chats")
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue(body)
                .retrieve()
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 创建对话助手失败: " + messageOf(root));
        }
        return root.path("data").path("id").asText("");
    }

    @Override
    public ChatSettings getChatSettings(String chatId) {
        JsonNode root = webClient.get()
                .uri("/api/v1/chats/{chatId}", chatId)
                .retrieve()
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 读取对话助手设置失败: " + messageOf(root));
        }
        JsonNode data = root.path("data");
        JsonNode llm = data.path("llm_setting");
        JsonNode prompt = data.path("prompt_config");
        return new ChatSettings(
                textOf(data, "llm_id"), textOf(data, "rerank_id"),
                doubleOf(data, "similarity_threshold"), doubleOf(data, "keywords_similarity_weight"),
                intOf(data, "top_n"), intOf(data, "top_k"),
                doubleOf(llm, "temperature"), doubleOf(llm, "top_p"),
                doubleOf(llm, "presence_penalty"), doubleOf(llm, "frequency_penalty"),
                intOf(llm, "max_tokens"),
                textOf(prompt, "system"), textOf(prompt, "prologue"), textOf(prompt, "empty_response"),
                boolOf(prompt, "quote"), boolOf(prompt, "refine_multiturn"),
                boolOf(prompt, "keyword"), boolOf(prompt, "reasoning"));
    }

    @Override
    public void updateChatSettings(String chatId, ChatSettings settings) {
        ObjectNode body = objectMapper.createObjectNode();
        applyChatSettings(body, settings);
        JsonNode root = webClient.put()
                .uri("/api/v1/chats/{chatId}", chatId)
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue(body)
                .retrieve()
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 更新对话助手设置失败: " + messageOf(root));
        }
    }

    private String textOf(JsonNode node, String field) {
        JsonNode value = node.path(field);
        return value.isTextual() ? value.asText() : null;
    }

    private Double doubleOf(JsonNode node, String field) {
        JsonNode value = node.path(field);
        return value.isNumber() ? value.asDouble() : null;
    }

    private Integer intOf(JsonNode node, String field) {
        JsonNode value = node.path(field);
        return value.isNumber() ? value.asInt() : null;
    }

    private Boolean boolOf(JsonNode node, String field) {
        JsonNode value = node.path(field);
        return value.isBoolean() ? value.asBoolean() : null;
    }

    /** 把建库表单的助手参数映射为 RAGFlow 创建助手的请求体（与 RAGFlow 界面字段一一对应）。 */
    private void applyChatSettings(ObjectNode body, ChatSettings settings) {
        if (StringUtils.hasText(settings.llmId())) {
            body.put("llm_id", settings.llmId());
        }
        if (StringUtils.hasText(settings.rerankId())) {
            body.put("rerank_id", settings.rerankId());
        }
        if (settings.similarityThreshold() != null) {
            body.put("similarity_threshold", settings.similarityThreshold());
        }
        if (settings.keywordsSimilarityWeight() != null) {
            body.put("keywords_similarity_weight", settings.keywordsSimilarityWeight());
        }
        if (settings.topN() != null) {
            body.put("top_n", settings.topN());
        }
        if (settings.topK() != null) {
            body.put("top_k", settings.topK());
        }
        boolean hasModelSetting = settings.temperature() != null || settings.topP() != null
                || settings.presencePenalty() != null || settings.frequencyPenalty() != null
                || settings.maxTokens() != null;
        if (hasModelSetting) {
            ObjectNode llmSetting = body.putObject("llm_setting");
            if (settings.temperature() != null) {
                llmSetting.put("temperature", settings.temperature());
            }
            if (settings.topP() != null) {
                llmSetting.put("top_p", settings.topP());
            }
            if (settings.presencePenalty() != null) {
                llmSetting.put("presence_penalty", settings.presencePenalty());
            }
            if (settings.frequencyPenalty() != null) {
                llmSetting.put("frequency_penalty", settings.frequencyPenalty());
            }
            if (settings.maxTokens() != null) {
                llmSetting.put("max_tokens", settings.maxTokens());
            }
        }
        boolean customPrompt = StringUtils.hasText(settings.systemPrompt())
                || StringUtils.hasText(settings.prologue())
                || StringUtils.hasText(settings.emptyResponse())
                || settings.quote() != null
                || settings.refineMultiturn() != null
                || settings.keyword() != null
                || settings.reasoning() != null;
        if (!customPrompt) {
            return;
        }
        boolean quote = settings.quote() == null || settings.quote();
        ObjectNode prompt = body.putObject("prompt_config");
        prompt.put("system", StringUtils.hasText(settings.systemPrompt())
                ? settings.systemPrompt() : DEFAULT_SYSTEM_PROMPT);
        prompt.put("prologue", StringUtils.hasText(settings.prologue())
                ? settings.prologue() : DEFAULT_PROLOGUE);
        prompt.put("empty_response", settings.emptyResponse() == null ? "" : settings.emptyResponse());
        prompt.put("quote", quote);
        prompt.put("keyword", Boolean.TRUE.equals(settings.keyword()));
        prompt.put("reasoning", Boolean.TRUE.equals(settings.reasoning()));
        prompt.put("tts", false);
        prompt.put("use_kg", false);
        prompt.put("refine_multiturn", Boolean.TRUE.equals(settings.refineMultiturn()));
        ArrayNode parameters = prompt.putArray("parameters");
        parameters.addObject().put("key", "knowledge").put("optional", false);
        parameters.addObject().put("key", "date").put("optional", true);
        ObjectNode referenceMetadata = prompt.putObject("reference_metadata");
        referenceMetadata.putArray("fields");
        referenceMetadata.put("include", false);
        // 界面上的“显示引用”开关在 RAGFlow 里同时受 do_refer 与 prompt_config.quote 控制
        body.put("do_refer", quote ? "1" : "0");
    }

    @Override
    public List<ModelInfo> listModels() {
        JsonNode root = webClient.get()
                .uri("/api/v1/models")
                .retrieve()
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 模型列表返回异常");
        }
        List<ModelInfo> models = new ArrayList<>();
        for (JsonNode node : root.path("data")) {
            List<String> types = new ArrayList<>();
            for (JsonNode type : node.path("model_type")) {
                types.add(type.asText());
            }
            models.add(new ModelInfo(
                    node.path("model_id").asText(""),
                    node.path("name").asText(""),
                    node.path("instance_name").asText(""),
                    types));
        }
        return models;
    }

    @Override
    public void bindChatDatasets(String chatId, List<String> datasetIds) {
        JsonNode root = webClient.patch()
                // 用 PATCH 局部更新，避免 PUT 全量覆盖把助手其他配置重置
                .uri("/api/v1/chats/{chatId}", chatId)
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue(Map.of("dataset_ids", datasetIds))
                .retrieve()
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 绑定知识库失败: " + messageOf(root));
        }
    }

    @Override
    public Map<String, Object> search(SearchCommand command) {
        ObjectNode body = objectMapper.createObjectNode();
        body.put("question", command.question());
        ArrayNode datasetIds = body.putArray("dataset_ids");
        command.datasetIds().forEach(datasetIds::add);
        body.put("page", 1);
        body.put("page_size", command.topN() == null ? 30 : command.topN());
        if (command.similarityThreshold() != null) {
            body.put("similarity_threshold", command.similarityThreshold());
        }
        if (command.vectorSimilarityWeight() != null) {
            body.put("vector_similarity_weight", command.vectorSimilarityWeight());
        }
        if (command.topK() != null) {
            body.put("top_k", command.topK());
        }
        if (StringUtils.hasText(command.rerankId())) {
            body.put("rerank_id", command.rerankId());
            // RAGFlow 要求重排候选数 >= page * page_size：默认 64，返回条数调到 100 时会校验失败
            body.put("rerank_candidates_count", Math.max(64, command.topN() == null ? 64 : command.topN()));
        }
        if (command.keyword() != null) {
            body.put("keyword", command.keyword());
        }
        if (command.highlight() != null) {
            body.put("highlight", command.highlight());
        }
        JsonNode root = webClient.post()
                .uri("/api/v1/retrieval")
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue(body)
                .retrieve()
                .onStatus(HttpStatus.UNAUTHORIZED::equals,
                        response -> Mono.error(ApiException.badGateway("RAGFlow 鉴权失败，请检查 API Key")))
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 检索接口返回异常: " + messageOf(root));
        }
        JsonNode data = root.path("data");
        JsonNode chunksNode = data.path("chunks");
        JsonNode aggsNode = data.path("doc_aggs");
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("total", data.path("total").asInt(chunksNode.size()));
        result.put("chunks", objectMapper.convertValue(chunksNode,
                new TypeReference<List<Map<String, Object>>>() {
                }));
        result.put("doc_aggs", objectMapper.convertValue(aggsNode,
                new TypeReference<List<Map<String, Object>>>() {
                }));
        return result;
    }

    // ---------- 检索增强：AI 总结 / 相关搜索 / Mindmap ----------

    @Override
    public Flux<byte[]> streamSearchAnswer(String question, List<String> datasetIds) {
        String appId = ensureSearchApp();
        ObjectNode body = objectMapper.createObjectNode();
        body.put("question", question);
        ArrayNode kbIds = body.putArray("kb_ids");
        datasetIds.forEach(kbIds::add);
        return webClient.post()
                .uri("/api/v1/searches/{appId}/completions", appId)
                .contentType(MediaType.APPLICATION_JSON)
                .accept(MediaType.TEXT_EVENT_STREAM)
                .bodyValue(body)
                .exchangeToFlux(response -> {
                    if (!response.statusCode().is2xxSuccessful()) {
                        return response.bodyToMono(String.class).defaultIfEmpty("")
                                .flatMapMany(errorBody -> {
                                    log.warn("RAGFlow 检索总结接口 HTTP {}: {}", response.statusCode().value(), errorBody);
                                    return Flux.error(new ApiException(HttpStatus.BAD_GATEWAY,
                                            "RAGFlow 检索总结接口返回 " + response.statusCode().value()));
                                });
                    }
                    MediaType contentType = response.headers().contentType().orElse(null);
                    if (contentType != null && contentType.isCompatibleWith(MediaType.TEXT_EVENT_STREAM)) {
                        return response.bodyToFlux(DataBuffer.class).map(this::copyBytes);
                    }
                    // 业务错误可能以 HTTP 200 + JSON 返回，包装成 SSE 数据行交给前端统一展示
                    return response.bodyToMono(String.class).defaultIfEmpty("")
                            .flatMapMany(errorBody -> {
                                log.warn("RAGFlow 检索总结接口返回非 SSE 响应: {}", errorBody);
                                String message = "RAGFlow 检索总结接口返回异常响应";
                                try {
                                    JsonNode node = objectMapper.readTree(errorBody);
                                    if (node.hasNonNull("message")) {
                                        message = node.path("message").asText(message);
                                    }
                                } catch (Exception ignored) {
                                    // 非 JSON 响应保留默认提示
                                }
                                ObjectNode error = objectMapper.createObjectNode();
                                error.put("code", 500);
                                error.put("message", message);
                                return Flux.just(("data: " + error + "\n\n").getBytes(StandardCharsets.UTF_8));
                            });
                });
    }

    @Override
    public List<String> recommendQuestions(String question) {
        String appId = ensureSearchApp();
        if (!StringUtils.hasText(cachedTenantId)) {
            throw ApiException.badGateway("RAGFlow 检索应用缺少租户信息");
        }
        ObjectNode body = objectMapper.createObjectNode();
        body.put("question", question);
        body.put("tenant_id", cachedTenantId);
        body.put("search_id", appId);
        JsonNode root = webClient.post()
                .uri("/api/v1/chat/recommendation")
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue(body)
                .retrieve()
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 相关搜索接口返回异常: " + messageOf(root));
        }
        List<String> questions = new ArrayList<>();
        for (JsonNode node : root.path("data")) {
            String text = node.asText("").trim();
            if (!text.isEmpty()) {
                questions.add(text);
            }
        }
        return questions.stream().limit(10).toList();
    }

    @Override
    public String completeWithHelper(String prompt) {
        String chatId = ensureHelperChat();
        ObjectNode body = objectMapper.createObjectNode();
        body.put("chat_id", chatId);
        body.put("stream", true);
        body.putArray("messages").addObject().put("role", "user").put("content", prompt);
        List<String> parts = webClient.post()
                .uri("/api/v1/chat/completions")
                .contentType(MediaType.APPLICATION_JSON)
                .accept(MediaType.TEXT_EVENT_STREAM)
                .bodyValue(body)
                .exchangeToFlux(response -> {
                    if (!response.statusCode().is2xxSuccessful()) {
                        return response.bodyToMono(String.class).defaultIfEmpty("")
                                .flatMapMany(errorBody -> {
                                    log.warn("RAGFlow 辅助补全接口 HTTP {}: {}", response.statusCode().value(), errorBody);
                                    return Flux.error(new ApiException(HttpStatus.BAD_GATEWAY,
                                            "RAGFlow 辅助补全接口返回 " + response.statusCode().value()));
                                });
                    }
                    return response.bodyToFlux(DataBuffer.class).map(this::copyBytes);
                })
                .map(bytes -> new String(bytes, StandardCharsets.UTF_8))
                .collectList()
                .block(Duration.ofSeconds(180));
        if (parts == null) {
            throw ApiException.badGateway("RAGFlow 辅助补全无响应");
        }
        String answer = "";
        StringBuilder deltas = new StringBuilder();
        for (String line : String.join("", parts).split("\n")) {
            String trimmed = line.trim();
            if (!trimmed.startsWith("data:")) {
                continue;
            }
            String payload = trimmed.substring(5).trim();
            if (payload.isEmpty() || "[DONE]".equals(payload) || "true".equals(payload)) {
                continue;
            }
            try {
                JsonNode data = objectMapper.readTree(payload).path("data");
                if (!data.isObject()) {
                    continue;
                }
                String chunk = data.path("answer").asText("");
                if (chunk.isEmpty()) {
                    continue;
                }
                if (data.path("final").asBoolean(false)) {
                    answer = chunk;
                } else {
                    deltas.append(chunk);
                }
            } catch (Exception ignored) {
                // 非 JSON 事件行直接跳过
            }
        }
        String full = answer.isEmpty() ? deltas.toString() : answer;
        if (!StringUtils.hasText(full)) {
            throw ApiException.badGateway("RAGFlow 辅助补全未返回内容");
        }
        return full;
    }

    /** 内部检索应用：优先用配置的 ID，否则按名称查找/创建，并全量维护其配置后缓存。 */
    private String ensureSearchApp() {
        String configured = properties.searchAppId();
        if (StringUtils.hasText(configured)) {
            if (!StringUtils.hasText(cachedTenantId)) {
                synchronized (searchAppLock) {
                    if (!StringUtils.hasText(cachedTenantId)) {
                        cachedTenantId = fetchSearchTenant(configured);
                    }
                }
            }
            return configured;
        }
        String cached = cachedSearchAppId;
        if (StringUtils.hasText(cached)) {
            return cached;
        }
        synchronized (searchAppLock) {
            if (StringUtils.hasText(cachedSearchAppId)) {
                return cachedSearchAppId;
            }
            String name = properties.searchAppNameOrDefault();
            JsonNode root = webClient.get()
                    .uri(uriBuilder -> uriBuilder.path("/api/v1/searches")
                            .queryParam("page", 1)
                            .queryParam("page_size", 100)
                            .build())
                    .retrieve()
                    .bodyToMono(JsonNode.class)
                    .block(Duration.ofMillis(properties.readTimeout()));
            if (root == null || root.path("code").asInt(-1) != 0) {
                throw ApiException.badGateway("RAGFlow 检索应用列表返回异常: " + messageOf(root));
            }
            String appId = "";
            String tenantId = "";
            for (JsonNode app : root.path("data").path("search_apps")) {
                if (name.equals(app.path("name").asText(""))) {
                    appId = app.path("id").asText("");
                    tenantId = app.path("tenant_id").asText("");
                    break;
                }
            }
            if (!StringUtils.hasText(appId)) {
                appId = createSearchApp(name);
            }
            // kb_ids 置空后，completions 才会使用请求中的 kb_ids（BFF 已按权限过滤）
            updateSearchApp(appId, name);
            if (!StringUtils.hasText(tenantId)) {
                tenantId = fetchSearchTenant(appId);
            }
            cachedTenantId = tenantId;
            cachedSearchAppId = appId;
            return appId;
        }
    }

    private String createSearchApp(String name) {
        ObjectNode body = objectMapper.createObjectNode();
        body.put("name", name);
        body.put("description", INTERNAL_APP_DESCRIPTION);
        JsonNode root = webClient.post()
                .uri("/api/v1/searches")
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue(body)
                .retrieve()
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 创建检索应用失败: " + messageOf(root));
        }
        String id = root.path("data").path("search_id").asText("");
        if (!StringUtils.hasText(id)) {
            throw ApiException.badGateway("RAGFlow 创建检索应用未返回 ID");
        }
        return id;
    }

    private void updateSearchApp(String appId, String name) {
        ObjectNode body = objectMapper.createObjectNode();
        body.put("name", name);
        body.put("description", INTERNAL_APP_DESCRIPTION);
        ObjectNode config = body.putObject("search_config");
        config.putArray("kb_ids");
        config.putArray("doc_ids");
        config.put("highlight", false);
        config.put("keyword", false);
        config.put("keywords_similarity_weight", 0.7);
        config.put("similarity_threshold", 0.2);
        config.put("rerank_candidates_count", 100);
        config.put("rerank_id", "");
        config.put("summary", true);
        config.put("related_search", true);
        config.put("query_mindmap", true);
        config.put("use_kg", false);
        config.put("web_search", false);
        config.putObject("llm_setting");
        config.putObject("meta_data_filter").put("method", "auto");
        JsonNode root = webClient.put()
                .uri("/api/v1/searches/{appId}", appId)
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue(body)
                .retrieve()
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 更新检索应用失败: " + messageOf(root));
        }
    }

    private String fetchSearchTenant(String appId) {
        JsonNode root = webClient.get()
                .uri("/api/v1/searches/{appId}", appId)
                .retrieve()
                .bodyToMono(JsonNode.class)
                .block(Duration.ofMillis(properties.readTimeout()));
        if (root == null || root.path("code").asInt(-1) != 0) {
            throw ApiException.badGateway("RAGFlow 检索应用详情返回异常: " + messageOf(root));
        }
        String tenantId = root.path("data").path("tenant_id").asText("");
        if (!StringUtils.hasText(tenantId)) {
            throw ApiException.badGateway("RAGFlow 检索应用缺少租户信息");
        }
        return tenantId;
    }

    /** 内部辅助助手：按名称查找，不存在则创建一个不绑定知识库的助手。 */
    private String ensureHelperChat() {
        String cached = cachedHelperChatId;
        if (StringUtils.hasText(cached)) {
            return cached;
        }
        synchronized (helperChatLock) {
            if (StringUtils.hasText(cachedHelperChatId)) {
                return cachedHelperChatId;
            }
            String name = properties.helperChatNameOrDefault();
            JsonNode root = webClient.get()
                    .uri(uriBuilder -> uriBuilder.path("/api/v1/chats")
                            .queryParam("page", 1)
                            .queryParam("page_size", 100)
                            .build())
                    .retrieve()
                    .bodyToMono(JsonNode.class)
                    .block(Duration.ofMillis(properties.readTimeout()));
            if (root == null || root.path("code").asInt(-1) != 0) {
                throw ApiException.badGateway("RAGFlow 助手列表返回异常: " + messageOf(root));
            }
            String chatId = "";
            for (JsonNode chat : root.path("data").path("chats")) {
                if (name.equals(chat.path("name").asText(""))) {
                    chatId = chat.path("id").asText("");
                    break;
                }
            }
            if (!StringUtils.hasText(chatId)) {
                chatId = createChat(name, null);
            }
            if (!StringUtils.hasText(chatId)) {
                throw ApiException.badGateway("RAGFlow 辅助助手创建失败");
            }
            cachedHelperChatId = chatId;
            return chatId;
        }
    }

    @Override
    public RemoteImage documentImage(String documentId, String imageId) {
        ResponseEntity<byte[]> response;
        try {
            response = webClient.get()
                    .uri("/api/v1/documents/{documentId}/images/{imageId}", documentId, imageId)
                    .retrieve()
                    .onStatus(HttpStatus.UNAUTHORIZED::equals,
                            resp -> Mono.error(ApiException.badGateway("RAGFlow 鉴权失败，请检查 API Key")))
                    .toEntity(byte[].class)
                    .block(Duration.ofMillis(properties.readTimeout()));
        } catch (WebClientResponseException e) {
            throw ApiException.badGateway("RAGFlow 图片接口返回异常（" + e.getStatusCode().value() + "）");
        }
        if (response == null || !response.getStatusCode().is2xxSuccessful() || response.getBody() == null) {
            throw ApiException.badGateway("RAGFlow 图片接口返回异常");
        }
        MediaType contentType = response.getHeaders().getContentType();
        String mime = contentType != null && "image".equalsIgnoreCase(contentType.getType())
                ? contentType.toString()
                : MediaType.IMAGE_PNG_VALUE;
        return new RemoteImage(response.getBody(), mime);
    }

    private String messageOf(JsonNode root) {
        if (root == null) {
            return "无响应";
        }
        String message = root.path("message").asText("");
        return message.isEmpty() ? "code=" + root.path("code").asInt(-1) : message;
    }

    private byte[] copyBytes(DataBuffer buffer) {
        byte[] bytes = new byte[buffer.readableByteCount()];
        buffer.read(bytes);
        DataBufferUtils.release(buffer);
        return bytes;
    }
}
