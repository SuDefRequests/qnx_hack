import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  Bell,
  BellOff,
  BookOpen,
  Check,
  CheckCheck,
  CircleHelp,
  ClipboardCopy,
  Info,
  LogOut,
  OctagonX,
  RotateCcw,
  X,
} from "lucide-react";
import { useWorkspace } from "../app/WorkspaceProvider";
import { useAuth } from "../auth/context";
import { initials } from "../auth/validation";
import { deriveAlerts } from "../lib/alerts";
import type { AlertLevel, AppAlert } from "../lib/alerts";
import { Popover } from "./Popover";

/* ------------------------------------------------------------
   Persistent per-user alert state (read / dismissed)
   ------------------------------------------------------------ */

function loadIds(key: string): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function useIdSet(key: string) {
  const [state, setState] = useState(() => ({ key, ids: loadIds(key) }));
  // Another user signed in: read that user's stored list instead (adjusting state during render, not in an effect).
  if (state.key !== key) setState({ key, ids: loadIds(key) });
  const update = useCallback(
    (fn: (prev: Set<string>) => Set<string>) =>
      setState((prev) => {
        const ids = fn(prev.ids);
        try {
          // Keep the stored list bounded: alert ids for runs that no longer exist would pile up forever.
          localStorage.setItem(key, JSON.stringify([...ids].slice(-300)));
        } catch {
          // storage unavailable: state lasts for this page view
        }
        return { key, ids };
      }),
    [key],
  );
  return [state.ids, update] as const;
}

const LEVEL_ICON: Record<AlertLevel, typeof Info> = { danger: OctagonX, warning: AlertTriangle, info: Info };

/* ------------------------------------------------------------
   Notifications
   ------------------------------------------------------------ */

export function NotificationsMenu({ open, onToggle, onClose }: { open: boolean; onToggle: () => void; onClose: () => void }) {
  const { data, client, compile, hardware, hardwareError } = useWorkspace();
  const { user } = useAuth();
  const scope = user?.id || "anon";
  const [read, updateRead] = useIdSet(`aion.alerts.read.${scope}`);
  const [dismissed, updateDismissed] = useIdSet(`aion.alerts.dismissed.${scope}`);

  const all = useMemo(
    () =>
      deriveAlerts({
        mode: client.mode === "live" ? "live" : "mock",
        workspaceName: data.workspace.name,
        savedCompile: data.compile,
        editorCompile: compile,
        runs: data.runs,
        runtime: data.runtime,
        hardware,
        hardwareError,
      }),
    [client.mode, data, compile, hardware, hardwareError],
  );
  const visible = all.filter((a) => !dismissed.has(a.id));
  const unread = visible.filter((a) => !read.has(a.id));
  const urgent = unread.some((a) => a.level === "danger");
  const hiddenCount = all.length - visible.length;

  const markRead = (id: string) => updateRead((prev) => new Set(prev).add(id));
  const markAll = () => updateRead((prev) => new Set([...prev, ...visible.map((a) => a.id)]));
  const dismiss = (id: string) => {
    updateDismissed((prev) => new Set(prev).add(id));
    markRead(id);
  };
  const restore = () => updateDismissed(() => new Set());

  const label = unread.length ? `Notifications, ${unread.length} unread` : "Notifications";
  return (
    <div className="topbar-menu-wrap">
      <button className="icon-btn has-badge" type="button" title="Notifications" aria-label={label} aria-expanded={open} onClick={onToggle}>
        <Bell size={16} />
        {unread.length > 0 && <span className={`icon-badge ${urgent ? "is-urgent" : ""}`} aria-hidden="true">{unread.length > 9 ? "9+" : unread.length}</span>}
      </button>
      <Popover open={open} onClose={onClose} label="Notifications" className="pop-wide">
        <div className="pop-head">
          <div className="pop-title">Notifications</div>
          <button type="button" className="pop-link" onClick={markAll} disabled={unread.length === 0}>
            <CheckCheck size={13} aria-hidden="true" /> Mark all read
          </button>
        </div>
        {visible.length === 0 ? (
          <div className="pop-zero">
            <BellOff size={18} aria-hidden="true" />
            <strong>You are all caught up</strong>
            <span>Alerts appear here when a run revokes a capability, the spec stops compiling, or the host or robot needs attention.</span>
          </div>
        ) : (
          <ul className="alert-list">
            {visible.map((a) => (
              <AlertRow key={a.id} alert={a} unread={!read.has(a.id)} onOpen={() => { markRead(a.id); onClose(); }} onRead={() => markRead(a.id)} onDismiss={() => dismiss(a.id)} />
            ))}
          </ul>
        )}
        {hiddenCount > 0 && (
          <button type="button" className="pop-link pop-foot" onClick={restore}>
            <RotateCcw size={12} aria-hidden="true" /> Show {hiddenCount} dismissed
          </button>
        )}
      </Popover>
    </div>
  );
}

function AlertRow({ alert, unread, onOpen, onRead, onDismiss }: { alert: AppAlert; unread: boolean; onOpen: () => void; onRead: () => void; onDismiss: () => void }) {
  const Icon = LEVEL_ICON[alert.level];
  return (
    <li className={`alert-item is-${alert.level} ${unread ? "is-unread" : ""}`}>
      <span className="alert-icon" aria-hidden="true"><Icon size={15} /></span>
      <div className="alert-body">
        <div className="alert-title">{alert.title}</div>
        <div className="alert-detail">{alert.detail}</div>
        <div className="alert-actions">
          {alert.to && (
            <Link to={alert.to} className="pop-link" onClick={onOpen}>{alert.linkLabel ?? "Open"}</Link>
          )}
          {unread && (
            <button type="button" className="pop-link" onClick={onRead}><Check size={12} aria-hidden="true" /> Mark read</button>
          )}
        </div>
      </div>
      <button type="button" className="alert-x" onClick={onDismiss} aria-label={`Dismiss: ${alert.title}`} title="Dismiss">
        <X size={13} />
      </button>
    </li>
  );
}

/* ------------------------------------------------------------
   Help
   ------------------------------------------------------------ */

const GUIDE = [
  { to: "/machine", title: "Describe the machine", body: "Edit the YAML or use the quick editor in Machine Builder, then Validate & compile. Save stores it as the workspace's specification." },
  { to: "/compiler", title: "Inspect what was generated", body: "Compiler shows the generated capability policy, graph and tests, and the state of the QNX build and deploy." },
  { to: "/", title: "Record a baseline", body: "Overview records a clean no-fault run and shows how the machine behaves at the first revocation." },
  { to: "/experiments", title: "Inject a fault and fork", body: "Experiment Lab breaks one component for a window of ticks, forks a mitigation from a checkpoint and compares the outcomes." },
  { to: "/debugger", title: "Debug time", body: "Time Debugger scrubs a run tick by tick, follows the causal chain behind a revocation and replays recorded inputs." },
];

const SHORTCUTS: [string, string][] = [
  ["⌘K or Ctrl K", "Search views"],
  ["/", "Focus search"],
  ["?", "Open this help"],
  ["g then o", "Go to Overview"],
  ["g then m", "Go to Machine Builder"],
  ["g then c", "Go to Compiler"],
  ["g then t", "Go to Digital Twin"],
  ["g then d", "Go to Time Debugger"],
  ["g then e", "Go to Experiment Lab"],
  ["Esc", "Close a menu"],
];

const GLOSSARY: [string, string][] = [
  ["Tick", "One step of the deterministic simulation. Its length is step_ms in the spec (20 ms by default)."],
  ["Component", "A piece of hardware or software that produces samples: sensor, actuator, power or service. A sample is fresh while its age is at most max_age_ticks."],
  ["Capability", "Something the robot can do, defined by a rule over components and other capabilities."],
  ["all_of / any_of", "all_of needs every listed prerequisite. any_of needs at least one, so it keeps working when one alternative fails."],
  ["Revoked", "A capability whose rule is no longer satisfied. When the capability the controller requires is revoked, the command falls back to zero velocity."],
  ["Checkpoint and fork", "A checkpoint is a saved state every 50 ticks. A fork restores one and re-runs with a changed fault, leaving the original run untouched."],
  ["Replay", "Feeds a run's recorded inputs back through the policy and compares every output with what was recorded."],
  ["Run modes", "SIMULATED uses the host plant and reference policy. LIVE_QNX runs the policy in the QNX guest. HARDWARE drives the physical robot. Every run is labelled with its mode."],
  ["Spec hash", "A SHA-256 of the canonical specification. Reordering keys or editing comments does not change it; changing meaning does."],
];

type HelpTab = "guide" | "keys" | "terms" | "system";

export function HelpMenu({ open, onToggle, onClose }: { open: boolean; onToggle: () => void; onClose: () => void }) {
  const { data, client, hardware } = useWorkspace();
  const { user, kind } = useAuth();
  const [tab, setTab] = useState<HelpTab>("guide");
  const [copied, setCopied] = useState(false);
  const runtime = data.runtime;

  const system: [string, string][] = [
    ["Studio", "AION Studio 0.1.0"],
    ["Data source", client.mode === "live" ? "AION host API" : "In-browser engine"],
    ["Account", user ? (kind === "host" ? "Host account" : "Browser-only account") : "Not signed in"],
    ["Workspace", data.workspace.name],
    ["Spec hash", data.compile.specHash ?? "unresolved"],
    ["Runs recorded", String(data.runs.length)],
    ["QNX guest", runtime.connected ? `online${runtime.os ? ` · ${runtime.os}` : ""}` : "offline"],
    ["Robot", hardware?.connected ? (hardware.armed ? "armed" : "connected") : "offline"],
  ];

  const copy = async () => {
    const text = ["AION Studio diagnostics", ...system.map(([k, v]) => `${k}: ${v}`), `Browser: ${navigator.userAgent}`, `Time: ${new Date().toISOString()}`].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy these diagnostics:", text);
    }
  };

  const tabs: [HelpTab, string][] = [["guide", "Guide"], ["keys", "Shortcuts"], ["terms", "Glossary"], ["system", "System"]];
  return (
    <div className="topbar-menu-wrap">
      <button className="icon-btn" type="button" title="Help and shortcuts (?)" aria-label="Help and shortcuts" aria-expanded={open} onClick={onToggle}>
        <CircleHelp size={16} />
      </button>
      <Popover open={open} onClose={onClose} label="Help and shortcuts" className="pop-wide">
        <div className="pop-head">
          <div className="pop-title"><BookOpen size={14} aria-hidden="true" /> Help</div>
        </div>
        <div className="pop-tabs" role="tablist" aria-label="Help sections">
          {tabs.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "is-active" : ""} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>
        <div className="pop-scroll" role="tabpanel">
          {tab === "guide" && (
            <ol className="help-steps">
              {GUIDE.map((g, i) => (
                <li key={g.to + g.title}>
                  <span className="help-step-n">{i + 1}</span>
                  <div>
                    <Link to={g.to} className="help-step-title" onClick={onClose}>{g.title}</Link>
                    <p>{g.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}
          {tab === "keys" && (
            <ul className="pop-list">
              {SHORTCUTS.map(([k, v]) => (
                <li key={k}><span>{v}</span><kbd>{k}</kbd></li>
              ))}
            </ul>
          )}
          {tab === "terms" && (
            <dl className="help-terms">
              {GLOSSARY.map(([t, d]) => (
                <div key={t}><dt>{t}</dt><dd>{d}</dd></div>
              ))}
            </dl>
          )}
          {tab === "system" && (
            <>
              <ul className="pop-list">
                {system.map(([k, v]) => (
                  <li key={k}><span>{k}</span><span className="pop-val" title={v}>{v.length > 40 ? `${v.slice(0, 16)}…` : v}</span></li>
                ))}
              </ul>
              <button type="button" className="btn btn-sm help-copy" onClick={() => void copy()}>
                <ClipboardCopy size={13} aria-hidden="true" /> {copied ? "Copied" : "Copy diagnostics"}
              </button>
              <p className="pop-empty">Include these when reporting a problem. They contain no passwords or run data.</p>
            </>
          )}
        </div>
      </Popover>
    </div>
  );
}

/* ------------------------------------------------------------
   Profile
   ------------------------------------------------------------ */

export function ProfileMenu({ open, onToggle, onClose }: { open: boolean; onToggle: () => void; onClose: () => void }) {
  const { user, kind, expiresAt, logout } = useAuth();
  const [busy, setBusy] = useState(false);
  const expires = expiresAt ? new Date(expiresAt) : null;
  return (
    <div className="topbar-menu-wrap">
      <button className="avatar" type="button" title={user?.name ?? "Account"} aria-label="Account menu" aria-expanded={open} onClick={onToggle}>
        {initials(user?.name)}
      </button>
      <Popover open={open} onClose={onClose} label="Account">
        <div className="profile-head">
          <span className="avatar avatar-lg" aria-hidden="true">{initials(user?.name)}</span>
          <div>
            <div className="profile-name">{user?.name ?? "Signed in"}</div>
            {user?.email && <div className="profile-email">{user.email}</div>}
          </div>
        </div>
        <ul className="pop-list">
          <li><span>Account</span><span>{kind === "host" ? "AION host" : "This browser"}</span></li>
          {expires && !Number.isNaN(expires.getTime()) && <li><span>Session until</span><span>{expires.toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span></li>}
        </ul>
        <div className="pop-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void logout();
            }}
          >
            <LogOut size={13} aria-hidden="true" /> {busy ? "Signing out…" : "Sign out"}
          </button>
        </div>
      </Popover>
    </div>
  );
}
