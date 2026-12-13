/**
 * Accounts for the in-browser engine (no host API). They live only in this browser's localStorage
 * and exist so the Studio has the same sign-in flow with or without a backend; they are not a
 * security boundary against someone with access to this browser profile.
 */

import { sha256Fallback } from "../engine/compile";
import { AuthError, validateSignup } from "./validation";
import type { AuthUser, SessionGrant } from "./types";

const ACCOUNTS = "aion.local.accounts";
const SESSIONS = "aion.local.sessions";
const SESSION_DAYS = 7;
const ITERATIONS = 150_000;
const FALLBACK_ITERATIONS = 4_000; // pure-JS SHA-256 when SubtleCrypto is unavailable (plain-http origins)

interface Account {
  id: string;
  name: string;
  email: string;
  salt: string;
  hash: string;
  algo: "pbkdf2" | "sha256-iter";
  iterations: number;
  createdAt: string;
}

interface LocalSession {
  tokenHash: string;
  userId: string;
  expiresAt: string;
}

const readJson = <T,>(key: string): T[] => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
};

const writeJson = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));

const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const randomHex = (n: number) => toHex(crypto.getRandomValues(new Uint8Array(n)));

async function derive(password: string, saltHex: string, algo: Account["algo"], iterations: number): Promise<string> {
  const enc = new TextEncoder();
  if (algo === "pbkdf2") {
    const salt = new Uint8Array(saltHex.match(/../g)!.map((h) => parseInt(h, 16)));
    const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
    return toHex(new Uint8Array(bits));
  }
  let digest = saltHex + password;
  for (let i = 0; i < iterations; i++) digest = sha256Fallback(enc.encode(digest + saltHex));
  return digest;
}

const sha256Token = (token: string) => sha256Fallback(new TextEncoder().encode(token));

const publicUser = (a: Account): AuthUser => ({ id: a.id, name: a.name, email: a.email, createdAt: a.createdAt });

function grant(account: Account): SessionGrant {
  const token = randomHex(32);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();
  const sessions = readJson<LocalSession>(SESSIONS).filter((s) => Date.parse(s.expiresAt) > Date.now());
  sessions.push({ tokenHash: sha256Token(token), userId: account.id, expiresAt });
  writeJson(SESSIONS, sessions);
  return { user: publicUser(account), token, expiresAt };
}

const hasSubtle = () => typeof crypto !== "undefined" && !!crypto.subtle;

export async function localSignup(name: string, email: string, password: string): Promise<SessionGrant> {
  const clean = validateSignup(name, email, password);
  const accounts = readJson<Account>(ACCOUNTS);
  if (accounts.some((a) => a.email === clean.email)) {
    throw new AuthError("An account with this email already exists. Sign in instead.", 409, "email_taken");
  }
  const algo: Account["algo"] = hasSubtle() ? "pbkdf2" : "sha256-iter";
  const iterations = algo === "pbkdf2" ? ITERATIONS : FALLBACK_ITERATIONS;
  const salt = randomHex(16);
  const account: Account = {
    id: crypto.randomUUID ? crypto.randomUUID() : randomHex(16),
    name: clean.name,
    email: clean.email,
    salt,
    algo,
    iterations,
    hash: await derive(password, salt, algo, iterations),
    createdAt: new Date().toISOString(),
  };
  writeJson(ACCOUNTS, [...accounts, account]);
  return grant(account);
}

const FAILURES = "aion.local.failures";

export async function localLogin(email: string, password: string): Promise<SessionGrant> {
  const key = email.trim().toLowerCase();
  const failures = readJson<{ key: string; count: number; lockedUntil: number }>(FAILURES);
  const entry = failures.find((f) => f.key === key);
  if (entry && entry.lockedUntil > Date.now()) {
    const wait = Math.ceil((entry.lockedUntil - Date.now()) / 1000);
    throw new AuthError(`Too many failed sign-in attempts. Try again in ${wait} seconds.`, 429, "too_many_attempts");
  }
  const account = readJson<Account>(ACCOUNTS).find((a) => a.email === key);
  // Hash even for unknown emails so the response time does not reveal which accounts exist.
  const algo = account?.algo ?? (hasSubtle() ? "pbkdf2" : "sha256-iter");
  const computed = await derive(password, account?.salt ?? "00".repeat(16), algo, account?.iterations ?? 1_000);
  if (!account || computed !== account.hash) {
    const count = (entry?.count ?? 0) + 1;
    const next = failures.filter((f) => f.key !== key);
    next.push({ key, count, lockedUntil: count >= 5 ? Date.now() + 60_000 : 0 });
    writeJson(FAILURES, next);
    throw new AuthError("Invalid email or password.", 401, "invalid_credentials");
  }
  writeJson(FAILURES, failures.filter((f) => f.key !== key));
  return grant(account);
}

export function localMe(token: string): { user: AuthUser; expiresAt: string } | null {
  const hash = sha256Token(token);
  const session = readJson<LocalSession>(SESSIONS).find((s) => s.tokenHash === hash && Date.parse(s.expiresAt) > Date.now());
  const account = session && readJson<Account>(ACCOUNTS).find((a) => a.id === session.userId);
  return session && account ? { user: publicUser(account), expiresAt: session.expiresAt } : null;
}

export function localLogout(token: string): void {
  const hash = sha256Token(token);
  writeJson(SESSIONS, readJson<LocalSession>(SESSIONS).filter((s) => s.tokenHash !== hash));
}
