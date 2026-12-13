import { compileMachine } from "../engine/compile";
import { replayRun, simulateRun } from "../engine/sim";
import type {
  BuildSummary,
  CompileResult,
  FaultWindow,
  HardwareStatus,
  MachineGraph,
  MachineRun,
  MachineRunState,
  MachineSpec,
  ReplayReport,
  RuntimeStatus,
  TraceEvent,
} from "../engine/spec";
import type { WorkspaceData } from "../data/workspace";
import { authHeaders, currentToken, notifyUnauthorized } from "../auth/session";

/* ============================================================
   Wire shapes (FastAPI contract, backend/app/api)
   ============================================================ */

export interface ApiCompileResponse {
  ok: boolean;
  compile_id?: string;
  spec_hash: string | null;
  spec?: unknown;
  graph: unknown;
  diagnostics: unknown[];
  artifacts: Record<string, string>;
}

export interface ApiGraphResponse {
  spec_hash: string;
  deployed_hash: string | null;
  graph: unknown;
}

interface ApiBuild {
  build_id: string;
  kind: "qnx" | "host_check";
  spec_hash: string;
  status: string;
  summary: string | null;
  variant: string | null;
  created_at: string;
}

export interface ApiRuntimeStatus {
  connected: boolean;
  os: string | null;
  spec_hash: string | null;
  build_id: string | null;
  last_error: string | null;
  current_spec_hash?: string | null;
  live_execution_available?: boolean;
  pipeline?: RuntimeStatus["pipeline"];
  latest_build?: ApiBuild | null;
  latest_host_check?: ApiBuild | null;
  toolchain?: { reason: string | null };
  guest_endpoint?: string | null;
}

export interface ApiFault {
  node: string;
  kind: string;
  start_tick: number;
  end_tick?: number | null;
}

export interface ApiStartRunRequest {
  scenario: string;
  max_ticks?: number;
  seed?: number;
  mode?: "SIMULATED" | "LIVE_QNX" | "HARDWARE";
  goal_mm?: number;
  faults?: ApiFault[];
  label?: string;
  wait?: boolean;
}

export interface ApiStartRunResponse {
  run_id: string;
  status: string;
  mode?: string;
}

export interface ForkPatch {
  op: "modify" | "remove" | "add";
  fault_id?: string;
  start_tick?: number;
  end_tick?: number;
  fault?: ApiFault;
}

export interface ApiForkResponse extends ApiStartRunResponse {
  experiment_id?: string;
  checkpoint_tick?: number;
}

export interface ApiRunSummary {
  run_id: string;
  spec_hash?: string;
  label: string;
  scenario: string;
  kind: "run" | "replay" | "fork";
  mode: string;
  status: string;
  parent_run_id: string | null;
  experiment_id: string | null;
  created_at: string;
}

export interface ApiWorkspace {
  id: string;
  name: string;
  template: string | null;
  active: boolean;
  machine: string | null;
  spec_hash: string | null;
  spec_version: number | null;
  created_at: string;
  runs: number;
  experiments: number;
}

export interface ApiWorkspaceList {
  active_id: string;
  workspaces: ApiWorkspace[];
}

export interface RobotTemplate {
  id: string;
  name: string;
  description: string;
  yaml: string;
}

export interface ApiEventsResponse {
  events: unknown[];
  next_since_event_id: number | null;
}

export interface ApiStatesResponse {
  states: unknown[];
}

interface ApiReplay {
  source_run_id: string;
  replay_run_id: string | null;
  status: string;
  mode: string;
  total_ticks: number;
  mismatching_ticks: number;
  first_mismatch_tick: number | null;
  transport_errors: number;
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
  listRuns(): Promise<ApiRunSummary[]>;
  startRun(request: ApiStartRunRequest): Promise<ApiStartRunResponse>;
  stopRun(runId: string): Promise<void>;
  injectFault(runId: string, fault: FaultWindow): Promise<ApiStartRunResponse>;
  getRun(runId: string): Promise<MachineRun | null>;
  getEvents(runId: string, sinceEventId?: number, limit?: number): Promise<TraceEvent[]>;
  getStates(runId: string, fromTick?: number, toTick?: number): Promise<MachineRunState[]>;
  replay(runId: string): Promise<ReplayReport | null>;
  getReplayStatus(runId: string): Promise<ReplayReport | null>;
  fork(runId: string, forkTick: number | null, patch: ForkPatch): Promise<ApiForkResponse>;
  getCausalGraph(runId: string, eventId?: number): Promise<unknown>;
  /** Graph of the specification a (possibly older) run was recorded with. */
  getGraphForHash(specHash: string): Promise<MachineGraph | null>;
  compareExperiment(experimentId: string): Promise<unknown>;
  build(kind: "qnx" | "host_check"): Promise<{ ok: boolean; status: string; summary: string; log: string }>;
  deploy(action: "deploy" | "start" | "stop"): Promise<{ ok: boolean; status?: string; log: string }>;
  connectRuntime(): Promise<RuntimeStatus>;
  /** Robot operator link. "stop" ends any run and disarms; it never commands motion. */
  getHardwareStatus(): Promise<HardwareStatus>;
  hardwareAction(action: HardwareAction): Promise<HardwareStatus>;
  /** Workspaces (robot projects); each has its own spec history, runs and experiments. */
  listWorkspaces(): Promise<ApiWorkspaceList>;
  listTemplates(): Promise<RobotTemplate[]>;
  createWorkspace(name: string, template: string | null, yaml: string): Promise<ApiWorkspaceList>;
  activateWorkspace(id: string): Promise<ApiWorkspaceList>;
  deleteWorkspace(id: string): Promise<ApiWorkspaceList>;
  /** Stores the YAML as a new specification version of the active workspace (validated and compiled). */
  saveSpecification(yaml: string): Promise<{ version: number; specHash: string | null }>;
  /** Download URL of a run's trace bundle (zip), or null without a host. */
  exportUrl(runId: string): string | null;
  subscribeTelemetry(onMessage: (message: ApiTelemetry) => void): () => void;
}

export function indexEvents(events: TraceEvent[]): Map<number, TraceEvent[]> {
  const eventsByTick = new Map<number, TraceEvent[]>();
  for (const event of events) {
    eventsByTick.set(event.tick, [...(eventsByTick.get(event.tick) ?? []), event]);
  }
  return eventsByTick;
}

const NO_HOST = "No host API configured (set VITE_AION_API to the FastAPI backend).";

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

    async listRuns() {
      return [...runMap.values()].map((r) => ({
        run_id: r.meta.runId,
        label: r.meta.label,
        scenario: "CUSTOM",
        kind: r.meta.parentRunId ? "fork" : "run",
        mode: r.meta.mode,
        status: r.meta.status,
        parent_run_id: r.meta.parentRunId,
        experiment_id: null,
        created_at: r.meta.startedAt,
      }));
    },

    async startRun(request) {
      generated += 1;
      const run = simulateRun({
        runId: `local-${generated}`,
        label: request.label ?? request.scenario,
        spec: currentSpec(),
        graph: currentGraph(),
        faults: (request.faults ?? []).map((f) => ({
          node: f.node,
          kind: f.kind,
          startTick: f.start_tick,
          endTick: f.end_tick ?? null,
        })),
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
        label: `${fault.node} ${fault.kind} ${fault.startTick}–${fault.endTick ?? "end"}`,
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

    async getReplayStatus() {
      return null;
    },

    async fork(runId, forkTick, patch) {
      const parent = runMap.get(runId);
      if (!parent) throw new ApiError(404, `unknown run ${runId}`);
      let faults = [...parent.meta.faults];
      if (patch.op === "modify") {
        const index = patch.fault_id ? faults.findIndex((f) => f.faultId === patch.fault_id) : 0;
        if (index < 0 || !faults[index]) throw new ApiError(422, "fault not found");
        faults[index] = {
          ...faults[index],
          startTick: patch.start_tick ?? faults[index].startTick,
          endTick: patch.end_tick ?? faults[index].endTick,
        };
      } else if (patch.op === "remove") {
        faults = faults.filter((f, i) => (patch.fault_id ? f.faultId !== patch.fault_id : i !== 0));
      } else if (patch.fault) {
        faults.push({ node: patch.fault.node, kind: patch.fault.kind, startTick: patch.fault.start_tick, endTick: patch.fault.end_tick ?? null });
      }
      const limit = forkTick ?? Number.MAX_SAFE_INTEGER;
      const checkpoint = [...parent.checkpoints].reverse().find((t) => t <= limit) ?? parent.inputs[0].tick;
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
      return { run_id: child.meta.runId, status: child.meta.status, checkpoint_tick: checkpoint };
    },

    async getCausalGraph() {
      throw new ApiError(503, NO_HOST);
    },

    async compareExperiment() {
      throw new ApiError(503, NO_HOST);
    },

    async build() {
      throw new ApiError(503, NO_HOST);
    },

    async deploy() {
      throw new ApiError(503, NO_HOST);
    },

    async connectRuntime() {
      throw new ApiError(503, NO_HOST);
    },

    async getHardwareStatus() {
      throw new ApiError(503, NO_HOST);
    },

    async hardwareAction() {
      throw new ApiError(503, NO_HOST);
    },

    async listWorkspaces() {
      const ws = workspace.workspace;
      return {
        active_id: ws.id,
        workspaces: [{ id: ws.id, name: ws.name, template: null, active: true, machine: currentSpec().machine,
          spec_hash: compileState.specHash ?? null, spec_version: null, created_at: workspace.loadedAt,
          runs: workspace.runs.length, experiments: 0 }],
      };
    },

    async listTemplates() {
      throw new ApiError(503, NO_HOST);
    },

    async getGraphForHash(specHash) {
      return compileState.specHash === specHash ? (compileState.graph ?? null) : null;
    },

    async createWorkspace() {
      throw new ApiError(503, NO_HOST);
    },

    async activateWorkspace() {
      throw new ApiError(503, NO_HOST);
    },

    async deleteWorkspace() {
      throw new ApiError(503, NO_HOST);
    },

    async saveSpecification(yaml) {
      compileState = await compileMachine(yaml);
      if (!compileState.ok) throw new ApiError(422, "machine specification is invalid");
      return { version: 0, specHash: compileState.specHash ?? null };
    },

    exportUrl() {
      return null;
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

function toBuild(b: ApiBuild | null | undefined): BuildSummary | null {
  if (!b) return null;
  return {
    buildId: b.build_id,
    kind: b.kind,
    specHash: b.spec_hash,
    status: b.status,
    summary: b.summary,
    variant: b.variant,
    createdAt: b.created_at,
  };
}

export type HardwareAction = "connect" | "disconnect" | "arm" | "disarm" | "stop";

interface ApiHardwareStatus {
  configured_endpoint: string | null;
  connected: boolean;
  mode: "HARDWARE" | "HARDWARE_EMULATED" | null;
  controller: { build_id: string; platform: string; board: string; firmware: string; emulated: boolean } | null;
  hash_match: boolean;
  configured: boolean;
  armed: boolean;
  ready_to_run: boolean;
  run_active: boolean;
  robot: Record<string, unknown> | null;
  profile_problems: string[];
  last_error: string | null;
}

export function toHardwareStatus(body: ApiHardwareStatus): HardwareStatus {
  const r = body.robot;
  const num = (v: unknown) => (typeof v === "number" ? v : 0);
  return {
    configuredEndpoint: body.configured_endpoint,
    connected: body.connected,
    mode: body.mode,
    controller: body.controller
      ? {
          buildId: body.controller.build_id,
          platform: body.controller.platform,
          board: body.controller.board,
          firmware: body.controller.firmware,
          emulated: body.controller.emulated,
        }
      : null,
    hashMatch: body.hash_match,
    configured: body.configured,
    armed: body.armed,
    readyToRun: body.ready_to_run,
    runActive: body.run_active,
    robot: r
      ? {
          phase: String(r.phase ?? "unknown"),
          link: num(r.link),
          frontMm: num(r.front_mm),
          xMm: num(r.x_mm),
          vMmS: num(r.v_mm_s),
          jitterMaxUs: num(r.jitter_max_us),
          badFrames: num(r.bad_frames),
          flagNames: (r.flag_names as Record<string, boolean> | undefined) ?? undefined,
        }
      : null,
    profileProblems: body.profile_problems,
    lastError: body.last_error,
  };
}

export function toRuntimeStatus(body: ApiRuntimeStatus): RuntimeStatus {
  return {
    connected: body.connected,
    os: body.os,
    specHash: body.spec_hash,
    buildId: body.build_id,
    lastError: body.last_error,
    currentSpecHash: body.current_spec_hash ?? null,
    liveExecutionAvailable: body.live_execution_available ?? false,
    pipeline: body.pipeline,
    latestBuild: toBuild(body.latest_build),
    latestHostCheck: toBuild(body.latest_host_check),
    toolchainReason: body.toolchain?.reason ?? null,
    guestEndpoint: body.guest_endpoint ?? null,
  };
}

function toReplayReport(body: ApiReplay | null): ReplayReport | null {
  if (!body) return null;
  return {
    runId: body.source_run_id,
    comparedTicks: body.total_ticks,
    mismatches: body.mismatching_ticks,
    firstMismatchTick: body.first_mismatch_tick,
    note: `${body.status.toLowerCase()} ${body.mode} replay of recorded inputs${
      body.transport_errors ? `, ${body.transport_errors} transport errors` : ""
    }`,
  };
}

export function createLiveClient(baseUrl: string): AionClient {
  const base = baseUrl.replace(/\/$/, "");

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await fetch(base + path, {
        ...init,
        headers: { "Content-Type": "application/json", ...authHeaders(), ...(init?.headers ?? {}) },
      });
    } catch (err) {
      throw new ApiError(0, `AION host API unreachable at ${base}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!response.ok) {
      // A request that carried a session and was refused means the session is gone (expired or signed out elsewhere).
      if (response.status === 401 && currentToken()) notifyUnauthorized();
      const text = await response.text();
      let message = text;
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string } };
        message = parsed.error?.message ?? text;
      } catch {
        // plain-text error body
      }
      throw new ApiError(response.status, message);
    }
    return (await response.json()) as T;
  }

  const post = <T,>(path: string, body: unknown = {}) =>
    request<T>(path, { method: "POST", body: JSON.stringify(body) });

  async function getEvents(runId: string, sinceEventId = 0, limit = 200): Promise<TraceEvent[]> {
    const query = `?since_event_id=${sinceEventId}&limit=${limit}`;
    const body = await request<ApiEventsResponse>(`/runs/${encodeURIComponent(runId)}/events${query}`);
    return body.events as TraceEvent[];
  }

  async function getStates(runId: string, fromTick = 0, toTick = 1_000_000_000): Promise<MachineRunState[]> {
    const query = `?from_tick=${fromTick}&to_tick=${toTick}`;
    const body = await request<ApiStatesResponse>(`/runs/${encodeURIComponent(runId)}/states${query}`);
    return body.states as MachineRunState[];
  }

  return {
    mode: "live",

    async compile(yaml) {
      const bytes = new TextEncoder().encode(yaml).length;
      if (bytes > 64 * 1024) {
        return {
          ok: false,
          diagnostics: [{ severity: "error", path: "$", message: `YAML exceeds the 64 KiB limit (${bytes} bytes)`, code: "E_LIMIT" }],
          artifacts: {},
        };
      }
      const body = await post<ApiCompileResponse>("/compile", { yaml });
      return {
        ok: body.ok,
        spec: (body.spec as MachineSpec | null) ?? undefined,
        graph: (body.graph as MachineGraph | null) ?? undefined,
        diagnostics: body.diagnostics as CompileResult["diagnostics"],
        artifacts: body.artifacts,
        specHash: body.spec_hash ?? undefined,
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
      return toRuntimeStatus(await request<ApiRuntimeStatus>("/runtime/status"));
    },

    async listRuns() {
      const body = await request<{ runs: ApiRunSummary[] }>("/runs?limit=100");
      return body.runs;
    },

    async startRun(requestBody) {
      return post<ApiStartRunResponse>("/runs", requestBody);
    },

    async stopRun(runId) {
      await post<unknown>(`/runs/${encodeURIComponent(runId)}/stop`);
    },

    async injectFault(runId, fault) {
      await post<unknown>(`/runs/${encodeURIComponent(runId)}/faults`, {
        node: fault.node,
        kind: fault.kind,
        start_tick: fault.startTick,
        end_tick: fault.endTick,
      });
      return { run_id: runId, status: "RUNNING" };
    },

    async getRun(runId) {
      const detail = await request<{
        meta: MachineRun["meta"];
        metrics: MachineRun["metrics"];
        events: TraceEvent[];
        states: MachineRunState[];
        inputs: MachineRun["inputs"];
        outputs: MachineRun["outputs"];
        checkpoints: number[];
      }>(`/runs/${encodeURIComponent(runId)}?full=true`);
      return {
        meta: detail.meta,
        metrics: detail.metrics,
        events: detail.events,
        states: detail.states,
        inputs: detail.inputs,
        outputs: detail.outputs,
        checkpoints: detail.checkpoints,
        eventsByTick: indexEvents(detail.events),
      };
    },

    getEvents,
    getStates,

    async replay(runId) {
      const body = await post<{ replay: ApiReplay | null }>(`/runs/${encodeURIComponent(runId)}/replay`, { wait: true });
      return toReplayReport(body.replay);
    },

    async getReplayStatus(runId) {
      const body = await request<{ replay: ApiReplay | null }>(`/runs/${encodeURIComponent(runId)}/replay-status`);
      return toReplayReport(body.replay);
    },

    async fork(runId, forkTick, patch) {
      return post<ApiForkResponse>(`/runs/${encodeURIComponent(runId)}/fork`, {
        ...(forkTick === null ? {} : { fork_tick: forkTick }),
        patch,
        wait: true,
      });
    },

    async getCausalGraph(runId, eventId) {
      const query = eventId === undefined ? "" : `?event_id=${eventId}`;
      return request<unknown>(`/runs/${encodeURIComponent(runId)}/causal-graph${query}`);
    },

    async compareExperiment(experimentId) {
      return request<unknown>(`/experiments/${encodeURIComponent(experimentId)}/compare`);
    },

    async build(kind) {
      return post<{ ok: boolean; status: string; summary: string; log: string }>("/runtime/build", { kind });
    },

    async deploy(action) {
      return post<{ ok: boolean; status?: string; log: string }>("/runtime/deploy", { action });
    },

    async connectRuntime() {
      await post<unknown>("/runtime/connect");
      return toRuntimeStatus(await request<ApiRuntimeStatus>("/runtime/status"));
    },

    async getHardwareStatus() {
      return toHardwareStatus(await request<ApiHardwareStatus>("/hardware/status"));
    },

    async hardwareAction(action) {
      await post<unknown>(`/hardware/${action}`);
      return toHardwareStatus(await request<ApiHardwareStatus>("/hardware/status"));
    },

    async listWorkspaces() {
      return request<ApiWorkspaceList>("/workspaces");
    },

    async getGraphForHash(specHash) {
      const body = await request<{ graph: MachineGraph }>(`/graph/${encodeURIComponent(specHash)}`);
      return body.graph ?? null;
    },

    async listTemplates() {
      return (await request<{ templates: RobotTemplate[] }>("/workspaces/templates")).templates;
    },

    async createWorkspace(name, template, yaml) {
      return post<ApiWorkspaceList>("/workspaces", { name, template, yaml, run_baseline: true });
    },

    async activateWorkspace(id) {
      return post<ApiWorkspaceList>(`/workspaces/${encodeURIComponent(id)}/activate`);
    },

    async deleteWorkspace(id) {
      return request<ApiWorkspaceList>(`/workspaces/${encodeURIComponent(id)}`, { method: "DELETE" });
    },

    async saveSpecification(yaml) {
      const body = await request<{ version: number; spec_hash: string | null }>("/machine/specification", {
        method: "PUT",
        body: JSON.stringify({ yaml }),
      });
      return { version: body.version, specHash: body.spec_hash };
    },

    exportUrl(runId) {
      return `${base}/runs/${encodeURIComponent(runId)}/export`;
    },

    subscribeTelemetry(onMessage) {
      // Observation only. Reconnects with ?since_seq so the host can replay the
      // messages missed while disconnected; duplicates are dropped by seq.
      let lastSeq = -1;
      let socket: WebSocket | null = null;
      let closed = false;
      let retry = 500;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const open = () => {
        const params = new URLSearchParams();
        if (lastSeq >= 0) params.set("since_seq", String(lastSeq));
        const token = currentToken();
        if (token) params.set("token", token);
        const query = params.toString();
        const wsUrl = `${base.replace(/^http/, "ws")}/telemetry${query ? `?${query}` : ""}`;
        socket = new WebSocket(wsUrl);
        socket.onopen = () => {
          retry = 500;
        };
        socket.onmessage = (event) => {
          try {
            const raw = JSON.parse(String(event.data)) as { type?: string; run_id?: string; seq?: number; payload?: unknown };
            const seq = raw.seq ?? 0;
            if (raw.type !== "hello" && raw.type !== "resync_required" && raw.type !== "pong") {
              if (seq <= lastSeq) return;
              lastSeq = seq;
            } else if (lastSeq < 0) {
              lastSeq = seq;
            }
            onMessage({ type: raw.type ?? "event", runId: raw.run_id ?? "", seq, payload: raw.payload });
          } catch {
            // Ignore malformed frames; the host owns framing.
          }
        };
        socket.onclose = () => {
          if (closed) return;
          onMessage({ type: "disconnected", runId: "", seq: lastSeq, payload: { retryMs: retry } });
          timer = setTimeout(open, retry);
          retry = Math.min(retry * 2, 10_000);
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
}

export const AION_API_URL: string | undefined = (import.meta.env.VITE_AION_API as string | undefined) || undefined;

export function createAionClient(workspace: WorkspaceData): AionClient {
  return AION_API_URL ? createLiveClient(AION_API_URL) : createMockClient(workspace);
}
