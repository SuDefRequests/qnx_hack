import { ruleText } from "./codegen";
import { componentReason, evaluate } from "./evaluate";
import type {
  EventSource,
  FaultWindow,
  MachineGraph,
  MachineRun,
  MachineRunInputs,
  MachineRunOutputs,
  MachineRunState,
  MachineSpec,
  RunMetrics,
  RunMeta,
  Samples,
  TraceEvent,
} from "./spec";

const DT_MS = 20;
const DV_MM_S = 20;

export interface PlantState {
  xMm: number;
  vMmS: number;
}

/** Deterministic plant step from the handbook (20 ms tick, 1000 mm/s^2). */
export function plantStep(
  xMm: number,
  vMmS: number,
  targetMmS: number,
  goalMm: number,
): PlantState {
  const delta = Math.max(-DV_MM_S, Math.min(DV_MM_S, targetMmS - vMmS));
  let v = Math.max(0, Math.min(800, vMmS + delta));
  const x = Math.min(goalMm, xMm + Math.floor((v * DT_MS) / 1000));
  if (x >= goalMm) v = 0;
  return { xMm: x, vMmS: v };
}

function plannerProposal(xMm: number, goalMm: number, maxSpeed: number): number {
  const remaining = Math.max(0, goalMm - xMm);
  if (remaining === 0) return 0;
  // Full speed down the aisle, then a terminal approach fast enough to cover
  // the remaining distance within a tick (50 mm/s per mm of gap).
  if (remaining <= 400) return Math.max(0, Math.min(maxSpeed, Math.ceil(remaining * 50)));
  return maxSpeed;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(sorted.length - 1, rank - 1)];
}

function toUs(ns: number): number {
  return Math.round(ns / 100) / 10;
}

function faultAt(faults: FaultWindow[], component: string, tick: number): FaultWindow | undefined {
  return faults.find((f) => f.node === component && tick >= f.startTick && (f.endTick === null || tick < f.endTick));
}

function sampleFor(
  spec: MachineSpec,
  faults: FaultWindow[],
  id: string,
  tick: number,
): Samples[string] {
  const fault = faultAt(faults, id, tick);
  if (!fault) return { valid: true, lastTick: tick, source: "live" };
  const def = spec.components.find((c) => c.id === id);
  if (fault.kind === "unavailable" || (def && fault.kind === "invalid")) {
    return { valid: false, lastTick: fault.startTick - 1, source: "invalid" };
  }
  return { valid: true, lastTick: fault.startTick - 1, source: "frozen" };
}

export interface SimOptions {
  runId: string;
  label: string;
  spec: MachineSpec;
  graph: MachineGraph;
  faults: FaultWindow[];
  maxTicks?: number;
  goalMm?: number;
  seed?: number;
  parentRunId?: string | null;
  forkTick?: number | null;
  startTick?: number;
  startXmm?: number;
  startVMmS?: number;
  status?: RunMeta["status"];
  startedAt?: string;
}

export function simulateRun(options: SimOptions): MachineRun {
  const {
    runId,
    label,
    spec,
    graph,
    faults,
    maxTicks = 500,
    goalMm = 6000,
    seed = 42,
    parentRunId = null,
    forkTick = null,
    startTick = 0,
    startXmm = 0,
    startVMmS = 0,
    status = "COMPLETED",
    startedAt = "2026-12-13T00:30:00.000Z",
  } = options;

  const inputs: MachineRunInputs[] = [];
  const outputs: MachineRunOutputs[] = [];
  const states: MachineRunState[] = [];
  const events: TraceEvent[] = [];
  const checkpoints: number[] = [];
  const evalTimes: number[] = [];
  const ipcTimes: number[] = [];

  let eventId = 0;
  let requestId = 0;
  const lastEvidence = new Map<string, number>();
  const lastRevoke = new Map<string, number>();
  const prevAvailable = new Map<string, boolean>();

  const emit = (
    tick: number,
    source: EventSource,
    type: TraceEvent["type"],
    node: string,
    parentEventIds: number[],
    payload: TraceEvent["payload"],
    remember = false,
  ): number => {
    const id = ++eventId;
    events.push({ runId, eventId: id, tick, source, type, node, parentEventIds, payload });
    if (remember) lastEvidence.set(node, id);
    return id;
  };

  emit(startTick, "host", "run_started", "run", [], {
    mode: "SIMULATED",
    goal_mm: goalMm,
    seed,
  });

  // Baseline availability at the starting tick (no "change" events are emitted
  // for things that were already true when the run started).
  {
    const initialSamples: Samples = {};
    for (const c of spec.components) initialSamples[c.id] = sampleFor(spec, faults, c.id, startTick);
    const ev = evaluate(spec, graph, initialSamples, startTick, plannerProposal(startXmm, goalMm, spec.control.max_speed_mm_s));
    for (const [id, available] of Object.entries(ev.ok)) prevAvailable.set(id, available);
  }

  let plant: PlantState = { xMm: startXmm, vMmS: startVMmS };
  let prevTarget = 0;
  let firstRevocationTick: number | null = null;
  let stopStartTick: number | null = null;
  let stopDurationTicks = 0;
  let revokedTicks = 0;
  let stoppedTicks = 0;
  let goalReached = false;

  for (let tick = startTick; tick < maxTicks; tick += 1) {
    const samples: Samples = {};
    for (const c of spec.components) samples[c.id] = sampleFor(spec, faults, c.id, tick);

    for (const fault of faults) {
      if (fault.startTick === tick) {
        emit(tick, "host", "fault_injected", fault.node, [], {
          kind: fault.kind,
          start_tick: fault.startTick,
          end_tick: fault.endTick,
        });
      }
      if (fault.endTick === tick) {
        emit(tick, "host", "fault_cleared", fault.node, [], { kind: fault.kind, end_tick: fault.endTick });
      }
    }

    const proposed = plannerProposal(plant.xMm, goalMm, spec.control.max_speed_mm_s);
    const t0 = performance.now();
    const ev = evaluate(spec, graph, samples, tick, proposed);
    const evalNs = Math.max(0, Math.round((performance.now() - t0) * 1e6));
    evalTimes.push(evalNs);
    ipcTimes.push(0);

    requestId += 1;
    inputs.push({
      tick,
      requestId,
      proposedMmS: proposed,
      samples: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, { ...v }])),
    });
    outputs.push({
      tick,
      requestId,
      availableMask: ev.availableMask.toString(),
      targetMmS: ev.targetMmS,
      reason: ev.reason,
      evalNs,
      ipcNs: 0,
      transportStatus: "OK",
    });

    // Component transitions, in node order.
    for (const id of graph.componentOrder) {
      const was = prevAvailable.get(id);
      const now = ev.ok[id];
      if (was === undefined) {
        prevAvailable.set(id, now);
        continue;
      }
      if (was && !now) {
        emit(
          tick,
          "host_derived_from_guest",
          "component_unavailable",
          id,
          [],
          { reason: componentReason(spec, samples, id, tick), age_ticks: tick - (samples[id]?.lastTick ?? -1) },
          true,
        );
      } else if (!was && now) {
        emit(tick, "host_derived_from_guest", "component_available", id, [], { age_ticks: 0 }, true);
      }
      prevAvailable.set(id, now);
    }

    // Capability transitions in topological order, linked to prerequisite evidence.
    const capIds = spec.capabilities.map((c) => c.id);
    const capOrder = graph.topologicalOrder.filter((n) => capIds.includes(n));
    for (const id of capOrder) {
      const was = prevAvailable.get(id);
      const now = ev.ok[id];
      if (was === undefined) {
        prevAvailable.set(id, now);
        continue;
      }
      if (was !== now) {
        const cap = spec.capabilities.find((c) => c.id === id)!;
        const parents: number[] = [];
        let contributors: string[] = [];
        if (!now) {
          // Only prerequisites that actually blocked the rule: failed all_of members, and the whole
          // any_of group when none of its alternatives is available.
          contributors = [...cap.all_of].sort().filter((dep) => ev.ok[dep] === false);
          const anyOf = cap.any_of ?? [];
          if (anyOf.length > 0 && !anyOf.some((dep) => ev.ok[dep] === true)) contributors.push(...[...anyOf].sort());
          for (const dep of contributors) {
            if (lastEvidence.has(dep)) parents.push(lastEvidence.get(dep)!);
          }
        } else if (lastRevoke.has(id)) {
          parents.push(lastRevoke.get(id)!);
        }
        const evId = emit(
          tick,
          "guest_supervisor",
          now ? "capability_restored" : "capability_revoked",
          id,
          parents,
          {
            available: now,
            rule: ruleText(spec, id),
            reason: now ? "dependencies_available" : contributors.length > 0 ? "dependency_unavailable" : "unknown",
            ...(now ? {} : { unavailable_prerequisites: contributors.join(",") }),
          },
          true,
        );
        if (!now) {
          lastRevoke.set(id, evId);
          if (id === spec.control.requires && firstRevocationTick === null) firstRevocationTick = tick;
        }
        prevAvailable.set(id, now);
      }
    }

    if (prevTarget > 0 && ev.targetMmS === 0) {
      stopStartTick = tick;
      const navEvidence = lastEvidence.get(spec.control.requires);
      emit(tick, "host_derived_from_guest", "controlled_stop", spec.control.requires, navEvidence ? [navEvidence] : [], {
        from_mm_s: prevTarget,
        to_mm_s: 0,
        reason: "capability_unavailable",
      });
    }
    if (prevTarget === 0 && ev.targetMmS > 0 && stopStartTick !== null) {
      stopDurationTicks = tick - stopStartTick;
      stopStartTick = null;
    }
    prevTarget = ev.targetMmS;

    const next = plantStep(plant.xMm, plant.vMmS, ev.targetMmS, goalMm);
    plant = next;

    const ages: Record<string, number | null> = {};
    const valid: Record<string, boolean> = {};
    let faultLabel: string | null = null;
    for (const c of spec.components) {
      const s = samples[c.id];
      valid[c.id] = s.valid;
      ages[c.id] = s.valid && s.lastTick >= 0 ? tick - s.lastTick : null;
      const fault = faultAt(faults, c.id, tick);
      if (fault) faultLabel = `${fault.node}:${fault.kind}`;
    }

    states.push({
      tick,
      xMm: plant.xMm,
      vMmS: plant.vMmS,
      goalMm,
      targetMmS: ev.targetMmS,
      ages,
      valid,
      fault: faultLabel,
    });

    if (!ev.navigationAvailable) revokedTicks += 1;
    if (plant.vMmS === 0) stoppedTicks += 1;
    if (plant.xMm >= goalMm && !goalReached) {
      goalReached = true;
      emit(tick, "host", "goal_reached", "run", [], { x_mm: plant.xMm, goal_mm: goalMm });
      break;
    }
    if (tick % 50 === 0) checkpoints.push(tick);
    for (const fault of faults) {
      if (tick === fault.startTick - 1) checkpoints.push(tick);
    }
  }

  const lastTick = states.length > 0 ? states[states.length - 1].tick : startTick;
  emit(lastTick, "host", "run_ended", "run", [], {
    status,
    goal_reached: goalReached,
    final_x_mm: plant.xMm,
  });

  const meta: RunMeta = {
    schemaVersion: 1,
    runId,
    label,
    specHash: graph.specHash,
    buildId: "b-2dd4bf",
    mode: "SIMULATED",
    stepMs: spec.step_ms,
    seed,
    initialXmm: startXmm,
    goalMm,
    maxTicks,
    faults,
    parentRunId,
    forkTick,
    status,
    startedAt,
  };

  const metrics: RunMetrics = {
    ticks: states.length,
    durationMs: states.length * spec.step_ms,
    goalReached,
    finalDistanceMm: Math.max(0, goalMm - plant.xMm),
    revokedTicks,
    stoppedTicks,
    firstRevocationTick,
    detectionDelayMs:
      firstRevocationTick !== null && faults.length > 0
        ? (firstRevocationTick - faults[0].startTick) * spec.step_ms
        : null,
    stopDurationMs:
      (stopDurationTicks + (stopStartTick !== null ? lastTick - stopStartTick : 0)) * spec.step_ms,
    maxSpeedMmS: Math.max(0, ...states.map((s) => s.vMmS)),
    policyViolations: outputs.filter((o) => o.reason === 1 && o.targetMmS > 0).length,
    transportErrors: outputs.filter((o) => o.transportStatus !== "OK").length,
    p50EvalUs: toUs(percentile(evalTimes, 50)),
    p95EvalUs: toUs(percentile(evalTimes, 95)),
    p99EvalUs: toUs(percentile(evalTimes, 99)),
    maxEvalUs: toUs(Math.max(0, ...evalTimes)),
    p50IpcUs: toUs(percentile(ipcTimes, 50)),
    p95IpcUs: toUs(percentile(ipcTimes, 95)),
    p99IpcUs: toUs(percentile(ipcTimes, 99)),
    maxIpcUs: toUs(Math.max(0, ...ipcTimes)),
    samples: evalTimes.length,
  };

  const eventsByTick = new Map<number, TraceEvent[]>();
  for (const e of events) {
    const list = eventsByTick.get(e.tick) ?? [];
    list.push(e);
    eventsByTick.set(e.tick, list);
  }

  return { meta, inputs, outputs, states, events, checkpoints: [...new Set(checkpoints)].sort((a, b) => a - b), metrics, eventsByTick };
}

export interface ReplayReport {
  runId: string;
  comparedTicks: number;
  mismatches: number;
  firstMismatchTick: number | null;
  note: string;
}

/** Resends recorded STEP inputs through the same evaluator and plant model. */
export function replayRun(spec: MachineSpec, graph: MachineGraph, run: MachineRun): ReplayReport {
  let mismatches = 0;
  let firstMismatchTick: number | null = null;
  let x = run.meta.initialXmm;
  let v = 0;
  for (let i = 0; i < run.inputs.length; i += 1) {
    const input = run.inputs[i];
    const output = run.outputs[i];
    const state = run.states[i];
    const ev = evaluate(spec, graph, input.samples, input.tick, input.proposedMmS);
    const plant = plantStep(x, v, ev.targetMmS, run.meta.goalMm);
    const tuple = (a: bigint | string, b: number, c: number, d: number, e: number) =>
      `${a}|${b}|${c}|${d}|${e}`;
    const expected = tuple(ev.availableMask, ev.targetMmS, ev.reason, plant.xMm, plant.vMmS);
    const actual = tuple(output.availableMask, output.targetMmS, output.reason, state.xMm, state.vMmS);
    if (expected !== actual) {
      mismatches += 1;
      if (firstMismatchTick === null) firstMismatchTick = input.tick;
    }
    x = plant.xMm;
    v = plant.vMmS;
  }
  return {
    runId: run.meta.runId,
    comparedTicks: run.inputs.length,
    mismatches,
    firstMismatchTick,
    note:
      mismatches === 0
        ? "all compared ticks match the normalized tuple"
        : "timing and transport behaviour may differ between runs",
  };
}
