import { compileMachine } from "../engine/compile";
import { replayRun, simulateRun } from "../engine/sim";
import type {
  CompileResult,
  FaultWindow,
  MachineGraph,
  MachineRun,
  MachineRunState,
  ReplayReport,
  RuntimeStatus,
  TraceEvent,
} from "../engine/spec";
import type { WorkspaceData } from "../data/workspace";

/* ============================================================
   Wire shapes (FastAPI contract from the AION handbook)
   ============================================================ */

export interface ApiCompileResponse {
  ok: boolean;
  spec_hash: string;
  graph: unknown;
  diagnostics: unknown[];
  artifacts: Record<string, string>;
}

export interface ApiGraphResponse {
  spec_hash: string;
  deployed_hash: string | null;
  graph: unknown;
}

export interface ApiRuntimeStatus {
  connected: boolean;
  os: string | null;
  spec_hash: string | null;
  build_id: string | null;
  last_error: string | null;
}

export interface ApiStartRunRequest {
  scenario: string;
  max_ticks: number;
  seed: number;
}

export interface ApiStartRunResponse {
  run_id: string;
  status: string;
}

export interface ApiEventsResponse {
  events: unknown[];
  next_since_event_id: number | null;
}

export interface ApiStatesResponse {
  states: unknown[];
}

export interface ApiReplayResponse {
  run_id: string;
  compared_ticks: number;
  mismatches: number;
  first_mismatch_tick: number | null;
  note?: string;
}

export interface ApiTelemetry {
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

/* ============================================================
   Client interface
   ============================================================ */

export interface AionClient {
  readonly mode: "mock" | "live";
  compile(yaml: string): Promise<CompileResult>;
  getGraph(): Promise<{ specHash: string; deployedHash: string | null; graph: MachineGraph | null }>;
  getRuntimeStatus(): Promise<RuntimeStatus>;
  startRun(request: ApiStartRunRequest): Promise<ApiStartRunResponse>;
  stopRun(runId: string): Promise<void>;
  injectFault(runId: string, fault: FaultWindow): Promise<ApiStartRunResponse>;
  getRun(runId: string): Promise<MachineRun | null>;
  getEvents(runId: string, sinceEventId?: number, limit?: number): Promise<TraceEvent[]>;
  getStates(runId: string, fromTick?: number, toTick?: number): Promise<MachineRunState[]>;
  replay(runId: string): Promise<ReplayReport | null>;
  fork(runId: string, forkTick: number, faults: FaultWindow[]): Promise<ApiStartRunResponse>;
  subscribeTelemetry(onMessage: (message: ApiTelemetry) => void): () => void;
}

/* ============================================================
   Mock client: the deterministic engine, same shapes as the API
   ============================================================ */

export function createMockClient(workspace: WorkspaceData): AionClient {
  const runMap = new Map(workspace.runs.map((run) => [run.meta.runId, run]));
  let compileState = workspace.compile;
  let sequence = 0;
  let generated = 0;

  const currentSpec = () => compileState.spec ?? workspace.compile.spec!;
  const currentGraph = () => compileState.graph ?? workspace.compile.graph!;

  return {
    mode: "mock",

    async compile(yaml) {
      compileState = await compileMachine(yaml);
      return compileState;
    },

    async getGraph() {
      return {
        specHash: compileState.specHash ?? "",
        deployedHash: null,
        graph: compileState.graph ?? null,
      };
    },

    async getRuntimeStatus() {
      return workspace.runtime;
    },

    async startRun(request) {
      generated += 1;
      const run = simulateRun({
        runId: `local-${generated}`,
        label: request.scenario,
        spec: currentSpec(),
        graph: currentGraph(),
        faults: [],
        maxTicks: request.max_ticks,
        seed: request.seed,
      });
      runMap.set(run.meta.runId, run);
      return { run_id: run.meta.runId, status: run.meta.status };
    },

    async stopRun(runId) {
      const run = runMap.get(runId);
      if (run) run.meta.status = "STOPPED";
    },

    async injectFault(runId, fault) {
      const parent = runMap.get(runId);
      if (!parent) throw new ApiError(404, `unknown run ${runId}`);
      const at = parent.states.find((s) => s.tick === fault.startTick) ?? parent.states[parent.states.length - 1];
      generated += 1;
      const child = simulateRun({
        runId: `${runId}-f${generated}`,
        label: `${fault.node} ${fault.kind} ${fault.startTick}–${fault.endTick}`,
        spec: currentSpec(),
        graph: currentGraph(),
        faults: [...parent.meta.faults.filter((f) => f.node !== fault.node), fault],
        startTick: at.tick,
        startXmm: at.xMm,
        startVMmS: at.vMmS,
        parentRunId: runId,
        forkTick: at.tick,
      });
      runMap.set(child.meta.runId, child);
      return { run_id: child.meta.runId, status: child.meta.status };
    },

    async getRun(runId) {
      return runMap.get(runId) ?? null;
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
      if (!run) return null;
      return replayRun(currentSpec(), currentGraph(), run);
    },

    async fork(runId, forkTick, faults) {
      const parent = runMap.get(runId);
      if (!parent) throw new ApiError(404, `unknown run ${runId}`);
      const checkpoint = [...parent.checkpoints].reverse().find((t) => t <= forkTick) ?? parent.inputs[0].tick;
      const at = parent.states.find((s) => s.tick === checkpoint) ?? parent.states[0];
      generated += 1;
      const child = simulateRun({
        runId: `${runId}-f${generated}`,
        label: `Fork at tick ${checkpoint}`,
        spec: currentSpec(),
        graph: currentGraph(),
        faults,
        startTick: checkpoint,
        startXmm: at.xMm,
        startVMmS: at.vMmS,
        parentRunId: runId,
        forkTick: checkpoint,
      });
      runMap.set(child.meta.runId, child);
      return { run_id: child.meta.runId, status: child.meta.status };
    },

    subscribeTelemetry(onMessage) {
      // The mock has no live guest, so it reports the honest status once.
      const timer = setTimeout(
        () =>
          onMessage({
            type: "status",
            runId: "",
            seq: ++sequence,
            payload: { connected: false, source: "mock", reason: workspace.runtime.lastError },
          }),
        0,
      );
      return () => clearTimeout(timer);
    },
  };
}

/* ============================================================
   Live client: the FastAPI host
   ============================================================ */

export function createLiveClient(baseUrl: string): AionClient {
  const base = baseUrl.replace(/\/$/, "");
  let sequence = 0;

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(base + path, {
      headers: { "Content-Type": "application/json" },
      ...init,
    });
    if (!response.ok) throw new ApiError(response.status, await response.text());
    return (await response.json()) as T;
  }

  async function getEvents(runId: string, sinceEventId = 0, limit = 200): Promise<TraceEvent[]> {
    const query = `?since_event_id=${sinceEventId}&limit=${limit}`;
    const body = await request<ApiEventsResponse>(`/runs/${encodeURIComponent(runId)}/events${query}`);
    return body.events as TraceEvent[];
  }

  async function getStates(
    runId: string,
    fromTick = 0,
    toTick = Number.MAX_SAFE_INTEGER,
  ): Promise<MachineRunState[]> {
    const query = `?from_tick=${fromTick}&to_tick=${toTick}`;
    const body = await request<ApiStatesResponse>(`/runs/${encodeURIComponent(runId)}/states${query}`);
    return body.states as MachineRunState[];
  }

  return {
    mode: "live",

    async compile(yaml) {
      const body = await request<ApiCompileResponse>("/compile", {
        method: "POST",
        body: JSON.stringify({ yaml }),
      });
      return {
        ok: body.ok,
        graph: (body.graph as MachineGraph) ?? undefined,
        diagnostics: body.diagnostics as CompileResult["diagnostics"],
        artifacts: body.artifacts,
        specHash: body.spec_hash,
      };
    },

    async getGraph() {
      const body = await request<ApiGraphResponse>("/graph");
      return {
        specHash: body.spec_hash,
        deployedHash: body.deployed_hash,
        graph: (body.graph as MachineGraph) ?? null,
      };
    },

    async getRuntimeStatus() {
      const body = await request<ApiRuntimeStatus>("/runtime/status");
      return {
        connected: body.connected,
        os: body.os,
        specHash: body.spec_hash,
        buildId: body.build_id,
        lastError: body.last_error,
      };
    },

    async startRun(requestBody) {
      return request<ApiStartRunResponse>("/runs", {
        method: "POST",
        body: JSON.stringify(requestBody),
      });
    },

    async stopRun(runId) {
      await request<unknown>(`/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" });
    },

    async injectFault(runId, fault) {
      await request<unknown>(`/runs/${encodeURIComponent(runId)}/faults`, {
        method: "POST",
        body: JSON.stringify({
          node: fault.node,
          kind: fault.kind,
          start_tick: fault.startTick,
          end_tick: fault.endTick,
        }),
      });
      return { run_id: runId, status: "RUNNING" };
    },

    async getRun(runId) {
      const detail = await request<{
        meta: MachineRun["meta"];
        metrics: MachineRun["metrics"];
        events?: TraceEvent[];
        states?: MachineRunState[];
        inputs?: MachineRun["inputs"];
        outputs?: MachineRun["outputs"];
        checkpoints?: number[];
      }>(`/runs/${encodeURIComponent(runId)}`);
      const events = detail.events ?? (await getEvents(runId));
      const states = detail.states ?? (await getStates(runId));
      const eventsByTick = new Map<number, TraceEvent[]>();
      for (const event of events) {
        eventsByTick.set(event.tick, [...(eventsByTick.get(event.tick) ?? []), event]);
      }
      return {
        meta: detail.meta,
        metrics: detail.metrics,
        events,
        states,
        inputs: detail.inputs ?? [],
        outputs: detail.outputs ?? [],
        checkpoints: detail.checkpoints ?? [],
        eventsByTick,
      };
    },

    getEvents,
    getStates,

    async replay(runId) {
      const body = await request<ApiReplayResponse>(`/runs/${encodeURIComponent(runId)}/replay`, {
        method: "POST",
        body: "{}",
      });
      return {
        runId: body.run_id,
        comparedTicks: body.compared_ticks,
        mismatches: body.mismatches,
        firstMismatchTick: body.first_mismatch_tick,
        note: body.note ?? "replay reported by the host",
      };
    },

    async fork(runId, forkTick, faults) {
      return request<ApiStartRunResponse>(`/runs/${encodeURIComponent(runId)}/fork`, {
        method: "POST",
        body: JSON.stringify({ fork_tick: forkTick, patch: faults }),
      });
    },

    subscribeTelemetry(onMessage) {
      const wsUrl = `${base.replace(/^http/, "ws")}/telemetry`;
      const socket = new WebSocket(wsUrl);
      socket.onmessage = (event) => {
        try {
          const raw = JSON.parse(String(event.data)) as {
            type?: string;
            run_id?: string;
            seq?: number;
            payload?: unknown;
          };
          onMessage({
            type: raw.type ?? "event",
            runId: raw.run_id ?? "",
            seq: raw.seq ?? ++sequence,
            payload: raw.payload,
          });
        } catch {
          // Ignore malformed frames; the host owns framing.
        }
      };
      return () => socket.close();
    },
  };
}

export const AION_API_URL: string | undefined = import.meta.env.VITE_AION_API as string | undefined;

export function createAionClient(workspace: WorkspaceData): AionClient {
  return AION_API_URL ? createLiveClient(AION_API_URL) : createMockClient(workspace);
}
