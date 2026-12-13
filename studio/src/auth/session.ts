/**
 * Where the signed-in session lives. The bearer token is kept in localStorage when the user ticked
 * "Keep me signed in" and in sessionStorage otherwise (gone when the tab closes). Nothing else in
 * the app reads the storage directly: the API client asks for the header, and the auth provider
 * listens for 401s so an expired session sends the user back to the sign-in page.
 */

const KEY = "aion.session";

export interface StoredSession {
  token: string;
  /** ISO time the host (or the local store) stops honouring the token. */
  expiresAt: string;
  kind: "host" | "local";
}

function read(storage: Storage): StoredSession | null {
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSession>;
    if (typeof parsed.token !== "string" || typeof parsed.expiresAt !== "string") return null;
    if (Date.parse(parsed.expiresAt) <= Date.now()) {
      storage.removeItem(KEY);
      return null;
    }
    return { token: parsed.token, expiresAt: parsed.expiresAt, kind: parsed.kind === "local" ? "local" : "host" };
  } catch {
    return null;
  }
}

export function loadSession(): StoredSession | null {
  return read(localStorage) ?? read(sessionStorage);
}

export function saveSession(session: StoredSession, remember: boolean): void {
  clearSession();
  try {
    (remember ? localStorage : sessionStorage).setItem(KEY, JSON.stringify(session));
  } catch {
    // Storage blocked (private mode): the session lives only until the page reloads.
    memory = session;
  }
}

export function clearSession(): void {
  memory = null;
  try {
    localStorage.removeItem(KEY);
    sessionStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
}

let memory: StoredSession | null = null;

export function currentToken(): string | null {
  return (loadSession() ?? memory)?.token ?? null;
}

/** Headers for an authenticated API call; empty when nobody is signed in. */
export function authHeaders(): Record<string, string> {
  const token = currentToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();

/** Called by the API client when the host answers 401 to a request that carried a session. */
export function notifyUnauthorized(): void {
  unauthorizedListeners.forEach((fn) => fn());
}

export function onUnauthorized(fn: Listener): () => void {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}
