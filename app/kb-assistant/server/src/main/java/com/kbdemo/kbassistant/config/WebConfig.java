package com.kbdemo.kbassistant.config;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

import java.util.List;

@Configuration
public class WebConfig implements WebMvcConfigurer {

    private final KbProperties kbProperties;

    public WebConfig(KbProperties kbProperties) {
        this.kbProperties = kbProperties;
    }

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        List<String> origins = kbProperties.corsOrigins() == null || kbProperties.corsOrigins().isEmpty()
                ? List.of("http://localhost:5173", "http://127.0.0.1:5173", "http://*:5173")
                : kbProperties.corsOrigins();
        // 用模式匹配而非精确匹配：局域网内其他机器经 IP:5173 访问时，浏览器 POST 会带
        // Origin: http://<IP>:5173，精确白名单会以 403 Invalid CORS request 拒绝
        registry.addMapping("/**")
                .allowedOriginPatterns(origins.toArray(String[]::new))
                .allowedMethods("GET", "POST", "PUT", "DELETE", "OPTIONS")
                .allowedHeaders("*")
                .maxAge(3600);
    }
}
