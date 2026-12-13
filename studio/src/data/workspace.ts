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
}

export const WORKSPACE_META = {
  id: "warehouse-robotics",
  name: "Warehouse Robotics",
  environment: "Simulation",
  robot: "WarehouseBot",
  description: "Autonomous warehouse robot for material handling and intralogistics.",
};

export async function loadWorkspace(): Promise<WorkspaceData> {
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
  };
}
