package com.kbdemo.kbassistant.auth;

import jakarta.servlet.http.HttpServletRequest;

public final class UserContext {

    public static final String ATTR = "kb.currentUser";

    private UserContext() {
    }

    public static CurrentUser get(HttpServletRequest request) {
        return (CurrentUser) request.getAttribute(ATTR);
    }
}
