package com.kbdemo.kbassistant.ragflow;

import com.kbdemo.kbassistant.ragflow.RagflowDtos.ChatCommand;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.ChatSettings;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.ModelInfo;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.RemoteDataset;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.RemoteDocument;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.RemoteSession;
import com.kbdemo.kbassistant.ragflow.RagflowDtos.SearchCommand;
import org.springframework.web.multipart.MultipartFile;
import reactor.core.publisher.Flux;

import java.util.List;
import java.util.Map;

public interface RagflowGateway {

    List<RemoteDataset> listDatasets();

    List<RemoteDocument> listDocuments(String datasetId);

    /** 指定助手的会话列表（含历史消息），按更新时间倒序。 */
    List<RemoteSession> listSessions(String chatId);

    /** 新建会话并命名（该版本 RAGFlow 不支持重命名，只能在创建时指定）。 */
    String createSession(String chatId, String name);

    void deleteSessions(String chatId, List<String> sessionIds);

    /** 返回 RAGFlow 原始的 SSE 字节流（data: {...}\n\n），由控制器直通浏览器。 */
    Flux<byte[]> streamChat(ChatCommand command);

    Map<String, Object> uploadDocument(String datasetId, MultipartFile file);

    void parseDocuments(String datasetId, List<String> documentIds);

    RemoteDataset createDataset(String name);

    /** 创建对话助手（不绑定知识库），settings 为 null 时全部沿用 RAGFlow 默认值；返回 chat_id。 */
    String createChat(String name, ChatSettings settings);

    /** 读取助手当前设置（与建库表单同构，缺失字段为 null）。 */
    ChatSettings getChatSettings(String chatId);

    /** 更新助手设置（仅提交非空字段，保留知识库绑定等其他配置）。 */
    void updateChatSettings(String chatId, ChatSettings settings);

    /** 把知识库绑定到助手（覆盖该助手的 dataset_ids）；库内无解析完成文档时 RAGFlow 会拒绝。 */
    void bindChatDatasets(String chatId, List<String> datasetIds);

    /** 租户可用模型列表（含 chat / rerank / embedding 等类型）。 */
    List<ModelInfo> listModels();

    /** 知识库检索：返回 { total, chunks, doc_aggs }，chunks 为命中的知识片段（按相似度排序）。 */
    Map<String, Object> search(SearchCommand command);

    /** AI 总结：以内部检索应用运行补全，返回 RAGFlow 原始 SSE 字节流（由控制器直通浏览器）。 */
    Flux<byte[]> streamSearchAnswer(String question, List<String> datasetIds);

    /** 相关搜索：基于问题生成推荐追问（最多 10 条）。 */
    List<String> recommendQuestions(String question);

    /** 读取文档解析图片（引用 chunk 中的 image_id），用于引用缩略图与预览。 */
    RagflowDtos.RemoteImage documentImage(String documentId, String imageId);

    /** 通过内部辅助助手做一次流式补全并收集完整回答（Mindmap 等非流式场景使用）。 */
    String completeWithHelper(String prompt);
}
