import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { CompileResult, FaultWindow, MachineRun, RunMeta, RunMetrics, TraceEvent } from "@aion/engine";
import type { WorkspaceData } from "../data/workspace";
import { runtimeFromApi } from "../api/client";
import { runRef } from "../lib/run";
import type { AionClient, PartialRun, ReplayView, RuntimeView, StartRunRequest, TelemetryMessage } from "../api/client";

/** A run streaming from the host right now (no metrics until it finishes). */
export interface LiveRun extends PartialRun {
  /** Bumped on every flush so views re-render. */
  version: number;
}

export interface Notice {
  id: number;
  at: string;
  tone: "ok" | "bad" | "info";
  text: string;
}

interface WorkspaceContextValue {
  data: WorkspaceData;
  client: AionClient;
  runtime: RuntimeView;
  telemetryOpen: boolean;
  live: LiveRun | null;
  notices: Notice[];
  yaml: string;
  setYaml: (value: string) => void;
  compile: CompileResult & { matchesDeployed?: boolean | null };
  compiling: boolean;
  compileMs: number | null;
  validate: () => Promise<void>;
  resetYaml: () => void;
  /** Adds or replaces a completed run in data.runs. */
  upsertRun: (run: MachineRun) => void;
  startRun: (request: StartRunRequest) => Promise<string>;
  stopRun: (runId: string) => Promise<void>;
  injectFault: (runId: string, fault: FaultWindow) => Promise<FaultWindow>;
  replay: (runId: string) => Promise<ReplayView>;
  /** Starts a run (or fork) and resolves with the completed run, already added to data.runs. */
  runToCompletion: (start: () => Promise<{ run_id: string }>) => Promise<MachineRun>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

interface TickPayload {
  tick: number;
  input: MachineRun["inputs"][number];
  state: MachineRun["states"][number];
  output: MachineRun["outputs"][number];
  events: TraceEvent[];
}

export function WorkspaceProvider({ data: initial, client, children }: { data: WorkspaceData; client: AionClient; children: ReactNode }) {
  const [data, setData] = useState(initial);
  const [runtime, setRuntime] = useState<RuntimeView>(initial.runtime);
  const [telemetryOpen, setTelemetryOpen] = useState(false);
  const [live, setLive] = useState<LiveRun | null>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [yaml, setYaml] = useState(initial.specYaml);
  const [compile, setCompile] = useState<CompileResult & { matchesDeployed?: boolean | null }>(initial.compile);
  const [compiling, setCompiling] = useState(false);
  const [compileMs, setCompileMs] = useState<number | null>(null);

  const liveRef = useRef<LiveRun | null>(null);
  const dirty = useRef(false);
  const noticeId = useRef(0);
  const lastConnected = useRef(initial.runtime.connected);

  const notify = useCallback((tone: Notice["tone"], text: string) => {
    setNotices((prev) => [{ id: ++noticeId.current, at: new Date().toISOString(), tone, text }, ...prev].slice(0, 12));
  }, []);

  const upsertRun = useCallback((run: MachineRun) => {
    setData((d) => {
      const idx = d.runs.findIndex((r) => r.meta.runId === run.meta.runId);
      const runs = idx >= 0 ? d.runs.map((r, i) => (i === idx ? run : r)) : [...d.runs, run];
      return { ...d, runs };
    });
  }, []);

  /* ---------------- telemetry ---------------- */

  useEffect(() => {
    if (client.mode !== "live") return;
    const backfilling = new Set<string>();

    const ensureLive = (runId: string, meta: RunMeta | null) => {
      if (liveRef.current?.meta.runId === runId) return liveRef.current;
      if (!meta) {
        // Joined part-way: fetch what the host has recorded so far, then keep appending.
        if (!backfilling.has(runId)) {
          backfilling.add(runId);
          client
            .getPartialRun(runId)
            .then((partial) => {
              if (!partial) return;
              const cur = liveRef.current;
              if (cur && cur.meta.runId === runId) {
                // Merge: frames that arrived during the fetch are newer than the snapshot.
                const last = partial.inputs.at(-1)?.tick ?? -1;
                const keep = (t: number) => t > last;
                const newer = cur.inputs.map((_, i) => i).filter((i) => keep(cur.inputs[i].tick));
                liveRef.current = {
                  ...partial,
                  inputs: [...partial.inputs, ...newer.map((i) => cur.inputs[i])],
                  outputs: [...partial.outputs, ...newer.map((i) => cur.outputs[i])],
                  states: [...partial.states, ...newer.map((i) => cur.states[i])],
                  events: [...partial.events, ...cur.events.filter((e) => e.tick > last)],
                  version: cur.version + 1,
                };
              } else {
                liveRef.current = { ...partial, version: 1 };
              }
              dirty.current = true;
            })
            .catch(() => undefined);
        }
        return null;
      }
      liveRef.current = { meta, inputs: [], outputs: [], states: [], events: [], version: 0 };
      dirty.current = true;
      return liveRef.current;
    };

    const onMessage = (m: TelemetryMessage) => {
      if (m.type === "status") {
        const status = runtimeFromApi(m.payload as Parameters<typeof runtimeFromApi>[0]);
        setRuntime((prev) => ({ ...status, busy: status.busy ?? prev.busy }));
        if (status.connected !== lastConnected.current) {
          lastConnected.current = status.connected;
          if (status.connected) notify("ok", `QNX guest connected · ${status.os ?? "OS unknown"} · build ${status.buildId ?? "unknown"}`);
          else notify("bad", `QNX link down: ${status.lastError ?? "no detail"}`);
        }
        return;
      }
      if (m.type === "run") {
        const p = m.payload as { meta: RunMeta; metrics?: RunMetrics };
        if (!p.metrics) {
          ensureLive(m.runId, p.meta);
          setRuntime((r) => ({ ...r, busy: true, activeRunId: m.runId }));
          return;
        }
        // Finished: load the authoritative record from the host.
        notify(
          p.meta.status === "COMPLETED" ? "ok" : p.meta.status === "STOPPED" ? "info" : "bad",
          `Run #${runRef(p.meta.runId)} ${p.meta.status.toLowerCase()} · ${p.meta.mode === "LIVE_QNX" ? "QNX guest" : "SIMULATED"} · ${p.metrics.ticks} ticks`,
        );
        client
          .getRun(m.runId)
          .then((run) => {
            if (run) upsertRun(run);
          })
          .catch(() => undefined)
          .finally(() => {
            if (liveRef.current?.meta.runId === m.runId) {
              liveRef.current = null;
              dirty.current = true;
            }
          });
        return;
      }
      if (m.type === "tick") {
        const p = m.payload as TickPayload;
        const run = ensureLive(m.runId, null);
        if (!run || (run.inputs.at(-1)?.tick ?? -1) >= p.tick) return;
        run.inputs.push(p.input);
        run.outputs.push(p.output);
        run.states.push(p.state);
        run.events.push(...p.events);
        dirty.current = true;
        return;
      }
      if (m.type === "fault") {
        const f = (m.payload as { fault: FaultWindow }).fault;
        if (liveRef.current?.meta.runId === m.runId) liveRef.current.meta = { ...liveRef.current.meta, faults: [...liveRef.current.meta.faults, f] };
        notify("info", `Fault injected into #${runRef(m.runId)}: ${f.node} ${f.kind} ${f.startTick}–${f.endTick}`);
        return;
      }
      if (m.type === "replay") {
        const p = m.payload as { mismatches: number; compared_ticks?: number; comparedTicks?: number; mode?: string };
        notify(p.mismatches === 0 ? "ok" : "bad", `Replay of #${runRef(m.runId)}: ${p.mismatches} mismatches over ${p.comparedTicks ?? p.compared_ticks} ticks · ${p.mode ?? ""}`);
        return;
      }
      if (m.type === "error") notify("bad", `Run #${runRef(m.runId)}: ${String((m.payload as { message?: string }).message ?? "error")}`);
    };

    const unsubscribe = client.subscribeTelemetry(onMessage, setTelemetryOpen);
    // Flush streamed ticks to React at most ~12 times a second.
    const flush = window.setInterval(() => {
      if (!dirty.current) return;
      dirty.current = false;
      const cur = liveRef.current;
      setLive(cur ? { ...cur, version: cur.version + 1 } : null);
      if (cur) cur.version += 1;
    }, 80);
    return () => {
      unsubscribe();
      window.clearInterval(flush);
    };
  }, [client, notify, upsertRun]);

  /* ---------------- actions ---------------- */

  const startRun = useCallback(async (request: StartRunRequest) => (await client.startRun(request)).run_id, [client]);
  const stopRun = useCallback((runId: string) => client.stopRun(runId), [client]);
  const injectFault = useCallback((runId: string, fault: FaultWindow) => client.injectFault(runId, fault), [client]);

  const replay = useCallback(
    async (runId: string) => {
      const report = await client.replay(runId);
      setData((d) => (d.faulty.meta.runId === runId ? { ...d, replay: report } : d));
      return report;
    },
    [client],
  );

  const runToCompletion = useCallback(
    async (start: () => Promise<{ run_id: string }>) => {
      const { run_id } = await start();
      const run = await client.waitForRun(run_id);
      upsertRun(run);
      return run;
    },
    [client, upsertRun],
  );

  const validate = useCallback(async () => {
    setCompiling(true);
    const t0 = performance.now();
    try {
      const result = await client.compile(yaml);
      setCompile(result);
      setCompileMs(Math.round((performance.now() - t0) * 10) / 10);
    } catch (err) {
      setCompile({
        ok: false,
        diagnostics: [{ severity: "error", path: "$", message: err instanceof Error ? err.message : String(err) }],
        artifacts: {},
      });
    } finally {
      setCompiling(false);
    }
  }, [yaml, client]);

  const resetYaml = useCallback(() => {
    setYaml(initial.specYaml);
    setCompile(initial.compile);
    setCompileMs(null);
  }, [initial]);

  const dataWithRuntime = useMemo(() => ({ ...data, runtime }), [data, runtime]);

  const value = useMemo(
    () => ({
      data: dataWithRuntime,
      client,
      runtime,
      telemetryOpen,
      live,
      notices,
      yaml,
      setYaml,
      compile,
      compiling,
      compileMs,
      validate,
      resetYaml,
      upsertRun,
      startRun,
      stopRun,
      injectFault,
      replay,
      runToCompletion,
    }),
    [dataWithRuntime, client, runtime, telemetryOpen, live, notices, yaml, compile, compiling, compileMs, validate, resetYaml, upsertRun, startRun, stopRun, injectFault, replay, runToCompletion],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace must be used inside WorkspaceProvider");
  return ctx;
}
