import { useEffect, useMemo, useRef, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  Bell,
  Bot,
  Boxes,
  CircleDot,
  CircleHelp,
  Clock3,
  Code2,
  Cpu,
  FlaskConical,
  LayoutDashboard,
  Plus,
  Radio,
  Search,
} from "lucide-react";
import { useWorkspace } from "../app/WorkspaceProvider";
import { runRef } from "../lib/run";
import { AION_API_URL } from "../api/client";
import type { RuntimeView } from "../api/client";
import { useFleetSwitch } from "../app/fleet";

const NAV = [
  { to: "/", label: "Overview", icon: LayoutDashboard, end: true },
  { to: "/machine", label: "Machine Builder", icon: Boxes },
  { to: "/compiler", label: "Compiler", icon: Code2 },
  { to: "/twin", label: "Digital Twin", icon: Bot },
  { to: "/debugger", label: "Time Debugger", icon: Clock3 },
  { to: "/experiments", label: "Experiment Lab", icon: FlaskConical },
];

function BrandMark() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M5.5 18.5 12 5l6.5 13.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8.4 13.6h7.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="12" cy="5" r="1.7" fill="currentColor" />
    </svg>
  );
}

function Popover({
  open,
  onClose,
  children,
  label,
}: {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="topbar-pop" ref={ref} role="dialog" aria-label={label}>
      {children}
    </div>
  );
}

function SearchViews() {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return NAV;
    return NAV.filter((item) => item.label.toLowerCase().includes(q));
  }, [query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
      const target = e.target as HTMLElement | null;
      const typing = target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
      if (e.key === "/" && !typing) {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    };
    const onClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClick);
    };
  }, []);

  const go = (to: string) => {
    navigate(to);
    setQuery("");
    setOpen(false);
    inputRef.current?.blur();
  };

  return (
    <div className="topbar-search" ref={wrapRef}>
      <Search size={15} aria-hidden="true" className="topbar-search-icon" />
      <input
        ref={inputRef}
        value={query}
        placeholder="Search in AION"
        aria-label="Search views"
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && matches[0]) go(matches[0].to);
          if (e.key === "Escape") {
            setOpen(false);
            inputRef.current?.blur();
          }
        }}
      />
      <kbd>⌘K</kbd>
      {open && (
        <div className="topbar-search-menu" role="listbox" aria-label="View results">
          {matches.length === 0 ? (
            <div className="topbar-search-empty">No view matches “{query}”</div>
          ) : (
            matches.map((m) => (
              <button key={m.to} type="button" role="option" aria-selected={false} onClick={() => go(m.to)}>
                <m.icon size={14} aria-hidden="true" />
                {m.label}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function runtimeChip(runtime: RuntimeView, source: "live" | "local", telemetryOpen: boolean) {
  if (source === "local") return { tone: "top-chip-danger", label: "QNX offline", title: runtime.lastError ?? "No host API configured" };
  if (!telemetryOpen) return { tone: "top-chip-danger", label: "Host API offline", title: 'The AION host API stopped answering. Restart it with "npm run serve".' };
  if (runtime.specMatch === false)
    return {
      tone: "top-chip-danger",
      label: "QNX spec mismatch",
      title: `Guest runs spec ${runtime.specHash?.slice(0, 12)}, host compiled ${runtime.hostSpecHash?.slice(0, 12)}. Rebuild and redeploy the runtime.`,
    };
  if (runtime.connected)
    return { tone: "top-chip-ok", label: "QNX online", title: `${runtime.os ?? "OS unknown"} · build ${runtime.buildId ?? "unknown"} · ${runtime.target ?? ""}` };
  return { tone: "top-chip-danger", label: "QNX offline", title: runtime.lastError ?? "QNX guest not connected" };
}

export function Shell() {
  const { data, runtime, telemetryOpen, live, notices } = useWorkspace();
  const { switchMachine } = useFleetSwitch();
  const location = useLocation();
  const current = NAV.find((n) => (n.end ? location.pathname === n.to : location.pathname.startsWith(n.to)));
  const [menu, setMenu] = useState<"bell" | "help" | "profile" | null>(null);
  const [seenNotices, setSeenNotices] = useState(0);
  const chip = runtimeChip(runtime, data.source, telemetryOpen);
  const qnxActive = data.source === "live" && telemetryOpen && runtime.connected && runtime.specMatch !== false;
  const unread = notices.length > 0 && notices[0].id !== seenNotices;
  const liveTick = live?.inputs.at(-1)?.tick;

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-left">
          <span className="brand">
            <span className="brand-mark">
              <BrandMark />
            </span>
            <span className="brand-name">AION</span>
          </span>
          <span className="brand-tag">Compile Reality. Debug Time.</span>
        </div>

        <div className="topbar-right">
          <SearchViews />
          {live ? (
            <span className="top-chip top-chip-ok" title={`${live.meta.label} · ${live.meta.mode === "LIVE_QNX" ? "policy on the QNX guest" : "host model"}`}>
              <Radio size={12} aria-hidden="true" /> Run #{runRef(live.meta.runId)} · tick {liveTick ?? "…"}
            </span>
          ) : data.source === "local" ? (
            <span className="top-chip top-chip-info" title="All data is computed by the local deterministic simulator; no QNX guest is attached.">
              <FlaskConical size={12} aria-hidden="true" /> Simulated
            </span>
          ) : (
            <span className="top-chip top-chip-info" title={`Policy decisions come from aion_supervisor on the QNX guest when it is online; the plant is simulated on the host.`}>
              <Cpu size={12} aria-hidden="true" /> QNX policy · simulated plant
            </span>
          )}
          <span className={`top-chip ${chip.tone}`} title={chip.title}>
            <span className="top-chip-dot" aria-hidden="true" /> {chip.label}
          </span>
          <div className="topbar-menu-wrap">
            <button
              className={`icon-btn ${unread ? "has-unread" : ""}`}
              type="button"
              title="Notifications"
              aria-label={unread ? "Notifications, unread" : "Notifications"}
              aria-expanded={menu === "bell"}
              onClick={() => {
                setMenu(menu === "bell" ? null : "bell");
                if (notices[0]) setSeenNotices(notices[0].id);
              }}
            >
              <Bell size={16} />
            </button>
            <Popover open={menu === "bell"} onClose={() => setMenu(null)} label="Notifications">
              <div className="pop-title">Notifications</div>
              {notices.length === 0 ? (
                <p className="pop-empty">Nothing new. Run, replay and QNX link events from this session appear here.</p>
              ) : (
                <ul className="pop-notices">
                  {notices.map((n) => (
                    <li key={n.id} className={`pop-notice is-${n.tone}`}>
                      <span className="pop-notice-time mono">{new Date(n.at).toLocaleTimeString()}</span>
                      <span>{n.text}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Popover>
          </div>
          <div className="topbar-menu-wrap">
            <button className="icon-btn" type="button" title="Help and shortcuts" aria-label="Help and shortcuts" aria-expanded={menu === "help"} onClick={() => setMenu(menu === "help" ? null : "help")}>
              <CircleHelp size={16} />
            </button>
            <Popover open={menu === "help"} onClose={() => setMenu(null)} label="Help and shortcuts">
              <div className="pop-title">Shortcuts</div>
              <ul className="pop-list">
                <li><span>Search views</span><kbd>⌘K</kbd></li>
                <li><span>Focus search</span><kbd>/</kbd></li>
                <li><span>Close menu</span><kbd>Esc</kbd></li>
              </ul>
            </Popover>
          </div>
          <div className="topbar-menu-wrap">
            <button className="avatar" type="button" title="Profile and session" aria-label="Profile and session" aria-expanded={menu === "profile"} onClick={() => setMenu(menu === "profile" ? null : "profile")}>
              SN
            </button>
            <Popover open={menu === "profile"} onClose={() => setMenu(null)} label="Profile and session">
              <div className="pop-title">Local session</div>
              <p className="pop-empty">
                {data.source === "live"
                  ? `Studio talks to the AION host API on this machine (${AION_API_URL}). No account or cloud service is connected.`
                  : "Studio runs entirely in this browser. No account or cloud service is connected."}
              </p>
            </Popover>
          </div>
        </div>
      </header>

      <aside className="sidebar">
        <nav className="nav" aria-label="Primary">
          <div className="nav-group-title">Engineering</div>
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => `nav-item ${isActive ? "is-active" : ""}`}
            >
              <item.icon size={17} strokeWidth={1.8} aria-hidden="true" />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-section">
          <div className="nav-group-title">Workspaces</div>
          <ul className="ws-list" aria-label="Fleet machines">
            {data.fleet.map((entry) => {
              const active = entry.machine.id === data.machine.id;
              const state = entry.connected === null ? "local" : entry.connected && entry.specMatch !== false ? "online" : entry.specMatch === false ? "mismatch" : "offline";
              const stateLabel = { local: "Browser engine", online: `QNX · tcp/${entry.machine.port}`, mismatch: "Spec mismatch", offline: "QNX offline" }[state];
              return (
                <li key={entry.machine.id}>
                  <button
                    type="button"
                    className={`ws-item ${active ? "is-active" : ""}`}
                    aria-current={active ? "true" : undefined}
                    onClick={() => switchMachine(entry.machine.id)}
                    title={`${entry.machine.name} · ${entry.machine.workspace} · ${stateLabel}`}
                  >
                    <Boxes size={15} aria-hidden="true" />
                    <span className="ws-item-text">
                      <span className="ws-item-name">{entry.machine.workspace}</span>
                      <span className="ws-item-sub">{entry.machine.name}</span>
                    </span>
                    <span className={`ws-state ws-state-${state}`} aria-label={stateLabel} />
                  </button>
                </li>
              );
            })}
          </ul>
          <button className="ws-new" type="button" disabled title="Add a machine to specifications/fleet.yaml and recompile; Studio has no workspace editor.">
            <Plus size={14} aria-hidden="true" /> New Workspace
          </button>
        </div>

        <div className="sidebar-section">
          <div className="nav-group-title">Environment</div>
          <div className="env-item">
            <CircleDot size={13} aria-hidden="true" />
            <span>Simulation</span>
            <span className="env-tag is-active">Active</span>
          </div>
          <div className={`env-item ${qnxActive ? "" : "is-muted"}`} title={chip.title}>
            <CircleDot size={13} aria-hidden="true" />
            <span>QNX target</span>
            <span className={`env-tag ${qnxActive ? "is-active" : ""}`}>{qnxActive ? (runtime.os?.split(" ").slice(0, 2).join(" ") ?? "Online") : runtime.specMatch === false ? "Mismatch" : "Offline"}</span>
          </div>
        </div>

        <div className="sidebar-foot">
          <div className="sidebar-version">AION Studio 0.1.0 · spec {data.compile.specHash?.slice(0, 8) ?? "unresolved"}</div>
          <div className="sidebar-current">{current?.label ?? "Studio"} · {data.machine.name} · {qnxActive ? "QNX guest" : "simulation"}</div>
        </div>
      </aside>

      <div className="main">
        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
