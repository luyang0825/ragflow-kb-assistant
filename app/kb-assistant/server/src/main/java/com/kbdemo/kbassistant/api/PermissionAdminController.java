package com.kbdemo.kbassistant.api;

import com.kbdemo.kbassistant.auth.CurrentUser;
import com.kbdemo.kbassistant.auth.UserContext;
import com.kbdemo.kbassistant.config.KbProperties.KbDataset;
import com.kbdemo.kbassistant.permission.PermissionRepository;
import com.kbdemo.kbassistant.permission.PermissionRepository.GroupRow;
import com.kbdemo.kbassistant.permission.PermissionRepository.PersonRow;
import com.kbdemo.kbassistant.permission.PermissionService;
import com.kbdemo.kbassistant.permission.Role;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.RemoteDataset;
import com.kbdemo.kbassistant.ragflow.RagflowGateway;
import jakarta.servlet.http.HttpServletRequest;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** 权限可视化配置（仅 KB_ADMIN）：组、组成员、组-知识库授权、知识库目录。 */
@RestController
@RequestMapping("/api/admin/permissions")
public class PermissionAdminController {

    private static final Logger log = LoggerFactory.getLogger(PermissionAdminController.class);
    private static final Set<String> ROLES = Set.of("READER", "CONTRIBUTOR", "ADMIN");

    private final PermissionService permissionService;
    private final RagflowGateway ragflowGateway;

    public PermissionAdminController(PermissionService permissionService, RagflowGateway ragflowGateway) {
        this.permissionService = permissionService;
        this.ragflowGateway = ragflowGateway;
    }

    public record GroupView(int id, String name, String role, String description,
                            List<PersonRow> members, List<String> datasetIds) {
    }

    public record DatasetView(String id, String name, String scope, String projectCode, String assistantId,
                              List<PersonRow> users) {
    }

    public record OverviewResponse(boolean dbEnabled, boolean ragflowOk, List<GroupView> groups,
                                   List<DatasetView> datasets) {
    }

    /** 知识库列表以 RAGFlow 实际数据集为准（实时读取），目录表仅补充 scope / 助手等元数据。 */
    @GetMapping
    public OverviewResponse overview(HttpServletRequest request) {
        requireAdmin(request);
        boolean dbEnabled = permissionService.dbEnabled();
        List<RemoteDataset> remote;
        try {
            remote = ragflowGateway.listDatasets();
        } catch (RuntimeException e) {
            log.warn("读取 RAGFlow 数据集失败，知识库列表置空: {}", e.getMessage());
            return new OverviewResponse(dbEnabled, false, groups(dbEnabled), List.of());
        }
        Map<String, KbDataset> catalogById = new HashMap<>();
        Map<String, KbDataset> catalogByName = new HashMap<>();
        for (KbDataset dataset : permissionService.catalog()) {
            catalogById.put(dataset.id(), dataset);
            if (StringUtils.hasText(dataset.name())) {
                catalogByName.put(dataset.name(), dataset);
            }
        }
        Map<String, List<PersonRow>> datasetUsers = dbEnabled
                ? permissionService.repository().usersByDataset() : Map.of();
        List<DatasetView> datasets = remote.stream()
                .map(item -> {
                    // 新知识库自动登记目录（RAGFlow 直接创建视为系统级，已有元数据保持不变），组授权才能持久化
                    permissionService.syncCatalogEntry(item.id(), item.name());
                    KbDataset meta = catalogById.get(item.id());
                    if (meta == null) {
                        meta = catalogByName.get(item.name());
                    }
                    return new DatasetView(item.id(), item.name(),
                            meta == null || meta.scope() == null ? "system" : meta.scope(),
                            meta == null ? null : meta.projectId(),
                            meta == null ? null : meta.assistantId(),
                            datasetUsers.getOrDefault(item.id(), List.of()));
                })
                .sorted(Comparator.comparing((DatasetView view) -> !"system".equals(view.scope()))
                        .thenComparing(DatasetView::name))
                .toList();
        return new OverviewResponse(dbEnabled, true, groups(dbEnabled), datasets);
    }

    private List<GroupView> groups(boolean dbEnabled) {
        if (!dbEnabled) {
            return List.of();
        }
        PermissionRepository repository = permissionService.repository();
        Map<Integer, List<PersonRow>> members = repository.membersByGroup();
        Map<Integer, List<String>> grants = repository.grantsByGroup();
        return repository.groups().stream()
                .map(group -> new GroupView(group.id(), group.name(), group.role(), group.description(),
                        members.getOrDefault(group.id(), List.of()),
                        grants.getOrDefault(group.id(), List.of())))
                .toList();
    }

    @PostMapping("/groups")
    public Map<String, Object> createGroup(@RequestBody GroupRequest body, HttpServletRequest request) {
        requireAdmin(request);
        PermissionRepository repository = requireDb();
        String name = validName(body.name());
        String role = validRole(body.role());
        if (repository.groupNameTaken(name, null)) {
            throw ApiException.badRequest("组名已存在: " + name);
        }
        int id = repository.insertGroup(name, role, body.description());
        return Map.of("id", id);
    }

    @PutMapping("/groups/{id}")
    public Map<String, Object> updateGroup(@PathVariable int id, @RequestBody GroupRequest body,
                                           HttpServletRequest request) {
        requireAdmin(request);
        PermissionRepository repository = requireDb();
        requireGroup(repository, id);
        String name = validName(body.name());
        if (repository.groupNameTaken(name, id)) {
            throw ApiException.badRequest("组名已存在: " + name);
        }
        repository.updateGroup(id, name, validRole(body.role()), body.description());
        return Map.of("code", 0, "message", "已保存");
    }

    @DeleteMapping("/groups/{id}")
    public Map<String, Object> deleteGroup(@PathVariable int id, HttpServletRequest request) {
        requireAdmin(request);
        PermissionRepository repository = requireDb();
        requireGroup(repository, id);
        repository.deleteGroup(id);
        return Map.of("code", 0, "message", "已删除");
    }

    @PutMapping("/groups/{id}/members")
    public Map<String, Object> replaceMembers(@PathVariable int id, @RequestBody MembersRequest body,
                                              HttpServletRequest request) {
        requireAdmin(request);
        PermissionRepository repository = requireDb();
        requireGroup(repository, id);
        List<String> codes = body.userCodes() == null ? List.of() : body.userCodes().stream()
                .filter(StringUtils::hasText)
                .map(String::trim)
                .filter(code -> code.length() <= 50)
                .distinct()
                .toList();
        if (codes.size() > 500) {
            throw ApiException.badRequest("单个组成员上限 500 人");
        }
        repository.replaceMembers(id, codes);
        return Map.of("code", 0, "count", codes.size());
    }

    @PutMapping("/groups/{id}/datasets")
    public Map<String, Object> replaceGrants(@PathVariable int id, @RequestBody DatasetsRequest body,
                                             HttpServletRequest request) {
        requireAdmin(request);
        PermissionRepository repository = requireDb();
        requireGroup(repository, id);
        Set<String> known = new LinkedHashSet<>();
        permissionService.catalog().forEach(dataset -> known.add(dataset.id()));
        List<String> datasetIds = body.datasetIds() == null ? List.of() : body.datasetIds().stream()
                .filter(StringUtils::hasText)
                .map(String::trim)
                .distinct()
                .toList();
        for (String datasetId : datasetIds) {
            if (!"*".equals(datasetId) && !known.contains(datasetId)) {
                throw ApiException.badRequest("知识库不存在于目录: " + datasetId);
            }
        }
        repository.replaceGrants(id, datasetIds);
        return Map.of("code", 0, "count", datasetIds.size());
    }

    @GetMapping("/persons")
    public Map<String, Object> searchPersons(@RequestParam(name = "keyword", defaultValue = "") String keyword,
                                             @RequestParam(name = "limit", defaultValue = "20") int limit,
                                             HttpServletRequest request) {
        requireAdmin(request);
        PermissionRepository repository = requireDb();
        int effectiveLimit = Math.max(1, Math.min(limit, 50));
        return Map.of("persons", repository.searchPersons(keyword.trim(), effectiveLimit));
    }

    /** 调整知识库级别；scope=project 时必须给出（或已有）有效的项目号，其它级别会清除项目绑定。 */
    @PutMapping("/datasets/{id}")
    public Map<String, Object> updateDatasetScope(@PathVariable String id, @RequestBody DatasetScopeRequest body,
                                                  HttpServletRequest request) {
        requireAdmin(request);
        PermissionRepository repository = requireDb();
        KbDataset meta = permissionService.catalog().stream()
                .filter(dataset -> dataset.id().equals(id))
                .findFirst()
                .orElseThrow(() -> ApiException.badRequest("知识库不存在: " + id));
        String scope = body.scope() == null ? "" : body.scope().trim().toLowerCase();
        if (!"system".equals(scope) && !"general".equals(scope) && !"project".equals(scope)) {
            throw ApiException.badRequest("知识库级别只能是 system / general / project");
        }
        String projectCode = null;
        if ("project".equals(scope)) {
            projectCode = StringUtils.hasText(body.projectCode())
                    ? body.projectCode().trim()
                    : (meta.projectId() == null ? "" : meta.projectId().trim());
            if (!StringUtils.hasText(projectCode)) {
                throw ApiException.badRequest("项目级知识库必须选择所属项目号");
            }
            if (!repository.projectExists(projectCode)) {
                throw ApiException.badRequest("项目不存在: " + projectCode);
            }
        }
        repository.updateDatasetScope(id, scope, projectCode);
        return Map.of("code", 0, "message", "已保存");
    }

    /** 项目级知识库绑定项目时的项目搜索（仅 KB_ADMIN）。 */
    @GetMapping("/projects")
    public Map<String, Object> searchProjects(@RequestParam(name = "keyword", defaultValue = "") String keyword,
                                              @RequestParam(name = "limit", defaultValue = "20") int limit,
                                              HttpServletRequest request) {
        requireAdmin(request);
        PermissionRepository repository = requireDb();
        int effectiveLimit = Math.max(1, Math.min(limit, 50));
        return Map.of("projects", repository.searchProjects(keyword.trim(), effectiveLimit));
    }

    /** 普通 / 项目级知识库的指定人员直授（覆盖式保存）。 */
    @PutMapping("/datasets/{id}/users")
    public Map<String, Object> replaceDatasetUsers(@PathVariable String id, @RequestBody UsersRequest body,
                                                   HttpServletRequest request) {
        requireAdmin(request);
        PermissionRepository repository = requireDb();
        boolean known = permissionService.catalog().stream().anyMatch(dataset -> dataset.id().equals(id));
        if (!known) {
            throw ApiException.badRequest("知识库不存在: " + id);
        }
        List<String> codes = body.userCodes() == null ? List.of() : body.userCodes().stream()
                .filter(StringUtils::hasText)
                .map(String::trim)
                .filter(code -> code.length() <= 50)
                .distinct()
                .toList();
        if (codes.size() > 500) {
            throw ApiException.badRequest("单个知识库的指定人员上限 500 人");
        }
        repository.replaceDatasetUsers(id, codes);
        return Map.of("code", 0, "count", codes.size());
    }

    private void requireAdmin(HttpServletRequest request) {
        CurrentUser user = UserContext.get(request);
        if (user == null || user.role() != Role.KB_ADMIN) {
            throw ApiException.forbidden("仅知识库管理员可配置权限");
        }
    }

    private PermissionRepository requireDb() {
        PermissionRepository repository = permissionService.repository();
        if (repository == null) {
            throw ApiException.badRequest("未配置权限数据库（环境变量 KB_DB_URL）");
        }
        return repository;
    }

    private void requireGroup(PermissionRepository repository, int id) {
        if (!repository.groupExists(id)) {
            throw ApiException.badRequest("权限组不存在: " + id);
        }
    }

    private String validName(String raw) {
        String name = raw == null ? "" : raw.trim();
        if (name.isEmpty() || name.length() > 100) {
            throw ApiException.badRequest("组名不能为空且不超过 100 字符");
        }
        return name;
    }

    private String validRole(String raw) {
        String role = raw == null ? "" : raw.trim().toUpperCase();
        if (!ROLES.contains(role)) {
            throw ApiException.badRequest("角色只能是 READER / CONTRIBUTOR / ADMIN");
        }
        return role;
    }

    public record GroupRequest(String name, String role, String description) {
    }

    public record MembersRequest(List<String> userCodes) {
    }

    public record DatasetsRequest(List<String> datasetIds) {
    }

    public record DatasetScopeRequest(String scope, String projectCode) {
    }

    public record UsersRequest(List<String> userCodes) {
    }
}
