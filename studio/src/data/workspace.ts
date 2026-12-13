import { DEFAULT_SPEC_YAML, compileMachine, forkOptions, replayRun, simulateRun } from "@aion/engine";
import type { CompileResult, FaultWindow, MachineRun, RunMeta, RunMetrics } from "@aion/engine";
import { AION_API_URL, ApiError, createLiveClient, createLocalClient } from "../api/client";
import type { AionClient, ReplayView, RunSummaryView, RuntimeView } from "../api/client";

export interface WorkspaceData {
  /** "live": runs come from the AION host API. "local": the in-browser engine, all SIMULATED. */
  source: "live" | "local";
  specYaml: string;
  compile: CompileResult;
  runs: MachineRun[];
  nominal: MachineRun;
  faulty: MachineRun;
  imu: MachineRun;
  fork: MachineRun;
  replay: ReplayView;
  runtime: RuntimeView;
  loadedAt: string;
}

export const WORKSPACE_META = {
  id: "warehouse-robotics",
  name: "Warehouse Robotics",
  environment: "Simulation",
  robot: "WarehouseBot",
  description: "Autonomous warehouse robot for material handling and intralogistics.",
};

/** The demo fork: resume the LiDAR run before the fault, with the sensor repaired at 230 instead of 300. */
export const DEMO_FORK_TICK = 150;
export const DEMO_FORK_FAULTS: FaultWindow[] = [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 230 }];
const MAX_LOADED_RUNS = 12;

export type Progress = (message: string) => void;

/* ---------------- local (no host API) ---------------- */

async function loadLocal(progress: Progress): Promise<{ data: WorkspaceData; client: AionClient }> {
  progress("Compiling the machine specification…");
  const specYaml = DEFAULT_SPEC_YAML;
  const compile = await compileMachine(specYaml);
  if (!compile.ok || !compile.spec || !compile.graph) throw new Error("The bundled machine specification failed to compile.");
  const { spec, graph } = compile;

  progress("Simulating the demo runs in the browser…");
  const run = (runId: string, label: string, scenarioId: string, faults: FaultWindow[]) =>
    simulateRun({ runId, label, spec, graph, faults, scenarioId, startedAt: new Date().toISOString() });
  const nominal = run("local-nominal", "Nominal aisle run", "nominal", []);
  const imu = run("local-imu", "IMU stale", "imu_stale", [{ node: "imu", kind: "stale", startTick: 200, endTick: 260 }]);
  const faulty = run("local-lidar", "LiDAR dropout", "lidar_dropout", [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }]);
  const fork = simulateRun(
    forkOptions(faulty, spec, graph, {
      runId: "local-lidar-f1",
      label: "Fork: earlier LiDAR repair",
      forkTick: DEMO_FORK_TICK,
      faults: DEMO_FORK_FAULTS,
      startedAt: new Date().toISOString(),
    }),
  );
  const replay: ReplayView = { ...replayRun(spec, graph, faulty), replayedAt: new Date().toISOString() };

  const runtime: RuntimeView = {
    connected: false,
    os: null,
    specHash: null,
    buildId: null,
    lastError: 'No host API configured. Run "npm run serve" and start Studio with VITE_AION_API=http://127.0.0.1:8000.',
    specMatch: null,
    hostSpecHash: graph.specHash,
    target: null,
    checkedAt: null,
    busy: false,
    activeRunId: null,
  };
  const runs = [nominal, imu, faulty, fork];
  const client = createLocalClient({ spec, graph, specYaml, runs, replays: new Map([[faulty.meta.runId, [replay]]]), runtime });
  return {
    client,
    data: { source: "local", specYaml, compile, runs, nominal, faulty, imu, fork, replay, runtime, loadedAt: new Date().toISOString() },
  };
}

/* ---------------- live (AION host API) ---------------- */

type Summary = RunSummaryView & { metrics: RunMetrics };

function pickLatest(runs: RunSummaryView[], specHash: string, match: (meta: RunMeta) => boolean, preferLive: boolean): Summary | undefined {
  const done = runs.filter(
    (r): r is Summary => r.metrics !== null && r.meta.status === "COMPLETED" && r.meta.specHash === specHash && match(r.meta),
  );
  return (preferLive ? done.find((r) => r.meta.mode === "LIVE_QNX") : undefined) ?? done[0];
}

async function loadLive(baseUrl: string, progress: Progress): Promise<{ data: WorkspaceData; client: AionClient }> {
  const client = createLiveClient(baseUrl);
  progress(`Connecting to the AION host at ${baseUrl}…`);
  const served = await client.getGraph();

  // Compile the host's spec in the browser with the same engine; the hashes must agree.
  const compile = await compileMachine(served.specYaml);
  if (!compile.ok || !compile.graph || compile.specHash !== served.specHash) {
    throw new Error(`Studio compiled spec ${compile.specHash?.slice(0, 12) ?? "?"} but the host serves ${served.specHash.slice(0, 12)}. Update Studio and the host from the same commit.`);
  }
  const specHash = served.specHash;

  progress("Reading the QNX runtime status…");
  let runtime = await client.getRuntimeStatus();
  if (runtime.activeRunId) {
    progress(`Waiting for run ${runtime.activeRunId}, already in progress on the host…`);
    await client.waitForRun(runtime.activeRunId).catch(() => undefined);
    runtime = await client.getRuntimeStatus();
  }
  const qnxUsable = runtime.connected && runtime.specMatch !== false;
  const backend = qnxUsable ? undefined : ("simulated" as const);
  let { runs: summaries } = await client.listRuns();

  /** Runs `start` when the host's single run slot is free; another Studio tab may be recording too. */
  const whenFree = async <T,>(start: () => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await start();
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 409 || !err.message.startsWith("busy") || attempt > 20) throw err;
        const active = (await client.getRuntimeStatus()).activeRunId;
        progress(`Waiting for run ${active ?? ""} in progress on the host…`);
        if (active) await client.waitForRun(active).catch(() => undefined);
      }
    }
  };

  // Record whichever demo runs are missing. Through QNX when the guest is up; otherwise the host
  // model runs them and they are stored and shown as SIMULATED.
  const record = async (label: string, scenario: string) => {
    progress(`Recording "${label}" ${qnxUsable ? "through the QNX guest" : "with the host model (QNX offline)"}…`);
    const started = await whenFree(() => client.startRun({ scenario, pace: "fast", backend }));
    return client.waitForRun(started.run_id);
  };
  const roles: [key: "nominal" | "imu" | "faulty", scenario: string, label: string][] = [
    ["nominal", "nominal", "Nominal aisle run"],
    ["imu", "imu_stale", "IMU stale"],
    ["faulty", "lidar_dropout", "LiDAR dropout"],
  ];
  const chosen: Partial<Record<"nominal" | "imu" | "faulty" | "fork", MachineRun>> = {};
  for (const [key, scenario, label] of roles) {
    const existing = pickLatest(summaries, specHash, (m) => m.scenarioId === scenario && !m.parentRunId, qnxUsable);
    if (existing && (existing.meta.mode === "LIVE_QNX" || !qnxUsable)) {
      chosen[key] = (await client.getRun(existing.meta.runId)) ?? undefined;
    }
    if (!chosen[key]) {
      // Re-check first: a concurrent Studio session may have just recorded it.
      summaries = (await client.listRuns()).runs;
      const fresh = pickLatest(summaries, specHash, (m) => m.scenarioId === scenario && !m.parentRunId, qnxUsable);
      if (fresh && (fresh.meta.mode === "LIVE_QNX" || !qnxUsable)) chosen[key] = (await client.getRun(fresh.meta.runId)) ?? undefined;
      if (!chosen[key]) {
        chosen[key] = await record(label, scenario);
        summaries = (await client.listRuns()).runs;
      }
    }
  }
  const faulty = chosen.faulty!;

  const existingFork = pickLatest(summaries, specHash, (m) => m.parentRunId === faulty.meta.runId, false);
  if (existingFork) chosen.fork = (await client.getRun(existingFork.meta.runId)) ?? undefined;
  if (!chosen.fork) {
    progress(`Forking run ${faulty.meta.runId} at tick ${DEMO_FORK_TICK} with an earlier LiDAR repair…`);
    const started = await whenFree(() =>
      client.fork(faulty.meta.runId, DEMO_FORK_TICK, DEMO_FORK_FAULTS, {
        backend: faulty.meta.mode === "LIVE_QNX" && qnxUsable ? "qnx" : "simulated",
        pace: "fast",
      }),
    );
    chosen.fork = await client.waitForRun(started.run_id);
    summaries = (await client.listRuns()).runs;
  }

  let replays = await client.getReplays(faulty.meta.runId);
  if (replays.length === 0) {
    progress(`Replaying run ${faulty.meta.runId}…`);
    await whenFree(() => client.replay(faulty.meta.runId, faulty.meta.mode === "LIVE_QNX" && qnxUsable ? "qnx" : "simulated"));
    replays = await client.getReplays(faulty.meta.runId);
  }
  const replay = replays[replays.length - 1];

  progress("Loading recorded runs…");
  const pinned = [chosen.nominal!, chosen.imu!, faulty, chosen.fork!];
  const pinnedIds = new Set(pinned.map((r) => r.meta.runId));
  const others = summaries
    .filter((s) => s.metrics && s.meta.status !== "RUNNING" && s.meta.specHash === specHash && !pinnedIds.has(s.meta.runId))
    .slice(0, MAX_LOADED_RUNS - pinned.length);
  const extra = (await Promise.all(others.map((s) => client.getRun(s.meta.runId).catch(() => null)))).filter((r): r is MachineRun => r !== null);

  return {
    client,
    data: {
      source: "live",
      specYaml: served.specYaml,
      compile,
      runs: [...pinned, ...extra],
      nominal: chosen.nominal!,
      faulty,
      imu: chosen.imu!,
      fork: chosen.fork!,
      replay,
      runtime: await client.getRuntimeStatus(),
      loadedAt: new Date().toISOString(),
    },
  };
}

let loading: Promise<{ data: WorkspaceData; client: AionClient }> | null = null;
const listeners = new Set<Progress>();

/**
 * Loads the workspace once per page. React StrictMode mounts effects twice in development; without
 * this, two loaders would race to record the same demo runs on the host.
 */
export function loadWorkspace(progress: Progress = () => undefined): Promise<{ data: WorkspaceData; client: AionClient }> {
  listeners.add(progress);
  if (!loading) {
    const report: Progress = (message) => listeners.forEach((l) => l(message));
    loading = (AION_API_URL ? loadLive(AION_API_URL, report) : loadLocal(report)).catch((err) => {
      loading = null; // allow a retry after a reload
      throw err;
    });
  }
  return loading;
}
