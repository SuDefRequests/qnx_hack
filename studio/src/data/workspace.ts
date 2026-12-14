import { FLEET, compileMachine, fleetSpecYaml, forkOptions, replayRun, scenariosFor, simulateRun } from "@aion/engine";
import type { CompileResult, FaultWindow, FleetMachine, MachineRun, RunMeta, RunMetrics, Scenario } from "@aion/engine";
import { AION_API_URL, ApiError, createLiveClient, createLocalClient } from "../api/client";
import type { AionClient, ReplayView, RunSummaryView, RuntimeView } from "../api/client";

/** One fleet machine as the workspace switcher shows it. */
export interface FleetEntry {
  machine: FleetMachine;
  /** From the host's /machines (null in local mode or before the host answered). */
  connected: boolean | null;
  specMatch: boolean | null;
}

export interface WorkspaceData {
  /** "live": runs come from the AION host API. "local": the in-browser engine, all SIMULATED. */
  source: "live" | "local";
  machine: FleetMachine;
  scenarios: Scenario[];
  fleet: FleetEntry[];
  specYaml: string;
  compile: CompileResult;
  runs: MachineRun[];
  nominal: MachineRun;
  /** The machine's primary fault scenario (the one the fork repairs). */
  faulty: MachineRun;
  /** A second fault scenario. */
  secondary: MachineRun;
  fork: MachineRun;
  replay: ReplayView;
  runtime: RuntimeView;
  loadedAt: string;
}

/** Product copy for each machine kind (descriptions only; every figure comes from runs). */
export const KIND_COPY: Record<FleetMachine["kind"], { robot: string; description: string }> = {
  amr: { robot: "Autonomous mobile robot", description: "Autonomous warehouse robot for material handling and intralogistics." },
  arm: { robot: "Six-axis industrial arm", description: "Pick-and-place cell with a six-axis arm, wrist camera, force/torque sensing and a light curtain." },
  rover: { robot: "Field rover", description: "Outdoor survey rover whose tracks and wheel encoders sit behind a motor-control MCU on a serial link." },
  drone: { robot: "Quadcopter", description: "Inspection quadcopter with GPS, barometer, IMU and a gimbal camera." },
};

/** The demo scenarios of each machine: the primary one is forked with an earlier repair. */
export const DEMO_SCENARIOS: Record<string, { primary: string; secondary: string }> = {
  warehouse_bot: { primary: "lidar_dropout", secondary: "imu_stale" },
  arm_cell: { primary: "j3_unavailable", secondary: "light_curtain_trip" },
  field_rover: { primary: "mcu_link_loss", secondary: "estop_pressed" },
  quadcopter: { primary: "gps_dropout", secondary: "rotor_failure" },
};

function demoFor(machine: FleetMachine): { primary: Scenario; secondary: Scenario; nominal: Scenario } {
  const catalogue = scenariosFor(machine.id);
  const named = DEMO_SCENARIOS[machine.id];
  const faulted = catalogue.filter((s) => s.faults.length > 0);
  const primary = catalogue.find((s) => s.id === named?.primary) ?? faulted[0];
  const secondary = catalogue.find((s) => s.id === named?.secondary) ?? faulted[1] ?? primary;
  const nominal = catalogue.find((s) => s.faults.length === 0) ?? { id: "nominal", label: "Nominal", description: "", faults: [] };
  return { primary, secondary, nominal };
}

/**
 * The demo fork of a machine: resume its primary fault run 50 ticks before the fault,
 * with every fault window cut to a third (an earlier repair).
 */
export function demoFork(machine: FleetMachine): { forkTick: number; faults: FaultWindow[] } {
  const { primary } = demoFor(machine);
  const start = Math.min(...primary.faults.map((f) => f.startTick));
  return {
    forkTick: Math.max(0, start - 50),
    faults: primary.faults.map((f) => ({ ...f, endTick: f.startTick + Math.max(1, Math.round((f.endTick - f.startTick) / 3)) })),
  };
}

/** The selected machine, remembered across reloads (?machine=<id> wins). */
export function selectedMachine(): FleetMachine {
  const fromUrl = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("machine") : null;
  const stored = typeof localStorage !== "undefined" ? localStorage.getItem("aion.machine") : null;
  return FLEET.find((m) => m.id === fromUrl) ?? FLEET.find((m) => m.id === stored) ?? FLEET[0];
}

export function rememberMachine(id: string): void {
  try {
    localStorage.setItem("aion.machine", id);
  } catch {
    // private mode: the choice lasts for this page only
  }
}

const MAX_LOADED_RUNS = 12;

export type Progress = (message: string) => void;

/* ---------------- local (no host API) ---------------- */

async function loadLocal(machine: FleetMachine, progress: Progress): Promise<{ data: WorkspaceData; client: AionClient }> {
  progress(`Compiling ${machine.name}…`);
  const specYaml = fleetSpecYaml(machine);
  const compile = await compileMachine(specYaml);
  if (!compile.ok || !compile.spec || !compile.graph) throw new Error(`The bundled specification of ${machine.id} failed to compile.`);
  const { spec, graph } = compile;

  progress("Simulating the demo runs in the browser…");
  const demo = demoFor(machine);
  const run = (s: Scenario) =>
    simulateRun({
      runId: `local-${machine.id}-${s.id}`,
      label: s.label,
      spec,
      graph,
      faults: s.faults.map((f) => ({ ...f })),
      scenarioId: s.id,
      goalMm: machine.mission.goalMm,
      maxTicks: machine.mission.maxTicks,
      startedAt: new Date().toISOString(),
    });
  const nominal = run(demo.nominal);
  const secondary = run(demo.secondary);
  const faulty = run(demo.primary);
  const forkPlan = demoFork(machine);
  const fork = simulateRun(
    forkOptions(faulty, spec, graph, {
      runId: `local-${machine.id}-${demo.primary.id}-f1`,
      label: `Fork: earlier repair (${demo.primary.label})`,
      forkTick: forkPlan.forkTick,
      faults: forkPlan.faults,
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
  const runs = [nominal, secondary, faulty, fork];
  const client = createLocalClient({ machine, spec, graph, specYaml, runs, replays: new Map([[faulty.meta.runId, [replay]]]), runtime });
  return {
    client,
    data: {
      source: "local",
      machine,
      scenarios: scenariosFor(machine.id),
      fleet: FLEET.map((m) => ({ machine: m, connected: null, specMatch: null })),
      specYaml,
      compile,
      runs,
      nominal,
      faulty,
      secondary,
      fork,
      replay,
      runtime,
      loadedAt: new Date().toISOString(),
    },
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

async function fleetStatus(baseUrl: string): Promise<FleetEntry[]> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/machines`);
    const body = (await res.json()) as { machines: { id: string; status: { connected: boolean; spec_match: boolean | null } }[] };
    return FLEET.map((m) => {
      const s = body.machines.find((x) => x.id === m.id)?.status;
      return { machine: m, connected: s ? s.connected : null, specMatch: s ? s.spec_match : null };
    });
  } catch {
    return FLEET.map((m) => ({ machine: m, connected: null, specMatch: null }));
  }
}

async function loadLive(baseUrl: string, machine: FleetMachine, progress: Progress): Promise<{ data: WorkspaceData; client: AionClient }> {
  const client = createLiveClient(baseUrl, machine.id);
  progress(`Connecting to the AION host at ${baseUrl} for ${machine.name}…`);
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
  const demo = demoFor(machine);
  const roles: [key: "nominal" | "secondary" | "faulty", scenario: string, label: string][] = [
    ["nominal", demo.nominal.id, demo.nominal.label],
    ["secondary", demo.secondary.id, demo.secondary.label],
    ["faulty", demo.primary.id, demo.primary.label],
  ];
  const chosen: Partial<Record<"nominal" | "secondary" | "faulty" | "fork", MachineRun>> = {};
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
    const plan = demoFork(machine);
    progress(`Forking run ${faulty.meta.runId} at tick ${plan.forkTick} with an earlier repair…`);
    const started = await whenFree(() =>
      client.fork(faulty.meta.runId, plan.forkTick, plan.faults, {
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
  const pinned = [chosen.nominal!, chosen.secondary!, faulty, chosen.fork!];
  const pinnedIds = new Set(pinned.map((r) => r.meta.runId));
  const others = summaries
    .filter((s) => s.metrics && s.meta.status !== "RUNNING" && s.meta.specHash === specHash && !pinnedIds.has(s.meta.runId))
    .slice(0, MAX_LOADED_RUNS - pinned.length);
  const extra = (await Promise.all(others.map((s) => client.getRun(s.meta.runId).catch(() => null)))).filter((r): r is MachineRun => r !== null);

  return {
    client,
    data: {
      source: "live",
      machine,
      scenarios: scenariosFor(machine.id),
      fleet: await fleetStatus(baseUrl),
      specYaml: served.specYaml,
      compile,
      runs: [...pinned, ...extra],
      nominal: chosen.nominal!,
      faulty,
      secondary: chosen.secondary!,
      fork: chosen.fork!,
      replay,
      runtime: await client.getRuntimeStatus(),
      loadedAt: new Date().toISOString(),
    },
  };
}

const loading = new Map<string, Promise<{ data: WorkspaceData; client: AionClient }>>();
const listeners = new Set<Progress>();

/**
 * Loads one machine's workspace once per page. React StrictMode mounts effects twice in
 * development; without this, two loaders would race to record the same demo runs on the host.
 */
export function loadWorkspace(
  machine: FleetMachine = FLEET[0],
  progress: Progress = () => undefined,
): Promise<{ data: WorkspaceData; client: AionClient }> {
  listeners.add(progress);
  let pending = loading.get(machine.id);
  if (!pending) {
    const report: Progress = (message) => listeners.forEach((l) => l(message));
    pending = (AION_API_URL ? loadLive(AION_API_URL, machine, report) : loadLocal(machine, report)).catch((err) => {
      loading.delete(machine.id); // allow a retry
      throw err;
    });
    loading.set(machine.id, pending);
  }
  return pending;
}

/** Forgets a loaded workspace, so the next load reads the host again. */
export function forgetWorkspace(id: string): void {
  loading.delete(id);
}
