package com.kbdemo.kbassistant.api;

import com.kbdemo.kbassistant.auth.UserContext;
import com.kbdemo.kbassistant.service.SearchService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import reactor.core.publisher.Flux;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.Map;

@RestController
@RequestMapping("/api")
public class SearchController {

    private final SearchService searchService;

    public SearchController(SearchService searchService) {
        this.searchService = searchService;
    }

    /** 知识库检索：仅检索当前用户可见的知识库，权限判断在服务端完成。 */
    @PostMapping("/search")
    public Map<String, Object> search(@RequestBody SearchService.SearchRequest body, HttpServletRequest request) {
        return Map.of("code", 0, "data",
                searchService.search(UserContext.get(request), body));
    }

    /** AI 总结：流式返回基于检索结果的大模型回答（SSE 直通）。 */
    @PostMapping("/search/answer")
    public ResponseEntity<StreamingResponseBody> answer(@RequestBody SearchService.SearchQuery body,
                                                        HttpServletRequest request) {
        Flux<byte[]> upstream = searchService.answer(UserContext.get(request), body.question(), body.datasetIds());
        StreamingResponseBody stream = outputStream -> upstream
                .doOnNext(chunk -> {
                    try {
                        outputStream.write(chunk);
                        outputStream.flush();
                    } catch (IOException e) {
                        throw new UncheckedIOException("SSE 转发中断", e);
                    }
                })
                .blockLast();
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType("text/event-stream;charset=UTF-8"))
                .header(HttpHeaders.CACHE_CONTROL, "no-cache")
                .header("X-Accel-Buffering", "no")
                .body(stream);
    }

    /** 相关搜索：基于当前问题生成推荐追问。 */
    @PostMapping("/search/recommendations")
    public Map<String, Object> recommendations(@RequestBody SearchService.SearchQuery body,
                                               HttpServletRequest request) {
        return Map.of("code", 0, "data",
                searchService.recommendations(UserContext.get(request), body.question(), body.datasetIds()));
    }

    /** 查询 Mindmap：返回 { id, children } 树。 */
    @PostMapping("/search/mindmap")
    public Map<String, Object> mindmap(@RequestBody SearchService.SearchQuery body, HttpServletRequest request) {
        return Map.of("code", 0, "data",
                searchService.mindmap(UserContext.get(request), body.question(), body.datasetIds()));
    }
}
