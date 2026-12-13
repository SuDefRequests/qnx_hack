import { useId, useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AlertCircle, Eye, EyeOff, Info, Loader2 } from "lucide-react";
import { useAuth } from "../auth/context";
import { AuthError, passwordStrength, signupProblems } from "../auth/validation";
import type { FieldProblem } from "../auth/validation";

function BrandMark() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M5.5 18.5 12 5l6.5 13.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8.4 13.6h7.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="12" cy="5" r="1.7" fill="currentColor" />
    </svg>
  );
}

/** Only follow same-site paths after signing in, never an absolute URL from the query string. */
function safeNext(raw: string | null): string {
  return raw && raw.startsWith("/") && !raw.startsWith("//") && !raw.startsWith("/login") && !raw.startsWith("/signup") ? raw : "/";
}

export function AuthPage({ mode }: { mode: "login" | "signup" }) {
  const { login, signup, kind, allowSignup, notice, clearNotice } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  const isSignup = mode === "signup";
  const ids = { name: useId(), email: useId(), password: useId(), confirm: useId() };

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [remember, setRemember] = useState(true);
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<FieldProblem[]>([]);

  const problem = (f: FieldProblem["field"]) => fields.find((p) => p.field === f)?.message;
  const strength = passwordStrength(password);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    clearNotice();
    const local: FieldProblem[] = isSignup ? signupProblems(name, email, password) : [];
    if (!isSignup && (!email.trim() || !password)) {
      local.push({ field: email.trim() ? "password" : "email", message: email.trim() ? "Enter your password." : "Enter your email address." });
    }
    if (isSignup && password !== confirm && !local.some((p) => p.field === "password")) {
      local.push({ field: "confirm", message: "The passwords do not match." });
    }
    setFields(local);
    if (local.length) return;
    setBusy(true);
    try {
      if (isSignup) await signup(name, email, password, remember);
      else await login(email, password, remember);
      navigate(next, { replace: true });
    } catch (err) {
      if (err instanceof AuthError) {
        setFields(err.fields);
        setError(err.fields.length ? null : err.message);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
      setBusy(false);
    }
  };

  const other = isSignup ? "/login" : "/signup";
  const otherSearch = params.get("next") ? `?next=${encodeURIComponent(params.get("next")!)}` : "";

  return (
    <div className="auth-page">
      <aside className="auth-aside" aria-hidden="true">
        <div className="auth-brand">
          <span className="auth-brand-mark"><BrandMark /></span>
          <span className="auth-brand-name">AION</span>
        </div>
        <h2 className="auth-tagline">Compile reality.<br />Debug time.</h2>
        <ul className="auth-points">
          <li>Describe a robot once; get a verified dependency policy.</li>
          <li>Replay any recorded run tick by tick, with the causal chain.</li>
          <li>Fork a run at a checkpoint and compare what would have happened.</li>
        </ul>
        <p className="auth-aside-foot">Engineering workbench for QNX-based robots.</p>
      </aside>

      <main className="auth-main">
        <form className="auth-card" onSubmit={(e) => void submit(e)} noValidate aria-labelledby="auth-title">
          <div className="auth-card-brand"><span className="auth-brand-mark"><BrandMark /></span> AION Studio</div>
          <h1 id="auth-title" className="auth-title">{isSignup ? "Create your account" : "Sign in"}</h1>
          <p className="auth-sub">
            {isSignup ? "Your workspaces, runs and experiments are kept under your account." : "Welcome back. Pick up where you left off."}
          </p>

          {notice && (
            <div className="auth-alert is-info" role="status">
              <Info size={15} aria-hidden="true" /> <span>{notice}</span>
            </div>
          )}
          {error && (
            <div className="auth-alert is-bad" role="alert">
              <AlertCircle size={15} aria-hidden="true" /> <span>{error}</span>
            </div>
          )}

          {isSignup && (
            <div className="auth-field">
              <label htmlFor={ids.name}>Name</label>
              <input
                id={ids.name}
                className="input"
                autoComplete="name"
                value={name}
                maxLength={80}
                aria-invalid={!!problem("name")}
                aria-describedby={problem("name") ? `${ids.name}-err` : undefined}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
              {problem("name") && <span id={`${ids.name}-err`} className="auth-err">{problem("name")}</span>}
            </div>
          )}

          <div className="auth-field">
            <label htmlFor={ids.email}>Email</label>
            <input
              id={ids.email}
              className="input"
              type="email"
              inputMode="email"
              autoComplete="email"
              value={email}
              maxLength={254}
              aria-invalid={!!problem("email")}
              aria-describedby={problem("email") ? `${ids.email}-err` : undefined}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus={!isSignup}
            />
            {problem("email") && <span id={`${ids.email}-err`} className="auth-err">{problem("email")}</span>}
          </div>

          <div className="auth-field">
            <label htmlFor={ids.password}>Password</label>
            <div className="auth-pw">
              <input
                id={ids.password}
                className="input"
                type={reveal ? "text" : "password"}
                autoComplete={isSignup ? "new-password" : "current-password"}
                value={password}
                maxLength={128}
                aria-invalid={!!problem("password")}
                aria-describedby={problem("password") ? `${ids.password}-err` : undefined}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                className="auth-reveal"
                onClick={() => setReveal((v) => !v)}
                aria-label={reveal ? "Hide password" : "Show password"}
                aria-pressed={reveal}
              >
                {reveal ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
            {problem("password") && <span id={`${ids.password}-err`} className="auth-err">{problem("password")}</span>}
            {isSignup && password && (
              <div className="auth-meter" aria-live="polite">
                <span className={`auth-meter-bar s${strength.score}`}><i /><i /><i /><i /></span>
                <span className="auth-meter-label">{strength.label}</span>
              </div>
            )}
          </div>

          {isSignup && (
            <div className="auth-field">
              <label htmlFor={ids.confirm}>Confirm password</label>
              <input
                id={ids.confirm}
                className="input"
                type={reveal ? "text" : "password"}
                autoComplete="new-password"
                value={confirm}
                maxLength={128}
                aria-invalid={!!problem("confirm")}
                aria-describedby={problem("confirm") ? `${ids.confirm}-err` : undefined}
                onChange={(e) => setConfirm(e.target.value)}
              />
              {problem("confirm") && <span id={`${ids.confirm}-err`} className="auth-err">{problem("confirm")}</span>}
            </div>
          )}

          <label className="auth-check">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            <span>Keep me signed in on this device</span>
          </label>

          <button className="btn btn-primary auth-submit" type="submit" disabled={busy || (isSignup && !allowSignup)}>
            {busy && <Loader2 size={14} className="spin" aria-hidden="true" />}
            {busy ? (isSignup ? "Creating account…" : "Signing in…") : isSignup ? "Create account" : "Sign in"}
          </button>

          {isSignup && !allowSignup && (
            <p className="auth-note" role="status">Sign-up is turned off on this host. Ask an administrator for an account.</p>
          )}

          <p className="auth-switch">
            {isSignup ? "Already have an account?" : "New to AION?"}{" "}
            <Link to={`${other}${otherSearch}`}>{isSignup ? "Sign in" : "Create an account"}</Link>
          </p>

          <p className="auth-note">
            {kind === "host"
              ? "Accounts are stored by the AION host you are connected to."
              : "No AION host is configured, so this account is stored only in this browser."}
          </p>
        </form>
      </main>
    </div>
  );
}
