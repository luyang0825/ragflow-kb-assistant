package com.kbdemo.kbassistant.permission;

import com.kbdemo.kbassistant.config.KbProperties.KbDataset;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** kb_assistant 库（kbx_ 前缀表）访问层。由 DbConfig 在配置 kb.db.url 时装配。 */
public class PermissionRepository {

    private final JdbcTemplate jdbc;

    public PermissionRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public record GroupRow(int id, String name, String role, String description) {
    }

    public record PersonRow(String userCode, String userName, String deptName) {
    }

    public record ProjectRow(String code, String name, String fiscalYear, String department) {
    }

    // ---------- 用户权限解析 ----------

    public List<String> groupNamesOf(String userCode) {
        return jdbc.queryForList(
                "SELECT g.name FROM kbx_group_member m JOIN kbx_group g ON g.id = m.group_id "
                        + "WHERE m.user_code = ? ORDER BY g.id", String.class, userCode);
    }

    public List<String> rolesOf(String userCode) {
        return jdbc.queryForList(
                "SELECT g.role FROM kbx_group_member m JOIN kbx_group g ON g.id = m.group_id "
                        + "WHERE m.user_code = ?", String.class, userCode);
    }

    /** 组授权 ∪ 指定人授权。 */
    public Set<String> grantsOf(String userCode) {
        return new LinkedHashSet<>(jdbc.queryForList(
                "SELECT dataset_id FROM ("
                        + "SELECT DISTINCT d.dataset_id FROM kbx_group_member m "
                        + "JOIN kbx_group_dataset d ON d.group_id = m.group_id WHERE m.user_code = ? "
                        + "UNION "
                        + "SELECT DISTINCT u.dataset_id FROM kbx_dataset_user u WHERE u.user_code = ?"
                        + ") t",
                String.class, userCode, userCode));
    }

    public String personName(String userCode) {
        List<String> names = jdbc.queryForList(
                "SELECT user_name FROM kbx_sys_user WHERE user_code = ? AND del_flag = 0 LIMIT 1",
                String.class, userCode);
        return names.isEmpty() ? null : names.get(0);
    }

    // ---------- 知识库目录 ----------

    public List<KbDataset> datasets() {
        return jdbc.query(
                "SELECT id, name, scope, project_code, assistant_id FROM kbx_dataset ORDER BY scope, name",
                (rs, i) -> new KbDataset(
                        rs.getString("id"),
                        rs.getString("name"),
                        rs.getString("scope"),
                        rs.getString("project_code"),
                        rs.getString("assistant_id")));
    }

    public void insertDataset(KbDataset dataset) {
        jdbc.update(
                "INSERT INTO kbx_dataset (id, name, scope, project_code, assistant_id) VALUES (?,?,?,?,?) "
                        + "ON DUPLICATE KEY UPDATE name = VALUES(name), scope = VALUES(scope), "
                        + "project_code = VALUES(project_code), assistant_id = VALUES(assistant_id)",
                dataset.id(), dataset.name(),
                dataset.scope() == null ? "system" : dataset.scope(),
                dataset.projectId(), dataset.assistantId());
    }

    /** 与 RAGFlow 实时对齐：新数据集自动登记为系统级（RAGFlow 直接创建视为系统级），已有行只刷新名称，不动 scope / 助手。 */
    public void syncDataset(String id, String name) {
        jdbc.update(
                "INSERT INTO kbx_dataset (id, name, scope) VALUES (?, ?, 'system') "
                        + "ON DUPLICATE KEY UPDATE name = VALUES(name)",
                id, name);
    }

    /** 调整知识库级别与项目绑定；非项目级时 projectCode 传 null 清除旧绑定。 */
    public void updateDatasetScope(String id, String scope, String projectCode) {
        jdbc.update("UPDATE kbx_dataset SET scope = ?, project_code = ? WHERE id = ?",
                scope, projectCode, id);
    }

    public void updateDatasetAssistant(String id, String assistantId) {
        jdbc.update("UPDATE kbx_dataset SET assistant_id = ? WHERE id = ?", assistantId, id);
    }

    // ---------- 管理端：组 ----------

    public List<GroupRow> groups() {
        return jdbc.query("SELECT id, name, role, description FROM kbx_group ORDER BY id",
                (rs, i) -> new GroupRow(rs.getInt("id"), rs.getString("name"),
                        rs.getString("role"), rs.getString("description")));
    }

    public Map<Integer, List<PersonRow>> membersByGroup() {
        Map<Integer, List<PersonRow>> result = new LinkedHashMap<>();
        jdbc.query("SELECT m.group_id, m.user_code, u.user_name, u.dept_name "
                        + "FROM kbx_group_member m LEFT JOIN kbx_sys_user u "
                        + "ON u.user_code = m.user_code AND u.del_flag = 0 "
                        + "ORDER BY m.group_id, m.user_code",
                rs -> {
                    int groupId = rs.getInt("group_id");
                    result.computeIfAbsent(groupId, k -> new ArrayList<>())
                            .add(new PersonRow(rs.getString("user_code"),
                                    rs.getString("user_name"), rs.getString("dept_name")));
                });
        return result;
    }

    public Map<Integer, List<String>> grantsByGroup() {
        Map<Integer, List<String>> result = new LinkedHashMap<>();
        jdbc.query("SELECT group_id, dataset_id FROM kbx_group_dataset ORDER BY group_id, dataset_id",
                rs -> {
                    result.computeIfAbsent(rs.getInt("group_id"), k -> new ArrayList<>())
                            .add(rs.getString("dataset_id"));
                });
        return result;
    }

    /** 每个知识库的指定人员（直授）。 */
    public Map<String, List<PersonRow>> usersByDataset() {
        Map<String, List<PersonRow>> result = new LinkedHashMap<>();
        jdbc.query("SELECT d.dataset_id, d.user_code, u.user_name, u.dept_name "
                        + "FROM kbx_dataset_user d LEFT JOIN kbx_sys_user u "
                        + "ON u.user_code = d.user_code AND u.del_flag = 0 "
                        + "ORDER BY d.dataset_id, d.user_code",
                rs -> {
                    result.computeIfAbsent(rs.getString("dataset_id"), k -> new ArrayList<>())
                            .add(new PersonRow(rs.getString("user_code"),
                                    rs.getString("user_name"), rs.getString("dept_name")));
                });
        return result;
    }

    public void replaceDatasetUsers(String datasetId, List<String> userCodes) {
        jdbc.update("DELETE FROM kbx_dataset_user WHERE dataset_id = ?", datasetId);
        if (!userCodes.isEmpty()) {
            jdbc.batchUpdate("INSERT IGNORE INTO kbx_dataset_user (dataset_id, user_code) VALUES (?,?)",
                    userCodes.stream().map(code -> new Object[]{datasetId, code}).toList());
        }
    }

    public int insertGroup(String name, String role, String description) {
        jdbc.update("INSERT INTO kbx_group (name, role, description) VALUES (?,?,?)",
                name, role, description);
        Integer id = jdbc.queryForObject("SELECT id FROM kbx_group WHERE name = ?", Integer.class, name);
        return id == null ? 0 : id;
    }

    public void updateGroup(int id, String name, String role, String description) {
        jdbc.update("UPDATE kbx_group SET name = ?, role = ?, description = ? WHERE id = ?",
                name, role, description, id);
    }

    public void deleteGroup(int id) {
        jdbc.update("DELETE FROM kbx_group_member WHERE group_id = ?", id);
        jdbc.update("DELETE FROM kbx_group_dataset WHERE group_id = ?", id);
        jdbc.update("DELETE FROM kbx_group WHERE id = ?", id);
    }

    public boolean groupNameTaken(String name, Integer excludeId) {
        Integer count = excludeId == null
                ? jdbc.queryForObject("SELECT COUNT(*) FROM kbx_group WHERE name = ?", Integer.class, name)
                : jdbc.queryForObject("SELECT COUNT(*) FROM kbx_group WHERE name = ? AND id <> ?",
                        Integer.class, name, excludeId);
        return count != null && count > 0;
    }

    public boolean groupExists(int id) {
        Integer count = jdbc.queryForObject("SELECT COUNT(*) FROM kbx_group WHERE id = ?", Integer.class, id);
        return count != null && count > 0;
    }

    public void replaceMembers(int groupId, List<String> userCodes) {
        jdbc.update("DELETE FROM kbx_group_member WHERE group_id = ?", groupId);
        if (!userCodes.isEmpty()) {
            jdbc.batchUpdate("INSERT IGNORE INTO kbx_group_member (group_id, user_code) VALUES (?,?)",
                    userCodes.stream().map(code -> new Object[]{groupId, code}).toList());
        }
    }

    public void replaceGrants(int groupId, List<String> datasetIds) {
        jdbc.update("DELETE FROM kbx_group_dataset WHERE group_id = ?", groupId);
        if (!datasetIds.isEmpty()) {
            jdbc.batchUpdate("INSERT IGNORE INTO kbx_group_dataset (group_id, dataset_id) VALUES (?,?)",
                    datasetIds.stream().map(ds -> new Object[]{groupId, ds}).toList());
        }
    }

    // ---------- 登录：账号 → 人员编号 ----------

    /**
     * 按登录账号解析人员编号：优先精确匹配工号，其次按姓名匹配（仅限已入组、拥有知识库权限的人员）。
     * 返回最多 2 条用于判定重名。
     */
    public List<String> loginAccounts(String account) {
        List<String> byCode = jdbc.queryForList(
                "SELECT user_code FROM ("
                        + "SELECT DISTINCT m.user_code FROM kbx_group_member m WHERE m.user_code = ? "
                        + "UNION SELECT DISTINCT d.user_code FROM kbx_dataset_user d WHERE d.user_code = ?"
                        + ") t LIMIT 2",
                String.class, account, account);
        if (!byCode.isEmpty()) {
            return byCode;
        }
        return jdbc.queryForList(
                "SELECT DISTINCT u.user_code FROM kbx_sys_user u "
                        + "WHERE u.del_flag = 0 AND u.user_name = ? "
                        + "AND (EXISTS (SELECT 1 FROM kbx_group_member m WHERE m.user_code = u.user_code) "
                        + "OR EXISTS (SELECT 1 FROM kbx_dataset_user d WHERE d.user_code = u.user_code)) "
                        + "LIMIT 2",
                String.class, account);
    }

    // ---------- 项目成员：建项目级知识库时绑定项目号 ----------

    /** 登录用户作为成员（未删除）的项目列表。 */
    public List<ProjectRow> projectsOfUser(String userCode) {
        return jdbc.query(
                "SELECT p.project_code, p.project_name, p.fiscal_year, p.department "
                        + "FROM kbx_project_member m JOIN kbx_project p ON p.project_code = m.project_code "
                        + "WHERE m.user_code = ? AND m.del_flag = 0 AND p.del_flag = 0 "
                        + "GROUP BY p.project_code, p.project_name, p.fiscal_year, p.department "
                        + "ORDER BY p.fiscal_year DESC, p.project_code DESC",
                (rs, i) -> new ProjectRow(
                        rs.getString("project_code"), rs.getString("project_name"),
                        rs.getString("fiscal_year"), rs.getString("department")),
                userCode);
    }

    public boolean isProjectMember(String userCode, String projectCode) {
        List<Integer> found = jdbc.queryForList(
                "SELECT 1 FROM kbx_project_member m JOIN kbx_project p ON p.project_code = m.project_code "
                        + "WHERE m.user_code = ? AND m.project_code = ? AND m.del_flag = 0 AND p.del_flag = 0 "
                        + "LIMIT 1",
                Integer.class, userCode, projectCode);
        return !found.isEmpty();
    }

    /** 管理端：按项目号 / 名称搜索在建项目（项目级知识库绑定项目用）。 */
    public List<ProjectRow> searchProjects(String keyword, int limit) {
        String like = "%" + keyword + "%";
        return jdbc.query(
                "SELECT project_code, project_name, fiscal_year, department FROM kbx_project "
                        + "WHERE del_flag = 0 AND (project_code LIKE ? OR project_name LIKE ?) "
                        + "ORDER BY fiscal_year DESC, project_code DESC LIMIT ?",
                (rs, i) -> new ProjectRow(
                        rs.getString("project_code"), rs.getString("project_name"),
                        rs.getString("fiscal_year"), rs.getString("department")),
                like, like, limit);
    }

    public boolean projectExists(String projectCode) {
        List<Integer> found = jdbc.queryForList(
                "SELECT 1 FROM kbx_project WHERE project_code = ? AND del_flag = 0 LIMIT 1",
                Integer.class, projectCode);
        return !found.isEmpty();
    }

    // ---------- 管理端：人员检索 ----------

    public List<PersonRow> searchPersons(String keyword, int limit) {
        String like = "%" + keyword + "%";
        return jdbc.query(
                "SELECT user_code, user_name, dept_name FROM kbx_sys_user "
                        + "WHERE del_flag = 0 AND (user_code LIKE ? OR user_name LIKE ?) "
                        + "ORDER BY user_code LIMIT ?",
                (rs, i) -> new PersonRow(rs.getString("user_code"),
                        rs.getString("user_name"), rs.getString("dept_name")),
                like, like, limit);
    }
}
