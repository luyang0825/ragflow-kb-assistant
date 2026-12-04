import { useEffect, useState } from "react";
import { AdminPage } from "./AdminPage";
import { KbPage } from "./KbPage";
import { LoginPage } from "./LoginPage";
import { SearchPage } from "./SearchPage";
import { ROLE_LABEL, ROLE_PILL, useIdentity } from "./identity";
import type { Me } from "./identity";
import { Widget } from "./Widget";

function useHashRoute(): string {
  const [hash, setHash] = useState(() => window.location.hash || "#/");
  useEffect(() => {
    const onHash = () => setHash(window.location.hash || "#/");
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  return hash;
}

export function App() {
  const route = useHashRoute();
  const [userId, setUserId] = useIdentity();
  const [me, setMe] = useState<Me | null>(null);
  const [meError, setMeError] = useState("");

  useEffect(() => {
    if (!userId) {
      setMe(null);
      setMeError("");
      return;
    }
    let cancelled = false;
    setMe(null);
    setMeError("");
    (async () => {
      try {
        const response = await fetch("/api/me", { headers: { "X-User-Id": userId } });
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error((payload as { message?: string } | null)?.message ?? `身份校验失败 HTTP ${response.status}`);
        }
        if (!cancelled) setMe(payload as Me);
      } catch (error) {
        if (!cancelled) setMeError(error instanceof Error ? error.message : "身份校验失败");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const logout = () => {
    setUserId("");
    setMe(null);
    setMeError("");
    window.location.hash = "#/";
  };

  if (!userId) {
    return (
      <LoginPage
        onLogin={(id) => {
          setUserId(id);
          window.location.hash = "#/";
        }}
      />
    );
  }

  const adminRoute = route.startsWith("#/admin");
  const kbRoute = route.startsWith("#/kb");
  const searchRoute = route.startsWith("#/search");
  const isAdmin = me?.role === "KB_ADMIN";

  return (
    <>
      <header className="site-header">
        <span className="site-brand">审计知识库助手</span>
        <nav className="site-nav">
          <a className={!adminRoute && !kbRoute && !searchRoute ? "site-nav-active" : ""} href="#/">
            对话主页
          </a>
          <a className={searchRoute ? "site-nav-active" : ""} href="#/search">
            搜索
          </a>
          <a className={kbRoute ? "site-nav-active" : ""} href="#/kb">
            知识库管理
          </a>
          {isAdmin && (
            <a className={adminRoute ? "site-nav-active" : ""} href="#/admin">
              权限配置
            </a>
          )}
        </nav>
        <div className="site-user">
          {me ? (
            <>
              <span className="site-user-name" title={me.id}>
                {me.displayName}
              </span>
              <span className={`kb-role-pill ${ROLE_PILL[me.role] ?? ""}`}>{ROLE_LABEL[me.role] ?? me.role}</span>
            </>
          ) : (
            <span className="site-user-name">{meError || "身份加载中…"}</span>
          )}
          <button className="site-logout" onClick={logout}>
            退出登录
          </button>
        </div>
      </header>

      {adminRoute ? (
        meError ? (
          <main className="demo-page demo-page-chat">
            <section className="kb-card kb-admin-denied">
              <h2>身份校验失败</h2>
              <p>{meError}</p>
              <button className="kb-btn-primary" onClick={logout}>
                重新登录
              </button>
            </section>
          </main>
        ) : !me ? (
          <main className="demo-page demo-page-chat">
            <section className="kb-card">权限校验中…</section>
          </main>
        ) : isAdmin ? (
          <>
            <AdminPage />
            <Widget />
          </>
        ) : (
          <main className="demo-page demo-page-chat">
            <section className="kb-card kb-admin-denied">
              <h2>仅管理员可访问</h2>
              <p>
                权限配置只对知识库管理员开放。当前账号「{me.displayName}」不是管理员，请返回对话主页，或退出后使用管理员账号登录。
              </p>
              <a className="kb-btn-primary" href="#/">
                返回对话主页
              </a>
            </section>
          </main>
        )
      ) : searchRoute ? (
        <SearchPage me={me} />
      ) : kbRoute ? (
        <KbPage me={me} />
      ) : (
        <main className="demo-page demo-page-chat">
          <div className="demo-hero">
            <h1>审计知识库助手</h1>
            <p>系统级知识库全员可见，项目级知识库按权限组授权；助手会按当前身份返回你有权访问的内容。</p>
          </div>
          <Widget variant="page" />
        </main>
      )}
    </>
  );
}
