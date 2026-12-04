/** 建库 / 编辑助手共用的表单类型与设置面板。 */

export type ModelInfo = {
  id: string;
  name: string;
  instanceName?: string;
  types: string[];
};

export type ChatModels = {
  chatModels: ModelInfo[];
  rerankModels: ModelInfo[];
};

export type ProjectInfo = {
  code: string;
  name: string;
  fiscalYear?: string;
  department?: string;
};

export type CreateKbSettings = {
  llmId: string;
  rerankId: string;
  similarityThreshold: string;
  keywordsSimilarityWeight: string;
  topN: string;
  topK: string;
  temperature: string;
  topP: string;
  presencePenalty: string;
  frequencyPenalty: string;
  maxTokens: string;
  systemPrompt: string;
  prologue: string;
  emptyResponse: string;
  quote: boolean;
  refineMultiturn: boolean;
  keyword: boolean;
  reasoning: boolean;
};

export const DEFAULT_CREATE_SETTINGS: CreateKbSettings = {
  llmId: "",
  rerankId: "",
  similarityThreshold: "0.2",
  keywordsSimilarityWeight: "0.7",
  topN: "8",
  topK: "1024",
  temperature: "",
  topP: "",
  presencePenalty: "",
  frequencyPenalty: "",
  maxTokens: "",
  systemPrompt: "",
  prologue: "",
  emptyResponse: "",
  quote: true,
  refineMultiturn: false,
  keyword: false,
  reasoning: false,
};

/** 后端 ChatSettings（与 RAGFlow 助手设置同构）。 */
export type ChatSettingsPayload = {
  llmId?: string;
  rerankId?: string;
  similarityThreshold?: number;
  keywordsSimilarityWeight?: number;
  topN?: number;
  topK?: number;
  temperature?: number;
  topP?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  maxTokens?: number;
  systemPrompt?: string;
  prologue?: string;
  emptyResponse?: string;
  quote: boolean;
  refineMultiturn: boolean;
  keyword: boolean;
  reasoning: boolean;
};

// 数字输入留空表示不传（沿用 RAGFlow 默认值 / 编辑时保持原值）
const optionalNumber = (value: string): number | undefined => {
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const optionalText = (value: string): string | undefined => {
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
};

export function toChatSettingsPayload(settings: CreateKbSettings): ChatSettingsPayload {
  return {
    llmId: settings.llmId || undefined,
    rerankId: settings.rerankId || undefined,
    similarityThreshold: optionalNumber(settings.similarityThreshold),
    keywordsSimilarityWeight: optionalNumber(settings.keywordsSimilarityWeight),
    topN: optionalNumber(settings.topN),
    topK: optionalNumber(settings.topK),
    temperature: optionalNumber(settings.temperature),
    topP: optionalNumber(settings.topP),
    presencePenalty: optionalNumber(settings.presencePenalty),
    frequencyPenalty: optionalNumber(settings.frequencyPenalty),
    maxTokens: optionalNumber(settings.maxTokens),
    systemPrompt: optionalText(settings.systemPrompt),
    prologue: optionalText(settings.prologue),
    emptyResponse: optionalText(settings.emptyResponse),
    quote: settings.quote,
    refineMultiturn: settings.refineMultiturn,
    keyword: settings.keyword,
    reasoning: settings.reasoning,
  };
}

export function fromChatSettingsPayload(raw: Partial<ChatSettingsPayload> | null | undefined): CreateKbSettings {
  const text = (value?: string) => value ?? "";
  const num = (value?: number) => (value == null ? "" : String(value));
  return {
    llmId: text(raw?.llmId),
    rerankId: text(raw?.rerankId),
    similarityThreshold: num(raw?.similarityThreshold),
    keywordsSimilarityWeight: num(raw?.keywordsSimilarityWeight),
    topN: num(raw?.topN),
    topK: num(raw?.topK),
    temperature: num(raw?.temperature),
    topP: num(raw?.topP),
    presencePenalty: num(raw?.presencePenalty),
    frequencyPenalty: num(raw?.frequencyPenalty),
    maxTokens: num(raw?.maxTokens),
    systemPrompt: text(raw?.systemPrompt),
    prologue: text(raw?.prologue),
    emptyResponse: text(raw?.emptyResponse),
    quote: raw?.quote ?? true,
    refineMultiturn: raw?.refineMultiturn ?? false,
    keyword: raw?.keyword ?? false,
    reasoning: raw?.reasoning ?? false,
  };
}

type KbSettingsSectionsProps = {
  settings: CreateKbSettings;
  onChange: (patch: Partial<CreateKbSettings>) => void;
  chatModels: ChatModels | null;
  modelsError?: string;
  mode?: "create" | "edit";
};

/** 检索设置 / 生成设置 / 提示与人设 三段表单（建库与编辑共用）。 */
export function KbSettingsSections({ settings, onChange, chatModels, modelsError, mode = "create" }: KbSettingsSectionsProps) {
  return (
    <>
      <div className="kb-create-section">
        <div className="kb-create-section-title">检索设置</div>
        <div className="kb-create-field">
          <label>相似度阈值</label>
          <input
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={settings.similarityThreshold}
            onChange={(event) => onChange({ similarityThreshold: event.target.value })}
          />
          <span className="kb-create-hint">低于该相似度的知识片段直接丢弃，越高越严格、召回越少（默认 0.2）。</span>
        </div>
        <div className="kb-create-field">
          <label>关键词相似度权重</label>
          <input
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={settings.keywordsSimilarityWeight}
            onChange={(event) => onChange({ keywordsSimilarityWeight: event.target.value })}
          />
          <span className="kb-create-hint">关键词匹配与向量相似度的混合比例，越大越倚重关键词命中（默认 0.7）。</span>
        </div>
        <div className="kb-create-grid">
          <div className="kb-create-field">
            <label>最大召回片段</label>
            <input
              type="number"
              min={1}
              max={50}
              step={1}
              value={settings.topN}
              onChange={(event) => onChange({ topN: event.target.value })}
            />
            <span className="kb-create-hint">回答时最多使用多少个知识片段（top_n，默认 8）。</span>
          </div>
          <div className="kb-create-field">
            <label>候选集大小</label>
            <input
              type="number"
              min={1}
              max={2048}
              step={1}
              value={settings.topK}
              onChange={(event) => onChange({ topK: event.target.value })}
            />
            <span className="kb-create-hint">参与排序的候选片段数（top_k，默认 1024），越大越慢也越全。</span>
          </div>
        </div>
        <div className="kb-create-field">
          <label>Rerank 重排序模型</label>
          <select
            value={settings.rerankId}
            onChange={(event) => onChange({ rerankId: event.target.value })}
          >
            <option value="">不启用（按向量相似度排序）</option>
            {(chatModels?.rerankModels ?? []).map((model) => (
              <option key={model.id} value={model.id}>
                {model.name}{model.instanceName ? ` · ${model.instanceName}` : ""}
              </option>
            ))}
          </select>
          <span className="kb-create-hint">对候选片段重新排序以提升相关性，启用会增加回答耗时。</span>
        </div>
      </div>

      <div className="kb-create-section">
        <div className="kb-create-section-title">生成设置</div>
        <div className="kb-create-field">
          <label>对话模型</label>
          <select
            value={settings.llmId}
            onChange={(event) => onChange({ llmId: event.target.value })}
          >
            <option value="">默认（使用 RAGFlow 默认模型）</option>
            {(chatModels?.chatModels ?? []).map((model) => (
              <option key={model.id} value={model.id}>
                {model.name}{model.instanceName ? ` · ${model.instanceName}` : ""}
              </option>
            ))}
          </select>
          {modelsError && <span className="kb-create-hint kb-create-hint-error">{modelsError}</span>}
        </div>
        <div className="kb-create-grid">
          <div className="kb-create-field">
            <label>温度</label>
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              placeholder="默认"
              value={settings.temperature}
              onChange={(event) => onChange({ temperature: event.target.value })}
            />
          </div>
          <div className="kb-create-field">
            <label>Top P</label>
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              placeholder="默认"
              value={settings.topP}
              onChange={(event) => onChange({ topP: event.target.value })}
            />
          </div>
          <div className="kb-create-field">
            <label>存在惩罚</label>
            <input
              type="number"
              min={-2}
              max={2}
              step={0.1}
              placeholder="默认"
              value={settings.presencePenalty}
              onChange={(event) => onChange({ presencePenalty: event.target.value })}
            />
          </div>
          <div className="kb-create-field">
            <label>频率惩罚</label>
            <input
              type="number"
              min={-2}
              max={2}
              step={0.1}
              placeholder="默认"
              value={settings.frequencyPenalty}
              onChange={(event) => onChange({ frequencyPenalty: event.target.value })}
            />
          </div>
          <div className="kb-create-field">
            <label>最大 Tokens</label>
            <input
              type="number"
              min={1}
              max={16384}
              step={1}
              placeholder="默认"
              value={settings.maxTokens}
              onChange={(event) => onChange({ maxTokens: event.target.value })}
            />
          </div>
        </div>
        <span className="kb-create-hint">
          {mode === "edit"
            ? "留空的数值项保持助手当前值。"
            : "上述模型参数留空即使用 RAGFlow 默认值。温度越高回答越发散，越低越稳定。"}
        </span>
      </div>

      <div className="kb-create-section">
        <div className="kb-create-section-title">提示与人设</div>
        <div className="kb-create-field">
          <label>系统提示词（人设）</label>
          <textarea
            rows={3}
            placeholder="留空使用 RAGFlow 默认提示词"
            value={settings.systemPrompt}
            onChange={(event) => onChange({ systemPrompt: event.target.value })}
          />
          <span className="kb-create-hint">建议保留 {"{knowledge}"} 占位符，它代表检索到的知识内容。</span>
        </div>
        <div className="kb-create-field">
          <label>开场白</label>
          <input
            placeholder="进入会话时的问候语（留空用默认）"
            value={settings.prologue}
            onChange={(event) => onChange({ prologue: event.target.value })}
          />
        </div>
        <div className="kb-create-field">
          <label>空回复</label>
          <input
            placeholder="检索不到内容时的兜底回复（留空用默认）"
            value={settings.emptyResponse}
            onChange={(event) => onChange({ emptyResponse: event.target.value })}
          />
        </div>
        <label className="kb-create-check">
          <input
            type="checkbox"
            checked={settings.quote}
            onChange={(event) => onChange({ quote: event.target.checked })}
          />
          <span>
            显示引用来源
            <em>回答下方展示命中的知识片段</em>
          </span>
        </label>
        <label className="kb-create-check">
          <input
            type="checkbox"
            checked={settings.refineMultiturn}
            onChange={(event) => onChange({ refineMultiturn: event.target.checked })}
          />
          <span>
            多轮对话优化
            <em>结合历史改写追问，指代更准确</em>
          </span>
        </label>
        <label className="kb-create-check">
          <input
            type="checkbox"
            checked={settings.keyword}
            onChange={(event) => onChange({ keyword: event.target.checked })}
          />
          <span>
            关键词分析
            <em>用 LLM 从问题中提取要强调的关键词，长问题检索更准，但会增加响应时间</em>
          </span>
        </label>
        <label className="kb-create-check">
          <input
            type="checkbox"
            checked={settings.reasoning}
            onChange={(event) => onChange({ reasoning: event.target.checked })}
          />
          <span>
            推理
            <em>启用思维链推理工作流，适合复杂多步问题；普通问答可关闭</em>
          </span>
        </label>
      </div>
    </>
  );
}
