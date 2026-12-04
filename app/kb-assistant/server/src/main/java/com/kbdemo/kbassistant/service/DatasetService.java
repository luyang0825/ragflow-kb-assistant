package com.kbdemo.kbassistant.service;

import com.kbdemo.kbassistant.api.ApiException;
import com.kbdemo.kbassistant.auth.CurrentUser;
import com.kbdemo.kbassistant.config.KbProperties.KbDataset;
import com.kbdemo.kbassistant.permission.PermissionService;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.ChatSettings;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.RemoteDataset;
import com.kbdemo.kbassistant.ragflow.RagflowGateway;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

@Service
public class DatasetService {

    private static final Logger log = LoggerFactory.getLogger(DatasetService.class);

    private final RagflowGateway gateway;
    private final PermissionService permissionService;
    /** 运行期通过悬浮助手新建的知识库（DB 模式同时写入 kbx_dataset 持久化）。 */
    private final Map<String, KbDataset> runtimeCatalog = new ConcurrentHashMap<>();
    /** 已成功绑定助手的知识库，避免每次问答重复 PATCH。 */
    private final Set<String> boundChats = ConcurrentHashMap.newKeySet();

    public DatasetService(RagflowGateway gateway, PermissionService permissionService) {
        this.gateway = gateway;
        this.permissionService = permissionService;
    }

    public record DatasetView(String id, String name, String scope, String projectId, boolean canUpload,
                              String assistantId) {
    }

    /** 已建知识库的助手配置；无专属助手时 assistantId / settings 为 null。 */
    public record DatasetSettings(String assistantId, ChatSettings settings) {
    }

    public List<DatasetView> visibleFor(CurrentUser user) {
        Set<String> grants = permissionService.grantsOf(user);
        return allEnriched().stream()
                .filter(dataset -> permissionService.canView(user, dataset, grants))
                .map(dataset -> new DatasetView(
                        dataset.id(),
                        dataset.name(),
                        dataset.scope() == null ? "system" : dataset.scope(),
                        dataset.projectId(),
                        permissionService.canUpload(user, dataset, grants),
                        dataset.assistantId()))
                .toList();
    }

    /** 用户可见的知识库目录项（含 scope / assistantId），历史会话按知识库分组时使用。 */
    public List<KbDataset> visibleCatalog(CurrentUser user) {
        Set<String> grants = permissionService.grantsOf(user);
        return allEnriched().stream()
                .filter(dataset -> permissionService.canView(user, dataset, grants))
                .toList();
    }

    public KbDataset requireVisible(CurrentUser user, String datasetId) {
        return allEnriched().stream()
                .filter(dataset -> dataset.id().equals(datasetId))
                .filter(dataset -> permissionService.canView(user, dataset))
                .findFirst()
                .orElseThrow(() -> ApiException.forbidden("知识库不存在或无权访问: " + datasetId));
    }

    public List<KbDataset> resolveVisible(CurrentUser user, List<String> datasetIds) {
        List<KbDataset> all = allEnriched();
        List<KbDataset> result = new ArrayList<>();
        for (String datasetId : datasetIds) {
            KbDataset dataset = all.stream()
                    .filter(candidate -> candidate.id().equals(datasetId))
                    .findFirst()
                    .orElseThrow(() -> ApiException.forbidden("知识库不存在或无权访问: " + datasetId));
            if (!permissionService.canView(user, dataset)) {
                throw ApiException.forbidden("知识库不存在或无权访问: " + datasetId);
            }
            result.add(dataset);
        }
        return result;
    }

    public DatasetView createDataset(CurrentUser user, String name, String scope, String projectCode,
                                     ChatSettings settings) {
        if (!permissionService.canCreateDataset(user)) {
            throw ApiException.forbidden("仅知识库管理员可新建知识库");
        }
        String trimmed = name == null ? "" : name.trim();
        if (trimmed.isEmpty()) {
            throw ApiException.badRequest("知识库名称不能为空");
        }
        if (trimmed.length() > 128) {
            throw ApiException.badRequest("知识库名称不能超过 128 个字符");
        }
        // 本项目创建的知识库必须显式选择级别；未选择不落库（缺省系统级只适用于 RAGFlow 后端直接创建的数据集）
        String effectiveScope;
        String effectiveProject = null;
        if ("system".equalsIgnoreCase(scope)) {
            effectiveScope = "system";
        } else if ("general".equalsIgnoreCase(scope)) {
            // 普通级：不绑定项目，按权限组 / 指定人员授权访问
            effectiveScope = "general";
        } else if ("project".equalsIgnoreCase(scope)) {
            effectiveScope = "project";
            if (!StringUtils.hasText(projectCode)) {
                throw ApiException.badRequest("项目级知识库必须选择所属项目号");
            }
            effectiveProject = projectCode.trim();
            if (!permissionService.isProjectMember(user, effectiveProject)) {
                throw ApiException.badRequest("只能绑定当前登录用户是项目成员的项目");
            }
        } else {
            throw ApiException.badRequest("请选择知识库级别：系统、普通或项目");
        }
        validateChatSettings(settings);
        RemoteDataset remote = gateway.createDataset(trimmed);
        String assistantId = null;
        try {
            assistantId = gateway.createChat(trimmed + "助手", settings);
        } catch (RuntimeException e) {
            log.warn("为新知识库创建对话助手失败，将回退默认助手: {}", e.getMessage());
        }
        KbDataset meta = new KbDataset(remote.id(), remote.name(), effectiveScope, effectiveProject, assistantId);
        runtimeCatalog.put(meta.id(), meta);
        permissionService.saveCatalogEntry(meta);
        return new DatasetView(meta.id(), meta.name(), meta.scope(), meta.projectId(),
                permissionService.canUpload(user, meta), meta.assistantId());
    }

    /** 读取知识库专属助手的当前配置（仅管理员链路调用）。 */
    public DatasetSettings readSettings(CurrentUser user, String datasetId) {
        KbDataset meta = requireVisible(user, datasetId);
        if (!StringUtils.hasText(meta.assistantId())) {
            return new DatasetSettings(null, null);
        }
        return new DatasetSettings(meta.assistantId(), gateway.getChatSettings(meta.assistantId()));
    }

    /**
     * 保存知识库助手配置：已有专属助手时直接更新；
     * 没有时（如 RAGFlow 直接建的库）自动创建并尽力绑定，绑定失败时在下次问答前重试。
     */
    public String updateSettings(CurrentUser user, String datasetId, ChatSettings settings) {
        validateChatSettings(settings);
        KbDataset meta = requireVisible(user, datasetId);
        if (StringUtils.hasText(meta.assistantId())) {
            gateway.updateChatSettings(meta.assistantId(), settings);
            return meta.assistantId();
        }
        String chatId = gateway.createChat(meta.name() + "助手", settings);
        permissionService.saveAssistant(meta.id(), chatId);
        runtimeCatalog.put(meta.id(),
                new KbDataset(meta.id(), meta.name(), meta.scope(), meta.projectId(), chatId));
        try {
            gateway.bindChatDatasets(chatId, List.of(meta.id()));
            boundChats.add(chatId + "|" + meta.id());
        } catch (RuntimeException e) {
            log.warn("初始化助手后绑定知识库暂未成功（文档可能尚未解析完成）: {}", e.getMessage());
        }
        return chatId;
    }

    /** 建库表单的助手参数范围校验；null 表示使用 RAGFlow 默认值。 */
    private void validateChatSettings(ChatSettings settings) {
        if (settings == null) {
            return;
        }
        checkRange("相似度阈值", settings.similarityThreshold(), 0, 1);
        checkRange("关键词相似度权重", settings.keywordsSimilarityWeight(), 0, 1);
        checkRange("温度", settings.temperature(), 0, 1);
        checkRange("Top P", settings.topP(), 0, 1);
        checkRange("存在惩罚", settings.presencePenalty(), -2, 2);
        checkRange("频率惩罚", settings.frequencyPenalty(), -2, 2);
        checkIntRange("最大召回片段(top_n)", settings.topN(), 1, 50);
        checkIntRange("候选集大小(top_k)", settings.topK(), 1, 2048);
        checkIntRange("最大 Token", settings.maxTokens(), 1, 16384);
    }

    private void checkRange(String label, Double value, double min, double max) {
        if (value != null && (value < min || value > max)) {
            throw ApiException.badRequest(label + " 应在 " + min + " ~ " + max + " 之间");
        }
    }

    private void checkIntRange(String label, Integer value, int min, int max) {
        if (value != null && (value < min || value > max)) {
            throw ApiException.badRequest(label + " 应在 " + min + " ~ " + max + " 之间");
        }
    }

    /**
     * 问答前把运行期新建的知识库绑定到其助手。
     * RAGFlow 要求库内有解析完成的文档才允许绑定，失败时静默并在下次问答重试。
     */
    public void ensureBound(String chatId, List<String> datasetIds) {
        if (!StringUtils.hasText(chatId) || datasetIds.isEmpty()) {
            return;
        }
        List<String> runtimeIds = datasetIds.stream().filter(runtimeCatalog::containsKey).toList();
        if (runtimeIds.isEmpty()) {
            return;
        }
        String key = chatId + "|" + String.join(",", runtimeIds);
        if (boundChats.contains(key)) {
            return;
        }
        try {
            gateway.bindChatDatasets(chatId, runtimeIds);
            boundChats.add(key);
        } catch (RuntimeException e) {
            log.warn("知识库绑定助手暂未成功（文档可能尚未解析完成）: {}", e.getMessage());
        }
    }

    /** RAGFlow 数据集 + BFF 目录（scope / projectId / assistantId）按 id 或名称合并；目录外数据集视为系统级。 */
    private List<KbDataset> allEnriched() {
        Map<String, KbDataset> catalogById = new HashMap<>();
        Map<String, KbDataset> catalogByName = new HashMap<>();
        for (KbDataset dataset : permissionService.catalog()) {
            catalogById.put(dataset.id(), dataset);
            if (dataset.name() != null) {
                catalogByName.put(dataset.name(), dataset);
            }
        }
        List<KbDataset> result = new ArrayList<>();
        for (RemoteDataset remote : gateway.listDatasets()) {
            KbDataset meta = catalogById.get(remote.id());
            if (meta == null) {
                meta = catalogByName.get(remote.name());
            }
            if (meta == null) {
                meta = runtimeCatalog.get(remote.id());
            }
            if (meta == null) {
                meta = new KbDataset(remote.id(), remote.name(), "system", null, null);
            }
            result.add(meta);
        }
        return result;
    }
}
