import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import MarkdownIt from "markdown-it";
import DOMPurify from "dompurify";
// 当前启用卡通款；换回经典款改 import { Mascot } from "./Mascot"
import { MascotCute as Mascot } from "./MascotCute";
import { ROLE_LABEL, useIdentity } from "./identity";
import {
  DEFAULT_CREATE_SETTINGS,
  KbSettingsSections,
  toChatSettingsPayload,
} from "./kbSettings";
import type { ChatModels, CreateKbSettings, ModelInfo, ProjectInfo } from "./kbSettings";

// 回答正文渲染与「智能平台二期」一致：markdown-it + DOMPurify，链接新窗口打开
const markdown = new MarkdownIt({ linkify: true, breaks: true, html: true });
const defaultLinkOpen = markdown.renderer.rules.link_open;
markdown.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  tokens[idx].attrSet("target", "_blank");
  tokens[idx].attrSet("rel", "noopener noreferrer");
  return defaultLinkOpen ? defaultLinkOpen(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options);
};
markdown.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  tokens[idx].attrSet("target", "_blank");
  tokens[idx].attrSet("rel", "noopener noreferrer");
  return defaultLinkOpen(tokens, idx, options, env, self);
};

type Me = {
  id: string;
  displayName: string;
  role: "KB_READER" | "KB_CONTRIBUTOR" | "KB_ADMIN";
  groups: string[];
};

type Dataset = {
  id: string;
  name: string;
  scope: string;
  projectId?: string | null;
  canUpload: boolean;
  assistantId?: string | null;
};

type RefChunk = {
  content?: string;
  document_id?: string;
  document_name?: string;
  image_id?: string;
  doc_type?: string;
  similarity?: number;
  positions?: unknown;
};

type RefCard = {
  id: number;
  cite: number;
  chunk: RefChunk;
};

type RefGroup = {
  key: string;
  items: RefCard[];
  cites: number[];
  thumb: RefCard;
};

type PreviewState = {
  messageId: number;
  groupKey: string;
  items: RefCard[];
  index: number;
};

type RemoteDocument = {
  id: string;
  name: string;
  size: number;
  run: string;
  createTime: number;
  progress?: number;
};

type TokenUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
};

type ChatMessage = {
  id: number;
  role: "user" | "assistant";
  content: string;
  refs: RefChunk[];
  usage?: TokenUsage;
  elapsedMs?: number;
  streaming?: boolean;
  error?: boolean;
};

type SessionMessage = {
  role: "user" | "assistant";
  content: string;
  refs?: RefChunk[];
};

type SessionItem = {
  id: string;
  name: string;
  updateTime: number;
  datasetIds?: string[];
  messages: SessionMessage[];
};

type SessionGroup = {
  datasetId: string;
  datasetName: string;
  sessions: SessionItem[];
};

const DOC_STATUS: Record<string, { label: string; tagClass: string }> = {
  UNSTART: { label: "待解析", tagClass: "kb-doc-tag-pending" },
  RUNNING: { label: "解析中", tagClass: "kb-doc-tag-running" },
  DONE: { label: "已完成", tagClass: "kb-doc-tag-done" },
  FAIL: { label: "失败", tagClass: "kb-doc-tag-fail" },
  CANCEL: { label: "已取消", tagClass: "kb-doc-tag-pending" },
};

const LAUNCHER_SIZE = 56;
const WIDGET_MARGIN = 12;
const PANEL_GAP = 72;
const POS_STORAGE_KEY = "kb-widget-pos";
const PANEL_SIZE_STORAGE_KEY = "kb-widget-size";
const SIDEBAR_PANEL_WIDTH = 640;
const SIDEBAR_STORAGE_KEY = "kb-sidebar-open";

type WidgetPos = { right: number; bottom: number };
type PanelSize = { width: number; height: number };

function clampWidgetPos(right: number, bottom: number): WidgetPos {
  const maxRight = Math.max(WIDGET_MARGIN, window.innerWidth - LAUNCHER_SIZE - WIDGET_MARGIN);
  const maxBottom = Math.max(WIDGET_MARGIN, window.innerHeight - LAUNCHER_SIZE - WIDGET_MARGIN);
  return {
    right: Math.min(Math.max(right, WIDGET_MARGIN), maxRight),
    bottom: Math.min(Math.max(bottom, WIDGET_MARGIN), maxBottom),
  };
}

function loadWidgetPos(): WidgetPos {
  try {
    const raw = localStorage.getItem(POS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WidgetPos>;
      if (typeof parsed.right === "number" && typeof parsed.bottom === "number") {
        return clampWidgetPos(parsed.right, parsed.bottom);
      }
    }
  } catch {
    /* 忽略损坏的本地记录 */
  }
  return { right: 24, bottom: 24 };
}

function loadPanelSize(): PanelSize | null {
  try {
    const raw = localStorage.getItem(PANEL_SIZE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PanelSize>;
      if (typeof parsed.width === "number" && typeof parsed.height === "number") {
        return { width: Math.max(280, parsed.width), height: Math.max(260, parsed.height) };
      }
    }
  } catch {
    /* 忽略损坏的本地记录 */
  }
  return null;
}

function loadSidebarOpen(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function formatSessionTime(value: number): string {
  if (!value) return "";
  const date = new Date(value < 1e12 ? value * 1000 : value);
  const pad = (number: number) => String(number).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

let messageSeq = 0;

function formatSize(bytes: number): string {
  if (!bytes) return "-";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function mergeRefs(current: RefChunk[], incoming: RefChunk[]): RefChunk[] {
  const seen = new Set(current.map((ref) => `${ref.document_name ?? ""}|${ref.content ?? ""}`));
  const merged = [...current];
  for (const ref of incoming) {
    const key = `${ref.document_name ?? ""}|${ref.content ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(ref);
    }
  }
  return merged;
}

function refPage(ref: RefChunk): number | null {
  const positions = ref.positions;
  if (!Array.isArray(positions) || positions.length === 0) return null;
  const first: unknown = positions[0];
  if (typeof first === "number") return first;
  if (Array.isArray(first) && typeof first[0] === "number") return first[0];
  if (first && typeof first === "object" && typeof (first as { page?: unknown }).page === "number") {
    return (first as { page: number }).page;
  }
  return null;
}

function refDocName(chunk: RefChunk): string {
  return chunk.document_name ?? "未命名文档";
}

function refKindLabel(chunk: RefChunk): string {
  if (chunk.doc_type === "image") return "图片";
  if (chunk.doc_type === "table") return "表格";
  return "文本";
}

function refImageKey(chunk: RefChunk): string {
  if (!chunk.document_id || !chunk.image_id) return "";
  return `${chunk.document_id}|${chunk.image_id}`;
}

/** 引用区只展示回答实际引用的片段，按首次引用顺序合并；卡片编号与正文角标一致。 */
function refCards(message: ChatMessage): RefCard[] {
  if (!Array.isArray(message.refs) || message.refs.length === 0) return [];
  const cards: RefCard[] = [];
  const seen = new Set<number>();
  const regex = /\[ID:(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(message.content || "")) !== null) {
    const id = Number(match[1]);
    if (seen.has(id)) continue;
    seen.add(id);
    const chunk = message.refs[id];
    if (chunk) cards.push({ id, cite: id + 1, chunk });
  }
  if (cards.length === 0) {
    message.refs.forEach((chunk, index) => cards.push({ id: index, cite: index + 1, chunk }));
  }
  return cards;
}

function refDocCount(cards: RefCard[]): number {
  return new Set(cards.map((card) => card.chunk.document_id ?? card.chunk.document_name ?? "")).size;
}

/** 卡片按文件合并：同一文件一张卡片，编号合并展示，点击后在该文件全部片段间翻页。 */
function refGroups(message: ChatMessage): RefGroup[] {
  const groups: RefGroup[] = [];
  const index = new Map<string, RefGroup>();
  for (const card of refCards(message)) {
    const key = card.chunk.document_id ?? card.chunk.document_name ?? `ref-${card.id}`;
    let group = index.get(key);
    if (!group) {
      group = { key, items: [], cites: [], thumb: card };
      index.set(key, group);
      groups.push(group);
    }
    group.items.push(card);
    group.cites.push(card.cite);
  }
  return groups;
}

function fileKind(name: string): { label: string; className: string } {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return { label: "PDF", className: "kb-src-chip-pdf" };
  if (ext === "xlsx" || ext === "xls" || ext === "csv") return { label: ext.toUpperCase(), className: "kb-src-chip-sheet" };
  if (ext === "doc" || ext === "docx") return { label: "DOC", className: "kb-src-chip-doc" };
  return { label: ext ? ext.slice(0, 4).toUpperCase() : "FILE", className: "kb-src-chip-other" };
}

/** RAGFlow 1.0 的 similarity 是混合检索分（可能 >1），mock 为 0~1 的余弦相似度，统一格式化。 */
function formatSimilarity(value: number): string {
  return value <= 1 ? `${Math.round(value * 100)}%` : value.toFixed(2);
}

/** RAGFlow 回答正文里的 [ID:n]（0 基）转为可点击角标，展示为 1 基并与引用卡片一一对应。 */
function linkCitations(text: string): string {
  return text.replace(
    /\[ID:(\d+)\]/g,
    (_match, id: string) => `<sup class="kb-cite" data-cite="${id}">${Number(id) + 1}</sup>`,
  );
}

/**
 * 分点项的引导短语加粗（「【阶段】」「归档时限：」「若使用…」），贴近 AI 总结卡片的排版。
 * 用 <strong> 而不是 **：标签后紧跟中文时 ** 的右界规则不成立，会被当成普通文本。
 */
function boldItemLabel(item: string): string {
  const escapeHtml = (text: string) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // 承接词留在句首不加粗，其余部分再找可强调的短语
  const prefix = /^(?:此外|另外|同时|首先|其次|再者|并且|而且|然后)[，,]\s*/.exec(item);
  const head = prefix ? prefix[0] : "";
  const rest = item.slice(head.length);

  const bracket = /^【([^【】]{2,24})】/.exec(rest);
  if (bracket) {
    return `${head}<strong>${escapeHtml(bracket[0])}</strong>${rest.slice(bracket[0].length)}`;
  }
  const colon = /^([^，。；：,.;:（）()【】“”"]{2,18})[：:]/.exec(rest);
  if (colon) {
    return `${head}<strong>${escapeHtml(colon[1])}：</strong>${rest.slice(colon[0].length)}`;
  }
  // 条件短语内的中文引号可包含逗号（如「选择“是，内部专家”」），不能在此断开
  const condition = /^(如果|若|当|如)((?:“[^”]{0,18}”|[^，。；]){1,30})[，,]/.exec(rest);
  if (condition && condition[2] !== "适用") {
    return `${head}<strong>${escapeHtml(condition[1] + condition[2])}</strong>${rest.slice(condition[1].length + condition[2].length)}`;
  }
  const inner = /【([^【】]{2,24})】/.exec(rest);
  if (inner) {
    return `${head}${rest.replace(inner[0], `<strong>${escapeHtml(inner[0])}</strong>`)}`;
  }
  const phrase = /^([^，。；：,.;:（）()【】“”"]{2,18})[，,]/.exec(rest);
  if (phrase) {
    return `${head}<strong>${escapeHtml(phrase[1])}</strong>${rest.slice(phrase[0].length - 1)}`;
  }
  return item;
}

/** 单个段落（无换行）的结构化；返回 null 表示保持原样。 */
function structureParagraph(paragraph: string): string | null {
  const trimmed = paragraph.trim();
  if (trimmed.length < 80) return null;
  // 分号并列句，或句号分隔的多句长段落，才视为可拆分；避免把普通段落拆碎
  const semicolons = (trimmed.match(/；/g) ?? []).length;
  const periods = (trimmed.match(/。/g) ?? []).length;
  if (semicolons < 2 && periods < 4) return null;
  const segments = trimmed.split(/[；。]/).map((part) => part.trim()).filter(Boolean);
  if (segments.length < 4) return null;
  if (segments.filter((part) => part.length >= 6).length < Math.ceil(segments.length * 0.7)) return null;

  // 引导句通常以冒号结尾后直接接第一项（如「...需满足以下条件：第一项；...」），单独拆出
  let lead = "";
  const leadMatch = /^(.{2,40}?[：:])/.exec(segments[0]);
  if (leadMatch) {
    lead = leadMatch[1];
    const rest = segments[0].slice(lead.length).trim();
    if (rest) {
      segments[0] = rest;
    } else {
      segments.shift();
    }
  }
  const closer = /^(?:满足以上|以上条件|综上|由此可见|因此|最后|随后|完成后|在完成|完成以上|全部完成|通过以上)/;
  const tail: string[] = [];
  while (segments.length > 2 && closer.test(segments[segments.length - 1])) {
    tail.unshift(segments.pop()!);
  }
  if (segments.length < 2) return null;

  const list = segments.map((item, index) => `${index + 1}. ${boldItemLabel(item)}`).join("\n");
  const tailText = tail.join("；");
  return [lead, list, tailText ? (tailText.endsWith("。") ? tailText : `${tailText}。`) : ""]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * 无结构的回答逐段拆成编号列表并加粗引导短语，展示效果对齐 AI 总结；
 * 已含标题、列表、表格或代码的回答保持原样。
 */
function structurePlainAnswer(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length < 120) return text;
  if (trimmed.includes("```") || /(^|\n)\s*(#{1,6}\s|[-*+]\s|\d+[.)、]\s|\|)/.test(trimmed)) {
    return text;
  }
  const paragraphs = trimmed.split(/\n+/).map((part) => part.trim()).filter(Boolean);
  const structured = paragraphs.map((part) => structureParagraph(part) ?? part);
  if (structured.every((part, index) => part === paragraphs[index])) return text;
  return structured.join("\n\n");
}

function renderAssistant(message: ChatMessage): string {
  if (!message.content) return message.streaming ? "…" : "";
  return DOMPurify.sanitize(markdown.render(linkCitations(structurePlainAnswer(message.content))));
}

type PreviewBlock =
  | { kind: "label"; text: string }
  | { kind: "heading"; text: string }
  | { kind: "table"; header: string[]; rows: string[][] }
  | { kind: "list"; ordered: boolean; start: number; items: string[] }
  | { kind: "paragraph"; text: string };

const PREVIEW_BLOCK_TAGS = new Set([
  "P", "DIV", "CAPTION", "UL", "OL",
  "H1", "H2", "H3", "H4", "H5", "H6", "SECTION", "ARTICLE", "BLOCKQUOTE",
]);

const PREVIEW_BULLET = /^[-•·*●○◆▪]\s+(.+)$/;
const PREVIEW_ORDERED = /^(?:(\d{1,3})[.、)）]|[（(](\d{1,3})[）)])\s*(.+)$/;
const PREVIEW_CN_HEADING =
  /^(?:第[一二三四五六七八九十百零两\d]+[章节条部分篇]|[一二三四五六七八九十]+、|[（(][一二三四五六七八九十]+[）)])/;
const PREVIEW_DOTTED_HEADING = /^(?!.*\t)\d+(?:\.\d+)+[.、]?\s+\S/;
/** Excel 解析产出的 sheet 名行，仅这类行渲染为小标签。 */
const PREVIEW_SHEET_LABEL = /^(?:sheet|工作表)\s*\d*$/i;

/** markdown 标题与「第一章 / 一、/（一）/ 1.1」式标题行；普通编号行交给列表处理。 */
function headingLineText(line: string): string | null {
  const trimmed = line.trim();
  const markdown = /^#{1,6}\s+(.+)$/.exec(trimmed);
  if (markdown) return markdown[1].trim();
  if (PREVIEW_CN_HEADING.test(trimmed) || PREVIEW_DOTTED_HEADING.test(trimmed)) return trimmed;
  return null;
}

/** 独立成段的短行且无句末标点 → 视为小标题加粗。 */
function looksLikeHeading(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 24) return false;
  return !/[。！？；!?]/.test(trimmed);
}

/** 「a | b | c」或「| a | b | |」形式的表格行；普通句子里的单个竖线不会命中。 */
function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (trimmed.length > 2 && trimmed.startsWith("|") && trimmed.endsWith("|")) {
    return trimmed.slice(1, -1).split("|").map((cell) => cell.trim());
  }
  if (/ \| /.test(trimmed)) {
    return trimmed.split(/\s*\|\s*/).map((cell) => cell.trim());
  }
  return null;
}

/**
 * 纯文本分块：连续同列数的「单元格 | 单元格」行还原为表格；
 * 编号/项目符号行聚成列表；标题行加粗；其余按段落合并（保留原始换行）。
 */
function previewBlocksFromText(text: string): PreviewBlock[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: PreviewBlock[] = [];
  let paragraph: string[] = [];
  let activeList: { ordered: boolean; start: number; items: string[] } | null = null;

  const flushParagraph = () => {
    const merged = paragraph.join("\n").trim();
    paragraph = [];
    if (!merged) return;
    const parts = merged.split("\n");
    if (parts.length === 1 && looksLikeHeading(parts[0])) {
      blocks.push({ kind: "heading", text: parts[0].trim() });
    } else {
      blocks.push({ kind: "paragraph", text: merged });
    }
  };
  const flushList = () => {
    if (!activeList) return;
    blocks.push({ kind: "list", ordered: activeList.ordered, start: activeList.start, items: activeList.items });
    activeList = null;
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
  };

  let index = 0;
  let fence: string[] | null = null;
  while (index < lines.length) {
    const line = lines[index];
    if (line.trim().startsWith("```")) {
      if (fence) {
        const code = fence.join("\n").trim();
        fence = null;
        if (code) blocks.push({ kind: "paragraph", text: code });
      } else {
        flushAll();
        fence = [];
      }
      index += 1;
      continue;
    }
    if (fence) {
      fence.push(line);
      index += 1;
      continue;
    }
    if (!line.trim()) {
      flushAll();
      index += 1;
      continue;
    }

    const cells = splitTableRow(line);
    if (cells && cells.length >= 2) {
      const run: string[][] = [cells];
      let cursor = index + 1;
      while (cursor < lines.length) {
        const next = splitTableRow(lines[cursor]);
        if (!next) break;
        // markdown 表头分隔行（| --- | --- |）不参与渲染
        if (next.every((cell) => /^:?-{2,}:?$/.test(cell))) {
          cursor += 1;
          continue;
        }
        run.push(next);
        cursor += 1;
      }
      const counts = new Map<number, number>();
      run.forEach((row) => counts.set(row.length, (counts.get(row.length) ?? 0) + 1));
      const width = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
      if (width >= 2 && run.length >= 2) {
        flushAll();
        const normalized = run.map((row) => {
          const copy = row.slice(0, width);
          while (copy.length < width) copy.push("");
          return copy;
        });
        blocks.push({ kind: "table", header: normalized[0], rows: normalized.slice(1) });
        index = cursor;
        continue;
      }
    }

    const heading = headingLineText(line);
    if (heading) {
      flushAll();
      blocks.push({ kind: "heading", text: heading });
      index += 1;
      continue;
    }

    const bullet = PREVIEW_BULLET.exec(line.trim());
    const ordered = bullet ? null : PREVIEW_ORDERED.exec(line.trim());
    if (bullet || ordered) {
      flushParagraph();
      const isOrdered = !bullet;
      const start = ordered ? Number(ordered[1] ?? ordered[2]) : 1;
      if (!activeList || activeList.ordered !== isOrdered) {
        flushList();
        activeList = { ordered: isOrdered, start: Number.isNaN(start) ? 1 : start, items: [] };
      }
      activeList.items.push((bullet ? bullet[1] : ordered?.[3] ?? "").replace(/\s+/g, " ").trim());
      index += 1;
      continue;
    }

    flushList();
    paragraph.push(line);
    index += 1;
  }
  flushAll();
  if (fence) {
    const code = fence.join("\n").trim();
    if (code) blocks.push({ kind: "paragraph", text: code });
  }
  return blocks;
}

/** 内嵌 HTML 的 chunk（PDF/Word 表格）按文档顺序拆出真表格与文字。 */
function previewBlocksFromHtml(content: string): PreviewBlock[] {
  const doc = new DOMParser().parseFromString(content, "text/html");
  const blocks: PreviewBlock[] = [];
  let buffer = "";
  const flushText = () => {
    const text = buffer.replace(/\u00a0/g, " ").trim();
    buffer = "";
    if (text) blocks.push(...previewBlocksFromText(text));
  };
  const walk = (node: Node) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        buffer += child.textContent ?? "";
        return;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) return;
      const el = child as HTMLElement;
      if (el.tagName === "TABLE") {
        flushText();
        const caption = ((el as HTMLTableElement).caption?.textContent ?? "").replace(/\s+/g, " ").trim();
        if (caption && PREVIEW_SHEET_LABEL.test(caption)) {
          blocks.push({ kind: "label", text: caption });
        }
        const rows = [...el.querySelectorAll("tr")]
          .map((row) =>
            [...row.querySelectorAll("th, td")].map((cell) =>
              (cell.textContent ?? "").replace(/\s+/g, " ").trim(),
            ),
          )
          .filter((cells) => cells.some(Boolean));
        if (rows.length > 0) {
          const width = Math.max(...rows.map((cells) => cells.length));
          const normalized = rows.map((cells) => [...cells, ...Array(width - cells.length).fill("")]);
          blocks.push({ kind: "table", header: normalized[0], rows: normalized.slice(1) });
        }
        return;
      }
      if (el.tagName === "BR") {
        buffer += "\n";
        return;
      }
      if (el.tagName === "LI") {
        const parent = el.parentElement;
        let marker = "- ";
        if (parent && parent.tagName === "OL") {
          const siblings = Array.from(parent.children).filter(
            (node) => (node as HTMLElement).tagName === "LI",
          );
          marker = `${siblings.indexOf(el) + 1}. `;
        }
        buffer += `\n${marker}`;
        walk(el);
        buffer += "\n";
        return;
      }
      if (/^H[1-6]$/.test(el.tagName)) {
        buffer += "\n\n";
        walk(el);
        buffer += "\n\n";
        return;
      }
      walk(el);
      if (PREVIEW_BLOCK_TAGS.has(el.tagName)) buffer += "\n";
    });
  };
  walk(doc.body);
  flushText();
  return blocks;
}

const PREVIEW_HTML_SNIFF =
  /<(?:table|thead|tbody|tr|td|th|caption|p|div|br|ul|ol|li|h[1-6]|section|article|blockquote)\b[^>]*>/i;

/** 预览内容分块；紧邻表格上方的 sheet 名行渲染为小标签。任何解析异常都回退为纯文本段落，保证不倒界面。 */
function buildPreviewBlocks(content: string): PreviewBlock[] {
  if (!content.trim()) return [];
  try {
    const blocks = PREVIEW_HTML_SNIFF.test(content)
      ? previewBlocksFromHtml(content)
      : previewBlocksFromText(content);
    for (let i = 0; i + 1 < blocks.length; i += 1) {
      const block = blocks[i];
      const next = blocks[i + 1];
      if (
        (block.kind === "paragraph" || block.kind === "heading") &&
        next.kind === "table" &&
        !block.text.includes("\n") &&
        PREVIEW_SHEET_LABEL.test(block.text.trim())
      ) {
        blocks[i] = { kind: "label", text: block.text.trim() };
      }
    }
    return blocks;
  } catch {
    return [{ kind: "paragraph", text: content.trim() }];
  }
}

function formatTokens(value: number): string {
  return value.toLocaleString("en-US");
}

function formatElapsed(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${Math.floor(seconds / 60)}分${Math.round(seconds % 60)}秒`;
}

/** RAGFlow 1.0 的 reference 是 { "0": chunk, "1": chunk, ... } 的 Map；mock/旧版是 { chunks: [...] }。 */
function normalizeRefChunks(reference: unknown): RefChunk[] {
  if (!reference || typeof reference !== "object") return [];
  const record = reference as { chunks?: unknown } & Record<string, unknown>;
  if (Array.isArray(record.chunks)) return record.chunks as RefChunk[];
  return Object.values(record).filter(
    (value): value is RefChunk => !!value && typeof value === "object" && typeof (value as RefChunk).content === "string",
  );
}

async function readSse(body: ReadableStream<Uint8Array>, onData: (data: string) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      for (const line of block.split("\n")) {
        if (line.startsWith("data:")) {
          onData(line.slice(5).trim());
        }
      }
      boundary = buffer.indexOf("\n\n");
    }
  }
}

export function Widget({ variant = "floating" }: { variant?: "floating" | "page" }) {
  const isPage = variant === "page";
  const [open, setOpen] = useState(isPage);
  const [userId] = useIdentity();
  const showPanel = open;
  const [me, setMe] = useState<Me | null>(null);
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [sysId, setSysId] = useState("");
  const [projId, setProjId] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [filesOpen, setFilesOpen] = useState(false);
  const [activeFileDatasetId, setActiveFileDatasetId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newKbName, setNewKbName] = useState("");
  const [newKbScope, setNewKbScope] = useState<"" | "system" | "general" | "project">("");
  const [newKbProject, setNewKbProject] = useState("");
  const [newKbSettings, setNewKbSettings] = useState<CreateKbSettings>(DEFAULT_CREATE_SETTINGS);
  const [chatModels, setChatModels] = useState<ChatModels | null>(null);
  const [modelsError, setModelsError] = useState("");
  const [myProjects, setMyProjects] = useState<ProjectInfo[] | null>(null);
  const [projectsError, setProjectsError] = useState("");
  const [createBusy, setCreateBusy] = useState(false);
  const [documents, setDocuments] = useState<RemoteDocument[]>([]);
  const [docsLoading, setDocsLoading] = useState(false);
  const [docsError, setDocsError] = useState("");
  const [preview, setPreview] = useState<PreviewState | null>(null);
  // 引用截图（image_id）→ objectURL：img 无法带 X-User-Id，统一用 fetch 拉取后转 blob URL
  const [refImageUrls, setRefImageUrls] = useState<Record<string, string>>({});
  const refImagePending = useRef<Set<string>>(new Set());
  const refImageObjects = useRef<string[]>([]);
  const widgetAliveRef = useRef(true);
  const [pos, setPos] = useState<WidgetPos>(loadWidgetPos);
  const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight });
  const [dragging, setDragging] = useState(false);
  const [panelSize, setPanelSize] = useState<PanelSize | null>(loadPanelSize);
  const [sizing, setSizing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState<boolean>(loadSidebarOpen);
  const [sessionGroups, setSessionGroups] = useState<SessionGroup[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsError, setSessionsError] = useState("");
  const [currentSessionId, setCurrentSessionId] = useState("");
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string; datasetId: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startRight: number;
    startBottom: number;
    moved: boolean;
  } | null>(null);
  const resizeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startWidth: number;
    startHeight: number;
  } | null>(null);
  const panelSizeRef = useRef<PanelSize | null>(panelSize);
  // RAGFlow 会话：key = 身份 + 所选知识库，切换后重新开新会话
  const sessionRef = useRef<{ key: string; id: string } | null>(null);
  const suppressToggleRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const systemDatasets = useMemo(() => datasets.filter((dataset) => dataset.scope === "system"), [datasets]);
  const projectDatasets = useMemo(() => datasets.filter((dataset) => dataset.scope !== "system"), [datasets]);
  const selectedDatasets = useMemo(
    () => datasets.filter((dataset) => dataset.id === sysId || dataset.id === projId),
    [datasets, sysId, projId],
  );
  const selectedIds = useMemo(() => selectedDatasets.map((dataset) => dataset.id), [selectedDatasets]);
  const sessionCount = useMemo(
    () => sessionGroups.reduce((total, group) => total + group.sessions.length, 0),
    [sessionGroups],
  );
  const canUploadAny = datasets.some((dataset) => dataset.canUpload);
  const isAdmin = me?.role === "KB_ADMIN";
  const activeFileDataset = selectedDatasets.find((dataset) => dataset.id === activeFileDatasetId) ?? null;

  useEffect(() => {
    if (!showPanel) return;
    let cancelled = false;
    setNotice("");
    (async () => {
      try {
        const headers = { "X-User-Id": userId };
        const [meRes, dsRes] = await Promise.all([
          fetch("/api/me", { headers }),
          fetch("/api/datasets", { headers }),
        ]);
        if (!meRes.ok) {
          const detail = await meRes.json().catch(() => null);
          throw new Error(detail?.message ?? `身份接口返回 ${meRes.status}`);
        }
        if (!dsRes.ok) {
          const detail = await dsRes.json().catch(() => null);
          throw new Error(detail?.message ?? `知识库接口返回 ${dsRes.status}`);
        }
        const meData = (await meRes.json()) as Me;
        const dsData = (await dsRes.json()) as { datasets: Dataset[] };
        if (cancelled) return;
        setMe(meData);
        setDatasets(dsData.datasets);
        const sysList = dsData.datasets.filter((dataset) => dataset.scope === "system");
        const projList = dsData.datasets.filter((dataset) => dataset.scope !== "system");
        setSysId((prev) => {
          if (sysList.some((dataset) => dataset.id === prev)) return prev;
          return sysList[0]?.id ?? "";
        });
        setProjId((prev) => {
          if (projList.some((dataset) => dataset.id === prev)) return prev;
          return sysList.length === 0 ? projList[0]?.id ?? "" : "";
        });
      } catch (error) {
        if (!cancelled) {
          setMe(null);
          setDatasets([]);
          setNotice(error instanceof Error ? error.message : "加载失败，请确认 server 已启动");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showPanel, userId]);

  // 建库表单打开时按需拉取模型列表和当前用户的项目成员列表
  useEffect(() => {
    if (!createOpen || !isAdmin) return;
    let cancelled = false;
    setModelsError("");
    setProjectsError("");
    (async () => {
      const headers = { "X-User-Id": userId };
      const [modelsRes, projectsRes] = await Promise.allSettled([
        fetch("/api/datasets/chat-models", { headers }),
        fetch("/api/datasets/projects/mine", { headers }),
      ]);
      if (cancelled) return;
      if (modelsRes.status === "fulfilled" && modelsRes.value.ok) {
        const payload = await modelsRes.value.json().catch(() => null);
        if (!cancelled) {
          setChatModels({
            chatModels: (payload?.chatModels ?? []) as ModelInfo[],
            rerankModels: (payload?.rerankModels ?? []) as ModelInfo[],
          });
        }
      } else {
        const detail = modelsRes.status === "fulfilled"
          ? await modelsRes.value.json().catch(() => null)
          : null;
        const status = modelsRes.status === "fulfilled" ? modelsRes.value.status : "";
        if (!cancelled) setModelsError(detail?.message ?? `模型列表接口返回 ${status}`);
      }
      if (projectsRes.status === "fulfilled" && projectsRes.value.ok) {
        const payload = await projectsRes.value.json().catch(() => null);
        if (!cancelled) setMyProjects((payload?.projects ?? []) as ProjectInfo[]);
      } else {
        const detail = projectsRes.status === "fulfilled"
          ? await projectsRes.value.json().catch(() => null)
          : null;
        const status = projectsRes.status === "fulfilled" ? projectsRes.value.status : "";
        if (!cancelled) {
          setMyProjects([]);
          setProjectsError(detail?.message ?? `项目列表接口返回 ${status}`);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [createOpen, isAdmin, userId]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages]);

  useEffect(() => {
    const onResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
      setPos((current) => clampWidgetPos(current.right, current.bottom));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!showPanel) setPreview(null);
  }, [showPanel]);

  useEffect(() => {
    if (!canUploadAny) {
      setFilesOpen(false);
    }
  }, [canUploadAny]);

  useEffect(() => {
    setActiveFileDatasetId((prev) => {
      if (prev && selectedDatasets.some((dataset) => dataset.id === prev)) return prev;
      const withUpload = selectedDatasets.find((dataset) => dataset.canUpload);
      return withUpload?.id ?? selectedDatasets[0]?.id ?? null;
    });
  }, [selectedDatasets]);

  const loadDocuments = useCallback(
    async (datasetId: string) => {
      setDocsLoading(true);
      setDocsError("");
      try {
        const response = await fetch(`/api/datasets/${datasetId}/documents`, {
          headers: { "X-User-Id": userId },
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(payload?.message ?? `文档接口返回 ${response.status}`);
        }
        setDocuments((payload?.documents ?? []) as RemoteDocument[]);
      } catch (error) {
        setDocuments([]);
        setDocsError(error instanceof Error ? error.message : "加载文档失败");
      } finally {
        setDocsLoading(false);
      }
    },
    [userId],
  );

  useEffect(() => {
    if (filesOpen && activeFileDatasetId) {
      void loadDocuments(activeFileDatasetId);
    }
  }, [filesOpen, activeFileDatasetId, loadDocuments]);

  const loadSessionGroups = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const response = await fetch("/api/sessions/grouped", { headers: { "X-User-Id": userId } });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.message ?? `历史会话接口返回 ${response.status}`);
      }
      const groups = Array.isArray(payload?.groups) ? (payload.groups as SessionGroup[]) : [];
      setSessionGroups(
        groups
          .map((group) => ({
            datasetId: group.datasetId || "",
            datasetName: group.datasetName || group.datasetId || "",
            sessions: Array.isArray(group.sessions) ? group.sessions : [],
          }))
          .filter((group) => group.datasetId && group.sessions.length > 0)
          .sort((a, b) => (b.sessions[0]?.updateTime ?? 0) - (a.sessions[0]?.updateTime ?? 0)),
      );
      setSessionsError("");
    } catch (error) {
      setSessionsError(error instanceof Error ? error.message : "历史会话获取失败");
    } finally {
      setSessionsLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    if (showPanel && historyOpen) {
      void loadSessionGroups();
    }
  }, [showPanel, historyOpen, loadSessionGroups]);

  /** 用当前登录身份拉取引用截图，转 objectURL 供缩略图/预览展示（API Key 不下发浏览器）。 */
  const ensureRefImages = useCallback(
    (chunks: RefChunk[]) => {
      for (const chunk of chunks) {
        const documentId = chunk.document_id;
        const imageId = chunk.image_id;
        if (!documentId || !imageId) continue;
        const key = `${documentId}|${imageId}`;
        if (refImagePending.current.has(key)) continue;
        refImagePending.current.add(key);
        void fetch(`/api/kb/images/${encodeURIComponent(documentId)}/${encodeURIComponent(imageId)}`, {
          headers: { "X-User-Id": userId },
        })
          .then(async (response) => {
            if (!response.ok) throw new Error(`图片接口返回 ${response.status}`);
            const blob = await response.blob();
            if (!blob.type.startsWith("image/")) throw new Error("返回内容不是图片");
            const url = URL.createObjectURL(blob);
            refImageObjects.current.push(url);
            if (widgetAliveRef.current) {
              setRefImageUrls((prev) => ({ ...prev, [key]: url }));
            } else {
              URL.revokeObjectURL(url);
            }
          })
          .catch(() => {
            // 失败时保留占位文案，不影响引用区其他信息展示
          });
      }
    },
    [userId],
  );

  useEffect(() => {
    for (const message of messages) {
      if (message.refs.length > 0) ensureRefImages(message.refs);
    }
  }, [messages, ensureRefImages]);

  useEffect(() => {
    widgetAliveRef.current = true;
    return () => {
      widgetAliveRef.current = false;
      for (const url of refImageObjects.current) URL.revokeObjectURL(url);
      refImageObjects.current = [];
    };
  }, []);

  const sessionKeyFor = useCallback(
    (ids: string[]) => `${userId}|${[...ids].sort().join(",")}`,
    [userId],
  );

  const send = async () => {
    const question = input.trim();
    if (!question || busy) return;
    if (selectedIds.length === 0) {
      setNotice("请先选择至少一个知识库");
      return;
    }
    // 多轮上下文由 RAGFlow 会话维护：首轮不传 sessionId（服务端自动建会话），后续复用同一会话
    const sessionKey = sessionKeyFor(selectedIds);
    const sessionId = sessionRef.current?.key === sessionKey ? sessionRef.current.id : undefined;
    const userMessage: ChatMessage = { id: ++messageSeq, role: "user", content: question, refs: [] };
    const assistantId = ++messageSeq;
    setMessages((prev) => [
      ...prev,
      userMessage,
      { id: assistantId, role: "assistant", content: "", refs: [], streaming: true },
    ]);
    setInput("");
    setBusy(true);
    setNotice("");
    const patch = (updater: (message: ChatMessage) => ChatMessage) => {
      setMessages((prev) => prev.map((message) => (message.id === assistantId ? updater(message) : message)));
    };
    const startedAt = performance.now();
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-User-Id": userId },
        body: JSON.stringify({ question, datasetIds: selectedIds, sessionId }),
      });
      if (!response.ok || !response.body) {
        const detail = await response.json().catch(() => null);
        throw new Error(detail?.message ?? `对话接口返回 ${response.status}`);
      }
      await readSse(response.body, (data) => {
        if (data === "[DONE]") return;
        let node: {
          code?: number;
          message?: string;
          session_id?: string;
          usage?: TokenUsage;
          elapsed_ms?: number;
          data?:
            | {
                answer?: string;
                final?: boolean;
                reference?: unknown;
                session_id?: string;
                usage?: TokenUsage;
                elapsed_ms?: number;
              }
            | boolean;
          choices?: Array<{
            delta?: { content?: string; reference?: unknown };
            message?: { reference?: unknown };
          }>;
          reference?: unknown;
        };
        try {
          node = JSON.parse(data);
        } catch {
          return;
        }
        // RAGFlow 原生补全格式：answer 为增量，final 块携带全文与引用（替换而非拼接，避免重复）
        if (typeof node.code === "number") {
          if (node.code !== 0) {
            const text = node.message || `RAGFlow 返回错误码 ${node.code}`;
            patch((message) => ({
              ...message,
              error: true,
              content: message.content || `[出错] ${text}`,
            }));
            return;
          }
          const payload = typeof node.data === "object" && node.data !== null ? node.data : null;
          if (!payload) return; // data 为 true 时是流结束标记
          const sid = payload.session_id ?? node.session_id;
          if (sid) {
            sessionRef.current = { key: sessionKey, id: sid };
            setCurrentSessionId(sid);
          }
          const answer = payload.answer;
          if (typeof answer === "string" && answer.length > 0) {
            patch((message) => ({
              ...message,
              content: payload.final === true ? answer : message.content + answer,
            }));
          }
          if (payload.final === true && (payload.usage || typeof payload.elapsed_ms === "number")) {
            patch((message) => ({
              ...message,
              usage: payload.usage ?? message.usage,
              elapsedMs: typeof payload.elapsed_ms === "number" ? payload.elapsed_ms : message.elapsedMs,
            }));
          }
          const nativeChunks = normalizeRefChunks(payload.reference);
          if (nativeChunks.length > 0) {
            patch((message) => ({ ...message, refs: mergeRefs(message.refs, nativeChunks) }));
          }
          return;
        }
        // mock / OpenAI 兼容格式
        const choice = node.choices?.[0];
        const delta = choice?.delta?.content;
        if (typeof delta === "string" && delta.length > 0) {
          patch((message) => ({ ...message, content: message.content + delta }));
        }
        if (node.session_id) {
          sessionRef.current = { key: sessionKey, id: node.session_id };
          setCurrentSessionId(node.session_id);
        }
        if (node.usage || typeof node.elapsed_ms === "number") {
          patch((message) => ({
            ...message,
            usage: node.usage ?? message.usage,
            elapsedMs: typeof node.elapsed_ms === "number" ? node.elapsed_ms : message.elapsedMs,
          }));
        }
        const chunks = normalizeRefChunks(
          choice?.delta?.reference ?? choice?.message?.reference ?? node.reference,
        );
        if (chunks.length > 0) {
          patch((message) => ({ ...message, refs: mergeRefs(message.refs, chunks) }));
        }
      });
      patch((message) => ({
        ...message,
        streaming: false,
        elapsedMs: message.elapsedMs ?? Math.round(performance.now() - startedAt),
      }));
    } catch (error) {
      const text = error instanceof Error ? error.message : "请求失败";
      patch((message) => ({
        ...message,
        streaming: false,
        error: true,
        content: message.content || `[出错] ${text}`,
      }));
    } finally {
      setBusy(false);
      if (historyOpen) {
        void loadSessionGroups();
      }
    }
  };

  const uploadFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !activeFileDataset) return;
    if (!activeFileDataset.canUpload) {
      setNotice("当前知识库不支持上传");
      return;
    }
    setNotice(`正在上传到「${activeFileDataset.name}」…`);
    try {
      const form = new FormData();
      form.append("file", file);
      const response = await fetch(`/api/datasets/${activeFileDataset.id}/documents`, {
        method: "POST",
        headers: { "X-User-Id": userId },
        body: form,
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.message ?? `上传失败 HTTP ${response.status}`);
      }
      const documentId = payload?.data?.[0]?.id as string | undefined;
      if (documentId) {
        await fetch(`/api/datasets/${activeFileDataset.id}/parse`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-User-Id": userId },
          body: JSON.stringify({ documentIds: [documentId] }),
        });
      }
      await loadDocuments(activeFileDataset.id);
      setNotice(`已上传并触发解析：${file.name}`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "上传失败");
    }
  };

  const patchKbSettings = (patch: Partial<CreateKbSettings>) => {
    setNewKbSettings((prev) => ({ ...prev, ...patch }));
  };

  const resetCreateForm = () => {
    setCreateOpen(false);
    setNewKbName("");
    setNewKbScope("");
    setNewKbProject("");
    setNewKbSettings(DEFAULT_CREATE_SETTINGS);
  };

  const createKb = async () => {
    const name = newKbName.trim();
    if (!name || !newKbScope || createBusy) return;
    if (newKbScope === "project" && !newKbProject) return;
    const chatSettings = toChatSettingsPayload(newKbSettings);
    setCreateBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/datasets", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-User-Id": userId },
        body: JSON.stringify({
          name,
          scope: newKbScope,
          projectCode: newKbScope === "project" ? newKbProject : undefined,
          chatSettings,
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.message ?? `新建知识库失败 HTTP ${response.status}`);
      }
      const created = payload?.dataset as Dataset | undefined;
      const listRes = await fetch("/api/datasets", { headers: { "X-User-Id": userId } });
      const listPayload = await listRes.json().catch(() => null);
      if (listRes.ok) {
        setDatasets((listPayload?.datasets ?? []) as Dataset[]);
      }
      if (created) {
        if (created.scope === "system") {
          setSysId(created.id);
        } else {
          setProjId(created.id);
        }
        setFilesOpen(true);
        setActiveFileDatasetId(created.id);
      }
      resetCreateForm();
      setNotice(`已创建知识库「${name}」及对话助手`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "新建知识库失败");
    } finally {
      setCreateBusy(false);
    }
  };

  const startNewSession = () => {
    if (busy) return;
    sessionRef.current = null;
    setCurrentSessionId("");
    setMessages([]);
    setNotice("");
    setPreview(null);
  };

  /** 打开历史会话：切换到会话所属知识库，带入历史消息并恢复 sessionId，后续提问延续该会话上下文 */
  const openSession = (session: SessionItem, group: SessionGroup) => {
    if (busy) return;
    const storedIds =
      Array.isArray(session.datasetIds) && session.datasetIds.length > 0
        ? session.datasetIds
        : [group.datasetId];
    let ids = storedIds.filter((id) => datasets.some((dataset) => dataset.id === id));
    if (ids.length === 0 && datasets.some((dataset) => dataset.id === group.datasetId)) {
      ids = [group.datasetId];
    }
    const systemId = ids.find((id) => datasets.find((dataset) => dataset.id === id)?.scope === "system") ?? "";
    const projectId = ids.find((id) => datasets.find((dataset) => dataset.id === id)?.scope !== "system") ?? "";
    setSysId(systemId);
    setProjId(projectId);
    sessionRef.current = ids.length > 0 ? { key: sessionKeyFor(ids), id: session.id } : null;
    setCurrentSessionId(session.id);
    setMessages(
      (session.messages ?? []).map((message) => ({
        id: ++messageSeq,
        role: message.role === "assistant" ? "assistant" : "user",
        content: message.content ?? "",
        refs: Array.isArray(message.refs) ? message.refs : [],
      })),
    );
    setNotice("");
    setPreview(null);
    setPendingDelete(null);
  };

  const expandPanelForSidebar = () => {
    if (panelWidth >= SIDEBAR_PANEL_WIDTH) return;
    const width = Math.min(SIDEBAR_PANEL_WIDTH, maxPanelWidth);
    if (width <= panelWidth) return;
    setPanelSize({ width, height: panelHeight });
  };

  const toggleHistory = () => {
    const next = !historyOpen;
    setHistoryOpen(next);
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0");
    } catch {
      /* 忽略存储失败 */
    }
    if (next) {
      expandPanelForSidebar();
    }
  };

  const askRemoveSession = (session: SessionItem, datasetId: string) => {
    if (busy || deleting) return;
    setPendingDelete({ id: session.id, name: session.name, datasetId });
  };

  const confirmRemoveSession = async () => {
    const target = pendingDelete;
    if (!target || deleting) return;
    setDeleting(true);
    try {
      const response = await fetch("/api/sessions", {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "X-User-Id": userId },
        body: JSON.stringify({ datasetId: target.datasetId, sessionId: target.id }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.message ?? `删除接口返回 ${response.status}`);
      }
      setSessionGroups((prev) =>
        prev
          .map((group) => ({
            ...group,
            sessions: group.sessions.filter(
              (item) => !(item.id === target.id && group.datasetId === target.datasetId),
            ),
          }))
          .filter((group) => group.sessions.length > 0),
      );
      setSessionsError("");
      if (currentSessionId === target.id) {
        sessionRef.current = null;
        setCurrentSessionId("");
        setMessages([]);
      }
      setPendingDelete(null);
    } catch (error) {
      setPendingDelete(null);
      setSessionsError(error instanceof Error ? error.message : "删除会话失败");
    } finally {
      setDeleting(false);
    }
  };

  const previewChunk = preview ? preview.items[preview.index]?.chunk ?? null : null;
  const previewImageUrl = previewChunk ? refImageUrls[refImageKey(previewChunk)] ?? "" : "";
  const previewBlocks = useMemo(
    () => buildPreviewBlocks(previewChunk?.content ?? ""),
    [previewChunk],
  );

  const openRefPreview = (message: ChatMessage, group: RefGroup, itemIndex = 0) => {
    if (!group || group.items.length === 0) return;
    setPreview({
      messageId: message.id,
      groupKey: group.key,
      items: group.items,
      index: Math.max(0, Math.min(itemIndex, group.items.length - 1)),
    });
  };

  const stepPreview = (delta: number) => {
    setPreview((current) =>
      current
        ? { ...current, index: (current.index + delta + current.items.length) % current.items.length }
        : current,
    );
  };

  /** 点击回答正文中的引用角标，定位到所在文件组内对应片段的预览（[ID:n] 为 0 基）。 */
  const onAssistantClick = (event: ReactMouseEvent<HTMLDivElement>, message: ChatMessage) => {
    const target = (event.target as HTMLElement).closest(".kb-cite") as HTMLElement | null;
    if (!target) return;
    const id = Number(target.dataset.cite);
    for (const group of refGroups(message)) {
      const index = group.items.findIndex((card) => card.id === id);
      if (index >= 0) {
        openRefPreview(message, group, index);
        return;
      }
    }
  };

  const defaultPanelWidth = historyOpen ? (filesOpen ? 936 : 640) : filesOpen ? 740 : 400;
  const minPanelWidth = historyOpen ? 480 : 280;
  const spaceLeft = viewport.width - pos.right - WIDGET_MARGIN;
  const spaceRight = pos.right + LAUNCHER_SIZE - WIDGET_MARGIN;
  const maxPanelWidth = Math.max(280, Math.min(viewport.width - 48, Math.max(spaceLeft, spaceRight)));
  const panelWidth = Math.max(
    Math.min(minPanelWidth, maxPanelWidth),
    Math.min(panelSize?.width ?? defaultPanelWidth, maxPanelWidth),
  );
  const panelAlignLeft = spaceLeft < panelWidth && spaceRight > spaceLeft;
  const spaceAbove = viewport.height - pos.bottom - PANEL_GAP - WIDGET_MARGIN;
  const spaceBelow = pos.bottom - WIDGET_MARGIN - 16;
  const wantPanelHeight = panelSize?.height ?? 620;
  const panelBelow = spaceAbove < Math.min(wantPanelHeight, viewport.height - 120) && spaceBelow > spaceAbove;
  const maxPanelHeight = Math.max(260, panelBelow ? spaceBelow : spaceAbove);
  const panelHeight = Math.max(260, Math.min(wantPanelHeight, maxPanelHeight));
  const resizeCorner = `${panelBelow ? "bottom" : "top"}-${panelAlignLeft ? "right" : "left"}`;

  const onLauncherPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    suppressToggleRef.current = false;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startRight: pos.right,
      startBottom: pos.bottom,
      moved: false,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* 指针已失效时忽略 */
    }
  };

  const onLauncherPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 5) return;
      drag.moved = true;
      suppressToggleRef.current = true;
      setDragging(true);
      setOpen(false);
      setPreview(null);
    }
    setPos(clampWidgetPos(drag.startRight - dx, drag.startBottom - dy));
  };

  const onLauncherPointerEnd = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      /* 指针已失效时忽略 */
    }
    if (drag.moved) {
      try {
        localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(pos));
      } catch {
        /* 忽略存储失败 */
      }
    }
  };

  const onResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    resizeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startWidth: panelWidth,
      startHeight: panelHeight,
    };
    setSizing(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* 指针已失效时忽略 */
    }
  };

  const onResizePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = resizeRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    const width = Math.min(maxPanelWidth, Math.max(minPanelWidth, drag.startWidth + (panelAlignLeft ? dx : -dx)));
    const height = Math.min(maxPanelHeight, Math.max(260, drag.startHeight + (panelBelow ? dy : -dy)));
    const next = { width, height };
    panelSizeRef.current = next;
    setPanelSize(next);
  };

  const onResizePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = resizeRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    resizeRef.current = null;
    setSizing(false);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      /* 指针已失效时忽略 */
    }
    if (panelSizeRef.current) {
      try {
        localStorage.setItem(PANEL_SIZE_STORAGE_KEY, JSON.stringify(panelSizeRef.current));
      } catch {
        /* 忽略存储失败 */
      }
    }
  };

  const launcherButton = (
    <button
      className={`kb-launcher${open ? " kb-launcher-open" : ""}${dragging ? " kb-launcher-dragging" : ""}`}
      onClick={() => {
        if (suppressToggleRef.current) {
          suppressToggleRef.current = false;
          return;
        }
        setOpen((value) => !value);
      }}
      onPointerDown={onLauncherPointerDown}
      onPointerMove={onLauncherPointerMove}
      onPointerUp={onLauncherPointerEnd}
      onPointerCancel={onLauncherPointerEnd}
      aria-label={open ? "收起知识库助手" : "打开知识库助手"}
      title="点击打开，按住可拖动"
    >
      {open ? (
        <span className="kb-launcher-x" aria-hidden="true">
          ×
        </span>
      ) : (
        <Mascot />
      )}
    </button>
  );

  return (
    <>
    <div
      className={isPage ? "kb-widget-stage" : "kb-widget"}
      style={isPage ? undefined : { right: pos.right, bottom: pos.bottom }}
    >
      {showPanel && (
        <section
          className={`kb-panel${filesOpen ? " kb-panel-wide" : ""}${sizing ? " kb-panel-resizing" : ""}${isPage ? " kb-panel-page" : ""}`}
          style={
            isPage
              ? undefined
              : {
                  width: panelWidth,
                  height: panelHeight,
                  left: panelAlignLeft ? 0 : "auto",
                  right: panelAlignLeft ? "auto" : 0,
                  top: panelBelow ? PANEL_GAP : "auto",
                  bottom: panelBelow ? "auto" : PANEL_GAP,
                }
          }
          aria-label="知识库助手"
        >
          {!isPage && (
            <div
              className={`kb-resize-handle kb-resize-${resizeCorner}`}
              role="separator"
              aria-label="拖动调整面板大小"
              title="拖动调整面板大小"
              onPointerDown={onResizePointerDown}
              onPointerMove={onResizePointerMove}
              onPointerUp={onResizePointerEnd}
              onPointerCancel={onResizePointerEnd}
            />
          )}
          <header className="kb-panel-header">
            <span className="kb-avatar">
              <Mascot />
            </span>
            <div className="kb-title">
              <span className="kb-title-main">知识库助手</span>
              <span className="kb-title-sub">
                {me ? `${me.displayName} · ${ROLE_LABEL[me.role] ?? me.role}` : "连接中…"}
              </span>
            </div>
            <button
              className={`kb-head-btn${historyOpen ? " kb-head-btn-active" : ""}`}
              title="历史会话"
              aria-label="历史会话"
              onClick={toggleHistory}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 3v5h5" />
                <path d="M3.05 13A9 9 0 1 0 6 5.3L3 8" />
                <path d="M12 7v5l4 2" />
              </svg>
            </button>
            <button className="kb-head-btn" title="新对话" aria-label="新对话" onClick={startNewSession}>
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
            {canUploadAny && (
              <button
                className={`kb-files-toggle${filesOpen ? " kb-files-toggle-active" : ""}`}
                onClick={() => setFilesOpen((value) => !value)}
              >
                文件
              </button>
            )}
            {isAdmin && (
              <a className="kb-admin-link" href="#/admin" title="打开权限配置">
                权限配置
              </a>
            )}
            {!isPage && (
              <button className="kb-panel-close" onClick={() => setOpen(false)} aria-label="收起">
                ×
              </button>
            )}
          </header>

          <div className="kb-body">
            {historyOpen && (
              <aside className="kb-sidebar" aria-label="历史会话">
                <div className="kb-sidebar-head">
                  <span>历史会话</span>
                  {sessionCount > 0 && <span className="kb-sidebar-count">{sessionCount} 条</span>}
                </div>
                {sessionsLoading ? (
                  <div className="kb-sidebar-empty">加载中…</div>
                ) : sessionsError ? (
                  <div className="kb-sidebar-empty">{sessionsError}</div>
                ) : sessionGroups.length === 0 ? (
                  <div className="kb-sidebar-empty">暂无历史会话，提问后会自动保存</div>
                ) : (
                  <div className="kb-sidebar-list">
                    {sessionGroups.map((group) => (
                      <div key={group.datasetId} className="kb-sidebar-group">
                        <div className="kb-sidebar-group-head" title={group.datasetName}>
                          <svg
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                          </svg>
                          <span className="kb-sidebar-group-name">{group.datasetName}</span>
                          <span className="kb-sidebar-group-count">{group.sessions.length}</span>
                        </div>
                        {group.sessions.map((session) => (
                          <div
                            key={session.id}
                            className={`kb-sidebar-item${session.id === currentSessionId ? " kb-sidebar-item-active" : ""}`}
                          >
                            <button
                              className="kb-sidebar-item-main"
                              title={session.name || "未命名会话"}
                              onClick={() => openSession(session, group)}
                            >
                              <span className="kb-sidebar-item-name">{session.name || "未命名会话"}</span>
                              <span className="kb-sidebar-item-time">{formatSessionTime(session.updateTime)}</span>
                            </button>
                            <button
                              className="kb-sidebar-item-del"
                              title="删除该会话"
                              aria-label="删除该会话"
                              onClick={(event) => {
                                event.stopPropagation();
                                askRemoveSession(session, group.datasetId);
                              }}
                            >
                              <svg
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="M3 6h18" />
                                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                                <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                                <line x1="10" y1="11" x2="10" y2="17" />
                                <line x1="14" y1="11" x2="14" y2="17" />
                              </svg>
                            </button>
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </aside>
            )}

            <div className="kb-chat-col">
              <div className="kb-kb-bar" role="group" aria-label="选择知识库">
                <label className="kb-select-group">
                  <span className="kb-scope kb-scope-system">系统</span>
                  <select
                    className="kb-select"
                    value={sysId}
                    onChange={(event) => setSysId(event.target.value)}
                    aria-label="系统级知识库"
                  >
                    <option value="">不选择</option>
                    {systemDatasets.map((dataset) => (
                      <option key={dataset.id} value={dataset.id}>
                        {dataset.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="kb-select-group">
                  <span className="kb-scope kb-scope-project">项目</span>
                  <select
                    className="kb-select"
                    value={projId}
                    onChange={(event) => setProjId(event.target.value)}
                    aria-label="项目级知识库"
                  >
                    <option value="">不选择</option>
                    {projectDatasets.map((dataset) => (
                      <option key={dataset.id} value={dataset.id}>
                        {dataset.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="kb-messages" ref={listRef}>
                {messages.length === 0 && (
                  <div className="kb-empty">
                    <p>选好知识库后直接提问。</p>
                    <p className="kb-empty-hint">系统级库全员可见，项目级库按用户组授权；上传能力由角色决定。</p>
                  </div>
                )}
                {messages.map((message) => {
                  const cards = refCards(message);
                  const groups = refGroups(message);
                  return (
                    <div key={message.id} className={`kb-msg kb-msg-${message.role}`}>
                      <div className={`kb-bubble${message.error ? " kb-bubble-error" : ""}`}>
                        {message.role === "assistant" && !message.error ? (
                          <>
                            <div
                              className="kb-md"
                              onClick={(event) => onAssistantClick(event, message)}
                              dangerouslySetInnerHTML={{ __html: renderAssistant(message) }}
                            />
                            {message.streaming && <span className="kb-cursor" aria-hidden="true" />}
                          </>
                        ) : (
                          <>
                            {message.content || (message.streaming ? "…" : "")}
                            {message.streaming && <span className="kb-cursor" aria-hidden="true" />}
                          </>
                        )}
                      </div>
                      {!message.error && cards.length > 0 && (
                        <div className="kb-refs">
                          <div className="kb-refs-head">
                            <span className="kb-refs-title">引用来源</span>
                            <span className="kb-refs-count">
                              {cards.length} 处引用 · {refDocCount(cards)} 个文件
                            </span>
                          </div>
                          <div className="kb-refs-strip">
                            {groups.map((group) => (
                              <button
                                key={`${message.id}-${group.key}`}
                                className={`kb-ref-card${preview?.messageId === message.id && preview.groupKey === group.key ? " kb-ref-card-active" : ""}`}
                                title={`查看引用 [${group.cites.join("][")}]：${refDocName(group.thumb.chunk)}`}
                                onClick={() => openRefPreview(message, group)}
                              >
                                <span className="kb-ref-thumb">
                                  {refImageUrls[refImageKey(group.thumb.chunk)] ? (
                                    <img
                                      src={refImageUrls[refImageKey(group.thumb.chunk)]}
                                      alt={`${refDocName(group.thumb.chunk)} 引用截图`}
                                      loading="lazy"
                                    />
                                  ) : (
                                    <span className="kb-ref-thumb-fallback">{refKindLabel(group.thumb.chunk)}</span>
                                  )}
                                  <span className="kb-ref-badges">
                                    {group.cites.map((cite) => (
                                      <span key={cite} className="kb-ref-badge">
                                        {cite}
                                      </span>
                                    ))}
                                  </span>
                                </span>
                                <span className="kb-ref-name" title={refDocName(group.thumb.chunk)}>
                                  {refDocName(group.thumb.chunk)}
                                </span>
                                <span className="kb-ref-meta">
                                  {group.items.length > 1
                                    ? `${group.items.length} 处引用`
                                    : refPage(group.thumb.chunk) !== null
                                      ? `第 ${refPage(group.thumb.chunk)} 页`
                                      : refKindLabel(group.thumb.chunk)}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {message.role === "assistant" &&
                        !message.error &&
                        !message.streaming &&
                        (message.usage || message.elapsedMs) && (
                          <div className="kb-usage">
                            {message.usage
                              ? `消耗 ${formatTokens(message.usage.total_tokens ?? 0)} tokens（输入 ${formatTokens(message.usage.prompt_tokens ?? 0)}，输出 ${formatTokens(message.usage.completion_tokens ?? 0)}）`
                              : ""}
                            {message.usage && message.elapsedMs ? " · " : ""}
                            {message.elapsedMs ? `耗时 ${formatElapsed(message.elapsedMs)}` : ""}
                          </div>
                        )}
                    </div>
                  );
                })}
              </div>

              {notice && <div className="kb-notice">{notice}</div>}

              <div className="kb-input-row">
                <textarea
                  className="kb-input"
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void send();
                    }
                  }}
                  placeholder="输入问题，Enter 发送"
                  rows={1}
                />
                <button className="kb-send" onClick={() => void send()} disabled={busy || !input.trim()}>
                  发送
                </button>
              </div>
            </div>

            {filesOpen && (
              <aside className="kb-files" aria-label="知识库文件">
                <div className="kb-files-header">
                  <span>知识库文件</span>
                  <span className="kb-files-header-actions">
                    {isAdmin && !createOpen && (
                      <button className="kb-files-new" onClick={() => setCreateOpen(true)}>
                        ＋ 新建知识库
                      </button>
                    )}
                    <button className="kb-files-close" onClick={() => setFilesOpen(false)} aria-label="关闭文件面板">
                      ×
                    </button>
                  </span>
                </div>
                {isAdmin && createOpen && (
                  <div className="kb-create-form">
                    <div className="kb-create-field">
                      <label htmlFor="kb-create-name">知识库名称</label>
                      <input
                        id="kb-create-name"
                        className="kb-create-input"
                        value={newKbName}
                        onChange={(event) => setNewKbName(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            void createKb();
                          }
                        }}
                        placeholder="例如：审计制度库"
                      />
                    </div>
                    <div className="kb-create-field">
                      <label htmlFor="kb-create-scope">知识库级别</label>
                      <select
                        id="kb-create-scope"
                        value={newKbScope}
                        onChange={(event) => {
                          const value = event.target.value as "" | "system" | "general" | "project";
                          setNewKbScope(value);
                          if (value !== "project") setNewKbProject("");
                        }}
                      >
                        <option value="" disabled>请选择级别</option>
                        <option value="system">系统 · 全员可见</option>
                        <option value="general">普通 · 按授权访问</option>
                        <option value="project">项目 · 仅授权组可见</option>
                      </select>
                      <span className="kb-create-hint">系统级对全员开放只读；普通 / 项目级仅授权成员可用。创建后可在权限配置中调整。</span>
                    </div>
                    {newKbScope === "general" && (
                      <div className="kb-create-field">
                        <span className="kb-create-hint">
                          普通级不绑定项目；创建后可在「权限配置」中授权权限组或指定人员访问，默认仅管理员可见。
                        </span>
                      </div>
                    )}
                    {newKbScope === "project" && (
                      <div className="kb-create-field">
                        <label htmlFor="kb-create-project">所属项目号</label>
                        <select
                          id="kb-create-project"
                          value={newKbProject}
                          onChange={(event) => setNewKbProject(event.target.value)}
                        >
                          <option value="" disabled>请选择项目</option>
                          {(myProjects ?? []).map((project) => (
                            <option key={project.code} value={project.code}>
                              {project.code}{project.name ? ` · ${project.name}` : ""}{project.fiscalYear ? `（${project.fiscalYear}）` : ""}
                            </option>
                          ))}
                        </select>
                        {myProjects !== null && myProjects.length === 0 && (
                          <span className="kb-create-hint kb-create-hint-error">
                            当前账号不是任何项目的成员，无法创建项目级知识库
                          </span>
                        )}
                        {projectsError && <span className="kb-create-hint kb-create-hint-error">{projectsError}</span>}
                        {myProjects === null && !projectsError && <span className="kb-create-hint">项目列表加载中…</span>}
                        <span className="kb-create-hint">仅可绑定您作为项目成员的项目；问答检索时会按该项目号过滤。</span>
                      </div>
                    )}

                    <KbSettingsSections
                      settings={newKbSettings}
                      onChange={patchKbSettings}
                      chatModels={chatModels}
                      modelsError={modelsError}
                    />

                    <div className="kb-create-actions">
                      <button
                        className="kb-create-ok"
                        onClick={() => void createKb()}
                        disabled={createBusy || !newKbName.trim() || !newKbScope || (newKbScope === "project" && !newKbProject)}
                      >
                        {createBusy ? "创建中…" : "创建知识库与助手"}
                      </button>
                      <button className="kb-create-cancel" onClick={resetCreateForm}>
                        取消
                      </button>
                    </div>
                  </div>
                )}
                {selectedDatasets.length > 0 && (
                  <div className="kb-files-tabs">
                    {selectedDatasets.map((dataset) => (
                      <button
                        key={dataset.id}
                        className={`kb-files-tab${dataset.id === activeFileDatasetId ? " kb-files-tab-active" : ""}`}
                        onClick={() => setActiveFileDatasetId(dataset.id)}
                        title={dataset.name}
                      >
                        {dataset.name}
                      </button>
                    ))}
                  </div>
                )}
                <div className="kb-files-list">
                  {!activeFileDataset && <div className="kb-files-empty">先选择知识库</div>}
                  {activeFileDataset && docsLoading && <div className="kb-files-empty">加载中…</div>}
                  {activeFileDataset && !docsLoading && docsError && (
                    <div className="kb-files-empty kb-files-error">{docsError}</div>
                  )}
                  {activeFileDataset && !docsLoading && !docsError && documents.length === 0 && (
                    <div className="kb-files-empty">暂无文件</div>
                  )}
                  {activeFileDataset &&
                    !docsLoading &&
                    !docsError &&
                    documents.map((doc) => {
                      const status = DOC_STATUS[doc.run] ?? { label: doc.run, tagClass: "kb-doc-tag-pending" };
                      const statusLabel =
                        doc.run === "RUNNING" && typeof doc.progress === "number" && doc.progress > 0
                          ? `解析中 ${Math.min(100, Math.round(doc.progress * 100))}%`
                          : status.label;
                      return (
                        <div key={doc.id} className="kb-doc">
                          <div className="kb-doc-name" title={doc.name}>
                            {doc.name}
                          </div>
                          <div className="kb-doc-meta">
                            <span>{formatSize(doc.size)}</span>
                            <span className={`kb-doc-tag ${status.tagClass}`}>{statusLabel}</span>
                          </div>
                        </div>
                      );
                    })}
                </div>
                {activeFileDataset?.canUpload && (
                  <div className="kb-files-actions">
                    <input ref={fileInputRef} type="file" hidden onChange={uploadFile} />
                    <button className="kb-upload" onClick={() => fileInputRef.current?.click()}>
                      上传文件
                    </button>
                  </div>
                )}
              </aside>
            )}
          </div>

          {preview && previewChunk && (
            <div className="kb-preview" role="dialog" aria-label="引用片段预览">
              <div className="kb-preview-header">
                <span className={`kb-src-chip ${fileKind(refDocName(previewChunk)).className}`}>
                  {fileKind(refDocName(previewChunk)).label}
                </span>
                <div className="kb-preview-title">
                  <span className="kb-preview-name" title={refDocName(previewChunk)}>
                    {refDocName(previewChunk)}
                  </span>
                  <span className="kb-preview-meta">
                    引用 {preview.index + 1} / {preview.items.length}
                    {refPage(previewChunk) !== null ? ` · 第 ${refPage(previewChunk)} 页` : ""}
                    {typeof previewChunk.similarity === "number"
                      ? ` · 相似度 ${formatSimilarity(previewChunk.similarity)}`
                      : ""}
                  </span>
                </div>
                {preview.items.length > 1 && (
                  <>
                    <button className="kb-preview-nav" aria-label="上一处引用" onClick={() => stepPreview(-1)}>
                      ‹
                    </button>
                    <button className="kb-preview-nav" aria-label="下一处引用" onClick={() => stepPreview(1)}>
                      ›
                    </button>
                  </>
                )}
                <button className="kb-preview-close" onClick={() => setPreview(null)} aria-label="关闭预览">
                  ×
                </button>
              </div>
              <div className="kb-preview-body">
                {previewImageUrl ? (
                  <div className="kb-preview-figure">
                    <img src={previewImageUrl} alt={`${refDocName(previewChunk)} 引用截图`} />
                  </div>
                ) : (
                <div className="kb-preview-content">
                  {previewBlocks.length === 0 ? (
                    <p className="kb-preview-empty">（该片段无文本内容）</p>
                  ) : (
                    previewBlocks.map((block, blockIndex) => {
                      if (block.kind === "label") {
                        return (
                          <span key={blockIndex} className="kb-preview-label">
                            {block.text}
                          </span>
                        );
                      }
                      if (block.kind === "heading") {
                        return (
                          <p key={blockIndex} className="kb-preview-heading">
                            {block.text}
                          </p>
                        );
                      }
                      if (block.kind === "table") {
                        return (
                          <div key={blockIndex} className="kb-preview-table-wrap">
                            <table className="kb-preview-table">
                              <thead>
                                <tr>
                                  {block.header.map((cell, cellIndex) => (
                                    <th key={cellIndex}>{cell || "\u00a0"}</th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {block.rows.map((row, rowIndex) => (
                                  <tr key={rowIndex}>
                                    {row.map((cell, cellIndex) => (
                                      <td key={cellIndex}>{cell}</td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        );
                      }
                      if (block.kind === "list") {
                        return block.ordered ? (
                          <ol
                            key={blockIndex}
                            className="kb-preview-list"
                            start={block.start > 1 ? block.start : undefined}
                          >
                            {block.items.map((item, itemIndex) => (
                              <li key={itemIndex}>{item}</li>
                            ))}
                          </ol>
                        ) : (
                          <ul key={blockIndex} className="kb-preview-list">
                            {block.items.map((item, itemIndex) => (
                              <li key={itemIndex}>{item}</li>
                            ))}
                          </ul>
                        );
                      }
                      return (
                        <p key={blockIndex} className="kb-preview-paragraph">
                          {block.text}
                        </p>
                      );
                    })
                  )}
                </div>
                )}
              </div>
            </div>
          )}

          {pendingDelete && (
            <div
              className="kb-modal-mask"
              onClick={(event) => {
                if (event.target === event.currentTarget && !deleting) {
                  setPendingDelete(null);
                }
              }}
            >
              <div className="kb-modal" role="dialog" aria-modal="true" aria-labelledby="kb-modal-title">
                <div id="kb-modal-title" className="kb-modal-title">
                  删除会话
                </div>
                <div className="kb-modal-desc">删除后，该会话及其聊天记录将无法恢复，请谨慎操作。</div>
                {pendingDelete.name && <div className="kb-modal-name">{pendingDelete.name}</div>}
                <div className="kb-modal-actions">
                  <button className="kb-modal-btn" disabled={deleting} onClick={() => setPendingDelete(null)}>
                    取消
                  </button>
                  <button
                    className="kb-modal-btn kb-modal-btn-danger"
                    disabled={deleting}
                    onClick={() => void confirmRemoveSession()}
                  >
                    {deleting ? "删除中…" : "删除"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      )}
      {!isPage && launcherButton}
    </div>
    {isPage && (
      <div className="kb-widget kb-widget-page-launcher" style={{ right: pos.right, bottom: pos.bottom }}>
        {launcherButton}
      </div>
    )}
    </>
  );
}
