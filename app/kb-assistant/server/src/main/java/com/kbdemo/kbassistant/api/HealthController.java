package com.kbdemo.kbassistant.api;

import com.kbdemo.kbassistant.config.RagflowProperties;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

@RestController
public class HealthController {

    private final RagflowProperties ragflowProperties;

    public HealthController(RagflowProperties ragflowProperties) {
        this.ragflowProperties = ragflowProperties;
    }

    @GetMapping("/health")
    public Map<String, Object> health() {
        return Map.of("status", "ok", "mock", ragflowProperties.mock());
    }
}
