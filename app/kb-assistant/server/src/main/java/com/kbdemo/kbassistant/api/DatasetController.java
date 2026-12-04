package com.kbdemo.kbassistant.api;

import com.kbdemo.kbassistant.auth.CurrentUser;
import com.kbdemo.kbassistant.auth.UserContext;
import com.kbdemo.kbassistant.config.KbProperties.KbDataset;
import com.kbdemo.kbassistant.permission.PermissionService;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.ChatSettings;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.ModelInfo;
import com.kbdemo.kbassistant.ragflow.RagflowGateway;
import com.kbdemo.kbassistant.service.DatasetService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/datasets")
public class DatasetController {

    private final DatasetService datasetService;
    private final PermissionService permissionService;
    private final RagflowGateway ragflowGateway;

    public DatasetController(DatasetService datasetService, PermissionService permissionService,
                             RagflowGateway ragflowGateway) {
        this.datasetService = datasetService;
        this.permissionService = permissionService;
        this.ragflowGateway = ragflowGateway;
    }

    @GetMapping
    public Map<String, Object> list(HttpServletRequest request) {
        CurrentUser user = UserContext.get(request);
        return Map.of("datasets", datasetService.visibleFor(user));
    }

    @PostMapping
    public Map<String, Object> create(@RequestBody CreateRequest body, HttpServletRequest request) {
        CurrentUser user = UserContext.get(request);
        return Map.of("dataset", datasetService.createDataset(
                user, body.name(), body.scope(), body.projectCode(), body.chatSettings()));
    }

    /**
     * scope：system=全员可见；general=普通级（不绑项目，按权限组/指定人员授权）；project=项目级。
     * projectCode：仅项目级必填，且必须是当前登录用户作为成员的项目；
     * chatSettings：随库初始化的对话助手参数，不传则全部沿用 RAGFlow 默认值。
     */
    public record CreateRequest(String name, String scope, String projectCode, ChatSettings chatSettings) {
    }

    /** 建库表单的项目号下拉：仅返回当前登录用户是项目成员的项目。 */
    @GetMapping("/projects/mine")
    public Map<String, Object> myProjects(HttpServletRequest request) {
        CurrentUser user = UserContext.get(request);
        if (!permissionService.canCreateDataset(user)) {
            throw ApiException.forbidden("仅知识库管理员可查看可选项目");
        }
        return Map.of("projects", permissionService.projectsOf(user));
    }

    /** 建库表单的模型下拉选项；与新建权限一致，仅知识库管理员可见。 */
    @GetMapping("/chat-models")
    public Map<String, Object> chatModels(HttpServletRequest request) {
        CurrentUser user = UserContext.get(request);
        if (!permissionService.canCreateDataset(user)) {
            throw ApiException.forbidden("仅知识库管理员可查看模型列表");
        }
        List<ModelInfo> models = ragflowGateway.listModels();
        return Map.of(
                "chatModels", models.stream().filter(model -> model.types().contains("chat")).toList(),
                "rerankModels", models.stream().filter(model -> model.types().contains("rerank")).toList());
    }

    /** 已建知识库的助手配置读取（仅管理员）。 */
    @GetMapping("/{datasetId}/settings")
    public Map<String, Object> settings(@PathVariable String datasetId, HttpServletRequest request) {
        CurrentUser user = UserContext.get(request);
        if (!permissionService.canCreateDataset(user)) {
            throw ApiException.forbidden("仅知识库管理员可查看助手配置");
        }
        return Map.of("settings", datasetService.readSettings(user, datasetId));
    }

    /** 保存助手配置；知识库尚无专属助手时自动创建并绑定（仅管理员）。 */
    @PutMapping("/{datasetId}/settings")
    public Map<String, Object> updateSettings(@PathVariable String datasetId, @RequestBody ChatSettings body,
                                              HttpServletRequest request) {
        CurrentUser user = UserContext.get(request);
        if (!permissionService.canCreateDataset(user)) {
            throw ApiException.forbidden("仅知识库管理员可修改助手配置");
        }
        String assistantId = datasetService.updateSettings(user, datasetId, body);
        return Map.of("code", 0, "assistantId", assistantId);
    }

    @GetMapping("/{datasetId}/documents")
    public Map<String, Object> documents(@PathVariable String datasetId, HttpServletRequest request) {
        CurrentUser user = UserContext.get(request);
        datasetService.requireVisible(user, datasetId);
        return Map.of("documents", ragflowGateway.listDocuments(datasetId));
    }

    @PostMapping("/{datasetId}/documents")
    public Map<String, Object> upload(@PathVariable String datasetId,
                                      @RequestParam("file") MultipartFile file,
                                      HttpServletRequest request) {
        CurrentUser user = UserContext.get(request);
        KbDataset dataset = datasetService.requireVisible(user, datasetId);
        if (!permissionService.canUpload(user, dataset)) {
            throw ApiException.forbidden("当前角色无权向该知识库上传文件");
        }
        if (file.isEmpty()) {
            throw ApiException.badRequest("文件为空");
        }
        return ragflowGateway.uploadDocument(datasetId, file);
    }

    @PostMapping("/{datasetId}/parse")
    public Map<String, Object> parse(@PathVariable String datasetId,
                                     @RequestBody ParseRequest body,
                                     HttpServletRequest request) {
        CurrentUser user = UserContext.get(request);
        KbDataset dataset = datasetService.requireVisible(user, datasetId);
        if (!permissionService.canUpload(user, dataset)) {
            throw ApiException.forbidden("当前角色无权触发该知识库的解析");
        }
        if (body.documentIds() == null || body.documentIds().isEmpty()) {
            throw ApiException.badRequest("documentIds 不能为空");
        }
        ragflowGateway.parseDocuments(datasetId, body.documentIds());
        return Map.of("code", 0, "message", "已触发解析");
    }

    public record ParseRequest(List<String> documentIds) {
    }
}
