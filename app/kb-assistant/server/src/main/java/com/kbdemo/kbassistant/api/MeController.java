package com.kbdemo.kbassistant.api;

import com.kbdemo.kbassistant.auth.CurrentUser;
import com.kbdemo.kbassistant.auth.UserContext;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

@RestController
@RequestMapping("/api")
public class MeController {

    @GetMapping("/me")
    public Map<String, Object> me(HttpServletRequest request) {
        CurrentUser user = UserContext.get(request);
        return Map.of(
                "id", user.id(),
                "displayName", user.displayName(),
                "role", user.role().name(),
                "groups", user.groups());
    }
}
