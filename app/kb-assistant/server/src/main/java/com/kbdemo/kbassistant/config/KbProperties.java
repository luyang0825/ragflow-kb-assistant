package com.kbdemo.kbassistant.config;

import com.kbdemo.kbassistant.permission.Role;
import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.List;
import java.util.Map;

@ConfigurationProperties(prefix = "kb")
public record KbProperties(
        String defaultUser,
        String demoPassword,
        List<String> corsOrigins,
        Db db,
        List<KbUser> users,
        Map<String, KbGroup> groups,
        List<KbDataset> datasets) {

    /** 权限库连接；url 为空时回退到下方静态种子（users/groups/datasets）。 */
    public record Db(String url, String username, String password) {
    }

    public record KbUser(String id, String displayName, List<String> groups) {
    }

    public record KbGroup(Role role, List<String> datasets) {
    }

    public record KbDataset(String id, String name, String scope, String projectId, String assistantId) {

        public boolean isSystem() {
            return "system".equalsIgnoreCase(scope);
        }
    }
}
