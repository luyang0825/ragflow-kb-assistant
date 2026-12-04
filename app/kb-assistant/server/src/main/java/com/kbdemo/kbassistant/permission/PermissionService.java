package com.kbdemo.kbassistant.permission;

import com.kbdemo.kbassistant.auth.CurrentUser;
import com.kbdemo.kbassistant.config.KbProperties;
import com.kbdemo.kbassistant.config.KbProperties.KbDataset;
import com.kbdemo.kbassistant.config.KbProperties.KbGroup;
import com.kbdemo.kbassistant.config.KbProperties.KbUser;
import org.springframework.stereotype.Service;

import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * 权限判定：优先使用 kb_assistant 库（kbx_ 前缀表）；
 * 未配置 kb.db.url 时回退到 application.yml 静态种子，便于本地无库开发。
 */
@Service
public class PermissionService {

    private final KbProperties properties;
    private final Map<String, KbUser> usersById;
    private final Map<String, KbGroup> groups;
    private final PermissionRepository repository;

    public PermissionService(KbProperties properties, Optional<PermissionRepository> repository) {
        this.properties = properties;
        this.usersById = properties.users() == null ? Map.of()
                : properties.users().stream().collect(java.util.stream.Collectors.toMap(KbUser::id, u -> u));
        this.groups = properties.groups() == null ? Map.of() : properties.groups();
        this.repository = repository.orElse(null);
    }

    public boolean dbEnabled() {
        return repository != null;
    }

    public PermissionRepository repository() {
        return repository;
    }

    public CurrentUser resolveUser(String userId) {
        if (repository != null) {
            List<String> groupNames = repository.groupNamesOf(userId);
            Role role = effectiveRoleOf(repository.rolesOf(userId));
            if (role == null) {
                // 未入组但被指定授权的“指定人员”按只读角色登录
                if (repository.grantsOf(userId).isEmpty()) {
                    return null;
                }
                role = Role.KB_READER;
            }
            String displayName = repository.personName(userId);
            if (displayName == null) {
                KbUser fallback = usersById.get(userId);
                displayName = fallback == null ? userId : fallback.displayName();
            }
            return new CurrentUser(userId, displayName, role, groupNames);
        }
        KbUser user = usersById.get(userId);
        if (user == null) {
            return null;
        }
        List<String> groupIds = user.groups() == null ? List.of() : user.groups();
        return new CurrentUser(user.id(), user.displayName(), effectiveRole(groupIds), groupIds);
    }

    public Role effectiveRole(List<String> groupIds) {
        Role role = null;
        for (String groupId : groupIds) {
            KbGroup group = groups.get(groupId);
            if (group == null || group.role() == null) {
                continue;
            }
            if (role == null || group.role().atLeast(role)) {
                role = group.role();
            }
        }
        return role;
    }

    /** 组角色存储值（READER/CONTRIBUTOR/ADMIN，兼容 KB_ 前缀）→ 枚举。 */
    public static Role toRole(String stored) {
        if (stored == null) {
            return null;
        }
        return switch (stored.trim().toUpperCase()) {
            case "ADMIN", "KB_ADMIN" -> Role.KB_ADMIN;
            case "CONTRIBUTOR", "KB_CONTRIBUTOR" -> Role.KB_CONTRIBUTOR;
            case "READER", "KB_READER" -> Role.KB_READER;
            default -> null;
        };
    }

    private Role effectiveRoleOf(List<String> storedRoles) {
        Role role = null;
        for (String stored : storedRoles) {
            Role candidate = toRole(stored);
            if (candidate == null) {
                continue;
            }
            if (role == null || candidate.atLeast(role)) {
                role = candidate;
            }
        }
        return role;
    }

    /** 用户被授权访问的知识库 id 集合（含 "*" 表示全部）。 */
    public Set<String> grantsOf(CurrentUser user) {
        if (user == null) {
            return Set.of();
        }
        if (repository != null) {
            return repository.grantsOf(user.id());
        }
        Set<String> grants = new HashSet<>();
        for (String groupId : user.groups()) {
            KbGroup group = groups.get(groupId);
            if (group != null && group.datasets() != null) {
                grants.addAll(group.datasets());
            }
        }
        return grants;
    }

    public boolean canView(CurrentUser user, KbDataset dataset) {
        return canView(user, dataset, grantsOf(user));
    }

    public boolean canView(CurrentUser user, KbDataset dataset, Set<String> grants) {
        if (user == null || user.role() == null) {
            return false;
        }
        if (user.role() == Role.KB_ADMIN) {
            return true;
        }
        // 系统级知识库全员可见（含 RAGFlow 后端直接创建、未指定级别的库）
        if (dataset.isSystem()) {
            return true;
        }
        return grants.contains("*") || grants.contains(dataset.id())
                || (dataset.name() != null && grants.contains(dataset.name()));
    }

    public boolean canUpload(CurrentUser user, KbDataset dataset) {
        return canUpload(user, dataset, grantsOf(user));
    }

    public boolean canUpload(CurrentUser user, KbDataset dataset, Set<String> grants) {
        if (user == null || user.role() == null) {
            return false;
        }
        if (user.role() == Role.KB_ADMIN) {
            return true;
        }
        // 系统级知识库默认全员可见、仅管理员可写
        if (dataset.isSystem()) {
            return false;
        }
        return user.role().atLeast(Role.KB_CONTRIBUTOR) && canView(user, dataset, grants);
    }

    public boolean canCreateDataset(CurrentUser user) {
        return user != null && user.role() == Role.KB_ADMIN;
    }

    /** 当前用户作为项目成员的项目（仅 DB 模式；无库时为空）。 */
    public List<PermissionRepository.ProjectRow> projectsOf(CurrentUser user) {
        if (user == null || repository == null) {
            return List.of();
        }
        return repository.projectsOfUser(user.id());
    }

    public boolean isProjectMember(CurrentUser user, String projectCode) {
        if (user == null || repository == null || projectCode == null || projectCode.isBlank()) {
            return false;
        }
        return repository.isProjectMember(user.id(), projectCode.trim());
    }

    /** 知识库目录：DB 模式取 kbx_dataset，回退模式取 yml 种子。 */
    public List<KbDataset> catalog() {
        if (repository != null) {
            return repository.datasets();
        }
        return properties.datasets() == null ? List.of() : properties.datasets();
    }

    public void saveCatalogEntry(KbDataset dataset) {
        if (repository != null) {
            repository.insertDataset(dataset);
        }
    }

    public void syncCatalogEntry(String id, String name) {
        if (repository != null) {
            repository.syncDataset(id, name);
        }
    }

    public void saveAssistant(String datasetId, String assistantId) {
        if (repository != null) {
            repository.updateDatasetAssistant(datasetId, assistantId);
        }
    }
}
