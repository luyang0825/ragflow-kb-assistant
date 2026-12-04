import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import MarkdownIt from "markdown-it";
import DOMPurify from "dompurify";
import type { Me } from "./identity";
import { useIdentity } from "./identity";
import type { ModelInfo } from "./kbSettings";

type Dataset = {
  id: string;
  name: string;
  scope: string;
  projectId?: string | null;
  canUpload: boolean;
};

type Chunk = {
  id?: string;
  content?: string;
  document_id?: string;
  document_keyword?: string;
  docnm_kwd?: string;
  document_name?: string;
  similarity?: number;
  score?: number;
  vector_similarity?: number;
  term_similarity?: number;
  positions?: unknown;
};

type DocAgg = {
  doc_id?: string;
  doc_name?: string;
  count?: number;
};

type SearchData = {
  total: number;
  chunks: Chunk[];
  doc_aggs: DocAgg[];
  question: string;
  datasetIds: string[];
  datasetNames: string[];
};

type MindmapNode = {
  id: string;
  children?: MindmapNode[];
};

type SearchSettings = {
  topN: string;
  similarityThreshold: string;
  keywordsSimilarityWeight: string;
  topK: string;
  rerankId: string;
  keyword: boolean;
  summary: boolean;
  relatedSearch: boolean;
  queryMindmap: boolean;
};

const SETTINGS_KEY = "kb-search-settings";

const DEFAULT_SEARCH_SETTINGS: SearchSettings = {
  topN: "10",
  similarityThreshold: "0.2",
  keywordsSimilarityWeight: "0.7",
  topK: "1024",
  rerankId: "",
  keyword: false,
  summary: true,
  relatedSearch: true,
  queryMindmap: true,
};

function loadSettings(): SearchSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SEARCH_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<SearchSettings>;
    return { ...DEFAULT_SEARCH_SETTINGS, ...parsed };
  } catch {
    return DEFAULT_SEARCH_SETTINGS;
  }
}

const SCOPE_LABEL: Record<string, string> = {
  system: "系统级",
  general: "普通级",
  project: "项目级",
};

const markdown = new MarkdownIt({ linkify: true, breaks: true, html: true });
const defaultLinkOpen = markdown.renderer.rules.link_open;
markdown.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  tokens[idx].attrSet("target", "_blank");
  tokens[idx].attrSet("rel", "noopener noreferrer");
  return defaultLinkOpen ? defaultLinkOpen(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options);
};

/** docx 等解析结果会带 <table> 等 HTML 块，命中片段按富文本渲染；纯文本仍保持原样展示。 */
const CHUNK_HTML_RE = /<\/?(?:table|thead|tbody|tfoot|tr|td|th|caption|p|div|ul|ol|li|br|h[1-6]|pre|blockquote|strong|em)\b[^>]*>/i;

const renderChunkHtml = (content: string) => DOMPurify.sanitize(markdown.render(content));

const chunkDocName = (chunk: Chunk) =>
  chunk.document_keyword || chunk.docnm_kwd || chunk.document_name || chunk.document_id || "未知文档";

/** 优先用 BFF 归一化后的 score；旧数据回退原始 similarity（RAGFlow 1.0 的 similarity 含基础分偏移，>1 时不展示）。 */
const chunkScore = (chunk: Chunk): number | null => {
  if (typeof chunk.score === "number") return chunk.score;
  if (typeof chunk.similarity === "number" && chunk.similarity <= 1) return chunk.similarity;
  return null;
};

const chunkPage = (chunk: Chunk): number | null => {
  const positions = chunk.positions;
  if (!Array.isArray(positions) || positions.length === 0) return null;
  const first = positions[0];
  if (Array.isArray(first) && typeof first[0] === "number") return first[0];
  if (typeof first === "number") return first;
  return null;
};

/** 读取 fetch 的 SSE 响应体，逐行回调 data: 后的负载。 */
async function readSse(body: ReadableStream<Uint8Array>, onData: (data: string) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line.startsWith("data:")) onData(line.slice(5).trim());
      index = buffer.indexOf("\n");
    }
  }
  const tail = buffer.trim();
  if (tail.startsWith("data:")) onData(tail.slice(5).trim());
}

/** Mindmap 树：默认展开两层，点击折叠；节点标题即 RAGFlow 返回的 id。 */
function MindmapTree({ node, depth = 0 }: { node: MindmapNode; depth?: number }) {
  const [open, setOpen] = useState(depth < 2);
  const children = node.children ?? [];
  const hasChildren = children.length > 0;
  return (
    <div className={`kb-mindmap-node${depth === 0 ? " kb-mindmap-node-root" : ""}`}>
      <div className="kb-mindmap-line">
        {hasChildren ? (
          <button
            className="kb-mindmap-toggle"
            onClick={() => setOpen((value) => !value)}
            aria-label={open ? "收起" : "展开"}
          >
            {open ? "▾" : "▸"}
          </button>
        ) : (
          <span className="kb-mindmap-dot" />
        )}
        <span className="kb-mindmap-label">{node.id}</span>
      </div>
      {hasChildren && open && (
        <div className="kb-mindmap-children">
          {children.map((child, index) => (
            <MindmapTree key={`${child.id}-${index}`} node={child} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
}

/** 独立的知识库搜索模块：多库检索 + 搜索设置 + AI 总结 / 相关搜索 / 查询 Mindmap。 */
export function SearchPage({ me }: { me: Me | null }) {
  const [userId] = useIdentity();

  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [selected, setSelected] = useState<string[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");

  const [question, setQuestion] = useState("");
  const [settings, setSettings] = useState<SearchSettings>(loadSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [rerankModels, setRerankModels] = useState<ModelInfo[] | null>(null);

  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SearchData | null>(null);
  const [searchError, setSearchError] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const [summary, setSummary] = useState("");
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [summaryError, setSummaryError] = useState("");
  const [related, setRelated] = useState<string[]>([]);
  const [relatedBusy, setRelatedBusy] = useState(false);

  const [mindmapOpen, setMindmapOpen] = useState(false);
  const [mindmapBusy, setMindmapBusy] = useState(false);
  const [mindmapError, setMindmapError] = useState("");
  const [mindmap, setMindmap] = useState<MindmapNode | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    setLoadError("");
    (async () => {
      try {
        const response = await fetch("/api/datasets", { headers: { "X-User-Id": userId } });
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(payload?.message ?? `知识库列表接口返回 ${response.status}`);
        }
        if (!cancelled) {
          const list = (payload?.datasets ?? []) as Dataset[];
          setDatasets(list);
          setSelected((prev) => prev ?? list.map((dataset) => dataset.id));
        }
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : "知识库列表加载失败");
      }
    })();
    (async () => {
      // 模型列表仅管理员可见：失败（403）时静默隐藏 rerank 选项
      const response = await fetch("/api/datasets/chat-models", { headers: { "X-User-Id": userId } });
      if (!response.ok) return;
      const payload = await response.json().catch(() => null);
      if (!cancelled) setRerankModels((payload?.rerankModels ?? []) as ModelInfo[]);
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* 忽略存储失败 */
    }
  }, [settings]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const selectedIds = selected ?? [];

  const toggleDataset = (id: string) => {
    setSelected((prev) => {
      const current = prev ?? [];
      return current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
    });
  };

  const patchSettings = (delta: Partial<SearchSettings>) => setSettings((prev) => ({ ...prev, ...delta }));

  const canSearch = !busy && question.trim() !== "" && selectedIds.length > 0;

  const streamSummary = useCallback(
    async (query: string, datasetIds: string[], controller: AbortController) => {
      setSummaryBusy(true);
      setSummaryError("");
      try {
        const response = await fetch("/api/search/answer", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-User-Id": userId },
          body: JSON.stringify({ question: query, datasetIds }),
          signal: controller.signal,
        });
        if (!response.ok || !response.body) {
          const payload = await response.json().catch(() => null);
          throw new Error(payload?.message ?? `AI 总结接口返回 ${response.status}`);
        }
        let text = "";
        let failure = "";
        await readSse(response.body, (raw) => {
          if (!raw || raw === "[DONE]" || raw === "true") return;
          let payload: { code?: number; message?: string; data?: unknown } | null = null;
          try {
            payload = JSON.parse(raw);
          } catch {
            return;
          }
          const data = payload?.data;
          if (!data || typeof data !== "object") {
            if (typeof payload?.message === "string" && payload?.code !== 0) failure = payload.message;
            return;
          }
          const answer = (data as { answer?: unknown }).answer;
          if (typeof answer !== "string" || answer.length === 0) return;
          // RAGFlow 原生补全格式：answer 为增量，final 块携带全文（替换而非追加）
          if ((data as { final?: boolean }).final === true) text = answer;
          else text += answer;
          setSummary(text);
        });
        if (failure) throw new Error(failure);
      } catch (error) {
        if (controller.signal.aborted) return;
        setSummaryError(error instanceof Error ? error.message : "AI 总结生成失败");
      } finally {
        if (!controller.signal.aborted) setSummaryBusy(false);
      }
    },
    [userId],
  );

  const loadRelated = useCallback(
    async (query: string, datasetIds: string[], controller: AbortController) => {
      setRelatedBusy(true);
      try {
        const response = await fetch("/api/search/recommendations", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-User-Id": userId },
          body: JSON.stringify({ question: query, datasetIds }),
          signal: controller.signal,
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(payload?.message ?? `相关搜索接口返回 ${response.status}`);
        }
        const items = Array.isArray(payload?.data)
          ? (payload.data as unknown[]).filter(
              (item): item is string => typeof item === "string" && item.trim() !== "",
            )
          : [];
        if (!controller.signal.aborted) setRelated(items.slice(0, 10));
      } catch {
        // 相关搜索失败不打扰主流程，保持为空即可
      } finally {
        if (!controller.signal.aborted) setRelatedBusy(false);
      }
    },
    [userId],
  );

  const runSearch = useCallback(
    async (override?: string) => {
      const query = (override ?? question).trim();
      if (!query || selectedIds.length === 0 || busy) return;
      const controller = new AbortController();
      abortRef.current?.abort();
      abortRef.current = controller;
      if (override !== undefined) setQuestion(override);
      setBusy(true);
      setSearchError("");
      setNotice("");
      setResult(null);
      setExpanded({});
      setSummary("");
      setSummaryError("");
      setSummaryBusy(false);
      setRelated([]);
      setRelatedBusy(false);
      setMindmapOpen(false);
      setMindmap(null);
      setMindmapError("");
      try {
        const response = await fetch("/api/search", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-User-Id": userId },
          body: JSON.stringify({
            question: query,
            datasetIds: selectedIds,
            topN: Number(settings.topN) || undefined,
            similarityThreshold:
              settings.similarityThreshold === "" ? undefined : Number(settings.similarityThreshold),
            keywordsSimilarityWeight:
              settings.keywordsSimilarityWeight === "" ? undefined : Number(settings.keywordsSimilarityWeight),
            topK: Number(settings.topK) || undefined,
            rerankId: settings.rerankId || undefined,
            keyword: settings.keyword,
          }),
          signal: controller.signal,
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(payload?.message ?? `搜索接口返回 ${response.status}`);
        }
        const data: SearchData = {
          total: payload?.data?.total ?? 0,
          chunks: payload?.data?.chunks ?? [],
          doc_aggs: payload?.data?.doc_aggs ?? [],
          question: payload?.data?.question ?? query,
          datasetIds: payload?.data?.datasetIds ?? selectedIds,
          datasetNames: payload?.data?.datasetNames ?? [],
        };
        if (controller.signal.aborted) return;
        setResult(data);
        // 检索成功后并行触发 AI 总结与相关搜索
        if (settings.summary) void streamSummary(data.question, data.datasetIds, controller);
        if (settings.relatedSearch) void loadRelated(data.question, data.datasetIds, controller);
      } catch (error) {
        if (controller.signal.aborted) return;
        setResult(null);
        setSearchError(error instanceof Error ? error.message : "搜索失败");
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    },
    [question, selectedIds, busy, userId, settings, streamSummary, loadRelated],
  );

  const openMindmap = useCallback(async () => {
    if (!result) return;
    setMindmapOpen(true);
    setMindmap(null);
    setMindmapError("");
    setMindmapBusy(true);
    try {
      const response = await fetch("/api/search/mindmap", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-User-Id": userId },
        body: JSON.stringify({ question: result.question, datasetIds: result.datasetIds }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.message ?? `Mindmap 接口返回 ${response.status}`);
      }
      setMindmap((payload?.data ?? null) as MindmapNode | null);
    } catch (error) {
      setMindmapError(error instanceof Error ? error.message : "Mindmap 生成失败");
    } finally {
      setMindmapBusy(false);
    }
  }, [result, userId]);

  const meta = useMemo(() => {
    if (!result) return "";
    const datasetText = result.datasetNames.length > 0 ? ` · 检索范围：${result.datasetNames.join("、")}` : "";
    return `命中 ${result.total} 条${datasetText}`;
  }, [result]);

  const mindmapEmpty =
    mindmap !== null && (mindmap.children?.length ?? 0) === 0 && (mindmap.id === "root" || mindmap.id === "");

  return (
    <main className="demo-page demo-page-chat">
      <section className="kb-card kb-page-card kb-search-card">
        <div className="kb-page-head">
          <div>
            <h2>知识库搜索</h2>
            <p className="kb-page-sub">
              在你有权限访问的知识库中检索知识片段；结果按相似度排序，可开启 AI 总结、相关搜索与查询 Mindmap。
            </p>
          </div>
        </div>

        {loadError && <p className="kb-modal-error">{loadError}</p>}
        {notice && <p className="kb-notice">{notice}</p>}

        <div className="kb-search-datasets">
          <span className="kb-search-ds-label">知识库</span>
          {datasets.length === 0 ? (
            <span className="kb-page-meta-muted">暂无可检索的知识库</span>
          ) : (
            datasets.map((dataset) => {
              const active = selectedIds.includes(dataset.id);
              return (
                <label key={dataset.id} className={`kb-search-ds${active ? " kb-search-ds-active" : ""}`}>
                  <input type="checkbox" checked={active} onChange={() => toggleDataset(dataset.id)} />
                  <span className={`kb-matrix-scope kb-matrix-scope-${dataset.scope}`}>
                    {SCOPE_LABEL[dataset.scope] ?? dataset.scope}
                  </span>
                  <span className="kb-search-ds-name">{dataset.name}</span>
                </label>
              );
            })
          )}
        </div>

        <div className="kb-search-bar">
          <input
            className="kb-search-input"
            placeholder="输入要检索的问题，例如：审计底稿归档要求有哪些？"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void runSearch();
            }}
          />
          <button
            className={`kb-btn-small kb-search-settings-toggle${settingsOpen ? " kb-search-settings-toggle-active" : ""}`}
            onClick={() => setSettingsOpen((value) => !value)}
          >
            搜索设置
          </button>
          <button className="kb-btn-primary" disabled={!canSearch} onClick={() => void runSearch()}>
            {busy ? "检索中…" : "搜索"}
          </button>
        </div>

        {settingsOpen && (
          <div className="kb-search-settings">
            <div className="kb-create-grid">
              <div className="kb-create-field">
                <label>返回条数</label>
                <select value={settings.topN} onChange={(event) => patchSettings({ topN: event.target.value })}>
                  {["10", "20", "30", "50", "100"].map((value) => (
                    <option key={value} value={value}>
                      前 {value} 条
                    </option>
                  ))}
                </select>
              </div>
              <div className="kb-create-field">
                <label>相似度阈值</label>
                <input
                  type="number"
                  min={0}
                  max={1}
                  step={0.05}
                  value={settings.similarityThreshold}
                  onChange={(event) => patchSettings({ similarityThreshold: event.target.value })}
                />
                <span className="kb-create-hint">低于该相似度的片段直接丢弃（默认 0.2）。</span>
              </div>
              <div className="kb-create-field">
                <label>关键词相似度权重</label>
                <input
                  type="number"
                  min={0}
                  max={1}
                  step={0.05}
                  value={settings.keywordsSimilarityWeight}
                  onChange={(event) => patchSettings({ keywordsSimilarityWeight: event.target.value })}
                />
                <span className="kb-create-hint">越大越倚重关键词命中，越小越倚重向量语义（默认 0.7）。</span>
              </div>
              <div className="kb-create-field">
                <label>候选集大小</label>
                <input
                  type="number"
                  min={1}
                  max={2048}
                  step={1}
                  value={settings.topK}
                  onChange={(event) => patchSettings({ topK: event.target.value })}
                />
                <span className="kb-create-hint">参与排序的候选片段数（top_k，默认 1024）。</span>
              </div>
              {rerankModels !== null && (
                <div className="kb-create-field">
                  <label>Rerank 重排序模型</label>
                  <select value={settings.rerankId} onChange={(event) => patchSettings({ rerankId: event.target.value })}>
                    <option value="">不启用（按相似度排序）</option>
                    {rerankModels.map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.name}
                        {model.instanceName ? ` · ${model.instanceName}` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <label className="kb-create-check kb-search-keyword">
              <input
                type="checkbox"
                checked={settings.keyword}
                onChange={(event) => patchSettings({ keyword: event.target.checked })}
              />
              <span>
                关键词分析
                <em>先用 LLM 从问题中提取关键词，长问题命中更准，但会增加检索耗时</em>
              </span>
            </label>
            <div className="kb-search-features">
              <label className="kb-create-check">
                <input
                  type="checkbox"
                  checked={settings.summary}
                  onChange={(event) => patchSettings({ summary: event.target.checked })}
                />
                <span>
                  AI 总结
                  <em>检索后由大模型基于命中片段生成回答，流式展示在结果上方</em>
                </span>
              </label>
              <label className="kb-create-check">
                <input
                  type="checkbox"
                  checked={settings.relatedSearch}
                  onChange={(event) => patchSettings({ relatedSearch: event.target.checked })}
                />
                <span>
                  启用相关搜索
                  <em>基于当前问题生成推荐追问，点击可直接发起新的检索</em>
                </span>
              </label>
              <label className="kb-create-check">
                <input
                  type="checkbox"
                  checked={settings.queryMindmap}
                  onChange={(event) => patchSettings({ queryMindmap: event.target.checked })}
                />
                <span>
                  显示查询 Mindmap
                  <em>在结果上方显示 Mindmap 入口，按需生成问题相关的知识结构图</em>
                </span>
              </label>
            </div>
          </div>
        )}

        {searchError && <p className="kb-modal-error">{searchError}</p>}

        {busy ? (
          <p className="kb-card-hint">检索中…</p>
        ) : !result ? (
          <p className="kb-card-hint">
            {me ? "选择知识库并输入问题后开始搜索。" : "身份加载中…"}
          </p>
        ) : (
          <>
            {settings.summary && (summary || summaryBusy || summaryError) && (
              <section className="kb-search-summary">
                <div className="kb-search-summary-head">
                  <span className="kb-search-summary-title">AI 总结</span>
                  {summaryBusy && <span className="kb-search-summary-status">生成中…</span>}
                </div>
                {summaryError ? (
                  <p className="kb-modal-error">{summaryError}</p>
                ) : (
                  <div
                    className="kb-search-summary-body"
                    dangerouslySetInnerHTML={{
                      __html: DOMPurify.sanitize(markdown.render(summary || "…")),
                    }}
                  />
                )}
              </section>
            )}

            {settings.relatedSearch && (related.length > 0 || relatedBusy) && (
              <div className="kb-search-related">
                <span className="kb-search-related-label">相关搜索</span>
                {relatedBusy && related.length === 0 ? (
                  <span className="kb-page-meta-muted">生成中…</span>
                ) : (
                  related.map((item) => (
                    <button
                      key={item}
                      className="kb-search-related-chip"
                      title={item}
                      onClick={() => void runSearch(item)}
                    >
                      {item}
                    </button>
                  ))
                )}
              </div>
            )}

            <div className="kb-search-meta">
              <span>{meta}</span>
              {result.doc_aggs.length > 0 && (
                <span className="kb-search-aggs">
                  {result.doc_aggs.map((agg) => (
                    <span key={agg.doc_id ?? agg.doc_name} className="kb-search-agg">
                      {agg.doc_name ?? "未知文档"}
                      <em>×{agg.count ?? 0}</em>
                    </span>
                  ))}
                </span>
              )}
              {settings.queryMindmap && (
                <button className="kb-btn-small kb-search-mindmap-btn" onClick={() => void openMindmap()}>
                  查询 Mindmap
                </button>
              )}
            </div>
            {result.chunks.length === 0 ? (
              <p className="kb-card-hint">没有命中任何知识片段，可尝试降低相似度阈值或更换关键词。</p>
            ) : (
              <ul className="kb-search-hits">
                {result.chunks.map((chunk, index) => {
                  const key = chunk.id ?? `hit-${index}`;
                  const page = chunkPage(chunk);
                  const similarity = chunkScore(chunk);
                  const content = chunk.content ?? "";
                  const isLong = content.length > 260;
                  const isExpanded = expanded[key];
                  const hasHtml = CHUNK_HTML_RE.test(content);
                  return (
                    <li key={key} className="kb-search-hit">
                      <div className="kb-search-hit-head">
                        <span className="kb-search-hit-doc" title={chunkDocName(chunk)}>
                          {chunkDocName(chunk)}
                        </span>
                        {page !== null && <span className="kb-search-hit-page">第 {page} 页</span>}
                        {similarity !== null && (
                          <span className="kb-search-hit-score" title="相似度">
                            {(similarity * 100).toFixed(1)}%
                          </span>
                        )}
                      </div>
                      {hasHtml ? (
                        <div
                          className={`kb-search-hit-rich${isLong && !isExpanded ? " kb-search-hit-rich-clamp" : ""}`}
                          dangerouslySetInnerHTML={{ __html: renderChunkHtml(content) }}
                        />
                      ) : (
                        <p className={`kb-search-hit-content${isLong && !isExpanded ? " kb-search-hit-clamp" : ""}`}>
                          {content}
                        </p>
                      )}
                      {isLong && (
                        <button
                          className="kb-search-hit-more"
                          onClick={() => setExpanded((prev) => ({ ...prev, [key]: !prev[key] }))}
                        >
                          {isExpanded ? "收起" : "展开全文"}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </section>

      {mindmapOpen && (
        <div className="kb-mindmap-mask" onClick={() => setMindmapOpen(false)}>
          <div className="kb-mindmap-modal" onClick={(event) => event.stopPropagation()}>
            <div className="kb-mindmap-head">
              <div className="kb-mindmap-head-text">
                <h3>查询 Mindmap</h3>
                <p className="kb-page-sub">{result?.question}</p>
              </div>
              <button className="kb-btn-small" onClick={() => setMindmapOpen(false)}>
                关闭
              </button>
            </div>
            <div className="kb-mindmap-body">
              {mindmapBusy ? (
                <p className="kb-card-hint">正在生成 Mindmap…</p>
              ) : mindmapError ? (
                <p className="kb-modal-error">{mindmapError}</p>
              ) : !mindmap ? (
                <p className="kb-card-hint">暂无内容</p>
              ) : mindmapEmpty ? (
                <p className="kb-card-hint">没有检索到可用于生成 Mindmap 的内容。</p>
              ) : (
                <MindmapTree node={mindmap} />
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
