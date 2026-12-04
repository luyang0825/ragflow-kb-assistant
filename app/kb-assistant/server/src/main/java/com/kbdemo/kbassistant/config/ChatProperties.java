package com.kbdemo.kbassistant.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

/** 历史会话配置：max-sessions 为每个用户保留的会话上限（跨知识库），超出自动删除最旧会话。 */
@ConfigurationProperties(prefix = "kb.chat")
public record ChatProperties(Integer maxSessions) {

    public int maxSessionsOrDefault() {
        return maxSessions == null ? 10 : Math.max(1, maxSessions);
    }
}
