import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { WorkspaceData } from "../data/workspace";
import type { CompileResult, HardwareStatus, MachineRun, RuntimeStatus } from "../engine/spec";
import { createAionClient } from "../api/client";
import type { AionClient, HardwareAction } from "../api/client";

interface WorkspaceContextValue {
  data: WorkspaceData;
  client: AionClient;
  yaml: string;
  setYaml: (value: string) => void;
  compile: CompileResult;
  compiling: boolean;
  compileMs: number | null;
  validate: () => Promise<void>;
  resetYaml: () => void;
  /** Adds runs created after boot (experiments, forks) to every view. */
  registerRuns: (runs: MachineRun[]) => void;
  /** Re-reads the QNX runtime status from the host (no-op for the local engine). */
  refreshRuntime: () => Promise<void>;
  /** Robot operator link; null when no host API is attached. */
  hardware: HardwareStatus | null;
  hardwareAction: (action: HardwareAction) => Promise<void>;
  hardwareError: string | null;
  /** Re-reads the active workspace (spec, runs, runtime) from the host. */
  reloadWorkspace: () => Promise<void>;
  switchWorkspace: (id: string) => Promise<void>;
  createWorkspace: (name: string, template: string | null, yaml: string) => Promise<void>;
  deleteWorkspace: (id: string) => Promise<void>;
  /** Stores the editor YAML as a new specification version, then reloads. */
  saveSpec: () => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

const RUNTIME_POLL_MS = 10_000;
// While a robot is connected its e-stop / link state is shown live.
const HARDWARE_POLL_MS = 1_000;

export function WorkspaceProvider({
  data,
  children,
  onReload,
}: {
  data: WorkspaceData;
  children: ReactNode;
  onReload?: () => Promise<void>;
}) {
  const [yaml, setYaml] = useState(data.specYaml);
  const [compile, setCompile] = useState<CompileResult>(data.compile);
  const [compiling, setCompiling] = useState(false);
  const [compileMs, setCompileMs] = useState<number | null>(null);
  const [runtime, setRuntime] = useState<RuntimeStatus>(data.runtime);
  const [extraRuns, setExtraRuns] = useState<MachineRun[]>([]);
  const [hardware, setHardware] = useState<HardwareStatus | null>(null);
  const [hardwareError, setHardwareError] = useState<string | null>(null);
  const client = useMemo(() => createAionClient(data), [data]);

  const refreshHardware = useCallback(async () => {
    if (client.mode !== "live") return;
    try {
      setHardware(await client.getHardwareStatus());
    } catch {
      setHardware(null);
    }
  }, [client]);

  const hardwareAction = useCallback(
    async (action: HardwareAction) => {
      setHardwareError(null);
      try {
        setHardware(await client.hardwareAction(action));
      } catch (err) {
        setHardwareError(err instanceof Error ? err.message : String(err));
        void refreshHardware();
      }
    },
    [client, refreshHardware],
  );

  const robotLinked = hardware?.connected === true;
  useEffect(() => {
    if (client.mode !== "live") return;
    void refreshHardware();
    const timer = window.setInterval(() => void refreshHardware(), robotLinked ? HARDWARE_POLL_MS : RUNTIME_POLL_MS);
    return () => window.clearInterval(timer);
  }, [client, refreshHardware, robotLinked]);

  const refreshRuntime = useCallback(async () => {
    if (client.mode !== "live") return;
    try {
      setRuntime(await client.getRuntimeStatus());
    } catch (err) {
      setRuntime((prev) => ({
        ...prev,
        connected: false,
        lastError: `host API unreachable: ${err instanceof Error ? err.message : String(err)}`,
      }));
    }
  }, [client]);

  // Live mode: runtime status follows telemetry, with a slow poll as a fallback.
  useEffect(() => {
    if (client.mode !== "live") return;
    const timer = window.setInterval(() => void refreshRuntime(), RUNTIME_POLL_MS);
    const unsubscribe = client.subscribeTelemetry((message) => {
      if (message.type === "runtime_status" || message.type === "hello" || message.type === "disconnected") {
        void refreshRuntime();
      }
    });
    return () => {
      window.clearInterval(timer);
      unsubscribe();
    };
  }, [client, refreshRuntime]);

  const registerRuns = useCallback((runs: MachineRun[]) => {
    setExtraRuns((prev) => {
      const known = new Set([...data.runs, ...prev].map((r) => r.meta.runId));
      return [...prev, ...runs.filter((r) => !known.has(r.meta.runId))];
    });
  }, [data.runs]);

  const validate = useCallback(async () => {
    setCompiling(true);
    const t0 = performance.now();
    try {
      const result = await client.compile(yaml);
      setCompile(result);
      setCompileMs(Math.round((performance.now() - t0) * 10) / 10);
      void refreshRuntime();
    } catch (err) {
      setCompile({
        ok: false,
        diagnostics: [
          {
            severity: "error",
            path: "$",
            message: err instanceof Error ? err.message : String(err),
          },
        ],
        artifacts: {},
      });
    } finally {
      setCompiling(false);
    }
  }, [yaml, client, refreshRuntime]);

  const resetYaml = useCallback(() => {
    setYaml(data.specYaml);
    setCompile(data.compile);
    setCompileMs(null);
  }, [data]);

  const reloadWorkspace = useCallback(async () => {
    if (onReload) await onReload();
  }, [onReload]);

  const switchWorkspace = useCallback(
    async (id: string) => {
      await client.activateWorkspace(id);
      await reloadWorkspace();
    },
    [client, reloadWorkspace],
  );

  const createWorkspace = useCallback(
    async (name: string, template: string | null, specYaml: string) => {
      await client.createWorkspace(name, template, specYaml);
      await reloadWorkspace();
    },
    [client, reloadWorkspace],
  );

  const deleteWorkspace = useCallback(
    async (id: string) => {
      await client.deleteWorkspace(id);
      await reloadWorkspace();
    },
    [client, reloadWorkspace],
  );

  const saveSpec = useCallback(async () => {
    await client.saveSpecification(yaml);
    if (client.mode === "live") await reloadWorkspace();
  }, [client, yaml, reloadWorkspace]);

  const view = useMemo<WorkspaceData>(
    () => ({ ...data, runtime, runs: extraRuns.length ? [...data.runs, ...extraRuns] : data.runs }),
    [data, runtime, extraRuns],
  );

  const value = useMemo(
    () => ({
      data: view,
      client,
      yaml,
      setYaml,
      compile,
      compiling,
      compileMs,
      validate,
      resetYaml,
      registerRuns,
      refreshRuntime,
      hardware,
      hardwareAction,
      hardwareError,
      reloadWorkspace,
      switchWorkspace,
      createWorkspace,
      deleteWorkspace,
      saveSpec,
    }),
    [view, client, yaml, compile, compiling, compileMs, validate, resetYaml, registerRuns, refreshRuntime, hardware,
      hardwareAction, hardwareError, reloadWorkspace, switchWorkspace, createWorkspace, deleteWorkspace, saveSpec],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace must be used inside WorkspaceProvider");
  return ctx;
}
