package com.kbdemo.kbassistant;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.autoconfigure.jdbc.DataSourceAutoConfiguration;
import org.springframework.boot.autoconfigure.jdbc.DataSourceTransactionManagerAutoConfiguration;
import org.springframework.boot.autoconfigure.jdbc.JdbcTemplateAutoConfiguration;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

// 数据源由 DbConfig 按 kb.db.url 条件装配，避免未配置权限库时自动配置报错
@SpringBootApplication(exclude = {
        DataSourceAutoConfiguration.class,
        DataSourceTransactionManagerAutoConfiguration.class,
        JdbcTemplateAutoConfiguration.class})
@ConfigurationPropertiesScan
public class KbAssistantApplication {

    public static void main(String[] args) {
        SpringApplication.run(KbAssistantApplication.class, args);
    }
}
