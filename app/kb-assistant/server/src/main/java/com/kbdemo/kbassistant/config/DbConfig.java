package com.kbdemo.kbassistant.config;

import com.kbdemo.kbassistant.permission.PermissionRepository;
import com.kbdemo.kbassistant.session.SessionRepository;
import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.JdbcTemplate;

import javax.sql.DataSource;

/** 权限库（独立库 kb_assistant，kbx_ 前缀表）条件装配：配置了 kb.db.url 才启用。 */
@Configuration
@ConditionalOnExpression("'${kb.db.url:}' != ''")
public class DbConfig {

    @Bean(destroyMethod = "close")
    public DataSource kbDataSource(KbProperties properties) {
        HikariConfig config = new HikariConfig();
        config.setJdbcUrl(properties.db().url());
        config.setUsername(properties.db().username());
        config.setPassword(properties.db().password());
        config.setMaximumPoolSize(6);
        config.setMinimumIdle(1);
        config.setPoolName("kbx-permission-db");
        config.setConnectionTimeout(5000);
        return new HikariDataSource(config);
    }

    @Bean
    public JdbcTemplate kbJdbcTemplate(DataSource kbDataSource) {
        return new JdbcTemplate(kbDataSource);
    }

    @Bean
    public PermissionRepository permissionRepository(JdbcTemplate kbJdbcTemplate) {
        return new PermissionRepository(kbJdbcTemplate);
    }

    @Bean
    public SessionRepository sessionRepository(JdbcTemplate kbJdbcTemplate) {
        return new SessionRepository(kbJdbcTemplate);
    }
}
