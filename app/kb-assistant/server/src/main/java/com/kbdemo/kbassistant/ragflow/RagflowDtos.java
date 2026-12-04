package com.kbdemo.kbassistant.ragflow;

import java.util.List;

public final class RagflowDtos {

    private RagflowDtos() {
    }

    public record RemoteDataset(String id, String name, String description, long documentCount) {
    }

    /** run：RAGFlow 文档解析状态（UNSTART / RUNNING / DONE / FAIL / CANCEL）；progress：0~1 解析进度。 */
    public record RemoteDocument(String id, String name, long size, String run, long createTime, double progress) {
    }

    public record ChatMessage(String role, String content) {
    }

    /** RAGFlow 会话历史消息（history 接口返回的 messages 节点）。 */
    public record RemoteMessage(String role, String content) {
    }

    /** RAGFlow 会话：updateTime 为秒级时间戳。 */
    public record RemoteSession(String id, String name, long updateTime, List<RemoteMessage> messages) {
    }

    /**
     * @param chatId       RAGFlow 聊天助手 ID
     * @param messages     历史消息 + 当前问题（原生接口多轮由 session_id 维护，实际只发送当前问题）
     * @param projectId    选中所属项目的 project_id，用于 metadata_condition 过滤；跨项目时为 null
     * @param sessionId    RAGFlow 会话 ID：首轮为空由服务端自动创建，后续轮次携带以维持上下文
     * @param datasetNames 仅 mock 实现用于生成演示回答
     */
    public record ChatCommand(
            String chatId,
            List<ChatMessage> messages,
            String projectId,
            String sessionId,
            List<String> datasetNames) {
    }

    /**
     * 新建知识库时一并初始化对话助手的参数；字段为 null 表示不传、沿用 RAGFlow 默认值。
     * llmId / rerankId 必须是模型列表中的 model_id（不是 instance_id）。
     */
    public record ChatSettings(
            String llmId,
            String rerankId,
            Double similarityThreshold,
            Double keywordsSimilarityWeight,
            Integer topN,
            Integer topK,
            Double temperature,
            Double topP,
            Double presencePenalty,
            Double frequencyPenalty,
            Integer maxTokens,
            String systemPrompt,
            String prologue,
            String emptyResponse,
            Boolean quote,
            Boolean refineMultiturn,
            Boolean keyword,
            Boolean reasoning) {
    }

    /** RAGFlow 租户模型：id 取 model_id（创建助手时 llm_id / rerank_id 用它）。 */
    public record ModelInfo(String id, String name, String instanceName, List<String> types) {
    }

    /** 文档解析时落库的图片（chunk 引用中的 image_id 对应），contentType 已归一为 image/*。 */
    public record RemoteImage(byte[] bytes, String contentType) {
    }

    /**
     * 知识库检索参数（POST /api/v1/retrieval）；字段为 null 表示不传、沿用 RAGFlow 默认值。
     * vectorSimilarityWeight 与 RAGFlow 语义一致：越大越倚重向量相似度（= 1 - 关键词相似度权重）。
     */
    public record SearchCommand(
            String question,
            List<String> datasetIds,
            Integer topN,
            Double similarityThreshold,
            Double vectorSimilarityWeight,
            Integer topK,
            String rerankId,
            Boolean keyword,
            Boolean highlight) {
    }
}
