package com.kbdemo.kbassistant.api;

import com.kbdemo.kbassistant.ragflow.RagflowGateway;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.RemoteImage;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

import java.time.Duration;
import java.util.regex.Pattern;

/**
 * 引用片段截图代理：按文档与图片 ID 从 RAGFlow 取图，API Key 不下发浏览器。
 * 前端用登录身份请求后转 objectURL 展示（img 标签无法携带自定义请求头）。
 */
@RestController
public class ImageController {

    private static final Pattern RAGFLOW_ID = Pattern.compile("[A-Za-z0-9_-]{1,128}");

    private final RagflowGateway ragflowGateway;

    public ImageController(RagflowGateway ragflowGateway) {
        this.ragflowGateway = ragflowGateway;
    }

    @GetMapping("/api/kb/images/{documentId}/{imageId}")
    public ResponseEntity<byte[]> image(@PathVariable String documentId, @PathVariable String imageId) {
        if (!RAGFLOW_ID.matcher(documentId).matches() || !RAGFLOW_ID.matcher(imageId).matches()) {
            throw ApiException.badRequest("非法的图片参数");
        }
        RemoteImage image = ragflowGateway.documentImage(documentId, imageId);
        return ResponseEntity.ok()
                .contentType(parseImageType(image.contentType()))
                .cacheControl(CacheControl.maxAge(Duration.ofDays(1)).cachePrivate())
                .body(image.bytes());
    }

    private MediaType parseImageType(String contentType) {
        try {
            MediaType type = MediaType.parseMediaType(contentType);
            return "image".equalsIgnoreCase(type.getType()) ? type : MediaType.IMAGE_PNG;
        } catch (Exception ignored) {
            return MediaType.IMAGE_PNG;
        }
    }
}
