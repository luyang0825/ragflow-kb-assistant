import { useCallback, useEffect, useMemo, useState } from "react";
import type { Me } from "./identity";
import { useIdentity } from "./identity";
import {
  DEFAULT_CREATE_SETTINGS,
  KbSettingsSections,
  fromChatSettingsPayload,
  toChatSettingsPayload,
} from "./kbSettings";
import type { ChatModels, ChatSettingsPayload, CreateKbSettings, ModelInfo, ProjectInfo } from "./kbSettings";

type Dataset = {
  id: string;
  name: string;
  scope: string;
  projectId?: string | null;
  canUpload: boolean;
  assistantId?: string | null;
};

type SettingsResponse = {
  settings?: {
    assistantId?: string | null;
    settings?: Partial<ChatSettingsPayload> | null;
  };
};

const SCOPE_LABEL: Record<string, string> = {
  system: "系统级",
  general: "普通级",
  project: "项目级",
};

const scopeLabel = (scope: string) => SCOPE_LABEL[scope] ?? scope;

/** 独立的知识库管理模块：列表展示 + 搜索 + 新建 + 助手配置修改（仅管理员可写）。 */
export function KbPage({ me }: { me: Me | null }) {
  const [userId] = useIdentity();
  const isAdmin = me?.role === "KB_ADMIN";

  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [keyword, setKeyword] = useState("");

  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Dataset | null>(null);
  const [bindTarget, setBindTarget] = useState<Dataset | null>(null);

  const loadDatasets = useCallback(async (id: string) => {
    setLoading(true);
    setLoadError("");
    try {
      const response = await fetch("/api/datasets", { headers: { "X-User-Id": id } });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.message ?? `知识库列表接口返回 ${response.status}`);
      }
      setDatasets((payload?.datasets ?? []) as Dataset[]);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "知识库列表加载失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!userId) return;
    void loadDatasets(userId);
  }, [userId, loadDatasets]);

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    if (!query) return datasets;
    return datasets.filter((dataset) =>
      `${dataset.name} ${dataset.id} ${scopeLabel(dataset.scope)} ${dataset.projectId ?? ""}`
        .toLowerCase()
        .includes(query),
    );
  }, [datasets, keyword]);

  const refresh = async () => {
    if (userId) await loadDatasets(userId);
  };

  return (
    <main className="demo-page demo-page-chat">
      <section className="kb-card kb-page-card">
        <div className="kb-page-head">
          <div>
            <h2>知识库管理</h2>
            <p className="kb-page-sub">
              查看您有权限访问的知识库，搜索名称或 ID；管理员可新建知识库并修改检索 / 生成 / 提示词等助手配置。
            </p>
          </div>
          <div className="kb-page-toolbar">
            <input
              className="kb-page-search"
              placeholder="按名称 / ID / 级别筛选…"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
            />
            {isAdmin ? (
              <button
                className="kb-btn-primary kb-page-create"
                onClick={() => {
                  setNotice("");
                  setCreateOpen(true);
                }}
              >
                新建知识库
              </button>
            ) : (
              <span className="kb-page-readonly">只读视图 · 新建与配置修改需管理员</span>
            )}
          </div>
        </div>

        {notice && <p className="kb-notice">{notice}</p>}

        {loading ? (
          <p className="kb-card-hint">加载中…</p>
        ) : loadError ? (
          <div className="kb-page-empty">
            <p>{loadError}</p>
            <button className="kb-btn-small" onClick={() => void refresh()}>
              重试
            </button>
          </div>
        ) : datasets.length === 0 ? (
          <p className="kb-card-hint">暂无可访问的知识库。{isAdmin ? "可点击右上角「新建知识库」开始创建。" : ""}</p>
        ) : filtered.length === 0 ? (
          <p className="kb-card-hint">没有匹配「{keyword.trim()}」的知识库。</p>
        ) : (
          <ul className="kb-page-list">
            {filtered.map((dataset) => (
              <li className="kb-page-row" key={dataset.id}>
                <div className="kb-page-row-main">
                  <div className="kb-page-name">
                    <span className={`kb-matrix-scope kb-matrix-scope-${dataset.scope}`}>{scopeLabel(dataset.scope)}</span>
                    <span className="kb-page-name-text">{dataset.name}</span>
                  </div>
                  <div className="kb-page-meta">
                    <span className="kb-page-id" title={dataset.id}>ID {dataset.id}</span>
                    {dataset.scope === "project" && (
                      <span className={dataset.projectId ? "" : "kb-page-meta-warn"}>
                        {dataset.projectId ? `项目 ${dataset.projectId}` : "未绑定项目"}
                      </span>
                    )}
                    <span className={dataset.assistantId ? "" : "kb-page-meta-muted"}>
                      {dataset.assistantId ? `助手 ${dataset.assistantId}` : "尚未创建助手"}
                    </span>
                    {dataset.canUpload && <span className="kb-page-badge">可上传</span>}
                  </div>
                </div>
                {isAdmin && (
                  <div className="kb-page-row-actions">
                    {dataset.scope === "project" && (
                      <button
                        className="kb-btn-small"
                        onClick={() => {
                          setNotice("");
                          setBindTarget(dataset);
                        }}
                      >
                        {dataset.projectId ? "修改项目" : "绑定项目"}
                      </button>
                    )}
                    <button
                      className="kb-btn-small kb-page-edit"
                      onClick={() => {
                        setNotice("");
                        setEditTarget(dataset);
                      }}
                    >
                      编辑配置
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {createOpen && (
        <CreateKbModal
          userId={userId}
          onClose={() => setCreateOpen(false)}
          onCreated={async (name) => {
            setCreateOpen(false);
            setNotice(`已创建知识库「${name}」及专属助手`);
            await refresh();
          }}
        />
      )}

      {editTarget && (
        <EditSettingsModal
          dataset={editTarget}
          userId={userId}
          onClose={() => setEditTarget(null)}
          onSaved={async (name) => {
            setEditTarget(null);
            setNotice(`已更新「${name}」的助手配置`);
            await refresh();
          }}
        />
      )}

      {bindTarget && (
        <BindProjectModal
          dataset={bindTarget}
          userId={userId}
          onClose={() => setBindTarget(null)}
          onBound={async (name, projectCode) => {
            setBindTarget(null);
            setNotice(`已将「${name}」绑定到项目 ${projectCode}`);
            await refresh();
          }}
        />
      )}
    </main>
  );
}

function CreateKbModal({
  userId,
  onClose,
  onCreated,
}: {
  userId: string;
  onClose: () => void;
  onCreated: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"" | "system" | "general" | "project">("");
  const [project, setProject] = useState("");
  const [settings, setSettings] = useState<CreateKbSettings>(DEFAULT_CREATE_SETTINGS);
  const [chatModels, setChatModels] = useState<ChatModels | null>(null);
  const [modelsError, setModelsError] = useState("");
  const [projects, setProjects] = useState<ProjectInfo[] | null>(null);
  const [projectsError, setProjectsError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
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
        const status = modelsRes.status === "fulfilled" ? modelsRes.value.status : "";
        const detail = modelsRes.status === "fulfilled" ? await modelsRes.value.json().catch(() => null) : null;
        if (!cancelled) setModelsError(detail?.message ?? `模型列表接口返回 ${status}`);
      }
      if (projectsRes.status === "fulfilled" && projectsRes.value.ok) {
        const payload = await projectsRes.value.json().catch(() => null);
        if (!cancelled) setProjects((payload?.projects ?? []) as ProjectInfo[]);
      } else {
        const status = projectsRes.status === "fulfilled" ? projectsRes.value.status : "";
        const detail = projectsRes.status === "fulfilled" ? await projectsRes.value.json().catch(() => null) : null;
        if (!cancelled) {
          setProjects([]);
          setProjectsError(detail?.message ?? `项目列表接口返回 ${status}`);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const patch = (delta: Partial<CreateKbSettings>) => setSettings((prev) => ({ ...prev, ...delta }));

  const canSubmit = name.trim() !== "" && scope !== "" && (scope !== "project" || project !== "") && !busy;

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/datasets", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-User-Id": userId },
        body: JSON.stringify({
          name: name.trim(),
          scope,
          projectCode: scope === "project" ? project : undefined,
          chatSettings: toChatSettingsPayload(settings),
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.message ?? `新建知识库失败 HTTP ${response.status}`);
      }
      await onCreated(name.trim());
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "新建知识库失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="kb-modal-mask" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div className="kb-modal" role="dialog" aria-modal="true">
        <div className="kb-modal-head">
          <h3>新建知识库</h3>
          <button className="kb-modal-close" onClick={onClose} disabled={busy} aria-label="关闭">
            ×
          </button>
        </div>
        <div className="kb-modal-body">
          <div className="kb-create-form">
            <div className="kb-create-field">
              <label>知识库名称</label>
              <input
                autoFocus
                placeholder="例如：2024 年度审计制度库"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="kb-create-field">
              <label>知识库级别</label>
              <select
                value={scope}
                onChange={(event) => {
                  const value = event.target.value as "" | "system" | "general" | "project";
                  setScope(value);
                  if (value !== "project") setProject("");
                }}
              >
                <option value="" disabled>请选择级别</option>
                <option value="system">系统 · 全员可见</option>
                <option value="general">普通 · 按授权访问</option>
                <option value="project">项目 · 仅授权组可见</option>
              </select>
              <span className="kb-create-hint">系统级对全员开放只读；普通 / 项目级仅授权成员可用。创建后可在权限配置中调整。</span>
            </div>
            {scope === "general" && (
              <div className="kb-create-field">
                <span className="kb-create-hint">
                  普通级不绑定项目；创建后可在「权限配置」中授权权限组或指定人员访问，默认仅管理员可见。
                </span>
              </div>
            )}
            {scope === "project" && (
              <div className="kb-create-field">
                <label>所属项目号</label>
                <select value={project} onChange={(event) => setProject(event.target.value)}>
                  <option value="" disabled>请选择项目</option>
                  {(projects ?? []).map((item) => (
                    <option key={item.code} value={item.code}>
                      {item.code}{item.name ? ` · ${item.name}` : ""}{item.fiscalYear ? `（${item.fiscalYear}）` : ""}
                    </option>
                  ))}
                </select>
                {projects !== null && projects.length === 0 && !projectsError && (
                  <span className="kb-create-hint kb-create-hint-error">当前账号不是任何项目的成员，无法创建项目级知识库</span>
                )}
                {projectsError && <span className="kb-create-hint kb-create-hint-error">{projectsError}</span>}
                {projects === null && !projectsError && <span className="kb-create-hint">项目列表加载中…</span>}
                <span className="kb-create-hint">仅可绑定您作为项目成员的项目；问答检索时会按该项目号过滤。</span>
              </div>
            )}

            <KbSettingsSections
              settings={settings}
              onChange={patch}
              chatModels={chatModels}
              modelsError={modelsError}
            />
          </div>
          {error && <p className="kb-modal-error">{error}</p>}
        </div>
        <div className="kb-modal-actions">
          <button className="kb-create-cancel" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="kb-create-ok" onClick={() => void submit()} disabled={!canSubmit}>
            {busy ? "创建中…" : "创建知识库"}
          </button>
        </div>
      </div>
    </div>
  );
}

function EditSettingsModal({
  dataset,
  userId,
  onClose,
  onSaved,
}: {
  dataset: Dataset;
  userId: string;
  onClose: () => void;
  onSaved: (name: string) => Promise<void>;
}) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [assistantId, setAssistantId] = useState<string | null>(null);
  const [settings, setSettings] = useState<CreateKbSettings>(DEFAULT_CREATE_SETTINGS);
  const [chatModels, setChatModels] = useState<ChatModels | null>(null);
  const [modelsError, setModelsError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const headers = { "X-User-Id": userId };
      const [settingsRes, modelsRes] = await Promise.allSettled([
        fetch(`/api/datasets/${dataset.id}/settings`, { headers }),
        fetch("/api/datasets/chat-models", { headers }),
      ]);
      if (cancelled) return;
      if (settingsRes.status === "fulfilled" && settingsRes.value.ok) {
        const payload = (await settingsRes.value.json().catch(() => null)) as SettingsResponse | null;
        if (!cancelled) {
          setAssistantId(payload?.settings?.assistantId ?? null);
          setSettings(fromChatSettingsPayload(payload?.settings?.settings ?? null));
          setLoading(false);
        }
      } else {
        const status = settingsRes.status === "fulfilled" ? settingsRes.value.status : "";
        const detail = settingsRes.status === "fulfilled" ? await settingsRes.value.json().catch(() => null) : null;
        if (!cancelled) {
          setLoadError(detail?.message ?? `助手配置接口返回 ${status}`);
          setLoading(false);
        }
      }
      if (modelsRes.status === "fulfilled" && modelsRes.value.ok) {
        const payload = await modelsRes.value.json().catch(() => null);
        if (!cancelled) {
          setChatModels({
            chatModels: (payload?.chatModels ?? []) as ModelInfo[],
            rerankModels: (payload?.rerankModels ?? []) as ModelInfo[],
          });
        }
      } else {
        const status = modelsRes.status === "fulfilled" ? modelsRes.value.status : "";
        const detail = modelsRes.status === "fulfilled" ? await modelsRes.value.json().catch(() => null) : null;
        if (!cancelled) setModelsError(detail?.message ?? `模型列表接口返回 ${status}`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dataset.id, userId]);

  const patch = (delta: Partial<CreateKbSettings>) => setSettings((prev) => ({ ...prev, ...delta }));

  const submit = async () => {
    if (loading || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/datasets/${dataset.id}/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-User-Id": userId },
        body: JSON.stringify(toChatSettingsPayload(settings)),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.message ?? `保存助手配置失败 HTTP ${response.status}`);
      }
      await onSaved(dataset.name);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "保存助手配置失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="kb-modal-mask" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div className="kb-modal" role="dialog" aria-modal="true">
        <div className="kb-modal-head">
          <div>
            <h3>编辑助手配置</h3>
            <p className="kb-modal-sub">
              <span className={`kb-matrix-scope kb-matrix-scope-${dataset.scope}`}>{scopeLabel(dataset.scope)}</span>
              {dataset.name}
              <span className="kb-page-id"> · {dataset.id}</span>
            </p>
          </div>
          <button className="kb-modal-close" onClick={onClose} disabled={busy} aria-label="关闭">
            ×
          </button>
        </div>
        <div className="kb-modal-body">
          {loading ? (
            <p className="kb-card-hint">读取助手配置中…</p>
          ) : loadError ? (
            <p className="kb-modal-error">{loadError}</p>
          ) : (
            <>
              <p className="kb-modal-tip">
                {assistantId
                  ? `当前助手：${assistantId}。留空的数值项保持助手当前值。`
                  : "该知识库尚未创建助手；保存后将自动创建「知识库名+助手」并绑定本库。留空的数值项使用 RAGFlow 默认值。"}
              </p>
              <KbSettingsSections
                settings={settings}
                onChange={patch}
                chatModels={chatModels}
                modelsError={modelsError}
                mode="edit"
              />
            </>
          )}
          {error && <p className="kb-modal-error">{error}</p>}
        </div>
        <div className="kb-modal-actions">
          <button className="kb-create-cancel" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="kb-create-ok" onClick={() => void submit()} disabled={loading || busy || !!loadError}>
            {busy ? "保存中…" : "保存配置"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 项目级知识库的项目绑定修改（仅管理员）：搜索项目号 / 名称后一键绑定。 */
function BindProjectModal({
  dataset,
  userId,
  onClose,
  onBound,
}: {
  dataset: Dataset;
  userId: string;
  onClose: () => void;
  onBound: (name: string, projectCode: string) => Promise<void>;
}) {
  const [keyword, setKeyword] = useState("");
  const [results, setResults] = useState<ProjectInfo[]>([]);
  const [searching, setSearching] = useState(false);
  const [busyCode, setBusyCode] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const text = keyword.trim();
    if (!text) {
      setResults([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(
          `/api/admin/permissions/projects?keyword=${encodeURIComponent(text)}&limit=20`,
          { headers: { "X-User-Id": userId } },
        );
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(payload?.message ?? `项目搜索失败 HTTP ${response.status}`);
        }
        if (!cancelled) setResults((payload?.projects ?? []) as ProjectInfo[]);
      } catch (searchError) {
        if (!cancelled) {
          setResults([]);
          setError(searchError instanceof Error ? searchError.message : "项目搜索失败");
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [keyword, userId]);

  const bind = async (project: ProjectInfo) => {
    if (busyCode) return;
    setBusyCode(project.code);
    setError("");
    try {
      const response = await fetch(`/api/admin/permissions/datasets/${encodeURIComponent(dataset.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-User-Id": userId },
        body: JSON.stringify({ scope: "project", projectCode: project.code }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.message ?? `绑定项目失败 HTTP ${response.status}`);
      }
      await onBound(dataset.name, project.code);
    } catch (bindError) {
      setError(bindError instanceof Error ? bindError.message : "绑定项目失败");
      setBusyCode("");
    }
  };

  return (
    <div
      className="kb-modal-mask"
      onMouseDown={(event) => event.target === event.currentTarget && !busyCode && onClose()}
    >
      <div className="kb-modal" role="dialog" aria-modal="true">
        <div className="kb-modal-head">
          <div>
            <h3>绑定项目</h3>
            <p className="kb-modal-sub">
              <span className="kb-matrix-scope kb-matrix-scope-project">项目级</span>
              {dataset.name}
              <span className="kb-page-id"> · {dataset.id}</span>
            </p>
          </div>
          <button className="kb-modal-close" onClick={onClose} disabled={!!busyCode} aria-label="关闭">
            ×
          </button>
        </div>
        <div className="kb-modal-body">
          <p className="kb-modal-tip">
            当前绑定：{dataset.projectId ? `项目 ${dataset.projectId}` : "未绑定项目"}。问答与搜索会按绑定项目的 project_id
            过滤引用，请确认后保存。
          </p>
          <div className="kb-create-field">
            <label>搜索项目</label>
            <input
              autoFocus
              placeholder="输入项目号或项目名称，如 2024…"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
            />
            <span className="kb-create-hint">只调整绑定关系，不改动 RAGFlow 内的数据集与文档。</span>
          </div>
          {searching && <p className="kb-card-hint">搜索中…</p>}
          {!searching && keyword.trim() !== "" && (
            <ul className="kb-person-results">
              {results.map((project) => {
                const bound = dataset.projectId === project.code;
                return (
                  <li key={project.code}>
                    <span className="kb-person-name">{project.name || project.code}</span>
                    <span className="kb-person-meta">
                      {project.code}
                      {project.fiscalYear ? ` · ${project.fiscalYear}` : ""}
                      {project.department ? ` · ${project.department}` : ""}
                    </span>
                    <button
                      className="kb-btn-ghost"
                      disabled={!!busyCode || bound}
                      onClick={() => void bind(project)}
                    >
                      {busyCode === project.code ? "绑定中…" : bound ? "已绑定" : "绑定"}
                    </button>
                  </li>
                );
              })}
              {results.length === 0 && <li className="kb-card-empty">未找到匹配的项目</li>}
            </ul>
          )}
          {!keyword.trim() && <p className="kb-card-hint">输入项目号或名称开始搜索。</p>}
          {error && <p className="kb-modal-error">{error}</p>}
        </div>
        <div className="kb-modal-actions">
          <button className="kb-create-cancel" onClick={onClose} disabled={!!busyCode}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
