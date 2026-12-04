package com.kbdemo.kbassistant.auth;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.kbdemo.kbassistant.config.KbProperties;
import com.kbdemo.kbassistant.permission.PermissionService;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.Map;

/**
 * 本地演示用身份解析：X-User-Id 头 → 演示用户表。
 * 生产环境替换为 SSO / JWT 校验，接口层无需改动。
 */
@Component
public class AuthFilter extends OncePerRequestFilter {

    private final PermissionService permissionService;
    private final KbProperties kbProperties;
    private final ObjectMapper objectMapper;

    public AuthFilter(PermissionService permissionService, KbProperties kbProperties, ObjectMapper objectMapper) {
        this.permissionService = permissionService;
        this.kbProperties = kbProperties;
        this.objectMapper = objectMapper;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        // 登录接口本身不需要身份头；其余接口一律要求 X-User-Id（演示登录后由前端携带）
        return "OPTIONS".equalsIgnoreCase(request.getMethod())
                || "/health".equals(request.getRequestURI())
                || "/api/auth/login".equals(request.getRequestURI());
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String headerUser = request.getHeader("X-User-Id");
        String userId = headerUser != null && !headerUser.isBlank() ? headerUser : kbProperties.defaultUser();
        CurrentUser user = permissionService.resolveUser(userId);
        if (user == null || user.role() == null) {
            response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
            response.setContentType("application/json;charset=UTF-8");
            objectMapper.writeValue(response.getWriter(),
                    Map.of("code", 401, "message", "未知用户或无角色: " + userId));
            return;
        }
        request.setAttribute(UserContext.ATTR, user);
        chain.doFilter(request, response);
    }
}
