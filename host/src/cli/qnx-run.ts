#!/usr/bin/env node
/**
 * qnx-run - the AION vertical slice against a live QNX guest.
 *
 *   node host/src/cli/qnx-run.ts [--host 192.168.91.128] [--port 7070] [--out runs/qnx-run.json]
 *
 * Compiles specifications/warehouse_bot.yaml, connects to aion_bridge
 * (refusing a guest built from a different spec), runs the nominal case and
 * the four handbook fault scenarios with every tick evaluated inside QNX,
 * replays the LiDAR run's recorded inputs through QNX, forks it from the
 * tick-150 checkpoint with an earlier repair, and compares every run with
 * the host model tick by tick. Prints measured results; writes the full
 * summary as JSON.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileMachine,
  forkOptions,
  percentile,
  replayRunAsync,
  simulateRun,
  simulateRunAsync,
  type FaultWindow,
  type MachineRun,
} from "@aion/engine";
import { QnxPolicy } from "../qnx.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const tuples = (run: MachineRun) =>
  run.outputs.map((o, i) => `${o.tick}|${o.availableMask}|${o.targetMmS}|${o.reason}|${run.states[i].xMm}|${run.states[i].vMmS}`);

function agreement(live: MachineRun, model: MachineRun): string {
  const a = tuples(live);
  const b = tuples(model);
  const n = Math.min(a.length, b.length);
  let same = 0;
  for (let i = 0; i < n; i += 1) if (a[i] === b[i]) same += 1;
  return `${same}/${Math.max(a.length, b.length)}`;
}

const us = (v: number | null) => (v === null ? "n/a" : v.toFixed(2));

async function main(): Promise<number> {
  const host = arg("host", process.env.AION_QNX_HOST ?? "192.168.91.128");
  const port = Number(arg("port", "7070"));
  const out = resolve(root, arg("out", "runs/qnx-run.json"));

  const compiled = await compileMachine(readFileSync(resolve(root, "specifications/warehouse_bot.yaml"), "utf8"));
  if (!compiled.ok || !compiled.spec || !compiled.graph) {
    for (const d of compiled.diagnostics) console.error(`${d.path}: ${d.message}`);
    return 1;
  }
  const { spec, graph } = compiled;
  console.log(`spec      ${spec.machine} ${graph.specHash}`);

  const qnx = await QnxPolicy.connect(spec, graph, host, port);
  console.log(`guest     ${host}:${port} build ${qnx.buildId} (spec hash verified)`);

  const scenarios: { id: string; label: string; faults: FaultWindow[] }[] = [
    { id: "nominal", label: "Nominal aisle run", faults: [] },
    { id: "lidar", label: "LiDAR dropout", faults: [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }] },
    { id: "imu", label: "IMU stale", faults: [{ node: "imu", kind: "stale", startTick: 200, endTick: 260 }] },
    { id: "motor", label: "Motor unavailable", faults: [{ node: "motor", kind: "unavailable", startTick: 200, endTick: 240 }] },
    { id: "planner", label: "Planner deadline", faults: [{ node: "planner", kind: "delay", startTick: 200, endTick: 230 }] },
  ];

  const startedAt = new Date().toISOString();
  const runs: Record<string, MachineRun> = {};
  const rows: Record<string, unknown>[] = [];
  for (const s of scenarios) {
    const options = { runId: `qnx-${s.id}`, label: s.label, spec, graph, faults: s.faults, startedAt };
    const live = await simulateRunAsync(options, qnx);
    const model = simulateRun({ ...options, runId: `model-${s.id}` });
    runs[s.id] = live;
    const m = live.metrics;
    const goalTick = live.events.find((e) => e.type === "goal_reached")?.tick ?? null;
    rows.push({
      run: s.id,
      status: live.meta.status,
      mode: live.meta.mode,
      ticks: m.ticks,
      revoked_at: m.firstRevocationTick,
      detect_ms: m.detectionDelayMs,
      goal_tick: goalTick,
      eval_p50_us: m.p50EvalUs,
      eval_p99_us: m.p99EvalUs,
      ipc_p50_us: m.p50IpcUs,
      ipc_p99_us: m.p99IpcUs,
      ipc_max_us: m.maxIpcUs,
      transport_errors: m.transportErrors,
      shadow_mismatches: m.shadowMismatches,
      model_agreement: agreement(live, model),
    });
  }

  const replay = await replayRunAsync(spec, graph, runs.lidar, qnx);
  const fork = await simulateRunAsync(
    forkOptions(runs.lidar, spec, graph, {
      runId: "qnx-lidar-fork",
      label: "Fork: LiDAR repaired at 230",
      forkTick: 150,
      faults: [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 230 }],
      startedAt,
    }),
    qnx,
  );
  const forkReplay = await replayRunAsync(spec, graph, fork, qnx);
  qnx.close();

  console.table(rows);
  const parentGoal = runs.lidar.events.find((e) => e.type === "goal_reached")?.tick ?? null;
  const forkGoal = fork.events.find((e) => e.type === "goal_reached")?.tick ?? null;
  console.log(`replay    lidar inputs resent to QNX: ${replay.comparedTicks} ticks, ${replay.mismatches} mismatches (${replay.note})`);
  console.log(
    `fork      from checkpoint ${fork.meta.forkTick}, repair 230 vs 300: goal at tick ${forkGoal} vs ${parentGoal}; ` +
      `revoked ticks ${fork.metrics.revokedTicks} vs ${runs.lidar.metrics.revokedTicks}; fork replay mismatches ${forkReplay.mismatches}`,
  );
  const link = qnx.linkNs.map((ns) => ns / 1000);
  console.log(
    `link      host TCP step round trip (host-measured, ${link.length} steps): p50 ${us(percentile(link, 50))} us, p99 ${us(percentile(link, 99))} us, max ${us(link.length ? Math.max(...link) : null)} us`,
  );

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify(
      {
        startedAt,
        guest: qnx.identity,
        spec: { machine: spec.machine, hash: graph.specHash },
        runs: rows,
        replay,
        fork: { meta: fork.meta, metrics: fork.metrics, parentGoalTick: parentGoal, forkGoalTick: forkGoal, replay: forkReplay },
        link: { samples: link.length, p50Us: percentile(link, 50), p99Us: percentile(link, 99) },
      },
      null,
      2,
    ),
  );
  console.log(`wrote     ${out}`);

  const failed =
    Object.values(runs).some((r) => r.meta.status === "FAILED" || r.metrics.shadowMismatches > 0) ||
    replay.mismatches > 0 ||
    forkReplay.mismatches > 0;
  return failed ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`qnx-run: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
