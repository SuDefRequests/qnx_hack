import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Shell } from "./components/Shell";
import { WorkspaceProvider } from "./app/WorkspaceProvider";
import { AuthProvider } from "./auth/AuthProvider";
import { useAuth } from "./auth/context";
import { AuthPage } from "./views/AuthPage";
import { loadWorkspace } from "./data/workspace";
import type { WorkspaceData } from "./data/workspace";

const Overview = lazy(() => import("./views/Overview").then((m) => ({ default: m.Overview })));
const MachineBuilder = lazy(() => import("./views/MachineBuilder").then((m) => ({ default: m.MachineBuilder })));
const Compiler = lazy(() => import("./views/Compiler").then((m) => ({ default: m.Compiler })));
const DigitalTwin = lazy(() => import("./views/DigitalTwin").then((m) => ({ default: m.DigitalTwin })));
const TimeDebugger = lazy(() => import("./views/TimeDebugger").then((m) => ({ default: m.TimeDebugger })));
const ExperimentLab = lazy(() => import("./views/ExperimentLab").then((m) => ({ default: m.ExperimentLab })));

function BootScreen() {
  return (
    <div className="boot">
      <div className="boot-mark" aria-hidden="true">
        <svg width="40" height="40" viewBox="0 0 26 26" fill="none">
          <rect x="1" y="1" width="24" height="24" rx="7" stroke="currentColor" strokeOpacity="0.45" />
          <path d="M8 18.5 13 7l5 11.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M10.2 14.6h5.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
          <circle cx="13" cy="7" r="1.6" fill="currentColor" />
        </svg>
      </div>
      <div>
        <div className="boot-title">AION Studio</div>
        <div className="boot-sub">Compiling the machine specification and replaying the demo runs…</div>
      </div>
      <div className="boot-bar" role="progressbar" aria-label="Loading studio data">
        <span />
      </div>
    </div>
  );
}

function FatalError({ message }: { message: string }) {
  return (
    <div className="boot">
      <div className="boot-title">AION Studio could not start</div>
      <div className="boot-sub">{message}</div>
      <div className="boot-sub mono">Check the browser console for details.</div>
    </div>
  );
}

function RouteFallback() {
  return (
    <div className="route-fallback" role="status" aria-label="Loading view">
      <div className="boot-bar">
        <span />
      </div>
    </div>
  );
}

function page(element: ReactNode) {
  return <Suspense fallback={<RouteFallback />}>{element}</Suspense>;
}

/** The studio itself: only mounted for a signed-in user, so nothing is requested from the host before sign-in. */
function Studio() {
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadWorkspace()
      .then((workspace) => {
        if (!cancelled) setData(workspace);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // After a workspace switch, create or spec save the whole workspace is re-read
  // from the host; the provider remounts so every view starts from the new data.
  const reload = useCallback(async () => {
    setData(await loadWorkspace());
  }, []);

  if (error) return <FatalError message={error} />;
  if (!data) return <BootScreen />;

  return (
    <WorkspaceProvider key={`${data.workspace.id}:${data.loadedAt}`} data={data} onReload={reload}>
      <Routes>
        <Route element={<Shell />}>
          <Route index element={page(<Overview />)} />
          <Route path="machine" element={page(<MachineBuilder />)} />
          <Route path="compiler" element={page(<Compiler />)} />
          <Route path="twin" element={page(<DigitalTwin />)} />
          <Route path="debugger" element={page(<TimeDebugger />)} />
          <Route path="experiments" element={page(<ExperimentLab />)} />
          <Route path="login" element={<Navigate to="/" replace />} />
          <Route path="signup" element={<Navigate to="/" replace />} />
          <Route path="*" element={page(<Overview />)} />
        </Route>
      </Routes>
    </WorkspaceProvider>
  );
}

function Gate() {
  const { status } = useAuth();
  const location = useLocation();
  if (status === "loading") return <BootScreen />;
  if (status === "authenticated") return <Studio />;
  const here = location.pathname + location.search;
  const next = here === "/" || here.startsWith("/login") || here.startsWith("/signup") ? "" : `?next=${encodeURIComponent(here)}`;
  return (
    <Routes>
      <Route path="login" element={<AuthPage mode="login" />} />
      <Route path="signup" element={<AuthPage mode="signup" />} />
      <Route path="*" element={<Navigate to={`/login${next}`} replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Gate />
      </AuthProvider>
    </BrowserRouter>
  );
}
