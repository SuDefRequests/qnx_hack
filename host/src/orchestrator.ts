/**
 * Orchestrator: one active operation at a time (run, fork or replay), all
 * policy decisions through the QNX guest unless the caller explicitly asks
 * for the host model ("backend": "simulated", always labelled SIMULATED).
 */
import {
  checkFault,
  FAULT_KINDS,
  forkOptions,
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
  type ReplayReport,
  type SimOptions,
  type TickUpdate,
} from "@aion/engine";
import { QnxPolicy } from "./qnx.ts";
import type { RuntimeLink } from "./runtime.ts";
import { newRunId, type RunStore } from "./store.ts";

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type Backend = "qnx" | "simulated";
export type Pace = "realtime" | "fast";

export interface TelemetrySink {
  publish(type: string, runId: string, payload: unknown): void;
}

/** Holds each step until its logical time (tick x step_ms) so live runs unfold in real time. */
class PacedPolicy implements PolicyBackend {
  readonly mode: PolicyBackend["mode"];
  readonly buildId: string;
  private readonly inner: PolicyBackend;
  private readonly stepMs: number;
  private t0: number | null = null;
  private count = 0;

  constructor(inner: PolicyBackend, stepMs: number) {
    this.inner = inner;
    this.mode = inner.mode;
    this.buildId = inner.buildId;
    this.stepMs = stepMs;
  }

  async step(request: PolicyRequest): Promise<PolicyReply> {
    const now = performance.now();
    if (this.t0 === null) this.t0 = now;
    const due = this.t0 + this.count * this.stepMs;
    this.count += 1;
    if (due > now) await new Promise((r) => setTimeout(r, due - now));
    return this.inner.step(request);
  }
}

/** Runtime faults are not ontology failure modes: they act on the QNX transport, not a component. */
export const RUNTIME_NODE = "runtime";
export const RUNTIME_FAULT_KINDS = ["ipc_stall"] as const;

/**
 * Applies ipc_stall windows on the QNX guest: before the first step of a window the host sends
 * STALL and the bridge signals the supervisor to withhold its STEP replies, so every MsgSend in
 * the window runs into the bridge's TimerTimeout bound and comes back as a real IPC timeout
 * (ERR 2); after the window, RESUME.
 */
class StallingPolicy implements PolicyBackend {
  readonly mode: PolicyBackend["mode"];
  readonly buildId: string;
  private readonly inner: QnxPolicy;
  private readonly faults: FaultWindow[];
  private stalled = false;

  constructor(inner: QnxPolicy, faults: FaultWindow[]) {
    this.inner = inner;
    this.faults = faults;
    this.mode = inner.mode;
    this.buildId = inner.buildId;
  }

  async step(request: PolicyRequest): Promise<PolicyReply> {
    const want = this.faults.some((f) => f.node === RUNTIME_NODE && f.kind === "ipc_stall" && request.tick >= f.startTick && request.tick < f.endTick);
    if (want !== this.stalled) {
      if (want) await this.inner.stall();
      else await this.inner.resume();
      this.stalled = want;
    }
    return this.inner.step(request);
  }

  async finish(): Promise<void> {
    if (!this.stalled || !this.inner.connected) return;
    this.stalled = false;
    await this.inner.resume().catch(() => undefined); // the bridge also resumes when the link closes
  }
}

interface ActiveRun {
  runId: string;
  kind: "run" | "fork" | "replay";
  backend: Backend;
  stop: boolean;
  faults: FaultWindow[];
  /** Faults added while running; such a run no longer matches its catalogue scenario. */
  injected: number;
  tick: number;
  maxTicks: number;
  partial: { inputs: TickUpdate["input"][]; outputs: TickUpdate["output"][]; states: TickUpdate["state"][]; events: MachineRun["events"] };
  meta: MachineRun["meta"] | null;
}

export interface StartRunRequest {
  scenario?: unknown;
  faults?: unknown;
  max_ticks?: unknown;
  seed?: unknown;
  backend?: unknown;
  pace?: unknown;
  label?: unknown;
}

/** Mission defaults of the machine an orchestrator drives (from specifications/fleet.yaml). */
export interface MissionDefaults {
  machine: string;
  goalMm: number;
  maxTicks: number;
}

export class Orchestrator {
  private active: ActiveRun | null = null;
  private readonly spec: MachineSpec;
  private readonly graph: MachineGraph;
  private readonly link: RuntimeLink;
  private readonly store: RunStore;
  private readonly telemetry: TelemetrySink;
  private readonly mission: MissionDefaults;

  constructor(spec: MachineSpec, graph: MachineGraph, link: RuntimeLink, store: RunStore, telemetry: TelemetrySink, mission?: MissionDefaults) {
    this.spec = spec;
    this.graph = graph;
    this.link = link;
    this.store = store;
    this.telemetry = telemetry;
    this.mission = mission ?? { machine: spec.machine, goalMm: 6000, maxTicks: 500 };
  }

  get busy(): boolean {
    return this.active !== null;
  }

  get activeRunId(): string | null {
    return this.active?.runId ?? null;
  }

  /** Partial view of the run in progress, for GET /runs/{id} while RUNNING. */
  activeSnapshot(runId: string): MachineRun | null {
    const a = this.active;
    if (!a || a.runId !== runId || !a.meta) return null;
    return {
      meta: { ...a.meta, status: "RUNNING" },
      metrics: null as unknown as MachineRun["metrics"],
      inputs: a.partial.inputs,
      outputs: a.partial.outputs,
      states: a.partial.states,
      events: a.partial.events,
      checkpoints: [],
      eventsByTick: new Map(),
    };
  }

  /* ---------------- validation ---------------- */

  private validateFaults(raw: unknown, maxTicks: number): FaultWindow[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || raw.length > 16) throw new HttpError(422, "faults must be an array of at most 16 windows");
    const components = new Set(this.spec.components.map((c) => c.id));
    return raw.map((f, i) => {
      const o = f as Record<string, unknown>;
      const node = o.node;
      const kind = o.kind;
      const start = o.start_tick ?? o.startTick;
      const end = o.end_tick ?? o.endTick;
      const window = () => {
        if (!Number.isInteger(start) || !Number.isInteger(end) || (start as number) < 1 || (end as number) <= (start as number) || (end as number) > maxTicks) {
          throw new HttpError(422, `faults[${i}] needs integer 1 <= start_tick < end_tick <= ${maxTicks}`);
        }
      };
      if (node === RUNTIME_NODE) {
        if (!(RUNTIME_FAULT_KINDS as readonly unknown[]).includes(kind)) throw new HttpError(422, `faults[${i}]: runtime faults are ${RUNTIME_FAULT_KINDS.join(", ")}`);
        window();
        return { node: RUNTIME_NODE, kind: kind as string, startTick: start as number, endTick: end as number };
      }
      if (typeof node !== "string" || !components.has(node)) throw new HttpError(422, `faults[${i}].node must be a component or "${RUNTIME_NODE}"`);
      if (typeof kind !== "string" || !(FAULT_KINDS as readonly string[]).includes(kind)) {
        throw new HttpError(422, `faults[${i}].kind must be one of ${FAULT_KINDS.join(", ")}`);
      }
      // The ontology decides which failure modes a component's class admits.
      const why = checkFault(this.spec, { node, kind });
      if (why) throw new HttpError(422, `faults[${i}]: ${why}`);
      window();
      const lag = (raw: unknown, name: string, max: number) => {
        if (raw === undefined) return undefined;
        if (!Number.isInteger(raw) || (raw as number) < 0 || (raw as number) > max) throw new HttpError(422, `faults[${i}].${name} must be an integer 0..${max}`);
        return raw as number;
      };
      const delayTicks = lag(o.delay_ticks ?? o.delayTicks, "delay_ticks", 50);
      const jitterTicks = lag(o.jitter_ticks ?? o.jitterTicks, "jitter_ticks", 20);
      return {
        node,
        kind,
        startTick: start as number,
        endTick: end as number,
        ...(delayTicks !== undefined ? { delayTicks } : {}),
        ...(jitterTicks !== undefined ? { jitterTicks } : {}),
      };
    });
  }

  private int(raw: unknown, name: string, def: number, min: number, max: number): number {
    if (raw === undefined) return def;
    if (!Number.isInteger(raw) || (raw as number) < min || (raw as number) > max) throw new HttpError(422, `${name} must be an integer ${min}..${max}`);
    return raw as number;
  }

  private choice<T extends string>(raw: unknown, name: string, options: readonly T[], def: T): T {
    if (raw === undefined) return def;
    if (typeof raw !== "string" || !options.includes(raw as T)) throw new HttpError(422, `${name} must be one of ${options.join(", ")}`);
    return raw as T;
  }

  private async backendFor(kind: Backend): Promise<PolicyBackend> {
    if (kind === "simulated") return new LocalPolicy(this.spec, this.graph);
    try {
      return await this.link.ensure();
    } catch (err) {
      if (this.link.isSpecMismatch(err)) throw new HttpError(409, err.message);
      throw new HttpError(503, `QNX runtime unavailable: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private claim(kind: ActiveRun["kind"], runId: string, maxTicks: number, faults: FaultWindow[], backend: Backend = "qnx"): ActiveRun {
    if (this.active) throw new HttpError(409, `busy: ${this.active.kind} ${this.active.runId} is in progress`);
    this.active = { runId, kind, backend, stop: false, faults, injected: 0, tick: 0, maxTicks, partial: { inputs: [], outputs: [], states: [], events: [] }, meta: null };
    return this.active;
  }

  /** An IPC stall is a real QNX event; the host model has no IPC to stall, so it is refused there. */
  private requireRuntimeFor(faults: FaultWindow[], backend: Backend): void {
    if (backend !== "qnx" && faults.some((f) => f.node === RUNTIME_NODE)) {
      throw new HttpError(422, "ipc_stall acts on the QNX supervisor and needs backend qnx");
    }
  }

  /* ---------------- runs ---------------- */

  async startRun(body: StartRunRequest): Promise<{ run_id: string; status: string }> {
    const maxTicks = this.int(body.max_ticks, "max_ticks", this.mission.maxTicks, 10, 5000);
    const seed = this.int(body.seed, "seed", 42, 0, 2 ** 31 - 1);
    const backend = this.choice<Backend>(body.backend, "backend", ["qnx", "simulated"], "qnx");
    const pace = this.choice<Pace>(body.pace, "pace", ["realtime", "fast"], "realtime");
    let faults: FaultWindow[];
    let label: string;
    const scenarioId = typeof body.scenario === "string" ? body.scenario : "nominal";
    let catalogueId: string | null = null;
    if (body.faults !== undefined) {
      faults = this.validateFaults(body.faults, maxTicks);
      label = typeof body.label === "string" ? body.label.slice(0, 80) : `Custom: ${faults.map((f) => `${f.node} ${f.kind}`).join(", ") || "no faults"}`;
    } else {
      const scenario = scenarioById(scenarioId, this.mission.machine);
      if (!scenario) throw new HttpError(422, `unknown scenario "${scenarioId}"`);
      faults = scenario.faults.map((f) => ({ ...f }));
      label = scenario.label;
      catalogueId = scenario.id;
    }

    this.requireRuntimeFor(faults, backend);
    const runId = newRunId();
    const active = this.claim("run", runId, maxTicks, faults, backend);
    let policy: PolicyBackend;
    try {
      policy = await this.backendFor(backend);
    } catch (err) {
      this.active = null;
      throw err;
    }
    const options: SimOptions = {
      runId,
      label,
      spec: this.spec,
      graph: this.graph,
      faults: active.faults,
      maxTicks,
      goalMm: this.mission.goalMm,
      seed,
      scenarioId: catalogueId,
      startedAt: new Date().toISOString(),
    };
    this.launch(active, options, policy, pace);
    return { run_id: runId, status: "RUNNING" };
  }

  async fork(parentId: string, body: { fork_tick?: unknown; patch?: unknown; faults?: unknown; backend?: unknown; pace?: unknown }) {
    const parent = this.completedRun(parentId);
    const forkTick = this.int(body.fork_tick, "fork_tick", 0, 0, parent.meta.maxTicks);
    const faults = this.validateFaults(body.patch ?? body.faults ?? [], parent.meta.maxTicks);
    const backend = this.choice<Backend>(body.backend, "backend", ["qnx", "simulated"], parent.meta.mode === "LIVE_QNX" ? "qnx" : "simulated");
    const pace = this.choice<Pace>(body.pace, "pace", ["realtime", "fast"], "fast");
    const runId = newRunId();
    let options: SimOptions;
    try {
      options = forkOptions(parent, this.spec, this.graph, {
        runId,
        label: `Fork of ${parent.meta.label} at tick ${forkTick}`,
        forkTick,
        faults,
        startedAt: new Date().toISOString(),
      });
    } catch (err) {
      throw new HttpError(409, err instanceof Error ? err.message : String(err));
    }
    this.requireRuntimeFor(options.faults, backend);
    const active = this.claim("fork", runId, parent.meta.maxTicks, options.faults, backend);
    options.faults = active.faults;
    let policy: PolicyBackend;
    try {
      policy = await this.backendFor(backend);
    } catch (err) {
      this.active = null;
      throw err;
    }
    this.launch(active, options, policy, pace);
    return { run_id: runId, status: "RUNNING", fork_tick: options.forkTick, parent_run_id: parentId };
  }

  private launch(active: ActiveRun, options: SimOptions, policy: PolicyBackend, pace: Pace): void {
    const stalling = policy instanceof QnxPolicy ? new StallingPolicy(policy, active.faults) : null;
    const inner = stalling ?? policy;
    const backend = pace === "realtime" ? new PacedPolicy(inner, this.spec.step_ms) : inner;
    let writer: ReturnType<RunStore["begin"]> | null = null;
    let firstTick = true;

    options.shouldStop = () => active.stop || (writer?.error ?? null) !== null;
    options.onTick = (update) => {
      if (firstTick) {
        firstTick = false;
        const meta = {
          schemaVersion: 1 as const,
          runId: options.runId,
          label: options.label,
          specHash: this.graph.specHash,
          buildId: policy.buildId,
          mode: policy.mode,
          stepMs: this.spec.step_ms,
          seed: options.seed ?? 42,
          initialXmm: options.startXmm ?? 0,
          initialVMmS: options.startVMmS ?? 0,
          initialTargetMmS: options.startTargetMmS ?? 0,
          goalMm: options.goalMm ?? 6000,
          maxTicks: options.maxTicks ?? 500,
          faults: active.faults,
          parentRunId: options.parentRunId ?? null,
          forkTick: options.forkTick ?? null,
          scenarioId: options.scenarioId ?? null,
          status: "RUNNING" as const,
          startedAt: options.startedAt ?? new Date().toISOString(),
        };
        active.meta = meta;
        writer = this.store.begin(meta);
        this.telemetry.publish("run", meta.runId, { meta });
      }
      active.tick = update.input.tick;
      active.partial.inputs.push(update.input);
      active.partial.outputs.push(update.output);
      active.partial.states.push(update.state);
      active.partial.events.push(...update.events);
      writer!.writeTick(update);
      this.telemetry.publish("tick", options.runId, {
        tick: update.input.tick,
        input: update.input,
        state: update.state,
        output: update.output,
        events: update.events,
      });
    };

    void simulateRunAsync(options, backend)
      .then(async (run) => {
        if (writer?.error) {
          run.meta.status = "FAILED";
        }
        if (active.injected > 0) {
          run.meta.scenarioId = null;
          run.meta.label = `${run.meta.label} + ${active.injected} live fault${active.injected === 1 ? "" : "s"}`;
        }
        if (run.meta.status === "FAILED") this.link.noteFailure(`run ${run.meta.runId} lost the QNX link`);
        if (!writer) writer = this.store.begin(run.meta);
        await writer.finish(run);
        this.store.complete(run);
        this.telemetry.publish("run", run.meta.runId, { meta: run.meta, metrics: run.metrics });
      })
      .catch((err) => {
        this.link.noteFailure(err instanceof Error ? err.message : String(err));
        this.telemetry.publish("error", options.runId, { message: String(err) });
      })
      .finally(async () => {
        await stalling?.finish();
        this.active = null;
        this.telemetry.publish("status", "", this.link.status());
      });
  }

  stop(runId: string): { run_id: string; status: string } {
    if (!this.active || this.active.runId !== runId) {
      if (this.store.has(runId)) throw new HttpError(409, `run ${runId} is not running`);
      throw new HttpError(404, `unknown run ${runId}`);
    }
    this.active.stop = true;
    return { run_id: runId, status: "STOPPING" };
  }

  injectFault(runId: string, body: unknown): { run_id: string; status: string; fault: FaultWindow } {
    const a = this.active;
    if (!a || a.runId !== runId || a.kind === "replay") {
      if (this.store.has(runId)) throw new HttpError(409, `run ${runId} is not running; fork it to change its faults`);
      throw new HttpError(404, `unknown run ${runId}`);
    }
    const [fault] = this.validateFaults([body], a.maxTicks);
    this.requireRuntimeFor([fault], a.backend);
    if (fault.startTick <= a.tick + 1) throw new HttpError(422, `start_tick must be in the future (current tick ${a.tick})`);
    a.faults.push(fault); // the engine reads the schedule every tick
    a.injected += 1;
    this.telemetry.publish("fault", runId, { fault });
    return { run_id: runId, status: "RUNNING", fault };
  }

  /* ---------------- replay ---------------- */

  async replay(runId: string, body: { backend?: unknown }): Promise<ReplayReport & { replayed_at: string }> {
    const run = this.completedRun(runId);
    const backend = this.choice<Backend>(body.backend, "backend", ["qnx", "simulated"], run.meta.mode === "LIVE_QNX" ? "qnx" : "simulated");
    this.claim("replay", runId, run.meta.maxTicks, []);
    try {
      const policy = await this.backendFor(backend);
      const report = await replayRunAsync(this.spec, this.graph, run, policy);
      const saved = { ...report, replayed_at: new Date().toISOString() };
      this.store.saveReplay(runId, saved);
      this.telemetry.publish("replay", runId, saved);
      return saved;
    } finally {
      this.active = null;
    }
  }

  private completedRun(runId: string): MachineRun {
    if (!this.store.has(runId)) throw new HttpError(404, `unknown run ${runId}`);
    const run = this.store.load(runId);
    if (!run) throw new HttpError(409, `run ${runId} is incomplete`);
    if (run.meta.specHash !== this.graph.specHash) {
      throw new HttpError(409, `run ${runId} was recorded with spec ${run.meta.specHash.slice(0, 12)}; host runs ${this.graph.specHash.slice(0, 12)}`);
    }
    return run;
  }
}
