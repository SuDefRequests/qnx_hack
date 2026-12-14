#!/usr/bin/env node
/**
 * AION experiments E01-E07 against the QNX guest (handbook "Experiments and measurable evidence").
 * E08 (fresh-checkout reproducibility) is scripts/e08_reproduce.sh. E09 is beyond the handbook:
 * ontology-driven resource propagation (battery -> drive_power -> motor) and the degraded
 * speed_limit fallback (bumper -> collision_guard), both executed on the guest.
 *
 *   node host/src/cli/experiments.ts [--out benchmarks/results/<date>] [--only E01,E06]
 *                                     [--host 192.168.91.128] [--port 7070]
 *
 * Pass criteria are computed here from the spec and the ontology inference (max ages, failure-mode
 * effects, single-failure impact, fault windows), not taken from the
 * engine's own events, so a wrong guest decision fails the check. Every number written is measured
 * in this run; nothing is estimated. Raw traces (one CSV row per tick) and benchmark samples are
 * written next to summary.json and summary.md.
 *
 * Guest-side actions (E06 benchmark, E07 process kills) run fixed commands through
 * scripts/qnx_ssh.sh with Git Bash (override with AION_BASH).
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, release, totalmem, type as osType } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileMachine,
  CORE_ONTOLOGY,
  forkOptions,
  inferKnowledge,
  LocalPolicy,
  replayRunAsync,
  scenarioById,
  simulateRunAsync,
  type FaultWindow,
  type MachineGraph,
  type MachineRun,
  type MachineSpec,
  type PolicyBackend,
  type PolicyReply,
  type PolicyRequest,
  type SimOptions,
} from "@aion/engine";
import { QnxPolicy } from "../qnx.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const today = new Date().toISOString().slice(0, 10);
const outDir = resolve(root, arg("out", `benchmarks/results/${today}`));
const only = new Set(arg("only", "E01,E02,E03,E04,E05,E06,E07,E09").split(",").map((s) => s.trim().toUpperCase()));
const qnxHost = arg("host", process.env.AION_QNX_HOST ?? "192.168.91.128");
const qnxPort = Number(arg("port", process.env.AION_QNX_PORT ?? "7070"));
const BASH = process.env.AION_BASH ?? (existsSync("C:/Program Files/Git/bin/bash.exe") ? "C:/Program Files/Git/bin/bash.exe" : "bash");

/* ---------------- helpers ---------------- */

interface Check {
  name: string;
  pass: boolean;
  detail: string;
}
interface Experiment {
  id: string;
  title: string;
  method: string;
  checks: Check[];
  metrics: Record<string, unknown>;
  artifacts: string[];
  pass: boolean;
}

/** Nearest-rank percentile: the value at rank ceil(p/100 * n) of the sorted samples. */
function nearestRank(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(1, Math.ceil((p / 100) * sorted.length)) - 1];
}
function stats(valuesNs: number[]) {
  const us = (v: number | null) => (v === null ? null : Math.round(v) / 1000);
  return {
    n: valuesNs.length,
    p50_us: us(nearestRank(valuesNs, 50)),
    p95_us: us(nearestRank(valuesNs, 95)),
    p99_us: us(nearestRank(valuesNs, 99)),
    max_us: us(valuesNs.length ? Math.max(...valuesNs) : null),
  };
}
const check = (name: string, pass: boolean, detail: string): Check => ({ name, pass, detail });

function guest(command: string, timeoutMs = 180_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(BASH, ["scripts/qnx_ssh.sh", "run", command], { cwd: root, windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`guest command timed out: ${command}`));
    }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code: code ?? -1, stdout, stderr });
    });
  });
}
function script(args: string[], timeoutMs = 120_000): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(BASH, args, { cwd: root, windowsHide: true });
    let out = "";
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolvePromise(out);
      else reject(new Error(`${args.join(" ")} exited ${code}: ${out}`));
    });
  });
}

/** Holds each step until tick x step_ms, as the real-time closed loop does. */
class Paced implements PolicyBackend {
  readonly mode: PolicyBackend["mode"];
  readonly buildId: string;
  private t0: number | null = null;
  private n = 0;
  private readonly inner: PolicyBackend;
  private readonly stepMs: number;
  constructor(inner: PolicyBackend, stepMs: number) {
    this.inner = inner;
    this.stepMs = stepMs;
    this.mode = inner.mode;
    this.buildId = inner.buildId;
  }
  async step(request: PolicyRequest): Promise<PolicyReply> {
    const now = performance.now();
    if (this.t0 === null) this.t0 = now;
    const due = this.t0 + this.n++ * this.stepMs;
    if (due > now) await new Promise((r) => setTimeout(r, due - now));
    return this.inner.step(request);
  }
}

function writeTrace(run: MachineRun, file: string, linkNs: number[] = []): string {
  const header = "tick,transport,error_code,mask,target_mm_s,proposed_mm_s,reason,eval_ns,ipc_ns,link_ns,shadow_match,x_mm,v_mm_s,fault";
  const rows = run.outputs.map((o, i) => {
    const s = run.states[i];
    const inp = run.inputs[i];
    return [
      o.tick,
      o.transportStatus,
      o.errorCode ?? "",
      o.availableMask ?? "",
      o.targetMmS,
      inp.proposedMmS,
      o.reason ?? "",
      o.evalNs ?? "",
      o.ipcNs ?? "",
      linkNs[i] ?? "",
      o.shadowMatch === undefined || o.shadowMatch === null ? "" : o.shadowMatch ? 1 : 0,
      s.xMm,
      s.vMmS,
      s.fault ?? "",
    ].join(",");
  });
  writeFileSync(join(outDir, file), [header, ...rows].join("\n") + "\n");
  return file;
}

const bitOf = (graph: MachineGraph, id: string) => graph.nodes.find((n) => n.id === id)!.index;
const has = (mask: string | null, bit: number) => mask !== null && ((BigInt(mask) >> BigInt(bit)) & 1n) === 1n;
const firstTick = (run: MachineRun, pred: (i: number) => boolean) => {
  for (let i = 0; i < run.outputs.length; i++) if (pred(i)) return run.outputs[i].tick;
  return null;
};
const idx = (run: MachineRun, tick: number) => tick - run.outputs[0].tick;

function runMetrics(run: MachineRun, linkNs: number[]) {
  const okEval = run.outputs.filter((o) => o.evalNs !== null).map((o) => o.evalNs!);
  const okIpc = run.outputs.filter((o) => o.ipcNs !== null).map((o) => o.ipcNs!);
  const goalTick = run.events.find((e) => e.type === "goal_reached")?.tick ?? null;
  return {
    mode: run.meta.mode,
    build_id: run.meta.buildId,
    status: run.meta.status,
    ticks: run.metrics.ticks,
    duration_ms: run.metrics.durationMs,
    goal_reached: run.metrics.goalReached,
    goal_tick: goalTick,
    final_distance_mm: run.metrics.finalDistanceMm,
    revoked_ticks: run.metrics.revokedTicks,
    first_revocation_tick: run.metrics.firstRevocationTick,
    detection_delay_ms: run.metrics.detectionDelayMs,
    stop_duration_ms: run.metrics.stopDurationMs,
    policy_violations: run.metrics.policyViolations,
    transport_errors: run.metrics.transportErrors,
    shadow_mismatches: run.metrics.shadowMismatches,
    guest_eval: stats(okEval),
    guest_ipc_rtt: stats(okIpc),
    host_link_rtt: stats(linkNs),
  };
}

/* ---------------- setup ---------------- */

mkdirSync(outDir, { recursive: true });
const specYaml = readFileSync(join(root, "specifications/warehouse_bot.yaml"), "utf8");
const compiled = await compileMachine(specYaml);
if (!compiled.ok || !compiled.spec || !compiled.graph) throw new Error("spec does not compile");
const spec: MachineSpec = compiled.spec;
const graph: MachineGraph = compiled.graph;
const STEP = spec.step_ms;
const maxAge = (id: string) => graph.nodes.find((n) => n.id === id)!.maxAgeTicks ?? 0;
const ALL_NODES = (1n << BigInt(graph.nodes.length)) - 1n;
const controlBit = bitOf(graph, spec.control.requires);
// Deterministic ontology inference: expected detection latency per (component, failure mode)
// and the expected impact of each single-component failure. Computed before any guest run.
const inference = inferKnowledge(spec, graph, CORE_ONTOLOGY);
const detectionTicks = (f: FaultWindow) => {
  const d = inference.detection.find((x) => x.component === f.node && x.failureMode === f.kind);
  if (!d) throw new Error(`ontology admits no failure mode ${f.kind} for ${f.node}`);
  return d;
};

let qnx = await QnxPolicy.connect(spec, graph, qnxHost, qnxPort, { replyTimeoutMs: 500 });
const env = {
  date: new Date().toISOString(),
  spec_hash: graph.specHash,
  guest: { target: `${qnxHost}:${qnxPort}`, build_id: qnx.buildId, sys: qnx.identity.sys },
  host: {
    os: `${osType()} ${release()} ${arch()}`,
    cpu: cpus()[0]?.model.trim(),
    logical_cpus: cpus().length,
    memory_gb: Math.round(totalmem() / 2 ** 30),
    node: process.version,
  },
  hypervisor: "VMware Workstation 26.0.1 (vhv.enable=FALSE; Hyper-V present on the host)",
  vm: { vcpus: 2, memory_mb: 2048, image: "mkqnximage --type=vmware --arch=x86_64" },
  load: "no synthetic load on host or guest; normal desktop session on the host",
};
console.log(`experiments -> ${outDir}`);
console.log(`guest ${env.guest.target} build ${qnx.buildId} · ${qnx.identity.sys ? `${qnx.identity.sys.sysname} ${qnx.identity.sys.release}` : "SYS n/a"}`);

const results: Experiment[] = [];
const record = (e: Omit<Experiment, "pass">) => {
  const full = { ...e, pass: e.checks.every((c) => c.pass) };
  results.push(full);
  console.log(`${full.id} ${full.pass ? "PASS" : "FAIL"}  ${full.title}`);
  for (const c of full.checks) console.log(`   ${c.pass ? "ok  " : "FAIL"} ${c.name}: ${c.detail}`);
};

async function runQnx(label: string, faults: FaultWindow[], extra: Partial<SimOptions> = {}, backend: PolicyBackend = qnx) {
  const before = qnx.linkNs.length;
  const run = await simulateRunAsync(
    { runId: label, label, spec, graph, faults, startedAt: new Date().toISOString(), ...extra },
    backend,
  );
  return { run, linkNs: qnx.linkNs.slice(before) };
}

/** Checks for a component fault window against the spec's max age. */
function faultChecks(run: MachineRun, fault: FaultWindow, capability: string) {
  const comp = bitOf(graph, fault.node);
  const cap = bitOf(graph, capability);
  // From the ontology: freeze_sample is detected once age > max_age (last_tick = start-1);
  // invalidate_sample is detected on the first faulted tick.
  const prediction = detectionTicks(fault);
  if (prediction.detectionTicks === null) throw new Error(`${fault.node} ${fault.kind}: the ontology predicts no detection; not a detection experiment`);
  const invalid = prediction.effect === "invalidate_sample";
  const expected = fault.startTick + (prediction.detectionTicks as number);
  const revoked = firstTick(run, (i) => run.outputs[i].tick >= fault.startTick && !has(run.outputs[i].availableMask, comp));
  const before = run.outputs[idx(run, expected - 1)];
  const restored = firstTick(run, (i) => run.outputs[i].tick > expected && has(run.outputs[i].availableMask, comp));
  const window = run.outputs.slice(idx(run, expected), idx(run, fault.endTick));
  // Plant stop time counts only a stop inside the revocation window (not the later goal stop).
  const stopTick = firstTick(run, (i) => run.outputs[i].tick >= expected && run.outputs[i].tick < fault.endTick && run.states[i].vMmS === 0);
  const vEnd = run.states[idx(run, fault.endTick - 1)].vMmS;
  const checks = [
    check(`${fault.node} available at tick ${expected - 1}`, has(before.availableMask, comp), `mask ${before.availableMask}`),
    check(
      `${fault.node} revoked exactly at tick ${expected}`,
      revoked === expected,
      `${invalid ? "invalid sample" : `max_age ${maxAge(fault.node)} ticks, last fresh sample ${fault.startTick - 1}`}; guest revoked at ${revoked}`,
    ),
    check(
      `${capability} revoked with it`,
      !has(run.outputs[idx(run, expected)].availableMask, cap),
      `mask ${run.outputs[idx(run, expected)].availableMask}`,
    ),
    check(
      `zero guest target while ${spec.control.requires} is unavailable`,
      window.every((o) => has(o.availableMask, controlBit) || o.targetMmS === 0),
      `${window.filter((o) => !has(o.availableMask, controlBit)).length} ticks without ${spec.control.requires}, all with target 0`,
    ),
    check(`restored when fresh samples return (tick ${fault.endTick})`, restored === fault.endTick, `restored at ${restored}`),
  ];
  // Plant deceleration: velocity never increases while the command is zero.
  const zeroIdx = window.map((_, k) => idx(run, expected) + k).filter((i) => run.outputs[i].targetMmS === 0);
  const decel = zeroIdx.every((i, k) => k === 0 || run.states[i].vMmS <= run.states[zeroIdx[k - 1]].vMmS);
  checks.push(
    check(
      "plant decelerates under the zero command",
      decel,
      `v ${run.states[idx(run, expected)].vMmS} mm/s at ${expected} → ${stopTick === null ? `${vEnd} mm/s at ${fault.endTick - 1} (window too short to stop)` : `0 mm/s at tick ${stopTick}`}`,
    ),
  );
  return {
    checks,
    metrics: {
      injection_tick: fault.startTick,
      expected_revocation_tick: expected,
      guest_revocation_tick: revoked,
      detection_delay_ms: revoked === null ? null : (revoked - fault.startTick) * STEP,
      plant_stop_tick: stopTick,
      velocity_at_window_end_mm_s: vEnd,
      plant_stop_time_ms: stopTick === null || revoked === null ? null : (stopTick - revoked) * STEP,
      restored_tick: restored,
    },
  };
}

function integrityChecks(run: MachineRun) {
  return [
    check("no transport errors", run.metrics.transportErrors === 0, String(run.metrics.transportErrors)),
    check("no policy violations", run.metrics.policyViolations === 0, String(run.metrics.policyViolations)),
    check("guest mask equals host shadow model every tick", run.metrics.shadowMismatches === 0, `${run.metrics.shadowMismatches} mismatches`),
  ];
}

/* ---------------- E01 nominal ---------------- */

const e02runs: Record<string, MachineRun> = {};

if (only.has("E01")) {
  const { run, linkNs } = await runQnx("E01-nominal", []);
  const allNodes = run.outputs.every((o) => o.availableMask !== null && BigInt(o.availableMask) === ALL_NODES);
  const follows = run.outputs.every((o, i) => o.targetMmS === run.inputs[i].proposedMmS);
  const monotone = run.states.every((s, i) => i === 0 || s.xMm >= run.states[i - 1].xMm);
  record({
    id: "E01",
    title: "Nominal run",
    method: "All inputs fresh; every policy step evaluated by aion_supervisor on QNX through aion_bridge.",
    checks: [
      check("all nodes available every tick", allNodes, `mask ${ALL_NODES} on ${run.outputs.length}/${run.outputs.length} ticks`),
      check("guest target follows the planner proposal", follows, "target == proposed on every tick"),
      check("robot progresses to the goal", monotone && run.metrics.goalReached, `x non-decreasing; goal reached: ${run.metrics.goalReached}`),
      ...integrityChecks(run),
    ],
    metrics: runMetrics(run, linkNs),
    artifacts: [writeTrace(run, "E01-nominal.csv", linkNs)],
  });
}

/* ---------------- E02 LiDAR / IMU ---------------- */

if (only.has("E02") || only.has("E04") || only.has("E05")) {
  for (const [key, scenarioId, capability] of [
    ["lidar", "lidar_dropout", "localization"],
    ["imu", "imu_stale", "localization"],
  ] as const) {
    const fault = scenarioById(scenarioId)!.faults[0];
    const { run, linkNs } = await runQnx(`E02-${key}`, [fault]);
    e02runs[key] = run;
    if (!only.has("E02")) continue;
    const f = faultChecks(run, fault, capability);
    record({
      id: `E02-${key}`,
      title: `${fault.node} ${fault.kind} ${fault.startTick}-${fault.endTick}`,
      method: "Stop fresh samples per schedule; check the exact age threshold from the spec and the revocation returned by the guest.",
      checks: [...f.checks, ...integrityChecks(run)],
      metrics: { ...f.metrics, ...runMetrics(run, linkNs) },
      artifacts: [writeTrace(run, `E02-${key}.csv`, linkNs)],
    });
  }
}

/* ---------------- E03 motor / planner ---------------- */

if (only.has("E03")) {
  for (const [key, scenarioId, capability] of [
    ["motor", "motor_unavailable", "locomotion"],
    ["planner", "planner_delay", "navigation"],
  ] as const) {
    const fault = scenarioById(scenarioId)!.faults[0];
    const { run, linkNs } = await runQnx(`E03-${key}`, [fault]);
    const f = faultChecks(run, fault, capability);
    record({
      id: `E03-${key}`,
      title: `${fault.node} ${fault.kind} ${fault.startTick}-${fault.endTick}`,
      method: "Invalid motor sample or stale planner; check zero guest target and plant deceleration.",
      checks: [...f.checks, ...integrityChecks(run)],
      metrics: { ...f.metrics, ...runMetrics(run, linkNs) },
      artifacts: [writeTrace(run, `E03-${key}.csv`, linkNs)],
    });
  }
}

/* ---------------- E09 ontology extensions (beyond the handbook) ---------------- */

if (only.has("E09")) {
  // Resource propagation: battery provides drive_power, motor consumes it.
  {
    const fault = scenarioById("battery_unavailable")!.faults[0];
    const impact = inference.singleFailures.find((f) => f.component === fault.node)!;
    const { run, linkNs } = await runQnx("E09-battery", [fault]);
    const at = run.outputs[idx(run, fault.startTick)];
    const lostNow = graph.nodes.filter((n) => !has(at.availableMask, bitOf(graph, n.id))).map((n) => n.id);
    const f = faultChecks(run, fault, "locomotion");
    record({
      id: "E09-battery",
      title: `${fault.node} ${fault.kind} ${fault.startTick}-${fault.endTick} (resource propagation)`,
      method: "Invalid battery sample. Expected losses come from the ontology inference (provides/consumes/requires_all closure), computed before the run.",
      checks: [
        check(
          "guest loses exactly the inferred nodes on the first faulted tick",
          lostNow.join(",") === impact.lost.join(","),
          `inferred [${impact.lost.join(", ")}]; guest [${lostNow.join(", ")}] at tick ${fault.startTick}`,
        ),
        ...f.checks,
        ...integrityChecks(run),
      ],
      metrics: { ...f.metrics, inferred_lost: impact.lost, guest_lost: lostNow, ...runMetrics(run, linkNs) },
      artifacts: [writeTrace(run, "E09-battery.csv", linkNs)],
    });
  }
  // Degraded mode: losing collision_guard caps speed instead of stopping.
  {
    const fault = scenarioById("bumper_invalid")!.faults[0];
    const rule = graph.law.degraded.find((d) => d.whenLost === "collision_guard")!;
    const impact = inference.singleFailures.find((f) => f.component === fault.node)!;
    const { run, linkNs } = await runQnx("E09-bumper", [fault]);
    const window = run.outputs.slice(idx(run, fault.startTick), idx(run, fault.endTick));
    const capped = window.every((o, k) => o.targetMmS === Math.min(rule.limitMmS, run.inputs[idx(run, fault.startTick) + k].proposedMmS) && o.reason === rule.reason);
    const keptGate = window.every((o) => has(o.availableMask, controlBit));
    const vMax = Math.max(...run.states.slice(idx(run, fault.startTick) + 30, idx(run, fault.endTick)).map((s) => s.vMmS));
    const after = run.outputs[idx(run, fault.endTick)];
    record({
      id: "E09-bumper",
      title: `${fault.node} ${fault.kind} ${fault.startTick}-${fault.endTick} (degraded ${rule.action})`,
      method: `Invalid bumper sample. The compiled law (ontology action ${rule.action}, reason ${rule.reason}) must cap the guest target at ${rule.limitMmS} mm/s while ${spec.control.requires} stays available.`,
      checks: [
        check("inference predicts a slow-down, not a stop", impact.action === rule.action && impact.targetMmS === rule.limitMmS, `${impact.action} @ ${impact.targetMmS} mm/s`),
        check(`guest target = min(proposed, ${rule.limitMmS}) with reason ${rule.reason} on every faulted tick`, capped, `${window.length} ticks`),
        check(`${spec.control.requires} stays available (no controlled stop)`, keptGate && !run.events.some((e) => e.type === "controlled_stop"), `${window.filter((o) => has(o.availableMask, controlBit)).length}/${window.length} ticks`),
        check(`plant settles at or below ${rule.limitMmS} mm/s`, vMax <= rule.limitMmS, `max v ${vMax} mm/s from tick ${fault.startTick + 30}`),
        check("nominal command restored when the bumper returns", after.reason === graph.law.nominalReason && after.targetMmS === run.inputs[idx(run, fault.endTick)].proposedMmS, `tick ${fault.endTick}: target ${after.targetMmS}, reason ${after.reason}`),
        ...integrityChecks(run),
      ],
      metrics: { limit_mm_s: rule.limitMmS, reason: rule.reason, max_v_in_window_mm_s: vMax, ...runMetrics(run, linkNs) },
      artifacts: [writeTrace(run, "E09-bumper.csv", linkNs)],
    });
  }
}

/* ---------------- E04 replay ---------------- */

if (only.has("E04")) {
  const source = e02runs.lidar;
  const onQnx = await replayRunAsync(spec, graph, source, qnx);
  const onHost = await replayRunAsync(spec, graph, source, new LocalPolicy(spec, graph));
  record({
    id: "E04",
    title: "Replay of the E02 LiDAR run",
    method: "Resend the recorded E02 inputs and compare the normalized tuple (mask, target, reason, x, v) on every tick.",
    checks: [
      check("replay through QNX matches", onQnx.mismatches === 0 && onQnx.comparedTicks === source.outputs.length, `${onQnx.mismatches} mismatches over ${onQnx.comparedTicks} ticks`),
      check("replay through the host model matches (cross-implementation)", onHost.mismatches === 0, `${onHost.mismatches} mismatches over ${onHost.comparedTicks} ticks`),
    ],
    metrics: {
      source_run: source.meta.runId,
      qnx: { compared_ticks: onQnx.comparedTicks, mismatches: onQnx.mismatches, first_mismatch_tick: onQnx.firstMismatchTick, transport_errors: onQnx.transportErrors ?? 0 },
      host_model: { compared_ticks: onHost.comparedTicks, mismatches: onHost.mismatches, first_mismatch_tick: onHost.firstMismatchTick },
    },
    artifacts: [],
  });
}

/* ---------------- E05 fork ---------------- */

if (only.has("E05")) {
  const parent = e02runs.lidar;
  const repaired: FaultWindow[] = [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 230 }];
  const before = qnx.linkNs.length;
  const fork = await simulateRunAsync(forkOptions(parent, spec, graph, { runId: "E05-fork", label: "E05 fork", forkTick: 150, faults: repaired }), qnx);
  const linkNs = qnx.linkNs.slice(before);
  const forkReplay = await replayRunAsync(spec, graph, fork, qnx);
  const common = Math.min(parent.outputs.at(-1)!.tick, fork.outputs.at(-1)!.tick);
  const xAt = (r: MachineRun, t: number) => r.states[idx(r, t)].xMm;
  const goal = (r: MachineRun) => r.events.find((e) => e.type === "goal_reached")?.tick ?? null;
  record({
    id: "E05",
    title: "Fork with an earlier LiDAR repair",
    method: "Resume the E02 LiDAR run from its tick-150 checkpoint with the dropout ending at 230 instead of 300; compare at the same final tick.",
    checks: [
      check("fork starts at the checkpoint", fork.outputs[0].tick === 150 && fork.meta.forkTick === 150, `first tick ${fork.outputs[0].tick}`),
      check("fork is ahead at the common final tick", xAt(fork, common) > xAt(parent, common), `tick ${common}: fork ${xAt(fork, common)} mm vs parent ${xAt(parent, common)} mm`),
      check("shorter stop", (fork.metrics.stopDurationMs ?? 0) < (parent.metrics.stopDurationMs ?? 0), `${parent.metrics.stopDurationMs} ms → ${fork.metrics.stopDurationMs} ms`),
      check("both reach the goal", fork.metrics.goalReached && parent.metrics.goalReached, `goal tick ${goal(parent)} → ${goal(fork)}`),
      check("fork replays through QNX without mismatches", forkReplay.mismatches === 0, `${forkReplay.mismatches} over ${forkReplay.comparedTicks} ticks`),
      ...integrityChecks(fork),
    ],
    metrics: {
      common_final_tick: common,
      parent: { distance_at_common_mm: xAt(parent, common), stop_duration_ms: parent.metrics.stopDurationMs, revoked_ticks: parent.metrics.revokedTicks, goal_tick: goal(parent) },
      fork: { distance_at_common_mm: xAt(fork, common), stop_duration_ms: fork.metrics.stopDurationMs, revoked_ticks: fork.metrics.revokedTicks, goal_tick: goal(fork) },
      fork_replay_mismatches: forkReplay.mismatches,
    },
    artifacts: [writeTrace(fork, "E05-fork.csv", linkNs)],
  });
}

/* ---------------- E06 native IPC benchmark ---------------- */

function parseBench(stdout: string) {
  const line = (prefix: string) => stdout.split("\n").find((l) => l.startsWith(prefix)) ?? "";
  const kv = (l: string) => Object.fromEntries([...l.matchAll(/(\w+)=([^\s]+)/g)].map((m) => [m[1], Number.isNaN(Number(m[2])) ? m[2] : Number(m[2])]));
  return { env: kv(line("env ")), config: kv(line("config ")), result: kv(line("result ")), rtt: kv(line("rtt_us ")), eval: kv(line("eval_us ")) };
}

if (only.has("E06")) {
  const configs = [
    { key: "b2b", label: "back-to-back, default priority", args: "-n 10000 -w 1000" },
    { key: "b2b-fifo", label: "back-to-back, client SCHED_FIFO 30", args: "-n 10000 -w 1000 -p 30" },
    { key: "paced", label: "paced 20 ms (closed-loop cadence), default priority", args: "-n 3000 -w 100 -d 20000" },
  ];
  const runs: Record<string, ReturnType<typeof parseBench> & { command: string }> = {};
  const artifacts: string[] = [];
  for (const c of configs) {
    const command = `cd /tmp/aion && ./policy_bench ${c.args} -o /tmp/aion/e06-${c.key}.csv`;
    console.log(`E06 ${c.label}: ${command}`);
    const res = await guest(command, 300_000);
    writeFileSync(join(outDir, `E06-${c.key}.log`), `$ ${command}\n${res.stdout}${res.stderr}`);
    const csv = await guest(`cat /tmp/aion/e06-${c.key}.csv`);
    writeFileSync(join(outDir, `E06-${c.key}.csv`), csv.stdout);
    artifacts.push(`E06-${c.key}.log`, `E06-${c.key}.csv`);
    runs[c.key] = { ...parseBench(res.stdout), command };
  }
  const ok = (k: string) => runs[k].result.timeouts === 0 && runs[k].result.errors === 0 && runs[k].result.wrong_replies === 0;
  record({
    id: "E06",
    title: "Native IPC benchmark (policy_bench → aion_supervisor)",
    method:
      "Separate no-fault loop on the guest: fresh-input STEP requests over MsgSend under a 20 ms TimerTimeout, warm-up discarded; rtt from ClockCycles around TimerTimeout+MsgSend; guest eval from the supervisor; nearest-rank percentiles; deadline miss = successful reply with rtt > 20 ms (timeouts counted separately).",
    checks: configs.map((c) =>
      check(
        `${c.label}: no timeouts, errors or wrong replies`,
        ok(c.key),
        `${runs[c.key].result.samples} samples, ${runs[c.key].result.timeouts} timeouts, ${runs[c.key].result.errors} errors, ${runs[c.key].result.wrong_replies} wrong, ${runs[c.key].result.deadline_misses} deadline misses`,
      ),
    ),
    metrics: Object.fromEntries(configs.map((c) => [c.key, { label: c.label, ...runs[c.key] }])),
    artifacts,
  });
}

/* ---------------- E07 robustness ---------------- */

async function restartRuntime() {
  await script(["scripts/qnx_start.sh"], 120_000);
  for (let i = 0; i < 20; i++) {
    try {
      qnx = await QnxPolicy.connect(spec, graph, qnxHost, qnxPort, { replyTimeoutMs: 500 });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error("runtime did not come back");
}

if (only.has("E07")) {
  // (a) supervisor killed mid-run, then restarted: the bridge must answer ERR, the host must apply zero.
  {
    let killedAt: number | null = null;
    let restartedAt: number | null = null;
    const pending: Promise<unknown>[] = [];
    const { run, linkNs } = await runQnx("E07-supervisor", [], {
      maxTicks: 900,
      onTick: (u) => {
        if (u.input.tick === 150 && killedAt === null) {
          killedAt = u.input.tick;
          pending.push(guest("slay -f aion_supervisor >/dev/null 2>&1; true"));
        }
        if (u.input.tick === 400 && restartedAt === null) {
          restartedAt = u.input.tick;
          pending.push(guest("cd /tmp/aion; nohup ./aion_supervisor > supervisor.log 2>&1 < /dev/null & sleep 0.3; true"));
        }
      },
    }, new Paced(qnx, STEP));
    await Promise.all(pending);
    const bad = run.outputs.filter((o) => o.transportStatus !== "OK");
    const firstBad = bad[0]?.tick ?? null;
    const lastBad = bad.at(-1)?.tick ?? null;
    const badIdx = bad.map((o) => idx(run, o.tick));
    const decel = badIdx.every((i, k) => k === 0 || run.states[i].vMmS <= run.states[badIdx[k - 1]].vMmS);
    const recovered = lastBad !== null && run.outputs.slice(idx(run, lastBad) + 1).some((o) => o.transportStatus === "OK" && o.targetMmS > 0);
    record({
      id: "E07-supervisor",
      title: "Supervisor killed mid-run, then restarted",
      method: "Paced run; `slay aion_supervisor` on the guest at tick 150, restart it at tick 400. The bridge stays up.",
      checks: [
        check("guest reports the failure as an error reply", bad.length > 0 && bad.every((o) => o.transportStatus === "GUEST_ERROR" || o.transportStatus === "TIMEOUT"), `${bad.length} error ticks (${[...new Set(bad.map((o) => `${o.transportStatus}/${o.errorCode}`))].join(", ")}), ticks ${firstBad}-${lastBad}`),
        check("no stale command: zero target on every error tick", bad.every((o) => o.targetMmS === 0 && o.availableMask === null), "target 0, no mask accepted"),
        check("plant decelerates while the policy is unavailable", decel, `v ${firstBad === null ? "-" : run.states[idx(run, firstBad)].vMmS} → ${lastBad === null ? "-" : run.states[idx(run, lastBad)].vMmS} mm/s`),
        check("control resumes after the supervisor restarts (bridge reopens)", recovered, `first OK tick after errors: ${firstTick(run, (i) => lastBad !== null && run.outputs[i].tick > lastBad)}`),
        check("run completes", run.meta.status === "COMPLETED", run.meta.status),
      ],
      metrics: { kill_requested_tick: killedAt, restart_requested_tick: restartedAt, first_error_tick: firstBad, last_error_tick: lastBad, error_ticks: bad.length, ...runMetrics(run, linkNs) },
      artifacts: [writeTrace(run, "E07-supervisor.csv", linkNs)],
    });
  }

  // (b) bridge killed mid-run: the host loses the link and must fail safe.
  for (const [key, title, action] of [
    ["bridge", "Bridge killed mid-run", "guest"],
    ["hostlink", "Host closes the link mid-run", "host"],
  ] as const) {
    const pending: Promise<unknown>[] = [];
    let actedAt: number | null = null;
    const policy = qnx;
    const { run, linkNs } = await runQnx(`E07-${key}`, [], {
      maxTicks: 900,
      onTick: (u) => {
        if (u.input.tick === 150 && actedAt === null) {
          actedAt = u.input.tick;
          if (action === "guest") pending.push(guest("slay -f aion_bridge >/dev/null 2>&1; true"));
          else policy.close();
        }
      },
    }, new Paced(policy, STEP));
    await Promise.all(pending);
    const last = run.outputs.at(-1)!;
    const lastState = run.states.at(-1)!;
    const prevState = run.states.at(-2)!;
    record({
      id: `E07-${key}`,
      title,
      method: action === "guest" ? "Paced run; `slay aion_bridge` on the guest at tick 150." : "Paced run; the host closes the TCP link at tick 150 (simulated cable pull).",
      checks: [
        check("run ends FAILED (never silently continues)", run.meta.status === "FAILED", run.meta.status),
        check("last tick is DISCONNECTED with a zero command", last.transportStatus === "DISCONNECTED" && last.targetMmS === 0 && last.availableMask === null, `tick ${last.tick}: ${last.transportStatus}, target ${last.targetMmS}, ${last.errorCode ?? ""}`),
        check("plant frozen on the failed tick (no stale command applied)", lastState.xMm === prevState.xMm, `x ${prevState.xMm} → ${lastState.xMm} mm`),
        check("every earlier tick was a valid guest reply", run.outputs.slice(0, -1).every((o) => o.transportStatus === "OK"), `${run.outputs.length - 1} OK ticks before the failure`),
      ],
      metrics: { action_tick: actedAt, failed_tick: last.tick, error_code: last.errorCode ?? null, ...runMetrics(run, linkNs) },
      artifacts: [writeTrace(run, `E07-${key}.csv`, linkNs)],
    });
    await restartRuntime();
  }
}

/* ---------------- report ---------------- */

qnx.close();
const summary = { env, experiments: results, pass: results.every((r) => r.pass) };
writeFileSync(join(outDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");

const md: string[] = [
  `# AION experiments: ${env.date}`,
  "",
  `Guest ${env.guest.target}: ${env.guest.sys ? `${env.guest.sys.sysname} ${env.guest.sys.release} ${env.guest.sys.machine}` : "SYS n/a"}, build \`${env.guest.build_id}\`, spec \`${env.spec_hash.slice(0, 12)}\`.`,
  `Host: ${env.host.os}, ${env.host.cpu} (${env.host.logical_cpus} logical CPUs, ${env.host.memory_gb} GB), Node ${env.host.node}.`,
  `Hypervisor: ${env.hypervisor}; VM ${env.vm.vcpus} vCPUs, ${env.vm.memory_mb} MB. Load: ${env.load}.`,
  "",
  "Numbers come from a QNX VM on a desktop hypervisor and are not hard real-time results.",
  "",
  "| Experiment | Result | Checks |",
  "|---|---|---|",
  ...results.map((r) => `| ${r.id} ${r.title} | ${r.pass ? "PASS" : "**FAIL**"} | ${r.checks.filter((c) => c.pass).length}/${r.checks.length} |`),
  "",
];
for (const r of results) {
  md.push(`## ${r.id}: ${r.title}`, "", r.method, "");
  for (const c of r.checks) md.push(`- ${c.pass ? "PASS" : "**FAIL**"}: ${c.name} (${c.detail})`);
  md.push("", "```json", JSON.stringify(r.metrics, null, 2), "```", "");
  if (r.artifacts.length) md.push(`Raw: ${r.artifacts.map((a) => `\`${a}\``).join(", ")}`, "");
}
writeFileSync(join(outDir, "summary.md"), md.join("\n"));
console.log(`\n${summary.pass ? "ALL PASS" : "SOME FAILED"}: ${results.filter((r) => r.pass).length}/${results.length} · ${join(outDir, "summary.md")}`);
process.exit(summary.pass ? 0 : 1);
