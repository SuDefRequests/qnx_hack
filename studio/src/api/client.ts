import { compileMachine, forkOptions, indexEvents, replayRun, scenarioById, simulateRun } from "@aion/engine";
import type { FleetMachine } from "@aion/engine";
import type {
  CompileResult,
  FaultWindow,
  MachineGraph,
  MachineRun,
  MachineRunState,
  MachineSpec,
  ReplayReport,
  RunMeta,
  RunMetrics,
  RuntimeStatus,
  TraceEvent,
} from "@aion/engine";

/* ============================================================
   Shapes shared by the live and local clients
   ============================================================ */

/** Runtime status as the host reports it: every field comes from the guest, never inferred. */
export interface RuntimeView extends RuntimeStatus {
  /** Guest spec hash equals the host's compiled spec; null when the guest has not answered. */
  specMatch: boolean | null;
  hostSpecHash: string | null;
  target: string | null;
  checkedAt: string | null;
  busy: boolean;
  activeRunId: string | null;
}

export interface StartRunRequest {
  scenario?: string;
  faults?: FaultWindow[];
  max_ticks?: number;
  seed?: number;
  backend?: "qnx" | "simulated";
  pace?: "realtime" | "fast";
  label?: string;
}

export interface StartRunResponse {
  run_id: string;
  status: string;
}

export interface RunSummaryView {
  meta: RunMeta;
  metrics: RunMetrics | null;
}

export interface ReplayView extends ReplayReport {
  replayedAt: string | null;
}

/** A run in progress: same arrays as a MachineRun, no metrics yet. */
export interface PartialRun {
  meta: RunMeta;
  inputs: MachineRun["inputs"];
  outputs: MachineRun["outputs"];
  states: MachineRun["states"];
  events: TraceEvent[];
}

export interface TelemetryMessage {
  type: string;
  runId: string;
  seq: number;
  payload: unknown;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export interface AionClient {
  readonly mode: "local" | "live";
  readonly baseUrl: string | null;
  compile(yaml: string): Promise<CompileResult & { matchesDeployed?: boolean | null }>;
  getGraph(): Promise<{ specHash: string; deployedHash: string | null; graph: MachineGraph; spec: MachineSpec; specYaml: string }>;
  getRuntimeStatus(): Promise<RuntimeView>;
  listRuns(): Promise<{ runs: RunSummaryView[]; activeRunId: string | null }>;
  startRun(request: StartRunRequest): Promise<StartRunResponse>;
  stopRun(runId: string): Promise<void>;
  injectFault(runId: string, fault: FaultWindow): Promise<FaultWindow>;
  /** A completed run, or null while it is still running. */
  getRun(runId: string): Promise<MachineRun | null>;
  /** The run in progress (for joining a live run part-way). */
  getPartialRun(runId: string): Promise<PartialRun | null>;
  getReplays(runId: string): Promise<ReplayView[]>;
  getEvents(runId: string, sinceEventId?: number, limit?: number): Promise<TraceEvent[]>;
  getStates(runId: string, fromTick?: number, toTick?: number): Promise<MachineRunState[]>;
  replay(runId: string, backend?: "qnx" | "simulated"): Promise<ReplayView>;
  fork(runId: string, forkTick: number, faults: FaultWindow[], options?: { backend?: "qnx" | "simulated"; pace?: "realtime" | "fast" }): Promise<StartRunResponse>;
  /** Resolves when the run has finished and the host has released its run slot. */
  waitForRun(runId: string, options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<MachineRun>;
  subscribeTelemetry(onMessage: (message: TelemetryMessage) => void, onConnection?: (open: boolean) => void): () => void;
}

const toWireFault = (f: FaultWindow) => ({
  node: f.node,
  kind: f.kind,
  start_tick: f.startTick,
  end_tick: f.endTick,
  ...(f.delayTicks !== undefined ? { delay_ticks: f.delayTicks } : {}),
  ...(f.jitterTicks !== undefined ? { jitter_ticks: f.jitterTicks } : {}),
});

/* ============================================================
   Local client: the deterministic engine in the browser.
   Used only when no host API is configured; every run it makes
   is labelled SIMULATED by the engine.
   ============================================================ */

export interface LocalSeed {
  machine: FleetMachine;
  spec: MachineSpec;
  graph: MachineGraph;
  specYaml: string;
  runs: MachineRun[];
  replays: Map<string, ReplayView[]>;
  runtime: RuntimeView;
}

export function createLocalClient(seed: LocalSeed): AionClient {
  const runMap = new Map(seed.runs.map((run) => [run.meta.runId, run]));
  const replays = seed.replays;
  let generated = 0;
  const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++generated}`;

  const save = (run: MachineRun) => {
    runMap.set(run.meta.runId, run);
    return { run_id: run.meta.runId, status: run.meta.status };
  };

  return {
    mode: "local",
    baseUrl: null,

    async compile(yaml) {
      return { ...(await compileMachine(yaml)), matchesDeployed: null };
    },

    async getGraph() {
      return { specHash: seed.graph.specHash, deployedHash: null, graph: seed.graph, spec: seed.spec, specYaml: seed.specYaml };
    },

    async getRuntimeStatus() {
      return seed.runtime;
    },

    async listRuns() {
      const runs = [...runMap.values()]
        .map((r) => ({ meta: r.meta, metrics: r.metrics }))
        .sort((a, b) => (a.meta.startedAt < b.meta.startedAt ? 1 : -1));
      return { runs, activeRunId: null };
    },

    async startRun(request) {
      if (request.faults?.some((f) => f.node === "runtime")) {
        throw new ApiError(422, "ipc_stall acts on the QNX supervisor and needs backend qnx (no host API is configured)");
      }
      const scenario = request.scenario ? scenarioById(request.scenario, seed.machine.id) : undefined;
      if (request.scenario && !scenario && !request.faults) throw new ApiError(422, `unknown scenario "${request.scenario}"`);
      const faults = request.faults ?? scenario?.faults.map((f) => ({ ...f })) ?? [];
      return save(
        simulateRun({
          runId: nextId("local"),
          label: request.label ?? scenario?.label ?? "Custom run",
          spec: seed.spec,
          graph: seed.graph,
          faults,
          maxTicks: request.max_ticks ?? seed.machine.mission.maxTicks,
          goalMm: seed.machine.mission.goalMm,
          seed: request.seed,
          scenarioId: request.faults ? null : (scenario?.id ?? null),
          startedAt: new Date().toISOString(),
        }),
      );
    },

    async stopRun() {
      throw new ApiError(409, "local runs complete immediately; there is nothing to stop");
    },

    async injectFault() {
      throw new ApiError(409, "live fault injection needs the host API and a running run");
    },

    async getRun(runId) {
      const run = runMap.get(runId);
      if (!run) throw new ApiError(404, `unknown run ${runId}`);
      return run;
    },

    async getPartialRun() {
      return null;
    },

    async getReplays(runId) {
      return replays.get(runId) ?? [];
    },

    async getEvents(runId, sinceEventId = 0, limit = 200) {
      const run = runMap.get(runId);
      if (!run) return [];
      return run.events.filter((e) => e.eventId > sinceEventId).slice(0, limit);
    },

    async getStates(runId, fromTick = 0, toTick = Number.MAX_SAFE_INTEGER) {
      const run = runMap.get(runId);
      if (!run) return [];
      return run.states.filter((s) => s.tick >= fromTick && s.tick <= toTick);
    },

    async replay(runId) {
      const run = runMap.get(runId);
      if (!run) throw new ApiError(404, `unknown run ${runId}`);
      const report: ReplayView = { ...replayRun(seed.spec, seed.graph, run), replayedAt: new Date().toISOString() };
      replays.set(runId, [...(replays.get(runId) ?? []), report]);
      return report;
    },

    async fork(runId, forkTick, faults) {
      const parent = runMap.get(runId);
      if (!parent) throw new ApiError(404, `unknown run ${runId}`);
      let options;
      try {
        options = forkOptions(parent, seed.spec, seed.graph, {
          runId: nextId(`${runId}-f`),
          label: `Fork of ${parent.meta.label} at tick ${forkTick}`,
          forkTick,
          faults,
          startedAt: new Date().toISOString(),
        });
      } catch (err) {
        throw new ApiError(409, err instanceof Error ? err.message : String(err));
      }
      return save(simulateRun(options));
    },

    async waitForRun(runId) {
      const run = runMap.get(runId);
      if (!run) throw new ApiError(404, `unknown run ${runId}`);
      return run;
    },

    subscribeTelemetry(_onMessage, onConnection) {
      onConnection?.(false);
      return () => undefined;
    },
  };
}

/* ============================================================
   Live client: the AION host API (host/src/server.ts)
   ============================================================ */

interface ApiRuntimeStatus {
  connected: boolean;
  os: string | null;
  spec_hash: string | null;
  spec_match?: boolean | null;
  build_id: string | null;
  last_error: string | null;
  host?: string;
  port?: number;
  host_spec_hash?: string;
  checked_at?: string | null;
  busy?: boolean;
  active_run_id?: string | null;
}

interface ApiReplay {
  run_id: string;
  compared_ticks: number;
  mismatches: number;
  first_mismatch_tick: number | null;
  mismatch_ticks?: number[];
  mode?: "LIVE_QNX" | "SIMULATED";
  build_id?: string;
  transport_errors?: number;
  note?: string;
  replayed_at?: string;
}

interface StoredReplay extends ReplayReport {
  replayed_at?: string;
}

interface ApiRunDetail {
  meta?: RunMeta | null;
  metrics?: RunMetrics | null;
  status?: string;
  incomplete?: boolean;
  inputs?: MachineRun["inputs"];
  outputs?: MachineRun["outputs"];
  states?: MachineRun["states"];
  events?: TraceEvent[];
  checkpoints?: number[];
  replays?: StoredReplay[];
}

export function runtimeFromApi(body: ApiRuntimeStatus): RuntimeView {
  return {
    connected: body.connected,
    os: body.os,
    specHash: body.spec_hash,
    buildId: body.build_id,
    lastError: body.last_error,
    specMatch: body.spec_match ?? null,
    hostSpecHash: body.host_spec_hash ?? null,
    target: body.host ? `${body.host}:${body.port ?? ""}` : null,
    checkedAt: body.checked_at ?? null,
    busy: body.busy ?? false,
    activeRunId: body.active_run_id ?? null,
  };
}

const replayFromApi = (body: ApiReplay): ReplayView => ({
  runId: body.run_id,
  comparedTicks: body.compared_ticks,
  mismatches: body.mismatches,
  firstMismatchTick: body.first_mismatch_tick,
  mismatchTicks: body.mismatch_ticks,
  mode: body.mode,
  buildId: body.build_id,
  transportErrors: body.transport_errors,
  note: body.note ?? "replay reported by the host",
  replayedAt: body.replayed_at ?? null,
});

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("aborted", "AbortError"));
    });
  });

/** A client for one machine of the fleet: every route is under /machines/<id>/. */
export function createLiveClient(baseUrl: string, machine?: string): AionClient {
  const base = baseUrl.replace(/\/$/, "");
  const prefix = machine ? `/machines/${encodeURIComponent(machine)}` : "";

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await fetch(base + prefix + path, { headers: { "Content-Type": "application/json" }, ...init });
    } catch {
      throw new ApiError(0, `AION host API is not reachable at ${base}. Start it with "npm run serve".`);
    }
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!response.ok) {
      const message = body && typeof body === "object" && "error" in body ? String((body as { error: unknown }).error) : text || response.statusText;
      throw new ApiError(response.status, message);
    }
    return body as T;
  }

  const runPath = (runId: string) => `/runs/${encodeURIComponent(runId)}`;

  async function detail(runId: string): Promise<ApiRunDetail> {
    return request<ApiRunDetail>(runPath(runId));
  }

  function toRun(d: ApiRunDetail): MachineRun | null {
    if (!d.meta || !d.metrics || d.meta.status === "RUNNING") return null;
    const events = d.events ?? [];
    return {
      meta: d.meta,
      metrics: d.metrics,
      inputs: d.inputs ?? [],
      outputs: d.outputs ?? [],
      states: d.states ?? [],
      events,
      checkpoints: d.checkpoints ?? [],
      eventsByTick: indexEvents(events),
    };
  }

  const client: AionClient = {
    mode: "live",
    baseUrl: base,

    async compile(yaml) {
      const body = await request<{
        ok: boolean;
        spec_hash: string | null;
        spec: MachineSpec | null;
        graph: MachineGraph | null;
        diagnostics: CompileResult["diagnostics"];
        artifacts: Record<string, string>;
        matches_deployed?: boolean | null;
      }>("/compile", { method: "POST", body: JSON.stringify({ yaml }) });
      return {
        ok: body.ok,
        spec: body.spec ?? undefined,
        graph: body.graph ?? undefined,
        diagnostics: body.diagnostics,
        artifacts: body.artifacts,
        specHash: body.spec_hash ?? undefined,
        matchesDeployed: body.matches_deployed ?? null,
      };
    },

    async getGraph() {
      const body = await request<{ spec_hash: string; deployed_hash: string | null; graph: MachineGraph; spec: MachineSpec; spec_yaml: string }>("/graph");
      return { specHash: body.spec_hash, deployedHash: body.deployed_hash, graph: body.graph, spec: body.spec, specYaml: body.spec_yaml };
    },

    async getRuntimeStatus() {
      return runtimeFromApi(await request<ApiRuntimeStatus>("/runtime/status"));
    },

    async listRuns() {
      const body = await request<{ runs: RunSummaryView[]; active_run_id: string | null }>("/runs");
      return { runs: body.runs, activeRunId: body.active_run_id };
    },

    async startRun(body) {
      return request<StartRunResponse>("/runs", {
        method: "POST",
        body: JSON.stringify({ ...body, faults: body.faults?.map(toWireFault) }),
      });
    },

    async stopRun(runId) {
      await request<unknown>(`${runPath(runId)}/stop`, { method: "POST", body: "{}" });
    },

    async injectFault(runId, fault) {
      const body = await request<{ fault: FaultWindow }>(`${runPath(runId)}/faults`, {
        method: "POST",
        body: JSON.stringify(toWireFault(fault)),
      });
      return body.fault;
    },

    async getRun(runId) {
      return toRun(await detail(runId));
    },

    async getPartialRun(runId) {
      const d = await detail(runId);
      if (!d.meta || d.meta.status !== "RUNNING") return null;
      return { meta: d.meta, inputs: d.inputs ?? [], outputs: d.outputs ?? [], states: d.states ?? [], events: d.events ?? [] };
    },

    async getReplays(runId) {
      const d = await detail(runId);
      return (d.replays ?? []).map((r) => ({ ...r, replayedAt: r.replayed_at ?? null }));
    },

    async getEvents(runId, sinceEventId = 0, limit = 200) {
      const body = await request<{ events: TraceEvent[] }>(`${runPath(runId)}/events?since_event_id=${sinceEventId}&limit=${limit}`);
      return body.events;
    },

    async getStates(runId, fromTick = 0, toTick = Number.MAX_SAFE_INTEGER) {
      const body = await request<{ states: MachineRunState[] }>(`${runPath(runId)}/states?from_tick=${fromTick}&to_tick=${toTick}`);
      return body.states;
    },

    async replay(runId, backend) {
      const body = await request<ApiReplay>(`${runPath(runId)}/replay`, {
        method: "POST",
        body: JSON.stringify(backend ? { backend } : {}),
      });
      return replayFromApi(body);
    },

    async fork(runId, forkTick, faults, options = {}) {
      return request<StartRunResponse>(`${runPath(runId)}/fork`, {
        method: "POST",
        body: JSON.stringify({ fork_tick: forkTick, patch: faults.map(toWireFault), ...options }),
      });
    },

    async waitForRun(runId, options = {}) {
      const deadline = Date.now() + (options.timeoutMs ?? 10 * 60_000);
      for (;;) {
        const { runs, activeRunId } = await client.listRuns();
        const summary = runs.find((r) => r.meta.runId === runId);
        if (summary?.metrics && summary.meta.status !== "RUNNING" && activeRunId !== runId) {
          const run = await client.getRun(runId);
          if (run) return run;
        }
        if (!summary && activeRunId !== runId) {
          // Not recorded and not running: the host rejected or lost it before the first tick.
          const status = await client.getRuntimeStatus();
          if (status.activeRunId !== runId) throw new ApiError(409, `run ${runId} ended before its first tick: ${status.lastError ?? "no detail"}`);
        }
        if (Date.now() > deadline) throw new ApiError(408, `run ${runId} did not finish in time`);
        await sleep(150, options.signal);
      }
    },

    subscribeTelemetry(onMessage, onConnection) {
      const wsUrl = `${base.replace(/^http/, "ws")}/telemetry`;
      let socket: WebSocket | null = null;
      let closed = false;
      let delay = 500;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const open = () => {
        if (closed) return;
        socket = new WebSocket(wsUrl);
        socket.onopen = () => {
          delay = 500;
          onConnection?.(true);
        };
        socket.onmessage = (event) => {
          try {
            const raw = JSON.parse(String(event.data)) as { type?: string; run_id?: string; machine?: string; seq?: number; payload?: unknown };
            if (typeof raw.type !== "string" || typeof raw.seq !== "number") return;
            // One socket carries every machine's frames; keep this machine's (and host-wide ones).
            if (machine && raw.machine && raw.machine !== machine) return;
            onMessage({ type: raw.type, runId: raw.run_id ?? "", seq: raw.seq, payload: raw.payload });
          } catch {
            // The host owns framing; a frame that is not JSON is dropped.
          }
        };
        socket.onclose = () => {
          onConnection?.(false);
          if (closed) return;
          timer = setTimeout(open, delay);
          delay = Math.min(5000, delay * 2);
        };
      };
      open();
      return () => {
        closed = true;
        if (timer) clearTimeout(timer);
        socket?.close();
      };
    },
  };
  return client;
}

export const AION_API_URL: string | undefined = import.meta.env.VITE_AION_API as string | undefined;
