import { useCallback, useEffect, useState } from "react";

const STORAGE_KEY = "kb-user-id";
const IDENTITY_EVENT = "kb-identity-change";

export type Me = { id: string; displayName: string; role: string; groups: string[] };

export const ROLE_LABEL: Record<string, string> = {
  KB_READER: "只读",
  KB_CONTRIBUTOR: "项目组成员",
  KB_ADMIN: "管理员",
};

export const ROLE_PILL: Record<string, string> = {
  KB_READER: "kb-role-reader",
  KB_CONTRIBUTOR: "kb-role-contributor",
  KB_ADMIN: "kb-role-admin",
};

/** 登录页演示账号提示（密码统一为演示密码）；点击仅填入账号，不自动登录。 */
export const LOGIN_HINTS = [
  { account: "A1001", name: "陈示例", role: "管理员" },
  { account: "A1002", name: "林示例", role: "管理员" },
  { account: "demo-admin", name: "王管理", role: "管理员" },
  { account: "demo-contributor", name: "李贡献", role: "项目组成员" },
  { account: "demo-reader", name: "张只读", role: "只读" },
];

export function readStoredUserId(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

/** 双 Widget 实例（主页放大版 + 悬浮弹窗）共享同一登录身份，登录/退出即时同步。 */
export function useIdentity(): [string, (id: string) => void] {
  const [userId, setUserId] = useState(readStoredUserId);

  useEffect(() => {
    const sync = () => setUserId(readStoredUserId());
    window.addEventListener(IDENTITY_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(IDENTITY_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const update = useCallback((id: string) => {
    try {
      if (id) {
        localStorage.setItem(STORAGE_KEY, id);
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      /* 忽略存储失败，事件仍保证本页同步 */
    }
    window.dispatchEvent(new Event(IDENTITY_EVENT));
  }, []);

  return [userId, update];
}
