/** Sign-up rules, identical to the host's so the same input is accepted or refused everywhere. */

export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 128;

const EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}$/;
const COMMON = new Set(["password", "12345678", "qwertyui", "password1"]);

export interface FieldProblem {
  field: "name" | "email" | "password" | "confirm";
  message: string;
}

export class AuthError extends Error {
  status: number;
  code: string;
  fields: FieldProblem[];
  constructor(message: string, status = 0, code = "error", fields: FieldProblem[] = []) {
    super(message);
    this.name = "AuthError";
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function signupProblems(name: string, email: string, password: string): FieldProblem[] {
  const problems: FieldProblem[] = [];
  const cleanName = name.split(/\s+/).filter(Boolean).join(" ");
  if (cleanName.length < 1 || cleanName.length > 80) problems.push({ field: "name", message: "Enter your name (up to 80 characters)." });
  const mail = normalizeEmail(email);
  if (mail.length > 254 || !EMAIL_RE.test(mail)) problems.push({ field: "email", message: "Enter a valid email address." });
  if (password.length < MIN_PASSWORD) problems.push({ field: "password", message: `Use at least ${MIN_PASSWORD} characters.` });
  else if (password.length > MAX_PASSWORD) problems.push({ field: "password", message: `Use at most ${MAX_PASSWORD} characters.` });
  else if (password.trim() === "" || COMMON.has(password.toLowerCase())) problems.push({ field: "password", message: "Choose a password that is harder to guess." });
  return problems;
}

export function validateSignup(name: string, email: string, password: string): { name: string; email: string } {
  const problems = signupProblems(name, email, password);
  if (problems.length) throw new AuthError("Please correct the highlighted fields.", 422, "validation_failed", problems);
  return { name: name.split(/\s+/).filter(Boolean).join(" "), email: normalizeEmail(email) };
}

/** 0 (too weak) to 4 (strong): length and variety, not a promise of security. */
export function passwordStrength(password: string): { score: 0 | 1 | 2 | 3 | 4; label: string } {
  if (!password) return { score: 0, label: "" };
  let score = 0;
  if (password.length >= 8) score++;
  if (password.length >= 12) score++;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score++;
  if (/\d/.test(password) && /[^A-Za-z0-9]/.test(password)) score++;
  if (COMMON.has(password.toLowerCase())) score = 0;
  const s = Math.min(4, score) as 0 | 1 | 2 | 3 | 4;
  return { score: s, label: ["Too weak", "Weak", "Fair", "Good", "Strong"][s] };
}

export function initials(name: string | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}
