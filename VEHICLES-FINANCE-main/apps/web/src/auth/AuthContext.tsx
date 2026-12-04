import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { hasPermission, type LoginResponse, type Permission, type SessionUser } from "@vfe/shared";
import { ApiError, api, setApiBranch } from "@/lib/api";

interface AuthState {
  user: SessionUser | null;
  loading: boolean;
  branchId: string | null;
  selectBranch: (id: string) => void;
  /** Resolves to a challenge when a second step is needed; otherwise the person is signed in. */
  login: (username: string, password: string) => Promise<{ challenge: string } | null>;
  verifyCode: (challenge: string, code: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  can: (permission: Permission) => boolean;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [branchId, setBranchId] = useState<string | null>(null);

  const applyUser = useCallback((u: SessionUser | null) => {
    setUser(u);
    const saved = (() => {
      try {
        return localStorage.getItem("vfe.branch");
      } catch {
        return null;
      }
    })();
    const next = u ? (u.branches.find((b) => b.id === saved)?.id ?? u.branches[0]?.id ?? null) : null;
    setBranchId(next);
    setApiBranch(next);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const { user: u } = await api<{ user: SessionUser }>("/auth/me");
      applyUser(u);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) applyUser(null);
      else throw e;
    }
  }, [applyUser]);

  useEffect(() => {
    refresh()
      .catch(() => applyUser(null))
      .finally(() => setLoading(false));
  }, [refresh, applyUser]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      loading,
      branchId,
      selectBranch: (id) => {
        setBranchId(id);
        setApiBranch(id);
        try {
          localStorage.setItem("vfe.branch", id);
        } catch {
          /* storage unavailable; selection lasts for this tab only */
        }
      },
      login: async (username, password) => {
        const r = await api<LoginResponse>("/auth/login", { body: { username, password } });
        if ("twoFactorRequired" in r) return { challenge: r.challenge };
        applyUser(r.user);
        return null;
      },
      verifyCode: async (challenge, code) => {
        const { user: u } = await api<{ user: SessionUser }>("/auth/login/2fa", { body: { challenge, code } });
        applyUser(u);
      },
      logout: async () => {
        await api("/auth/logout", { method: "POST", body: {} }).catch(() => undefined);
        applyUser(null);
      },
      refresh,
      can: (p) => (user ? hasPermission(user.role, p) : false),
    }),
    [user, loading, branchId, applyUser, refresh],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth must be used inside AuthProvider");
  return v;
}
