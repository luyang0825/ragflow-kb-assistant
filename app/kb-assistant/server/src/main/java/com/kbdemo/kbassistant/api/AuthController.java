package com.kbdemo.kbassistant.api;

import com.kbdemo.kbassistant.auth.CurrentUser;
import com.kbdemo.kbassistant.config.KbProperties;
import com.kbdemo.kbassistant.config.KbProperties.KbUser;
import com.kbdemo.kbassistant.permission.PermissionService;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * 演示登录：账号（工号或姓名）+ 统一演示密码。
 * 只负责演示期身份确认，后续接 SSO 时替换本控制器即可，权限判定仍在 BFF 内。
 */
@RestController
@RequestMapping("/api/auth")
public class AuthController {

    private final PermissionService permissionService;
    private final KbProperties properties;

    public AuthController(PermissionService permissionService, KbProperties properties) {
        this.permissionService = permissionService;
        this.properties = properties;
    }

    public record LoginRequest(String account, String password) {
    }

    @PostMapping("/login")
    public Map<String, Object> login(@RequestBody LoginRequest body) {
        String account = body.account() == null ? "" : body.account().trim();
        String password = body.password() == null ? "" : body.password();
        if (account.isEmpty() || password.isEmpty()) {
            throw ApiException.badRequest("请输入账号和密码");
        }
        String expected = properties.demoPassword() == null || properties.demoPassword().isBlank()
                ? "kb-demo-2026" : properties.demoPassword();
        if (!expected.equals(password)) {
            throw ApiException.unauthorized("账号或密码错误");
        }
        String userCode = resolveAccount(account);
        CurrentUser user = permissionService.resolveUser(userCode);
        if (user == null || user.role() == null) {
            throw ApiException.unauthorized("账号或密码错误");
        }
        return Map.of(
                "id", user.id(),
                "displayName", user.displayName(),
                "role", user.role().name(),
                "groups", user.groups());
    }

    /** 工号优先；姓名仅匹配已入组人员，重名时要求改用工号。 */
    private String resolveAccount(String account) {
        if (permissionService.dbEnabled()) {
            List<String> codes = permissionService.repository().loginAccounts(account);
            if (codes.isEmpty()) {
                throw ApiException.unauthorized("账号或密码错误");
            }
            if (codes.size() > 1) {
                throw ApiException.badRequest("姓名「" + account + "」对应多个账号，请使用工号登录");
            }
            return codes.get(0);
        }
        List<KbUser> users = properties.users() == null ? List.of() : properties.users();
        for (KbUser user : users) {
            if (user.id().equalsIgnoreCase(account) || account.equals(user.displayName())) {
                return user.id();
            }
        }
        throw ApiException.unauthorized("账号或密码错误");
    }
}
