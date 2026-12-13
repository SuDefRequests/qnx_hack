import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { AION_API_URL } from "../api/client";
import { AuthContext } from "./context";
import type { AuthContextValue, AuthStatus } from "./context";
import { hostAuth } from "./hostApi";
import { localLogin, localLogout, localMe, localSignup } from "./local";
import { clearSession, currentToken, loadSession, onUnauthorized, saveSession } from "./session";
import type { AuthUser, SessionGrant } from "./types";

const kind: "host" | "local" = AION_API_URL ? "host" : "local";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [user, setUser] = useState<AuthUser | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [allowSignup, setAllowSignup] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);

  const end = useCallback((message: string | null) => {
    clearSession();
    setUser(null);
    setExpiresAt(null);
    setStatus("anonymous");
    setNotice(message);
  }, []);

  // Resume a stored session: ask the host (or the local store) whether the token is still good.
  useEffect(() => {
    let cancelled = false;
    const resume = async () => {
      if (kind === "host") {
        hostAuth.config().then((c) => !cancelled && setAllowSignup(c.allow_signup)).catch(() => undefined);
      }
      const stored = loadSession();
      if (!stored || stored.kind !== kind) {
        if (!cancelled) setStatus("anonymous");
        return;
      }
      try {
        const me = kind === "host" ? await hostAuth.me() : localMe(stored.token);
        if (cancelled) return;
        if (!me) return end(null);
        setUser(me.user);
        setExpiresAt(me.expiresAt);
        setStatus("authenticated");
      } catch (err) {
        if (cancelled) return;
        // An unreachable host is not proof the session is bad: keep it and let the app report the outage.
        const unreachable = err instanceof Error && "status" in err && (err as { status: number }).status === 0;
        if (unreachable) {
          setUser({ id: "", name: "Signed in", email: "", createdAt: null });
          setStatus("authenticated");
        } else {
          end(null);
        }
      }
    };
    void resume();
    return () => {
      cancelled = true;
    };
  }, [end]);

  // The API client reports a 401 for a request that carried a session: the session is over.
  useEffect(() => onUnauthorized(() => end("Your session ended. Sign in again to continue.")), [end]);

  const adopt = useCallback((grant: SessionGrant, remember: boolean) => {
    saveSession({ token: grant.token, expiresAt: grant.expiresAt, kind }, remember);
    setUser(grant.user);
    setExpiresAt(grant.expiresAt);
    setNotice(null);
    setStatus("authenticated");
  }, []);

  const login = useCallback<AuthContextValue["login"]>(
    async (email, password, remember) => {
      adopt(kind === "host" ? await hostAuth.login(email, password) : await localLogin(email, password), remember);
    },
    [adopt],
  );

  const signup = useCallback<AuthContextValue["signup"]>(
    async (name, email, password, remember) => {
      adopt(kind === "host" ? await hostAuth.signup(name, email, password) : await localSignup(name, email, password), remember);
    },
    [adopt],
  );

  const logout = useCallback(async () => {
    const token = currentToken();
    try {
      if (kind === "host") await hostAuth.logout();
      else if (token) localLogout(token);
    } catch {
      // Signing out must always succeed locally, even when the host cannot be reached.
    }
    end(null);
  }, [end]);

  const value = useMemo<AuthContextValue>(
    () => ({ status, user, kind, allowSignup, expiresAt, notice, login, signup, logout, clearNotice: () => setNotice(null) }),
    [status, user, allowSignup, expiresAt, notice, login, signup, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
