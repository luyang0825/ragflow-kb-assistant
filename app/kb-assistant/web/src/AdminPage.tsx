import { useCallback, useEffect, useState } from "react";
import { ROLE_LABEL, useIdentity } from "./identity";

type Me = { id: string; displayName: string; role: string };

type Person = { userCode: string; userName?: string | null; deptName?: string | null };

type Group = {
  id: number;
  name: string;
  role: string;
  description?: string | null;
  members: Person[];
  datasetIds: string[];
};

type DatasetEntry = {
  id: string;
  name: string;
  scope: string;
  projectCode?: string | null;
  assistantId?: string | null;
  users: Person[];
};

type Overview = { dbEnabled: boolean; ragflowOk: boolean; groups: Group[]; datasets: DatasetEntry[] };

type ProjectEntry = { code: string; name?: string | null; fiscalYear?: string | null; department?: string | null };

type TabKey = "group" | "matrix" | "catalog";

const ROLE_TEXT: Record<string, string> = { READER: "只读", CONTRIBUTOR: "项目组成员", ADMIN: "管理员" };
const ROLE_CLASS: Record<string, string> = {
  READER: "kb-role-reader",
  CONTRIBUTOR: "kb-role-contributor",
  ADMIN: "kb-role-admin",
};
const ROLE_OPTIONS = ["READER", "CONTRIBUTOR", "ADMIN"];

async function api<T>(path: string, userId: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      "X-User-Id": userId,
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(payload?.message ?? `请求失败 HTTP ${response.status}`);
  }
  return payload as T;
}

const SCOPE_TEXT: Record<string, string> = { system: "系统", general: "普通", project: "项目" };
const SCOPE_LONG_TEXT: Record<string, string> = { system: "系统级", general: "普通级", project: "项目级" };

function scopeLabel(scope: string): { text: string; className: string } {
  const className =
    scope === "system"
      ? "kb-matrix-scope-system"
      : scope === "general"
        ? "kb-matrix-scope-general"
        : "kb-matrix-scope-project";
  return { text: SCOPE_TEXT[scope] ?? scope, className };
}

export function AdminPage() {
  const [userId] = useIdentity();
  const [me, setMe] = useState<Me | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [noticeError, setNoticeError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<TabKey>("group");
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [groupEdit, setGroupEdit] = useState<{ name: string; role: string; description: string } | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [groupForm, setGroupForm] = useState({ name: "", role: "READER", description: "" });
  const [keyword, setKeyword] = useState("");
  const [personResults, setPersonResults] = useState<Person[]>([]);
  const [dsEditId, setDsEditId] = useState<string | null>(null);
  const [dsKeyword, setDsKeyword] = useState("");
  const [dsPersonResults, setDsPersonResults] = useState<Person[]>([]);
  const [dsProjectId, setDsProjectId] = useState<string | null>(null);
  const [dsProjectKeyword, setDsProjectKeyword] = useState("");
  const [dsProjectResults, setDsProjectResults] = useState<ProjectEntry[]>([]);
  const [dsProjectSearching, setDsProjectSearching] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const meData = await api<Me>("/api/me", userId);
      setMe(meData);
      if (meData.role !== "KB_ADMIN") {
        setOverview(null);
        return;
      }
      const data = await api<Overview>("/api/admin/permissions", userId);
      setOverview(data);
    } catch (reason) {
      setMe(null);
      setOverview(null);
      setError(reason instanceof Error ? reason.message : "加载权限数据失败");
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const selectedGroup = overview?.groups.find((group) => group.id === selectedGroupId) ?? null;

  useEffect(() => {
    if (overview && overview.groups.length > 0 && !overview.groups.some((group) => group.id === selectedGroupId)) {
      setSelectedGroupId(overview.groups[0].id);
    }
  }, [overview, selectedGroupId]);

  useEffect(() => {
    if (selectedGroup) {
      setGroupEdit({
        name: selectedGroup.name,
        role: selectedGroup.role,
        description: selectedGroup.description ?? "",
      });
    } else {
      setGroupEdit(null);
    }
  }, [selectedGroup]);

  useEffect(() => {
    const text = keyword.trim();
    if (!text || me?.role !== "KB_ADMIN") {
      setPersonResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const data = await api<{ persons: Person[] }>(
          `/api/admin/permissions/persons?keyword=${encodeURIComponent(text)}&limit=10`,
          userId,
        );
        if (!cancelled) setPersonResults(data.persons ?? []);
      } catch {
        if (!cancelled) setPersonResults([]);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [keyword, userId, me?.role]);

  useEffect(() => {
    const text = dsKeyword.trim();
    if (!text || !dsEditId || me?.role !== "KB_ADMIN") {
      setDsPersonResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const data = await api<{ persons: Person[] }>(
          `/api/admin/permissions/persons?keyword=${encodeURIComponent(text)}&limit=10`,
          userId,
        );
        if (!cancelled) setDsPersonResults(data.persons ?? []);
      } catch {
        if (!cancelled) setDsPersonResults([]);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [dsKeyword, dsEditId, userId, me?.role]);

  useEffect(() => {
    const text = dsProjectKeyword.trim();
    if (!text || !dsProjectId || me?.role !== "KB_ADMIN") {
      setDsProjectResults([]);
      setDsProjectSearching(false);
      return;
    }
    let cancelled = false;
    setDsProjectSearching(true);
    const timer = setTimeout(async () => {
      try {
        const data = await api<{ projects: ProjectEntry[] }>(
          `/api/admin/permissions/projects?keyword=${encodeURIComponent(text)}&limit=10`,
          userId,
        );
        if (!cancelled) setDsProjectResults(data.projects ?? []);
      } catch {
        if (!cancelled) setDsProjectResults([]);
      } finally {
        if (!cancelled) setDsProjectSearching(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [dsProjectKeyword, dsProjectId, userId, me?.role]);

  const run = async (action: () => Promise<unknown>, success: string) => {
    setNotice("");
    setNoticeError(false);
    setSaving(true);
    try {
      await action();
      setNotice(success);
      await loadAll();
    } catch (reason) {
      setNoticeError(true);
      setNotice(reason instanceof Error ? reason.message : "操作失败");
    } finally {
      setSaving(false);
    }
  };

  const updateGrants = (group: Group, datasetIds: string[]) =>
    run(
      () =>
        api<unknown>(`/api/admin/permissions/groups/${group.id}/datasets`, userId, {
          method: "PUT",
          body: JSON.stringify({ datasetIds }),
        }),
      `已保存「${group.name}」的可访问知识库`,
    );

  const toggleAllDatasets = (group: Group) => {
    const hasAll = group.datasetIds.includes("*");
    void updateGrants(group, hasAll ? [] : ["*"]);
  };

  const toggleDataset = (group: Group, datasetId: string) => {
    const ids = group.datasetIds.filter((id) => id !== "*");
    void updateGrants(
      group,
      ids.includes(datasetId) ? ids.filter((id) => id !== datasetId) : [...ids, datasetId],
    );
  };

  const saveMembers = (group: Group, userCodes: string[]) =>
    run(
      () =>
        api<unknown>(`/api/admin/permissions/groups/${group.id}/members`, userId, {
          method: "PUT",
          body: JSON.stringify({ userCodes }),
        }),
      `已更新「${group.name}」的成员`,
    );

  const saveGroup = () => {
    if (!selectedGroup || !groupEdit) return;
    void run(
      () =>
        api<unknown>(`/api/admin/permissions/groups/${selectedGroup.id}`, userId, {
          method: "PUT",
          body: JSON.stringify(groupEdit),
        }),
      "已保存权限组基本信息",
    );
  };

  const createGroup = () => {
    const name = groupForm.name.trim();
    if (!name || saving) return;
    setNotice("");
    setNoticeError(false);
    setSaving(true);
    (async () => {
      try {
        const created = await api<{ id: number }>("/api/admin/permissions/groups", userId, {
          method: "POST",
          body: JSON.stringify(groupForm),
        });
        setGroupForm({ name: "", role: "READER", description: "" });
        setCreateOpen(false);
        setNotice(`已创建权限组「${name}」，接着添加成员并勾选可访问知识库`);
        await loadAll();
        if (created.id) setSelectedGroupId(created.id);
      } catch (reason) {
        setNoticeError(true);
        setNotice(reason instanceof Error ? reason.message : "创建权限组失败");
      } finally {
        setSaving(false);
      }
    })();
  };

  const deleteGroup = () => {
    if (!selectedGroup) return;
    if (!window.confirm(`删除权限组「${selectedGroup.name}」？其成员与授权将一并删除。`)) return;
    void run(
      () => api<unknown>(`/api/admin/permissions/groups/${selectedGroup.id}`, userId, { method: "DELETE" }),
      "已删除权限组",
    );
  };

  const saveDatasetScope = (dataset: DatasetEntry, scope: string, projectCode?: string) => {
    void run(
      () =>
        api<unknown>(`/api/admin/permissions/datasets/${encodeURIComponent(dataset.id)}`, userId, {
          method: "PUT",
          body: JSON.stringify({ scope, projectCode }),
        }),
      projectCode
        ? `「${dataset.name}」已绑定项目 ${projectCode}`
        : `「${dataset.name}」已改为${SCOPE_LONG_TEXT[scope] ?? scope}`,
    );
  };

  /** 切到项目级但没有既有项目号时，先就地展开项目搜索，选定后再保存。 */
  const changeDatasetScope = (dataset: DatasetEntry, scope: string) => {
    if (scope === "project" && !dataset.projectCode) {
      setDsProjectId(dataset.id);
      setDsProjectKeyword("");
      setDsProjectResults([]);
      return;
    }
    saveDatasetScope(dataset, scope);
  };

  const saveDatasetUsers = (dataset: DatasetEntry, userCodes: string[]) =>
    run(
      () =>
        api<unknown>(`/api/admin/permissions/datasets/${encodeURIComponent(dataset.id)}/users`, userId, {
          method: "PUT",
          body: JSON.stringify({ userCodes }),
        }),
      `已更新「${dataset.name}」的指定人员`,
    );

  const addPerson = (person: Person) => {
    if (!selectedGroup) return;
    void saveMembers(selectedGroup, [...selectedGroup.members.map((member) => member.userCode), person.userCode]);
    setKeyword("");
  };

  const canEdit = !loading && !error && me?.role === "KB_ADMIN" && overview?.dbEnabled === true;
  const hasAll = selectedGroup?.datasetIds.includes("*") ?? false;
  const candidates = personResults.filter(
    (person) => !selectedGroup?.members.some((member) => member.userCode === person.userCode),
  );
  const totalMembers = overview
    ? new Set(overview.groups.flatMap((group) => group.members.map((member) => member.userCode))).size
    : 0;

  return (
    <main className="kb-admin">
      <div className="kb-admin-head">
        <div>
          <h1>权限配置</h1>
          <p>谁可以访问哪个知识库，都在这里配置。按顺序操作即可：</p>
        </div>
        <div className="kb-admin-identity">
          <span className="kb-admin-me">
            {me ? `${me.displayName} · ${ROLE_LABEL[me.role] ?? me.role}` : "身份加载中…"}
          </span>
        </div>
      </div>

      <div className="kb-admin-guide" aria-label="操作步骤">
        <span className="kb-admin-guide-step">
          <b>1</b>选择或新建权限组
        </span>
        <span className="kb-admin-guide-arrow">→</span>
        <span className="kb-admin-guide-step">
          <b>2</b>添加组内成员
        </span>
        <span className="kb-admin-guide-arrow">→</span>
        <span className="kb-admin-guide-step">
          <b>3</b>勾选可访问知识库
        </span>
        <span className="kb-admin-guide-tip">每次点击都会立即保存</span>
      </div>

      {notice && (
        <div className={`kb-admin-notice${noticeError ? " kb-admin-notice-error" : ""}${saving ? " kb-admin-notice-busy" : ""}`}>
          {notice}
        </div>
      )}

      {loading && <section className="kb-card">加载中…</section>}
      {!loading && error && <section className="kb-card kb-admin-denied">{error}</section>}
      {!loading && !error && me && me.role !== "KB_ADMIN" && (
        <section className="kb-card kb-admin-denied">
          <h2>无权访问</h2>
          <p>
            当前身份「{me.displayName}」不是知识库管理员。仅管理员可进入权限配置，请退出后使用管理员账号登录。
          </p>
        </section>
      )}
      {!loading && !error && me?.role === "KB_ADMIN" && overview && !overview.dbEnabled && (
        <section className="kb-card kb-admin-denied">
          未配置权限数据库（环境变量 KB_DB_URL），当前为只读种子模式，无法在线编辑。
        </section>
      )}
      {!loading && !error && me?.role === "KB_ADMIN" && overview && overview.dbEnabled && !overview.ragflowOk && (
        <section className="kb-card kb-admin-denied">
          <h2>RAGFlow 暂不可达</h2>
          <p>无法获取实时知识库列表，成员与授权配置不受影响；RAGFlow 恢复后刷新页面即可。</p>
        </section>
      )}

      {canEdit && overview && (
        <>
          <div className="kb-admin-tabs" role="tablist">
            <button
              role="tab"
              aria-selected={tab === "group"}
              className={`kb-admin-tab${tab === "group" ? " kb-admin-tab-active" : ""}`}
              onClick={() => setTab("group")}
            >
              按组配置
              <span className="kb-admin-tab-badge">{overview.groups.length}</span>
            </button>
            <button
              role="tab"
              aria-selected={tab === "matrix"}
              className={`kb-admin-tab${tab === "matrix" ? " kb-admin-tab-active" : ""}`}
              onClick={() => setTab("matrix")}
            >
              矩阵总览
            </button>
            <button
              role="tab"
              aria-selected={tab === "catalog"}
              className={`kb-admin-tab${tab === "catalog" ? " kb-admin-tab-active" : ""}`}
              onClick={() => setTab("catalog")}
            >
              知识库目录
              <span className="kb-admin-tab-badge">{overview.datasets.length}</span>
            </button>
          </div>

          {tab === "group" && (
            <div className="kb-admin-workspace">
              <div className="kb-group-rail-col">
                <aside className="kb-card kb-group-rail" aria-label="权限组列表">
                  <div className="kb-group-rail-head">
                    <h2>权限组</h2>
                    <button className="kb-btn-primary kb-btn-small" onClick={() => setCreateOpen((value) => !value)}>
                      {createOpen ? "收起" : "＋ 新建"}
                    </button>
                  </div>
                  {createOpen && (
                    <div className="kb-admin-form kb-group-create">
                      <input
                        value={groupForm.name}
                        onChange={(event) => setGroupForm({ ...groupForm, name: event.target.value })}
                        placeholder="组名称，如：审计项目A组"
                        aria-label="新组名称"
                      />
                      <select
                        value={groupForm.role}
                        onChange={(event) => setGroupForm({ ...groupForm, role: event.target.value })}
                        aria-label="新组角色"
                      >
                        {ROLE_OPTIONS.map((role) => (
                          <option key={role} value={role}>
                            {ROLE_TEXT[role]}
                          </option>
                        ))}
                      </select>
                      <input
                        value={groupForm.description}
                        onChange={(event) => setGroupForm({ ...groupForm, description: event.target.value })}
                        placeholder="描述（可选）"
                        aria-label="新组描述"
                      />
                      <button className="kb-btn-primary" onClick={createGroup} disabled={saving || !groupForm.name.trim()}>
                        创建并配置
                      </button>
                    </div>
                  )}
                  <ul className="kb-group-list">
                    {overview.groups.map((group) => (
                      <li key={group.id}>
                        <button
                          className={`kb-group-item${group.id === selectedGroupId ? " kb-group-item-active" : ""}`}
                          onClick={() => setSelectedGroupId(group.id)}
                        >
                          <span className="kb-group-top">
                            <span className="kb-group-name">{group.name}</span>
                            <span className={`kb-role-pill ${ROLE_CLASS[group.role] ?? "kb-role-reader"}`}>
                              {ROLE_TEXT[group.role] ?? group.role}
                            </span>
                          </span>
                          <span className="kb-group-meta">
                            {group.members.length} 人 ·{" "}
                            {group.datasetIds.includes("*") ? "全部知识库" : `${group.datasetIds.length} 个知识库`}
                          </span>
                        </button>
                      </li>
                    ))}
                    {overview.groups.length === 0 && (
                      <li className="kb-card-empty">还没有权限组，点击「＋ 新建」创建第一个</li>
                    )}
                  </ul>
                  <div className="kb-group-rail-foot">
                    <div className="kb-rail-stats">
                      <span>
                        <b>{overview.groups.length}</b>权限组
                      </span>
                      <span>
                        <b>{totalMembers}</b>成员
                      </span>
                      <span>
                        <b>{overview.datasets.length}</b>知识库
                      </span>
                    </div>
                    <p className="kb-rail-legend-title">角色权限上限</p>
                    <ul className="kb-rail-legend">
                      <li>
                        <span className="kb-role-pill kb-role-reader">只读</span>
                        <span>问答</span>
                      </li>
                      <li>
                        <span className="kb-role-pill kb-role-contributor">项目组成员</span>
                        <span>问答＋上传解析</span>
                      </li>
                      <li>
                        <span className="kb-role-pill kb-role-admin">管理员</span>
                        <span>全部能力</span>
                      </li>
                    </ul>
                  </div>
                </aside>
              </div>

              <div className="kb-admin-side">
                {selectedGroup && groupEdit ? (
                  <>
                    <section className="kb-card">
                      <h2>
                        <span className="kb-step">1</span>基本信息
                      </h2>
                      <p className="kb-card-hint">
                        角色决定权限上限：只读=问答；项目组成员=问答＋上传解析；管理员=全部能力。
                      </p>
                      <div className="kb-admin-form">
                        <input
                          value={groupEdit.name}
                          onChange={(event) => setGroupEdit({ ...groupEdit, name: event.target.value })}
                          aria-label="组名称"
                        />
                        <select
                          value={groupEdit.role}
                          onChange={(event) => setGroupEdit({ ...groupEdit, role: event.target.value })}
                          aria-label="组角色"
                        >
                          {ROLE_OPTIONS.map((role) => (
                            <option key={role} value={role}>
                              {ROLE_TEXT[role]}
                            </option>
                          ))}
                        </select>
                        <input
                          className="kb-input-grow"
                          value={groupEdit.description}
                          onChange={(event) => setGroupEdit({ ...groupEdit, description: event.target.value })}
                          placeholder="描述（可选，如：负责项目A底稿的同事）"
                          aria-label="组描述"
                        />
                        <span className="kb-admin-form-actions">
                          <button className="kb-btn-primary" onClick={saveGroup} disabled={saving || !groupEdit.name.trim()}>
                            保存修改
                          </button>
                          <button className="kb-btn-danger" onClick={deleteGroup} disabled={saving}>
                            删除组
                          </button>
                        </span>
                      </div>
                    </section>

                    <section className="kb-card">
                      <h2>
                        <span className="kb-step">2</span>组成员
                        <span className="kb-count-pill">{selectedGroup.members.length} 人</span>
                      </h2>
                      <p className="kb-card-hint">加入成员后，他们立即获得本组的角色与知识库授权。</p>
                      <div className="kb-chips">
                        {selectedGroup.members.map((member) => (
                          <span key={member.userCode} className="kb-chip" title={member.deptName ?? member.userCode}>
                            {member.userName || member.userCode}
                            <button
                              onClick={() =>
                                void saveMembers(
                                  selectedGroup,
                                  selectedGroup.members
                                    .filter((item) => item.userCode !== member.userCode)
                                    .map((item) => item.userCode),
                                )
                              }
                              disabled={saving}
                              aria-label={`移除 ${member.userName || member.userCode}`}
                            >
                              ×
                            </button>
                          </span>
                        ))}
                        {selectedGroup.members.length === 0 && (
                          <span className="kb-card-empty">还没有成员，用下方搜索添加</span>
                        )}
                      </div>
                      <div className="kb-admin-form">
                        <input
                          className="kb-input-grow"
                          value={keyword}
                          onChange={(event) => setKeyword(event.target.value)}
                          placeholder="搜索人员：输入工号或姓名，如 CC0413"
                          aria-label="搜索人员"
                        />
                      </div>
                      {keyword.trim() && (
                        <ul className="kb-person-results">
                          {candidates.map((person) => (
                            <li key={person.userCode}>
                              <span className="kb-person-name">{person.userName || person.userCode}</span>
                              <span className="kb-person-meta">
                                {person.userCode}
                                {person.deptName ? ` · ${person.deptName}` : ""}
                              </span>
                              <button className="kb-btn-ghost" onClick={() => addPerson(person)} disabled={saving}>
                                ＋ 添加
                              </button>
                            </li>
                          ))}
                          {candidates.length === 0 && <li className="kb-card-empty">未找到可添加的人员</li>}
                        </ul>
                      )}
                    </section>

                    <section className="kb-card">
                      <h2>
                        <span className="kb-step">3</span>可访问知识库
                        <span className="kb-count-pill">
                          {hasAll ? "全部" : `${selectedGroup.datasetIds.length} 个`}
                        </span>
                      </h2>
                      <p className="kb-card-hint">
                        点击卡片勾选/取消，立即保存。只配置「该项目的人能看哪些库」即可，无需逐个重复授权。
                      </p>
                      <div className="kb-ds-tiles">
                        <button
                          type="button"
                          className={`kb-ds-tile kb-ds-tile-all${hasAll ? " kb-ds-tile-checked" : ""}`}
                          disabled={saving}
                          onClick={() => toggleAllDatasets(selectedGroup)}
                        >
                          <span className="kb-ds-check">{hasAll ? "✓" : ""}</span>
                          <span className="kb-ds-body">
                            <span className="kb-ds-name">全部知识库（*）</span>
                            <span className="kb-ds-meta">目录内所有知识库，以后新增的库也自动包含</span>
                          </span>
                        </button>
                        {overview.datasets.map((dataset) => {
                          const checked = hasAll || selectedGroup.datasetIds.includes(dataset.id);
                          const scope = scopeLabel(dataset.scope);
                          return (
                            <button
                              key={dataset.id}
                              type="button"
                              className={`kb-ds-tile${checked ? " kb-ds-tile-checked" : ""}${hasAll ? " kb-ds-tile-locked" : ""}`}
                              disabled={saving || hasAll}
                              title={hasAll ? "已授予全部知识库；取消「全部知识库」后可单独调整" : `点击${checked ? "取消" : "授权"}`}
                              onClick={() => toggleDataset(selectedGroup, dataset.id)}
                            >
                              <span className="kb-ds-check">{checked ? "✓" : ""}</span>
                              <span className="kb-ds-body">
                                <span className="kb-ds-name">
                                  <span className={`kb-matrix-scope ${scope.className}`}>{scope.text}</span>
                                  {dataset.name}
                                </span>
                                <span className="kb-ds-meta">
                                  {hasAll ? "已通过「全部知识库」授权" : dataset.id}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                        {overview.datasets.length === 0 && (
                          <div className="kb-card-empty">
                            {overview.ragflowOk
                              ? "RAGFlow 中暂无知识库，请先在 RAGFlow 创建"
                              : "RAGFlow 暂不可达，无法获取知识库列表"}
                          </div>
                        )}
                      </div>
                    </section>
                  </>
                ) : (
                  <section className="kb-card kb-admin-denied">
                    <h2>先选择一个权限组</h2>
                    <p>在左侧选择要配置的权限组；如果没有，点击左上「＋ 新建」创建。</p>
                  </section>
                )}
              </div>
            </div>
          )}

          {tab === "matrix" && (
            <section className="kb-card">
              <h2>授权矩阵</h2>
              <p className="kb-card-hint">
                行 = 知识库，列 = 权限组，勾选表示该组可访问。适合快速巡检各组授权情况；细调请到「按组配置」。
              </p>
              <div className="kb-matrix-wrap">
                <table className="kb-matrix">
                  <thead>
                    <tr>
                      <th>知识库</th>
                      {overview.groups.map((group) => (
                        <th key={group.id} title={group.description ?? ""}>
                          {group.name}
                          <span className="kb-matrix-role">{ROLE_TEXT[group.role] ?? group.role}</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="kb-matrix-all">全部知识库（*）</td>
                      {overview.groups.map((group) => (
                        <td key={group.id}>
                          <input
                            type="checkbox"
                            checked={group.datasetIds.includes("*")}
                            disabled={saving}
                            onChange={(event) => void updateGrants(group, event.target.checked ? ["*"] : [])}
                            aria-label={`${group.name} 全部知识库`}
                          />
                        </td>
                      ))}
                    </tr>
                    {overview.datasets.map((dataset) => {
                      const scope = scopeLabel(dataset.scope);
                      return (
                        <tr key={dataset.id}>
                          <td>
                            <span className={`kb-matrix-scope ${scope.className}`}>{scope.text}</span>
                            <span className="kb-matrix-name">{dataset.name}</span>
                            <span className="kb-matrix-id">{dataset.id}</span>
                          </td>
                          {overview.groups.map((group) => {
                            const groupHasAll = group.datasetIds.includes("*");
                            const checked = groupHasAll || group.datasetIds.includes(dataset.id);
                            return (
                              <td key={group.id}>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={saving || groupHasAll}
                                  title={groupHasAll ? "该组已授予全部知识库，取消「全部（*）」后可按库勾选" : undefined}
                                  onChange={(event) => {
                                    const ids = group.datasetIds.filter((id) => id !== "*");
                                    void updateGrants(
                                      group,
                                      event.target.checked ? [...ids, dataset.id] : ids.filter((id) => id !== dataset.id),
                                    );
                                  }}
                                  aria-label={`${group.name} 访问 ${dataset.name}`}
                                />
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {tab === "catalog" && (
            <section className="kb-card">
              <h2>
                知识库目录
                <button
                  className="kb-btn-ghost kb-btn-small kb-card-action"
                  onClick={() => void loadAll()}
                  disabled={loading || saving}
                >
                  {loading ? "同步中…" : "刷新"}
                </button>
              </h2>
              <p className="kb-card-hint">
                列表实时来自 RAGFlow：在 RAGFlow 新建或删除知识库后点「刷新」即可同步，无需手工维护。
                范围决定问答入口的可见性：系统=全员可见，普通 / 项目=按授权可见；项目级需绑定项目号（点击项目按钮搜索设置）。
                「指定人员」可为单个库追加个人访问权。
              </p>
              <ul className="kb-dataset-list">
                {overview.datasets.map((dataset) => {
                  const editing = dsEditId === dataset.id;
                  const editingProject = dsProjectId === dataset.id;
                  const candidates = dsPersonResults.filter(
                    (person) => !dataset.users.some((user) => user.userCode === person.userCode),
                  );
                  return (
                    <li key={dataset.id} className={editing ? "kb-dataset-item-editing" : undefined}>
                      <div className="kb-dataset-row">
                        <select
                          className="kb-scope-select"
                          value={dataset.scope}
                          onChange={(event) => changeDatasetScope(dataset, event.target.value)}
                          disabled={saving}
                          aria-label={`${dataset.name} 范围`}
                        >
                          <option value="system">系统</option>
                          <option value="general">普通</option>
                          <option value="project">项目</option>
                        </select>
                        <span className="kb-dataset-name">{dataset.name}</span>
                        <span className="kb-matrix-id">{dataset.id}</span>
                        {dataset.scope === "project" && (
                          <button
                            className="kb-btn-ghost kb-btn-small"
                            onClick={() => {
                              setDsProjectId(editingProject ? null : dataset.id);
                              setDsProjectKeyword("");
                              setDsProjectResults([]);
                            }}
                            disabled={saving}
                            title="绑定或更换所属项目号"
                          >
                            {dataset.projectCode ? `项目 ${dataset.projectCode}` : "未绑定项目 · 设置"}
                          </button>
                        )}
                        <button
                          className="kb-btn-ghost kb-btn-small"
                          onClick={() => {
                            setDsEditId(editing ? null : dataset.id);
                            setDsKeyword("");
                          }}
                          disabled={saving}
                        >
                          指定人员{dataset.users.length > 0 ? `（${dataset.users.length}）` : ""}
                        </button>
                      </div>
                      {editingProject && (
                        <div className="kb-dataset-users">
                          <div className="kb-admin-form">
                            <input
                              className="kb-input-grow"
                              value={dsProjectKeyword}
                              onChange={(event) => setDsProjectKeyword(event.target.value)}
                              placeholder="搜索项目：输入项目号或名称，如 2024…"
                              aria-label="搜索项目"
                            />
                          </div>
                          {dsProjectKeyword.trim() &&
                            (dsProjectSearching ? (
                              <p className="kb-card-hint">搜索中…</p>
                            ) : (
                              <ul className="kb-person-results">
                                {dsProjectResults.map((project) => (
                                  <li key={project.code}>
                                    <span className="kb-person-name">{project.name || project.code}</span>
                                    <span className="kb-person-meta">
                                      {project.code}
                                      {project.fiscalYear ? ` · ${project.fiscalYear}` : ""}
                                      {project.department ? ` · ${project.department}` : ""}
                                    </span>
                                    <button
                                      className="kb-btn-ghost"
                                      disabled={saving || dataset.projectCode === project.code}
                                      onClick={() => {
                                        setDsProjectId(null);
                                        setDsProjectKeyword("");
                                        setDsProjectResults([]);
                                        saveDatasetScope(dataset, "project", project.code);
                                      }}
                                    >
                                      {dataset.projectCode === project.code ? "已绑定" : "绑定"}
                                    </button>
                                  </li>
                                ))}
                                {dsProjectResults.length === 0 && <li className="kb-card-empty">未找到项目</li>}
                              </ul>
                            ))}
                          <p className="kb-card-hint">
                            项目级知识库必须绑定项目号；问答与搜索会按该项目过滤引用，仅调整绑定关系，不改动文档。
                          </p>
                        </div>
                      )}
                      {editing && (
                        <div className="kb-dataset-users">
                          <div className="kb-chips">
                            {dataset.users.map((user) => (
                              <span key={user.userCode} className="kb-chip" title={user.deptName ?? user.userCode}>
                                {user.userName || user.userCode}
                                <button
                                  onClick={() =>
                                    void saveDatasetUsers(
                                      dataset,
                                      dataset.users
                                        .filter((item) => item.userCode !== user.userCode)
                                        .map((item) => item.userCode),
                                    )
                                  }
                                  disabled={saving}
                                  aria-label={`移除 ${user.userName || user.userCode}`}
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                            {dataset.users.length === 0 && (
                              <span className="kb-card-empty">还没有指定人员，用下方搜索添加</span>
                            )}
                          </div>
                          <div className="kb-admin-form">
                            <input
                              className="kb-input-grow"
                              value={dsKeyword}
                              onChange={(event) => setDsKeyword(event.target.value)}
                              placeholder="搜索人员：输入工号或姓名，如 CC0413"
                              aria-label="搜索指定人员"
                            />
                          </div>
                          {dsKeyword.trim() && (
                            <ul className="kb-person-results">
                              {candidates.map((person) => (
                                <li key={person.userCode}>
                                  <span className="kb-person-name">{person.userName || person.userCode}</span>
                                  <span className="kb-person-meta">
                                    {person.userCode}
                                    {person.deptName ? ` · ${person.deptName}` : ""}
                                  </span>
                                  <button
                                    className="kb-btn-ghost"
                                    onClick={() => {
                                      void saveDatasetUsers(dataset, [
                                        ...dataset.users.map((user) => user.userCode),
                                        person.userCode,
                                      ]);
                                      setDsKeyword("");
                                    }}
                                    disabled={saving}
                                  >
                                    ＋ 指定
                                  </button>
                                </li>
                              ))}
                              {candidates.length === 0 && <li className="kb-card-empty">未找到可添加的人员</li>}
                            </ul>
                          )}
                          <p className="kb-card-hint">
                            人员角色仍由所在权限组决定（未入组人员按只读登录）；这里只追加该知识库的访问权。
                          </p>
                        </div>
                      )}
                    </li>
                  );
                })}
                {overview.datasets.length === 0 && (
                  <li className="kb-card-empty">
                    {overview.ragflowOk
                      ? "RAGFlow 中暂无知识库，请先在 RAGFlow 创建"
                      : "RAGFlow 暂不可达，无法获取知识库列表"}
                  </li>
                )}
              </ul>
            </section>
          )}
        </>
      )}
    </main>
  );
}
