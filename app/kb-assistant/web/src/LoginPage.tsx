import { useState } from "react";
import type { FormEvent } from "react";
import { LOGIN_HINTS } from "./identity";
import { MascotCute } from "./MascotCute";
import "./login.css";

type LoginResponse = { id: string; displayName: string; role: string };

export function LoginPage({ onLogin }: { onLogin: (userId: string) => void }) {
  const [account, setAccount] = useState("");
  const [password, setPassword] = useState("kb-demo-2026");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const trimmed = account.trim();
    if (!trimmed || !password || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account: trimmed, password }),
      });
      const payload = (await response.json().catch(() => null)) as Partial<LoginResponse> | null;
      if (!response.ok || !payload?.id) {
        throw new Error((payload as { message?: string } | null)?.message ?? `登录失败 HTTP ${response.status}`);
      }
      onLogin(payload.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-shell">
      <section className="login-card" aria-label="登录">
        <div className="login-brand">
          <span className="login-mascot">
            <MascotCute />
          </span>
          <h1>审计知识库助手</h1>
          <p>登录后，按你的角色访问有权限的知识库</p>
        </div>

        <form className="login-form" onSubmit={(event) => void submit(event)}>
          <label className="login-field">
            <span>账号</span>
            <input
              value={account}
              onChange={(event) => setAccount(event.target.value)}
              placeholder="工号或姓名，如 A1001"
              autoComplete="username"
              autoFocus
            />
          </label>
          <label className="login-field">
            <span>密码</span>
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="请输入密码"
              autoComplete="current-password"
            />
          </label>
          {error && (
            <div className="login-error" role="alert">
              {error}
            </div>
          )}
          <button className="login-submit" type="submit" disabled={busy || !account.trim() || !password}>
            {busy ? "登录中…" : "登录"}
          </button>
        </form>

        <div className="login-hints">
          <span className="login-hints-title">演示账号，点击填入（密码统一为 kb-demo-2026）</span>
          <div className="login-hints-list">
            {LOGIN_HINTS.map((hint) => (
              <button
                key={hint.account}
                type="button"
                className="login-hint"
                onClick={() => {
                  setAccount(hint.account);
                  setError("");
                }}
              >
                <b>{hint.account}</b>
                <span>
                  {hint.name} · {hint.role}
                </span>
              </button>
            ))}
          </div>
        </div>

        <p className="login-footnote">正式环境将接入统一单点登录（SSO），当前为演示账号登录。</p>
      </section>
    </div>
  );
}
