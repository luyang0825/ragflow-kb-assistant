package com.kbdemo.kbassistant.service;

import com.kbdemo.kbassistant.api.ApiException;
import com.kbdemo.kbassistant.auth.CurrentUser;
import com.kbdemo.kbassistant.config.KbProperties.KbDataset;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.SearchCommand;
import com.kbdemo.kbassistant.ragflow.RagflowGateway;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;
import reactor.core.publisher.Flux;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@Service
public class SearchService {

    private static final int MAX_QUESTION_CHARS = 8000;

    private final DatasetService datasetService;
    private final RagflowGateway gateway;

    public SearchService(DatasetService datasetService, RagflowGateway gateway) {
        this.datasetService = datasetService;
        this.gateway = gateway;
    }

    /** 搜索设置项；未传的数值沿用与建库表单一致的默认值。 */
    public record SearchRequest(
            String question,
            List<String> datasetIds,
            Integer topN,
            Double similarityThreshold,
            Double keywordsSimilarityWeight,
            Integer topK,
            String rerankId,
            Boolean keyword) {
    }

    /** 检索增强接口（AI 总结 / 相关搜索 / Mindmap）共用的请求体。 */
    public record SearchQuery(String question, List<String> datasetIds) {
    }

    private record Selection(String question, List<KbDataset> datasets) {
    }

    public Map<String, Object> search(CurrentUser user, SearchRequest request) {
        Selection selection = resolveSelection(user, request.question(), request.datasetIds());
        String question = selection.question();
        List<KbDataset> selected = selection.datasets();

        int topN = request.topN() == null ? 30 : request.topN();
        if (topN < 1 || topN > 100) {
            throw ApiException.badRequest("返回条数需在 1~100 之间");
        }
        int topK = request.topK() == null ? 1024 : request.topK();
        if (topK < 1 || topK > 2048) {
            throw ApiException.badRequest("候选集大小需在 1~2048 之间");
        }
        double threshold = request.similarityThreshold() == null ? 0.2 : request.similarityThreshold();
        if (threshold < 0 || threshold > 1) {
            throw ApiException.badRequest("相似度阈值需在 0~1 之间");
        }
        double keywordWeight = request.keywordsSimilarityWeight() == null ? 0.7 : request.keywordsSimilarityWeight();
        if (keywordWeight < 0 || keywordWeight > 1) {
            throw ApiException.badRequest("关键词相似度权重需在 0~1 之间");
        }
        // 界面用「关键词相似度权重」，RAGFlow 检索接口用互补的 vector_similarity_weight
        double vectorWeight = Math.round((1 - keywordWeight) * 100) / 100.0;

        SearchCommand command = new SearchCommand(
                question,
                selected.stream().map(KbDataset::id).toList(),
                topN,
                threshold,
                vectorWeight,
                topK,
                request.rerankId(),
                Boolean.TRUE.equals(request.keyword()),
                false);
        Map<String, Object> result = new LinkedHashMap<>(gateway.search(command));
        normalizeScores(result, vectorWeight, keywordWeight);
        result.put("question", question);
        result.put("datasetIds", selected.stream().map(KbDataset::id).toList());
        result.put("datasetNames", selected.stream().map(KbDataset::name).toList());
        return result;
    }

    /** AI 总结：检索范围由 BFF 按权限解析后传给内部检索应用，返回 RAGFlow 原始 SSE 流。 */
    public Flux<byte[]> answer(CurrentUser user, String question, List<String> datasetIds) {
        Selection selection = resolveSelection(user, question, datasetIds);
        return gateway.streamSearchAnswer(selection.question(),
                selection.datasets().stream().map(KbDataset::id).toList());
    }

    /** 相关搜索：基于问题生成推荐追问；同样先校验对所选知识库的可见性。 */
    public List<String> recommendations(CurrentUser user, String question, List<String> datasetIds) {
        Selection selection = resolveSelection(user, question, datasetIds);
        return gateway.recommendQuestions(selection.question());
    }

    /**
     * 查询 Mindmap：检索 Top12 片段，按 RAGFlow 1.0 的同款 Prompt 交给辅助助手流式生成，
     * 再按 RAGFlow 的 markdown 解析规则转成 { id, children } 树。
     */
    public Map<String, Object> mindmap(CurrentUser user, String question, List<String> datasetIds) {
        Selection selection = resolveSelection(user, question, datasetIds);
        SearchCommand command = new SearchCommand(
                selection.question(),
                selection.datasets().stream().map(KbDataset::id).toList(),
                12, 0.2, 0.3, 1024, null, false, false);
        Map<String, Object> retrieval = gateway.search(command);
        List<String> sections = new ArrayList<>();
        if (retrieval.get("chunks") instanceof List<?> chunks) {
            for (Object item : chunks) {
                if (!(item instanceof Map<?, ?> chunk)) {
                    continue;
                }
                Object content = chunk.get("content");
                if (content == null) {
                    content = chunk.get("content_with_weight");
                }
                if (content instanceof String text && !text.isBlank()) {
                    sections.add(text);
                }
            }
        }
        if (sections.isEmpty()) {
            return Map.of("id", "root", "children", List.of());
        }
        String markdown = gateway.completeWithHelper(MINDMAP_PROMPT + String.join("\n", sections) + "\n");
        return parseMindMapMarkdown(markdown);
    }

    private Selection resolveSelection(CurrentUser user, String question, List<String> datasetIds) {
        String trimmed = question == null ? "" : question.trim();
        if (!StringUtils.hasText(trimmed)) {
            throw ApiException.badRequest("搜索内容不能为空");
        }
        if (trimmed.length() > MAX_QUESTION_CHARS) {
            trimmed = trimmed.substring(0, MAX_QUESTION_CHARS);
        }
        List<String> ids = datasetIds == null ? List.of() : datasetIds;
        if (ids.isEmpty()) {
            throw ApiException.badRequest("请先选择知识库");
        }
        return new Selection(trimmed, datasetService.resolveVisible(user, ids));
    }

    /**
     * RAGFlow 1.0 的 chunk.similarity 是「基础分 + 加权相似度」的复合值（如 6.4669），
     * 不能直接当 0~1 相似度使用；这里按本次请求的权重从分量重算 score，供前端展示。
     */
    @SuppressWarnings("unchecked")
    private void normalizeScores(Map<String, Object> result, double vectorWeight, double keywordWeight) {
        Object chunksNode = result.get("chunks");
        if (!(chunksNode instanceof List<?> chunks)) {
            return;
        }
        for (Object item : chunks) {
            if (!(item instanceof Map)) {
                continue;
            }
            Map<String, Object> chunk = (Map<String, Object>) item;
            Double vector = asDouble(chunk.get("vector_similarity"));
            Double term = asDouble(chunk.get("term_similarity"));
            if (vector == null && term == null) {
                continue;
            }
            double score = vectorWeight * (vector == null ? 0 : vector)
                    + keywordWeight * (term == null ? 0 : term);
            chunk.put("score", Math.round(Math.min(1, Math.max(0, score)) * 10000) / 10000.0);
        }
    }

    private Double asDouble(Object value) {
        return value instanceof Number number ? number.doubleValue() : null;
    }

    /** 与 RAGFlow 1.0 internal/handler/mindmap.go 的 mindMapPrompt 保持一致。 */
    private static final String MINDMAP_PROMPT = """
            - Role: You're a talent text processor to summarize a piece of text into a mind map.

            - Step of task:
              1. Generate a title for user's 'TEXT'.
              2. Classify the 'TEXT' into sections of a mind map.
              3. If the subject matter is really complex, split them into sub-sections and sub-subsections.
              4. Add a shot content summary of the bottom level section.

            - Output requirement:
              - Generate at least 4 levels.
              - Always try to maximize the number of sub-sections.
              - In language of 'Text'
              - MUST IN FORMAT OF MARKDOWN

            -TEXT-
            """;

    private static final Pattern MINDMAP_HEADING = Pattern.compile("^(#{1,6})\\s+(.+)$");
    private static final Pattern MINDMAP_LIST = Pattern.compile("^(\\s*)(?:[-*+]|\\d+\\.)\\s+(.+)$");
    private static final Pattern MINDMAP_THINK = Pattern.compile("(?s)<think>.*?(?:</think>|\\z)");
    private static final Pattern MINDMAP_FENCE = Pattern.compile("(?m)^```[^\\n]*$");

    private static final class MindmapNode {
        private final String id;
        private final List<MindmapNode> children = new ArrayList<>();

        private MindmapNode(String id) {
            this.id = id;
        }

        private Map<String, Object> toMap() {
            Map<String, Object> map = new LinkedHashMap<>();
            map.put("id", id);
            map.put("children", children.stream().map(MindmapNode::toMap).toList());
            return map;
        }
    }

    /** 移植 RAGFlow 1.0 的 parseMindMapMarkdown：支持标题与列表缩进，最终收敛为单根树。 */
    Map<String, Object> parseMindMapMarkdown(String text) {
        if (text == null) {
            return Map.of("id", "root", "children", List.of());
        }
        String cleaned = MINDMAP_THINK.matcher(text).replaceAll("");
        cleaned = MINDMAP_FENCE.matcher(cleaned).replaceAll("");
        MindmapNode root = new MindmapNode("root");
        List<MindmapNode> stack = new ArrayList<>();
        stack.add(root);
        int listBaseLevel = 1;
        boolean lastWasList = false;
        for (String line : cleaned.replace("\r\n", "\n").split("\n", -1)) {
            String trimmed = line.strip();
            if (trimmed.isEmpty()) {
                lastWasList = false;
                continue;
            }
            int level = 0;
            String title = "";
            Matcher heading = MINDMAP_HEADING.matcher(trimmed);
            Matcher list = MINDMAP_LIST.matcher(line);
            if (heading.matches()) {
                level = heading.group(1).length();
                title = cleanMindmapText(heading.group(2));
                lastWasList = false;
            } else if (list.matches()) {
                int rawLevel = list.group(1).length() / 2 + 1;
                if (!lastWasList) {
                    listBaseLevel = stack.size();
                }
                level = listBaseLevel + rawLevel - 1;
                title = cleanMindmapText(list.group(2));
                lastWasList = true;
            }
            if (title.isEmpty()) {
                lastWasList = false;
                continue;
            }
            while (stack.size() > level) {
                stack.remove(stack.size() - 1);
            }
            if (stack.isEmpty()) {
                stack.add(root);
            }
            MindmapNode child = new MindmapNode(title);
            stack.get(stack.size() - 1).children.add(child);
            stack.add(child);
        }
        MindmapNode result = root.children.size() == 1 ? root.children.get(0) : root;
        return result.toMap();
    }

    private String cleanMindmapText(String text) {
        String cleaned = text.strip();
        cleaned = cleaned.replaceAll("^`+|`+$", "");
        cleaned = cleaned.replaceAll("^[*_ ]+|[*_ ]+$", "");
        return cleaned.strip();
    }
}
