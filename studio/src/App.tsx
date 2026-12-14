import { lazy, Suspense, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Shell } from "./components/Shell";
import { WorkspaceProvider } from "./app/WorkspaceProvider";
import { loadWorkspace, rememberMachine, selectedMachine } from "./data/workspace";
import { FleetSwitchContext } from "./app/fleet";
import { FLEET } from "@aion/engine";
import type { WorkspaceData } from "./data/workspace";
import type { AionClient } from "./api/client";

const Overview = lazy(() => import("./views/Overview").then((m) => ({ default: m.Overview })));
const MachineBuilder = lazy(() => import("./views/MachineBuilder").then((m) => ({ default: m.MachineBuilder })));
const Compiler = lazy(() => import("./views/Compiler").then((m) => ({ default: m.Compiler })));
const DigitalTwin = lazy(() => import("./views/DigitalTwin").then((m) => ({ default: m.DigitalTwin })));
const TimeDebugger = lazy(() => import("./views/TimeDebugger").then((m) => ({ default: m.TimeDebugger })));
const ExperimentLab = lazy(() => import("./views/ExperimentLab").then((m) => ({ default: m.ExperimentLab })));

function BootScreen({ message }: { message: string }) {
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
        <div className="boot-sub" role="status">{message}</div>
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

export default function App() {
  const [machineId, setMachineId] = useState(() => selectedMachine().id);
  const [loaded, setLoaded] = useState<{ data: WorkspaceData; client: AionClient } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState("Compiling the machine specification…");

  const switchMachine = (id: string) => {
    if (id === machineId || !FLEET.some((m) => m.id === id)) return;
    rememberMachine(id);
    const url = new URL(window.location.href);
    url.searchParams.set("machine", id);
    window.history.replaceState(null, "", url);
    setLoaded(null);
    setError(null);
    setMachineId(id);
  };

  useEffect(() => {
    let cancelled = false;
    const machine = FLEET.find((m) => m.id === machineId) ?? FLEET[0];
    loadWorkspace(machine, (message) => {
      if (!cancelled) setProgress(message);
    })
      .then((workspace) => {
        if (!cancelled) setLoaded(workspace);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [machineId]);

  if (error) return <FatalError message={error} />;
  if (!loaded) return <BootScreen message={progress} />;

  return (
    <FleetSwitchContext.Provider value={{ machineId, switchMachine }}>
    <WorkspaceProvider key={machineId} data={loaded.data} client={loaded.client}>
      <BrowserRouter>
        <Routes>
          <Route element={<Shell />}>
            <Route index element={page(<Overview />)} />
            <Route path="machine" element={page(<MachineBuilder />)} />
            <Route path="compiler" element={page(<Compiler />)} />
            <Route path="twin" element={page(<DigitalTwin />)} />
            <Route path="debugger" element={page(<TimeDebugger />)} />
            <Route path="experiments" element={page(<ExperimentLab />)} />
            <Route path="*" element={page(<Overview />)} />
          </Route>
        </Routes>
      </BrowserRouter>
    </WorkspaceProvider>
    </FleetSwitchContext.Provider>
  );
}
