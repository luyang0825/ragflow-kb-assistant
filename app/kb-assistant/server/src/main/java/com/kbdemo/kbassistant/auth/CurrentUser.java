package com.kbdemo.kbassistant.auth;

import com.kbdemo.kbassistant.permission.Role;

import java.util.List;

public record CurrentUser(String id, String displayName, Role role, List<String> groups) {
}
