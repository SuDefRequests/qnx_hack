import { componentReason, evaluate, lossCauses } from "./evaluate.ts";
import { lagTicks } from "./lag.ts";
import { CORE_ONTOLOGY, effectOf } from "./ontology.ts";
export { DEFAULT_DELAY_TICKS, DEFAULT_JITTER_TICKS, lagTicks } from "./lag.ts";
import { checkReply, decodeMask, LocalPolicy, toPolicyRequest } from "./policy.ts";
import type { PolicyBackend, PolicyReply, PolicyRequest } from "./policy.ts";
import type {
  EventSource,
  FaultWindow,
  MachineGraph,
  MachineRun,
  MachineRunInputs,
  MachineRunOutputs,
  MachineRunState,
  MachineSpec,
  ReplayReport,
  RunMetrics,
  RunMeta,
  Samples,
  TraceEvent,
} from "./spec.ts";

export const DT_MS = 20;
export const DV_MM_S = 20;
export const DEFAULT_GOAL_MM = 6000;
export const DEFAULT_MAX_TICKS = 500;
export const CHECKPOINT_EVERY = 50;

export interface PlantState {
  xMm: number;
  vMmS: number;
}

/** Deterministic plant step from the handbook (20 ms tick, 1000 mm/s^2). */
export function plantStep(xMm: number, vMmS: number, targetMmS: number, goalMm: number): PlantState {
  const delta = Math.max(-DV_MM_S, Math.min(DV_MM_S, targetMmS - vMmS));
  let v = Math.max(0, Math.min(800, vMmS + delta));
  const x = Math.min(goalMm, xMm + Math.floor((v * DT_MS) / 1000));
  if (x >= goalMm) v = 0;
  return { xMm: x, vMmS: v };
}

/** Simulated planner: full speed down the aisle, then a terminal approach. */
export function plannerProposal(xMm: number, goalMm: number, maxSpeed: number): number {
  const remaining = Math.max(0, goalMm - xMm);
  if (remaining === 0) return 0;
  if (remaining <= 400) return Math.max(0, Math.min(maxSpeed, Math.ceil(remaining * 50)));
  return maxSpeed;
}

/** Nearest-rank percentile (handbook p.23). */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(sorted.length - 1, rank - 1)];
}

/** ns -> us with ns resolution (guest policy evaluation takes tens of ns). */
function toUs(ns: number | null): number | null {
  return ns === null ? null : Math.round(ns) / 1000;
}

function faultAt(faults: FaultWindow[], component: string, tick: number): FaultWindow | undefined {
  return faults.find((f) => f.node === component && tick >= f.startTick && tick < f.endTick);
}

/**
 * Deterministic sample generator. Healthy components are sampled every tick. A
 * fault is rendered through its ontology failure mode's observation effect:
 * "frozen" keeps the last sample at startTick-1 (it ages until max_age_ticks is
 * exceeded); "invalid" reports valid=false from startTick.
 */
export function sampleFor(faults: FaultWindow[], id: string, tick: number): Samples[string] {
  const fault = faultAt(faults, id, tick);
  if (!fault) return { valid: true, lastTick: tick, source: "live" };
  const effect = effectOf(CORE_ONTOLOGY, fault.kind)?.sample;
  if (effect === "invalid") return { valid: false, lastTick: fault.startTick - 1, source: "invalid" };
  if (effect === "lagged") return { valid: true, lastTick: Math.max(-1, tick - lagTicks(fault, tick - fault.startTick)), source: "lagged" };
  return { valid: true, lastTick: fault.startTick - 1, source: "frozen" };
}


/** Human-readable form of one plan rule, e.g. "requires_all(all): imu, lidar". */
export function ruleText(rule: MachineGraph["plan"][number]): string {
  const parts = [...(rule.observed ? ["fresh sample"] : []), ...rule.groups.map((g) => `${g.property}(${g.combine}): ${g.inputs.join(", ")}`)];
  return parts.join("; ");
}

export function indexEvents(events: TraceEvent[]): Map<number, TraceEvent[]> {
  const byTick = new Map<number, TraceEvent[]>();
  for (const e of events) {
    const list = byTick.get(e.tick) ?? [];
    list.push(e);
    byTick.set(e.tick, list);
  }
  return byTick;
}

export interface TickUpdate {
  input: MachineRunInputs;
  output: MachineRunOutputs;
  state: MachineRunState;
  events: TraceEvent[];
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
  scenarioId?: string | null;
  /** Pre-step state of the first tick (a checkpoint, for forks). */
  startTick?: number;
  startXmm?: number;
  startVMmS?: number;
  startTargetMmS?: number;
  startedAt?: string;
  /** Polled before every tick; returning true ends the run as STOPPED. */
  shouldStop?: () => boolean;
  /** Called after every recorded tick (live telemetry). */
  onTick?: (update: TickUpdate) => void;
}

interface Backed {
  mode: RunMeta["mode"];
  buildId: string;
}

/**
 * The closed loop, one tick per iteration: generate samples from the fault
 * schedule, ask the policy (yield a request, receive its reply), validate the
 * reply, derive events from the returned mask, advance the plant with the
 * accepted command and record everything.
 */
export function* runSteps(options: SimOptions & Backed): Generator<PolicyRequest, MachineRun, PolicyReply> {
  const {
    runId,
    label,
    spec,
    graph,
    faults,
    maxTicks = DEFAULT_MAX_TICKS,
    goalMm = DEFAULT_GOAL_MM,
    seed = 42,
    parentRunId = null,
    scenarioId = null,
    forkTick = null,
    startTick = 0,
    startXmm = 0,
    startVMmS = 0,
    startTargetMmS = 0,
    startedAt = "2026-12-13T00:30:00.000Z",
    shouldStop,
    onTick,
    mode,
    buildId,
  } = options;
  const live = mode === "LIVE_QNX";
  const derived: EventSource = live ? "host_derived_from_guest" : "host";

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

  emit(startTick, "host", "run_started", "run", [], { mode, goal_mm: goalMm, seed, build_id: buildId });

  // Baseline availability at the first tick from the host model, so that no
  // "change" events are emitted for conditions that held when the run began.
  {
    const initial: Samples = {};
    for (const c of spec.components) initial[c.id] = sampleFor(faults, c.id, startTick);
    const ev = evaluate(spec, graph, initial, startTick, plannerProposal(startXmm, goalMm, spec.control.max_speed_mm_s));
    for (const [id, available] of Object.entries(ev.ok)) prevAvailable.set(id, available);
  }

  let plant: PlantState = { xMm: startXmm, vMmS: startVMmS };
  let prevTarget = startTargetMmS;
  let firstRevocationTick: number | null = null;
  let stopStartTick: number | null = null;
  let stopDurationTicks = 0;
  let revokedTicks = 0;
  let stoppedTicks = 0;
  let goalReached = false;
  let policyViolations = 0;
  let shadowMismatches = 0;
  let status: RunMeta["status"] = "COMPLETED";
  let lastTransportEvent: number | null = null;

  const kindOf = new Map(graph.nodes.map((n) => [n.id, n.kind]));
  const capReasons = new Set(graph.law.degraded.filter((d) => !d.zero).map((d) => d.reason));
  const stopFallbacks = new Map(graph.law.degraded.filter((d) => d.zero).map((d) => [d.reason, d]));
  let prevReason: number | null = null;

  for (let tick = startTick; tick < maxTicks; tick += 1) {
    if (shouldStop?.()) {
      status = "STOPPED";
      break;
    }
    const firstEvent = events.length;

    // Pre-step checkpoint: plant state + tick fully determine the future,
    // because samples are a pure function of (fault schedule, tick).
    if (tick === startTick || tick % CHECKPOINT_EVERY === 0 || faults.some((f) => f.startTick === tick)) {
      checkpoints.push(tick);
    }

    const samples: Samples = {};
    for (const c of spec.components) samples[c.id] = sampleFor(faults, c.id, tick);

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
    requestId += 1;
    const request = toPolicyRequest(graph, requestId, tick, samples, proposed);
    const raw: PolicyReply = yield request;
    const { reply, violation } = checkReply(spec, graph, request, raw);

    // Shadow check: in live mode the host model re-evaluates the same request,
    // so any disagreement between the QNX build and the spec is visible.
    let shadowMatch: boolean | null = null;
    if (live && reply.status === "OK" && reply.availableMask !== null) {
      const shadow = evaluate(spec, graph, samples, tick, proposed);
      shadowMatch = shadow.availableMask === reply.availableMask;
      if (!shadowMatch) shadowMismatches += 1;
    }
    if (reply.status === "OK" && reply.evalNs !== null) evalTimes.push(reply.evalNs);
    if (reply.ipcNs !== null && reply.ipcNs > 0) ipcTimes.push(reply.ipcNs);

    const input: MachineRunInputs = {
      tick,
      requestId,
      proposedMmS: proposed,
      samples: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, { ...v }])),
    };
    const output: MachineRunOutputs = {
      tick,
      requestId,
      availableMask: reply.availableMask === null ? null : reply.availableMask.toString(),
      targetMmS: reply.targetMmS,
      reason: reply.reason,
      evalNs: reply.evalNs,
      ipcNs: reply.ipcNs,
      transportStatus: reply.status,
      ...(reply.errorCode ? { errorCode: reply.errorCode } : {}),
      shadowMatch,
    };
    inputs.push(input);
    outputs.push(output);

    if (reply.status !== "OK") {
      lastTransportEvent = emit(tick, "host", "transport_error", "runtime", [], {
        status: reply.status,
        code: reply.errorCode ?? null,
        ipc_ns: reply.ipcNs,
      });
    }
    if (violation) {
      policyViolations += 1;
      emit(tick, "host", "policy_violation", spec.control.requires, [], {
        reason: "command_contradicts_mask",
        raw_target_mm_s: raw.targetMmS,
      });
    }
    if (shadowMatch === false) {
      emit(tick, "host", "shadow_mismatch", "runtime", [], {
        guest_mask: output.availableMask,
      });
    }

    if (reply.status === "OK" && reply.availableMask !== null) {
      const ok = decodeMask(graph, reply.availableMask);

      // Walk the compiled plan (dependencies first), so a cause is always recorded
      // before its effects and every link names the ontology relation behind it.
      for (const rule of graph.plan) {
        const id = rule.node;
        const was = prevAvailable.get(id);
        const now = ok[id];
        if (was === now) continue;
        const kind = kindOf.get(id);
        const causes = now ? [] : lossCauses(rule, ok);
        const parents: number[] = [];
        if (!now) {
          // Link every input that accounts for the loss to its most recent evidence.
          for (const c of causes) if (lastEvidence.has(c.input)) parents.push(lastEvidence.get(c.input)!);
        } else if (lastRevoke.has(id)) {
          parents.push(lastRevoke.get(id)!);
        }
        const via = causes.map((c) => `${c.property}:${c.input}`).join(" ");
        let evId: number;
        if (kind === "component") {
          evId = emit(
            tick,
            derived,
            now ? "component_available" : "component_unavailable",
            id,
            parents,
            now
              ? { age_ticks: tick - samples[id].lastTick }
              : { reason: componentReason(spec, samples, id, tick, graph, ok), age_ticks: tick - (samples[id]?.lastTick ?? -1), ...(via ? { via } : {}) },
            true,
          );
        } else {
          evId = emit(
            tick,
            derived,
            kind === "resource" ? (now ? "resource_restored" : "resource_lost") : now ? "capability_restored" : "capability_revoked",
            id,
            parents,
            {
              available: now,
              rule: ruleText(rule),
              reason: now ? "dependencies_available" : parents.length ? "dependency_unavailable" : "unknown_evidence",
              ...(via ? { via } : {}),
              request_id: requestId,
            },
            true,
          );
        }
        if (!now) {
          lastRevoke.set(id, evId);
          if (id === spec.control.requires && firstRevocationTick === null) firstRevocationTick = tick;
        }
        prevAvailable.set(id, now);
      }
    }

    // Degraded commands: a fallback that caps (rather than stops) the machine.
    if (reply.status === "OK" && reply.reason !== null && reply.reason !== prevReason) {
      if (capReasons.has(reply.reason)) {
        const fallback = graph.law.degraded.find((d) => d.reason === reply.reason)!;
        const evidence = lastEvidence.get(fallback.whenLost);
        emit(tick, derived, "command_limited", fallback.whenLost, evidence ? [evidence] : [], {
          action: fallback.action,
          limit_mm_s: fallback.limitMmS,
          proposed_mm_s: proposed,
          target_mm_s: reply.targetMmS,
        });
      } else if (prevReason !== null && capReasons.has(prevReason) && reply.reason === graph.law.nominalReason) {
        const fallback = graph.law.degraded.find((d) => d.reason === prevReason)!;
        const evidence = lastEvidence.get(fallback.whenLost);
        emit(tick, derived, "command_restored", fallback.whenLost, evidence ? [evidence] : [], { action: "nominal", target_mm_s: reply.targetMmS });
      }
    }
    if (reply.status === "OK") prevReason = reply.reason;

    if (prevTarget > 0 && reply.targetMmS === 0 && proposed > 0) {
      stopStartTick = tick;
      const transport = reply.status !== "OK";
      // A stopping fallback (protective stop, emergency landing, ...) names its own trigger.
      const stopBy = !transport && reply.reason !== null ? stopFallbacks.get(reply.reason) : undefined;
      const node = stopBy ? stopBy.whenLost : spec.control.requires;
      const evidence = transport ? lastTransportEvent : lastEvidence.get(node);
      emit(tick, derived, "controlled_stop", node, evidence ? [evidence] : [], {
        from_mm_s: prevTarget,
        to_mm_s: 0,
        reason: transport ? `transport_${reply.status.toLowerCase()}` : "capability_unavailable",
        action: transport ? null : (stopBy?.action ?? graph.law.onLoss.action),
      });
    }
    if (prevTarget === 0 && reply.targetMmS > 0 && stopStartTick !== null) {
      stopDurationTicks += tick - stopStartTick;
      stopStartTick = null;
    }
    prevTarget = reply.targetMmS;

    // Link loss: freeze the plant at its last state and end the run. The host
    // never pretends a zero command was enforced by the guest.
    const disconnected = reply.status === "DISCONNECTED";
    if (!disconnected) plant = plantStep(plant.xMm, plant.vMmS, reply.targetMmS, goalMm);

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
    const state: MachineRunState = {
      tick,
      xMm: plant.xMm,
      vMmS: plant.vMmS,
      goalMm,
      targetMmS: reply.targetMmS,
      ages,
      valid,
      fault: faultLabel,
    };
    states.push(state);

    if (reply.status !== "OK" || reply.availableMask === null || !decodeMask(graph, reply.availableMask)[spec.control.requires]) {
      revokedTicks += 1;
    }
    if (plant.vMmS === 0) stoppedTicks += 1;
    if (plant.xMm >= goalMm && !goalReached) {
      goalReached = true;
      emit(tick, "host", "goal_reached", "run", [], { x_mm: plant.xMm, goal_mm: goalMm });
    }
    onTick?.({ input, output, state, events: events.slice(firstEvent) });
    if (disconnected) {
      status = "FAILED";
      break;
    }
    if (goalReached) break;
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
    buildId,
    mode,
    stepMs: spec.step_ms,
    seed,
    initialXmm: startXmm,
    initialVMmS: startVMmS,
    initialTargetMmS: startTargetMmS,
    goalMm,
    maxTicks,
    faults,
    parentRunId,
    forkTick,
    scenarioId,
    status,
    startedAt,
  };

  const firstFault = faults.length ? Math.min(...faults.map((f) => f.startTick)) : null;
  const metrics: RunMetrics = {
    ticks: states.length,
    durationMs: states.length * spec.step_ms,
    goalReached,
    finalDistanceMm: Math.max(0, goalMm - plant.xMm),
    revokedTicks,
    stoppedTicks,
    firstRevocationTick,
    detectionDelayMs:
      firstRevocationTick !== null && firstFault !== null && firstRevocationTick >= firstFault
        ? (firstRevocationTick - firstFault) * spec.step_ms
        : null,
    stopDurationMs: (stopDurationTicks + (stopStartTick !== null ? lastTick - stopStartTick : 0)) * spec.step_ms,
    maxSpeedMmS: Math.max(0, ...states.map((s) => s.vMmS)),
    policyViolations,
    transportErrors: outputs.filter((o) => o.transportStatus !== "OK").length,
    shadowMismatches,
    evalSource: live ? "guest" : "host",
    p50EvalUs: toUs(percentile(evalTimes, 50)),
    p95EvalUs: toUs(percentile(evalTimes, 95)),
    p99EvalUs: toUs(percentile(evalTimes, 99)),
    maxEvalUs: toUs(evalTimes.length ? Math.max(...evalTimes) : null),
    p50IpcUs: toUs(percentile(ipcTimes, 50)),
    p95IpcUs: toUs(percentile(ipcTimes, 95)),
    p99IpcUs: toUs(percentile(ipcTimes, 99)),
    maxIpcUs: toUs(ipcTimes.length ? Math.max(...ipcTimes) : null),
    samples: outputs.length,
  };

  return {
    meta,
    inputs,
    outputs,
    states,
    events,
    checkpoints: [...new Set(checkpoints)].sort((a, b) => a - b),
    metrics,
    eventsByTick: indexEvents(events),
  };
}

function isPromise<T>(value: T | Promise<T>): value is Promise<T> {
  return typeof (value as Promise<T>)?.then === "function";
}

function disconnectedReply(request: PolicyRequest, err: unknown): PolicyReply {
  return {
    requestId: request.requestId,
    tick: request.tick,
    status: "DISCONNECTED",
    availableMask: null,
    targetMmS: 0,
    reason: null,
    evalNs: null,
    ipcNs: null,
    errorCode: err instanceof Error ? err.message.slice(0, 120) : "backend_error",
  };
}

function driveSync<R>(gen: Generator<PolicyRequest, R, PolicyReply>, backend: PolicyBackend): R {
  let step = gen.next();
  while (!step.done) {
    const reply = backend.step(step.value);
    if (isPromise(reply)) throw new Error("this backend is asynchronous; use the *Async variant");
    step = gen.next(reply);
  }
  return step.value;
}

async function driveAsync<R>(gen: Generator<PolicyRequest, R, PolicyReply>, backend: PolicyBackend): Promise<R> {
  let step = gen.next();
  while (!step.done) {
    let reply: PolicyReply;
    try {
      reply = await backend.step(step.value);
    } catch (err) {
      reply = disconnectedReply(step.value, err);
    }
    step = gen.next(reply);
  }
  return step.value;
}

/** Runs a closed loop against a synchronous backend (default: the host model). */
export function simulateRun(options: SimOptions, backend?: PolicyBackend): MachineRun {
  const b = backend ?? new LocalPolicy(options.spec, options.graph);
  return driveSync(runSteps({ ...options, mode: b.mode, buildId: b.buildId }), b);
}

/** Runs a closed loop against any backend, including the QNX bridge. */
export function simulateRunAsync(options: SimOptions, backend: PolicyBackend): Promise<MachineRun> {
  return driveAsync(runSteps({ ...options, mode: backend.mode, buildId: backend.buildId }), backend);
}

/* ============================================================
   Checkpoints and forks
   ============================================================ */

export interface PreStepState {
  tick: number;
  xMm: number;
  vMmS: number;
  targetMmS: number;
}

/** State before `tick` was evaluated: the run's initial state or the result of tick-1. */
export function preStepState(run: MachineRun, tick: number): PreStepState | null {
  const first = run.inputs[0]?.tick;
  if (first === undefined) return null;
  if (tick === first) {
    return { tick, xMm: run.meta.initialXmm, vMmS: run.meta.initialVMmS, targetMmS: run.meta.initialTargetMmS };
  }
  const prev = run.states[tick - 1 - first];
  if (!prev || prev.tick !== tick - 1) return null;
  return { tick, xMm: prev.xMm, vMmS: prev.vMmS, targetMmS: prev.targetMmS };
}

/** Latest checkpoint at or before `tick`, or null if the run has none. */
export function checkpointAtOrBefore(run: MachineRun, tick: number): number | null {
  let found: number | null = null;
  for (const t of run.checkpoints) if (t <= tick) found = t;
  return found;
}

export interface ForkRequest {
  runId: string;
  label: string;
  /** Requested fork tick; the fork starts at the nearest checkpoint at or before it. */
  forkTick: number;
  /** The patched fault schedule for the fork. */
  faults: FaultWindow[];
  startedAt?: string;
}

/** Simulation options that resume `parent` from a checkpoint with a patched schedule. */
export function forkOptions(
  parent: MachineRun,
  spec: MachineSpec,
  graph: MachineGraph,
  fork: ForkRequest,
): SimOptions {
  const checkpoint = checkpointAtOrBefore(parent, fork.forkTick);
  if (checkpoint === null) throw new Error(`run ${parent.meta.runId} has no checkpoint at or before tick ${fork.forkTick}`);
  const at = preStepState(parent, checkpoint);
  if (!at) throw new Error(`run ${parent.meta.runId} has no recorded state before tick ${checkpoint}`);
  return {
    runId: fork.runId,
    label: fork.label,
    spec,
    graph,
    faults: fork.faults,
    maxTicks: parent.meta.maxTicks,
    goalMm: parent.meta.goalMm,
    seed: parent.meta.seed,
    parentRunId: parent.meta.runId,
    forkTick: checkpoint,
    startTick: checkpoint,
    startXmm: at.xMm,
    startVMmS: at.vMmS,
    startTargetMmS: at.targetMmS,
    startedAt: fork.startedAt,
  };
}

/* ============================================================
   Recorded-input replay
   ============================================================ */

const tupleOf = (mask: string | null, target: number, reason: number | null, x: number, v: number) =>
  `${mask ?? "null"}|${target}|${reason ?? "null"}|${x}|${v}`;

/**
 * Resends the recorded STEP inputs (not regenerated ones) to a policy backend
 * and compares the normalized tuple (available_mask, target, reason, x, v)
 * per tick. Wall-clock timings and run ids are excluded from the comparison.
 */
export function* replaySteps(
  spec: MachineSpec,
  graph: MachineGraph,
  run: MachineRun,
  backend: Backed,
): Generator<PolicyRequest, ReplayReport, PolicyReply> {
  let mismatches = 0;
  let firstMismatchTick: number | null = null;
  let transportErrors = 0;
  const mismatchTicks: number[] = [];
  let x = run.meta.initialXmm;
  let v = run.meta.initialVMmS;

  for (let i = 0; i < run.inputs.length; i += 1) {
    const input = run.inputs[i];
    const output = run.outputs[i];
    const state = run.states[i];
    const request = toPolicyRequest(graph, input.requestId, input.tick, input.samples, input.proposedMmS);
    const raw: PolicyReply = yield request;
    const { reply } = checkReply(spec, graph, request, raw);
    if (reply.status !== "OK") transportErrors += 1;

    const disconnected = reply.status === "DISCONNECTED";
    const next = disconnected ? { xMm: x, vMmS: v } : plantStep(x, v, reply.targetMmS, run.meta.goalMm);
    const expected = tupleOf(
      reply.availableMask === null ? null : reply.availableMask.toString(),
      reply.targetMmS,
      reply.reason,
      next.xMm,
      next.vMmS,
    );
    const actual = tupleOf(output.availableMask, output.targetMmS, output.reason, state.xMm, state.vMmS);
    if (expected !== actual) {
      mismatches += 1;
      if (firstMismatchTick === null) firstMismatchTick = input.tick;
      if (mismatchTicks.length < 50) mismatchTicks.push(input.tick);
    }
    x = next.xMm;
    v = next.vMmS;
  }

  return {
    runId: run.meta.runId,
    comparedTicks: run.inputs.length,
    mismatches,
    firstMismatchTick,
    mismatchTicks,
    mode: backend.mode,
    buildId: backend.buildId,
    transportErrors,
    note:
      mismatches === 0
        ? "all compared ticks match the normalized tuple"
        : transportErrors > 0
          ? "transport errors during replay; mismatches are reported, not reconciled"
          : "the policy returned different decisions for the recorded inputs",
  };
}

/** Replays recorded inputs through a synchronous backend (default: host model). */
export function replayRun(spec: MachineSpec, graph: MachineGraph, run: MachineRun, backend?: PolicyBackend): ReplayReport {
  const b = backend ?? new LocalPolicy(spec, graph);
  return driveSync(replaySteps(spec, graph, run, b), b);
}

/** Replays recorded inputs through any backend, including the QNX bridge. */
export function replayRunAsync(
  spec: MachineSpec,
  graph: MachineGraph,
  run: MachineRun,
  backend: PolicyBackend,
): Promise<ReplayReport> {
  return driveAsync(replaySteps(spec, graph, run, backend), backend);
}
