package com.kbdemo.kbassistant.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "ragflow")
public record RagflowProperties(
        String baseUrl,
        String apiKey,
        String defaultAssistantId,
        boolean mock,
        Integer connectTimeoutMs,
        Integer readTimeoutMs,
        String parsePathTemplate,
        String searchAppId,
        String searchAppName,
        String helperChatName) {

    public int connectTimeout() {
        return connectTimeoutMs == null ? 5000 : connectTimeoutMs;
    }

    public int readTimeout() {
        return readTimeoutMs == null ? 120_000 : readTimeoutMs;
    }

    public String parsePath() {
        return parsePathTemplate == null ? "/api/v1/datasets/{datasetId}/chunks" : parsePathTemplate;
    }

    /** 内部检索运行时应用的名称（首次使用时自动创建）。 */
    public String searchAppNameOrDefault() {
        return searchAppName == null || searchAppName.isBlank() ? "kb-assistant-search-runtime" : searchAppName;
    }

    /** 内部辅助助手名称，用于 Mindmap 等需要纯 LLM 流式补全的场景。 */
    public String helperChatNameOrDefault() {
        return helperChatName == null || helperChatName.isBlank() ? "kb-assistant-mindmap-helper" : helperChatName;
    }
}
