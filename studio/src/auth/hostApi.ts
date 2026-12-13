import { AION_API_URL } from "../api/client";
import { authHeaders } from "./session";
import { AuthError } from "./validation";
import type { FieldProblem } from "./validation";
import type { AuthUser, SessionGrant } from "./types";

interface HostUser {
  id: string;
  name: string;
  email: string;
  created_at: string | null;
}

const toUser = (u: HostUser): AuthUser => ({ id: u.id, name: u.name, email: u.email, createdAt: u.created_at });

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const base = (AION_API_URL ?? "").replace(/\/$/, "");
  let response: Response;
  try {
    response = await fetch(base + path, {
      ...init,
      headers: { "Content-Type": "application/json", ...authHeaders(), ...(init?.headers ?? {}) },
    });
  } catch (err) {
    throw new AuthError(`Cannot reach the AION host at ${base}. Is the backend running? (${err instanceof Error ? err.message : String(err)})`, 0, "unreachable");
  }
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let code = "error";
    let fields: FieldProblem[] = [];
    try {
      const body = (await response.json()) as { error?: { message?: string; code?: string; details?: unknown } };
      message = body.error?.message ?? message;
      code = body.error?.code ?? code;
      if (Array.isArray(body.error?.details)) {
        fields = (body.error.details as { field?: string; message?: string }[])
          .filter((d) => d.field && d.message)
          .map((d) => ({ field: d.field as FieldProblem["field"], message: d.message! }));
      }
    } catch {
      // non-JSON error body
    }
    throw new AuthError(message, response.status, code, fields);
  }
  return (await response.json()) as T;
}

interface GrantBody {
  user: HostUser;
  token: string;
  expires_at: string;
}

const toGrant = (b: GrantBody): SessionGrant => ({ user: toUser(b.user), token: b.token, expiresAt: b.expires_at });

export interface HostAuthConfig {
  require_auth: boolean;
  allow_signup: boolean;
  session_days: number;
}

export const hostAuth = {
  config: () => call<HostAuthConfig>("/auth/config"),
  signup: async (name: string, email: string, password: string) =>
    toGrant(await call<GrantBody>("/auth/signup", { method: "POST", body: JSON.stringify({ name, email, password }) })),
  login: async (email: string, password: string) =>
    toGrant(await call<GrantBody>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) })),
  me: async () => {
    const b = await call<{ user: HostUser; expires_at: string }>("/auth/me");
    return { user: toUser(b.user), expiresAt: b.expires_at };
  },
  logout: () => call<{ ok: boolean }>("/auth/logout", { method: "POST", body: "{}" }),
};
