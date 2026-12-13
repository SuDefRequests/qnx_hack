import { AION_API_URL, createLiveClient } from "../api/client";
import type { AionClient, ApiWorkspace } from "../api/client";
import { authHeaders, currentToken, notifyUnauthorized } from "../auth/session";
import { compileMachine } from "../engine/compile";
import { replayRun } from "../engine/sim";
import type { ReplayReport } from "../engine/sim";
import { simulateRun } from "../engine/sim";
import { DEFAULT_SPEC_YAML } from "../engine/spec";
import type { CompileResult, MachineRun, RuntimeStatus } from "../engine/spec";

export interface WorkspaceData {
  specYaml: string;
  compile: CompileResult;
  runs: MachineRun[];
  nominal: MachineRun;
  faulty: MachineRun;
  imu: MachineRun;
  fork: MachineRun;
  replay: ReplayReport;
  runtime: RuntimeStatus;
  loadedAt: string;
  /** Where the runs came from: the in-browser engine or the FastAPI host. */
  source: "local" | "host";
  /** The active workspace (robot project) and every workspace the host knows. */
  workspace: { id: string; name: string };
  workspaces: ApiWorkspace[];
}

export const WORKSPACE_META = {
  id: "warehouse-robotics",
  name: "Warehouse Robotics",
  environment: "Simulation",
  robot: "WarehouseBot",
  description: "Autonomous warehouse robot for material handling and intralogistics.",
};

export async function loadWorkspace(): Promise<WorkspaceData> {
  if (AION_API_URL) return loadHostWorkspace(createLiveClient(AION_API_URL));
  return loadLocalWorkspace();
}

const MAX_BOOT_RUNS = 12;

/** Loads the current specification, recorded runs and runtime status from the host API. */
async function loadHostWorkspace(client: AionClient): Promise<WorkspaceData> {
  const [specBody, runtime, summaries, wsList] = await Promise.all([
    fetch(`${AION_API_URL!.replace(/\/$/, "")}/machine/specification`, { headers: authHeaders() }).then(async (r) => {
      if (r.status === 401 && currentToken()) notifyUnauthorized();
      if (!r.ok) throw new Error(`GET /machine/specification failed (${r.status})`);
      return (await r.json()) as { yaml: string };
    }),
    client.getRuntimeStatus(),
    client.listRuns(),
    client.listWorkspaces(),
  ]);
  const activeWs = wsList.workspaces.find((w) => w.id === wsList.active_id);
  const compile = await client.compile(specBody.yaml);
  if (!compile.ok || !compile.spec || !compile.graph) {
    throw new Error("The host's current machine specification does not compile; fix it via PUT /machine/specification.");
  }
  const finished = summaries.filter(
    (r) => r.kind !== "replay" && r.status !== "CREATED" && r.status !== "RUNNING",
  );
  if (finished.length === 0) {
    throw new Error(
      `Workspace "${activeWs?.name ?? wsList.active_id}" has no recorded runs yet. Start one with POST /runs (or enable AION_SEED_DEMO_RUNS) and reload.`,
    );
  }
  // Prefer runs recorded with the current specification; older specs stay reachable by run id.
  const sameSpec = finished.filter((r) => r.spec_hash === compile.specHash);
  const pool = sameSpec.length > 0 ? sameSpec : finished;
  const loaded = await Promise.all(pool.slice(0, MAX_BOOT_RUNS).map((r) => client.getRun(r.run_id)));
  const runs = loaded.filter((r): r is MachineRun => r !== null).reverse(); // oldest first, like the local demo
  const latest = (pred: (r: MachineRun) => boolean) => [...runs].reverse().find(pred);
  const byScenario = (s: string) => latest((r) => r.meta.scenario === s && r.meta.kind !== "fork");
  const nominal = byScenario("E01") ?? latest((r) => r.meta.faults.length === 0) ?? runs[runs.length - 1];
  const faulty = byScenario("E02") ?? latest((r) => r.metrics.firstRevocationTick !== null) ?? nominal;
  const imu = byScenario("E03") ?? faulty;
  const fork = latest((r) => r.meta.parentRunId === faulty.meta.runId) ?? latest((r) => r.meta.kind === "fork") ?? faulty;
  const replay = (await client.getReplayStatus(faulty.meta.runId)) ?? {
    runId: faulty.meta.runId,
    comparedTicks: 0,
    mismatches: 0,
    firstMismatchTick: null,
    note: "not replayed yet",
  };
  return {
    specYaml: specBody.yaml,
    compile,
    runs,
    nominal,
    faulty,
    imu,
    fork,
    replay,
    runtime,
    loadedAt: new Date().toISOString(),
    source: "host",
    workspace: { id: wsList.active_id, name: activeWs?.name ?? "Workspace" },
    workspaces: wsList.workspaces,
  };
}

async function loadLocalWorkspace(): Promise<WorkspaceData> {
  const specYaml = DEFAULT_SPEC_YAML;
  const compile = await compileMachine(specYaml);
  if (!compile.ok || !compile.spec || !compile.graph) {
    throw new Error("The bundled machine specification failed to compile.");
  }
  const { spec, graph } = compile;

  const nominal = simulateRun({
    runId: "7840",
    label: "Nominal aisle run",
    spec,
    graph,
    faults: [],
    startedAt: "2026-12-13T00:20:00.000Z",
  });

  const faulty = simulateRun({
    runId: "7842",
    label: "LiDAR dropout",
    spec,
    graph,
    faults: [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }],
    startedAt: "2026-12-13T00:22:00.000Z",
  });

  const imu = simulateRun({
    runId: "7841",
    label: "IMU stale",
    spec,
    graph,
    faults: [{ node: "imu", kind: "stale", startTick: 200, endTick: 260 }],
    startedAt: "2026-12-13T00:21:00.000Z",
  });

  const checkpoint = faulty.states.find((s) => s.tick === 150) ?? faulty.states[0];
  const fork = simulateRun({
    runId: "7842-f1",
    label: "Fork: earlier LiDAR repair",
    spec,
    graph,
    faults: [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 230 }],
    startTick: checkpoint.tick,
    startXmm: checkpoint.xMm,
    startVMmS: checkpoint.vMmS,
    parentRunId: faulty.meta.runId,
    forkTick: checkpoint.tick,
    startedAt: "2026-12-13T00:24:00.000Z",
  });

  const replay = replayRun(spec, graph, faulty);

  const runtime: RuntimeStatus = {
    connected: false,
    os: null,
    specHash: null,
    buildId: null,
    lastError:
      "No QNX runtime configured. Start aion_supervisor and aion_bridge on the guest, then set VITE_AION_API.",
  };

  return {
    specYaml,
    compile,
    runs: [nominal, imu, faulty, fork],
    nominal,
    faulty,
    imu,
    fork,
    replay,
    runtime,
    loadedAt: new Date().toISOString(),
    source: "local",
    workspace: { id: WORKSPACE_META.id, name: WORKSPACE_META.name },
    workspaces: [],
  };
}
