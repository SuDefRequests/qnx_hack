import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  Bot,
  Boxes,
  ChevronDown,
  CircleDot,
  Clock3,
  Code2,
  FlaskConical,
  LayoutDashboard,
  OctagonX,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { useWorkspace } from "../app/WorkspaceProvider";
import { Button } from "./ui";
import { Popover } from "./Popover";
import { HelpMenu, NotificationsMenu, ProfileMenu } from "./TopbarMenus";
import { WorkspaceModal } from "./WorkspaceModal";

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

export function Shell() {
  const { data, client, hardware, hardwareAction, hardwareError, switchWorkspace, deleteWorkspace } = useWorkspace();
  const [creating, setCreating] = useState(false);
  const [wsBusy, setWsBusy] = useState<string | null>(null);
  const [wsError, setWsError] = useState<string | null>(null);
  const workspaceAction = async (id: string, action: () => Promise<void>) => {
    setWsBusy(id);
    setWsError(null);
    try {
      await action();
    } catch (err) {
      setWsError(err instanceof Error ? err.message : String(err));
    } finally {
      setWsBusy(null);
    }
  };
  const location = useLocation();
  const current = NAV.find((n) => (n.end ? location.pathname === n.to : location.pathname.startsWith(n.to)));
  const runtime = data.runtime;
  const liveQnx = runtime.connected && runtime.liveExecutionAvailable === true;
  const sourceTitle =
    client.mode !== "live"
      ? "All data is computed by the in-browser deterministic engine; no host API or QNX guest is attached."
      : liveQnx
        ? "Host API connected and the QNX guest verified by HELLO. Each run is labelled LIVE_QNX or SIMULATED."
        : "Host API connected. Runs execute in the labelled SIMULATED mode until a QNX guest with the current spec is verified.";
  const [menu, setMenu] = useState<"bell" | "help" | "profile" | "robot" | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const navigate = useNavigate();

  // Keyboard: "?" opens help, "g" then a letter jumps to a view. Ignored while typing or with modifiers.
  useEffect(() => {
    let armedUntil = 0;
    const GO: Record<string, string> = { o: "/", m: "/machine", c: "/compiler", t: "/twin", d: "/debugger", e: "/experiments" };
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (target && (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable)) return;
      if (e.key === "?") {
        e.preventDefault();
        setMenu((m) => (m === "help" ? null : "help"));
        return;
      }
      if (Date.now() < armedUntil && GO[e.key.toLowerCase()]) {
        e.preventDefault();
        armedUntil = 0;
        navigate(GO[e.key.toLowerCase()]);
        return;
      }
      armedUntil = e.key === "g" ? Date.now() + 1200 : 0;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);
  const robotConnected = hardware?.connected === true;
  const flags = hardware?.robot?.flagNames ?? {};
  const estop = flags.estop === true;
  const robotLabel = !robotConnected
    ? "Robot offline"
    : hardware.armed
      ? "Robot armed"
      : estop
        ? "E-stop engaged"
        : "Robot disarmed";
  // Where the active workspace executes: the strongest verified target wins.
  const environment = robotConnected
    ? hardware.mode === "HARDWARE_EMULATED"
      ? "Robot (bench)"
      : "Physical robot"
    : liveQnx
      ? "Live QNX"
      : "Simulation";
  const robotNote = hardwareError ?? hardware?.lastError ?? hardware?.profileProblems[0] ?? null;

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
          <span className={`top-chip ${liveQnx ? "top-chip-ok" : "top-chip-info"}`} title={sourceTitle}>
            <FlaskConical size={12} aria-hidden="true" /> {liveQnx ? "Live QNX" : client.mode === "live" ? "Host · simulated" : "Simulated"}
          </span>
          <span className={`top-chip ${runtime.connected ? "top-chip-ok" : "top-chip-danger"}`} title={runtime.lastError ?? "QNX runtime connected"}>
            <span className="top-chip-dot" aria-hidden="true" /> QNX {runtime.connected ? "online" : "offline"}
          </span>
          {client.mode === "live" && (
            <div className="topbar-menu-wrap">
              <button
                type="button"
                className={`top-chip top-chip-btn ${!robotConnected ? "" : hardware.armed || estop ? "top-chip-danger" : "top-chip-ok"}`}
                title="Robot operator link"
                aria-expanded={menu === "robot"}
                onClick={() => setMenu(menu === "robot" ? null : "robot")}
              >
                <Bot size={12} aria-hidden="true" /> {robotLabel}
                {hardware?.mode === "HARDWARE_EMULATED" ? " · bench" : ""}
              </button>
              <Popover open={menu === "robot"} onClose={() => setMenu(null)} label="Robot operator">
                <div className="pop-title">Robot</div>
                <ul className="pop-list">
                  <li><span>Controller</span><span>{hardware?.configuredEndpoint ?? "not configured"}</span></li>
                  {hardware?.controller && (
                    <>
                      <li><span>Build</span><span>{hardware.controller.platform} · {hardware.controller.buildId}</span></li>
                      <li><span>I/O board</span><span>{hardware.controller.board} · {hardware.controller.firmware}</span></li>
                    </>
                  )}
                  {hardware?.robot && (
                    <>
                      <li><span>MCU link</span><span>{hardware.robot.link === 1 ? "up" : "down"}</span></li>
                      <li><span>E-stop</span><span>{estop ? "engaged" : "released"}</span></li>
                      <li><span>Motor power</span><span>{flags.motor_power ? "present" : "absent"}</span></li>
                      <li><span>Front distance</span><span>{hardware.robot.frontMm < 0 ? "clear" : `${hardware.robot.frontMm} mm`}</span></li>
                      <li><span>Loop late (max)</span><span>{hardware.robot.jitterMaxUs} µs</span></li>
                    </>
                  )}
                </ul>
                {robotNote && <p className="pop-empty">{robotNote}</p>}
                <div className="pop-actions">
                  {!robotConnected ? (
                    <Button size="sm" variant="primary" onClick={() => void hardwareAction("connect")}>Connect</Button>
                  ) : (
                    <>
                      {hardware.armed ? (
                        <Button size="sm" onClick={() => void hardwareAction("disarm")}>Disarm</Button>
                      ) : (
                        <Button size="sm" variant="primary" disabled={!hardware.configured} onClick={() => void hardwareAction("arm")}>Arm</Button>
                      )}
                      <Button size="sm" variant="ghost" disabled={hardware.runActive} onClick={() => void hardwareAction("disconnect")}>Disconnect</Button>
                    </>
                  )}
                </div>
                <p className="pop-empty">Arming enables the motors. The hardware e-stop always overrides software.</p>
              </Popover>
            </div>
          )}
          {robotConnected && (
            <button
              type="button"
              className="top-stop"
              title="Software stop: ends any run and disarms. The hardware e-stop is independent of this button."
              onClick={() => void hardwareAction("stop")}
            >
              <OctagonX size={13} aria-hidden="true" /> Stop robot
            </button>
          )}
          <NotificationsMenu open={menu === "bell"} onToggle={() => setMenu(menu === "bell" ? null : "bell")} onClose={closeMenu} />
          <HelpMenu open={menu === "help"} onToggle={() => setMenu(menu === "help" ? null : "help")} onClose={closeMenu} />
          <ProfileMenu open={menu === "profile"} onToggle={() => setMenu(menu === "profile" ? null : "profile")} onClose={closeMenu} />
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
          {(data.workspaces.length ? data.workspaces : [{ id: data.workspace.id, name: data.workspace.name, machine: null, runs: data.runs.length }]).map((w) => {
            const active = w.id === data.workspace.id;
            return (
              <div key={w.id} className={`ws-row ${active ? "is-active" : ""}`}>
                <button
                  type="button"
                  className={`ws-item ${active ? "is-active" : ""}`}
                  aria-current={active ? "true" : undefined}
                  disabled={active || wsBusy !== null}
                  title={active ? `${w.name} (active)` : `Switch to ${w.name}${w.machine ? ` · ${w.machine}` : ""} · ${w.runs} runs`}
                  onClick={() => void workspaceAction(w.id, () => switchWorkspace(w.id))}
                >
                  <Boxes size={15} aria-hidden="true" />
                  <span className="ws-item-name">{wsBusy === w.id ? "Switching…" : w.name}</span>
                  {active && <ChevronDown size={14} aria-hidden="true" />}
                </button>
                {!active && client.mode === "live" && (
                  <button
                    type="button"
                    className="ws-del"
                    aria-label={`Delete workspace ${w.name}`}
                    title="Delete (archive) this workspace. Its recorded traces are kept on disk."
                    disabled={wsBusy !== null}
                    onClick={() => {
                      if (window.confirm(`Delete workspace "${w.name}"? It is hidden from Studio; its recorded traces stay on disk.`)) {
                        void workspaceAction(w.id, () => deleteWorkspace(w.id));
                      }
                    }}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
          <div className="ws-item ws-sub" title="Where runs of this workspace execute right now">
            <span className={`ws-dot ${environment === "Simulation" ? "" : "is-live"}`} aria-hidden="true" />
            <span>{environment}</span>
          </div>
          {wsError && <p className="ws-error" role="alert">{wsError}</p>}
          <button
            className="ws-new"
            type="button"
            disabled={client.mode !== "live"}
            title={client.mode === "live" ? "Create a workspace from a robot template or your own YAML" : "Workspaces need the host API (VITE_AION_API)."}
            onClick={() => setCreating(true)}
          >
            <Plus size={14} aria-hidden="true" /> New Workspace
          </button>
          {creating && <WorkspaceModal onClose={() => setCreating(false)} />}
        </div>

        <div className="sidebar-section">
          <div className="nav-group-title">Environment</div>
          <div className={`env-item ${robotConnected || liveQnx ? "is-muted" : ""}`}>
            <CircleDot size={13} aria-hidden="true" />
            <span>Simulation</span>
            <span className={`env-tag ${robotConnected || liveQnx ? "" : "is-active"}`}>{robotConnected || liveQnx ? "Available" : "Active"}</span>
          </div>
          <div className={`env-item ${runtime.connected ? "" : "is-muted"}`}>
            <CircleDot size={13} aria-hidden="true" />
            <span>QNX target</span>
            <span className={`env-tag ${liveQnx ? "is-active" : ""}`}>{runtime.connected ? "Online" : "Offline"}</span>
          </div>
          {client.mode === "live" && (
            <div className={`env-item ${robotConnected ? "" : "is-muted"}`}>
              <CircleDot size={13} aria-hidden="true" />
              <span>Robot</span>
              <span className={`env-tag ${hardware?.armed ? "is-active" : ""}`}>
                {!robotConnected ? "Offline" : hardware.armed ? "Armed" : "Connected"}
              </span>
            </div>
          )}
        </div>

        <div className="sidebar-foot">
          <div className="sidebar-version">AION Studio 0.1.0 · spec {data.compile.specHash?.slice(0, 8) ?? "unresolved"}</div>
          <div className="sidebar-current">{current?.label ?? "Studio"} · {environment}</div>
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
