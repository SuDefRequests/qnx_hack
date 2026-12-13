import { createContext, useContext } from "react";
import type { AuthUser } from "./types";

export type AuthStatus = "loading" | "anonymous" | "authenticated";

export interface AuthContextValue {
  status: AuthStatus;
  user: AuthUser | null;
  /** Where accounts live: the AION host, or this browser for the in-browser engine. */
  kind: "host" | "local";
  allowSignup: boolean;
  expiresAt: string | null;
  /** Set when a signed-in session ended without the user asking (expired or revoked). */
  notice: string | null;
  login: (email: string, password: string, remember: boolean) => Promise<void>;
  signup: (name: string, email: string, password: string, remember: boolean) => Promise<void>;
  logout: () => Promise<void>;
  clearNotice: () => void;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
