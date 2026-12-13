export type ComponentKind = "sensor" | "actuator" | "power" | "service";

export interface ComponentDef {
  id: string;
  kind: ComponentKind;
  max_age_ticks: number;
}

export interface CapabilityDef {
  id: string;
  all_of: string[];
  any_of?: string[];
}

export interface ControlDef {
  requires: string;
  max_speed_mm_s: number;
  fallback: "zero_velocity_target";
  ipc_timeout_ms: number;
}

export interface MachineSpec {
  schema_version: 1;
  machine: string;
  step_ms: number;
  components: ComponentDef[];
  capabilities: CapabilityDef[];
  control: ControlDef;
}

export type NodeKind = "component" | "capability";

export interface GraphNode {
  id: string;
  label: string;
  kind: NodeKind;
  index: number;
  componentKind?: ComponentKind;
  maxAgeTicks?: number;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  relation: "all_of" | "any_of";
}

export interface MachineGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  componentOrder: string[];
  topologicalOrder: string[];
  specHash: string;
}

export interface Diagnostic {
  severity: "error" | "warning" | "info";
  path: string;
  message: string;
}

export interface CompileResult {
  ok: boolean;
  spec?: MachineSpec;
  graph?: MachineGraph;
  diagnostics: Diagnostic[];
  artifacts: Record<string, string>;
  specHash?: string;
}

/** One component's freshness snapshot sent to the policy evaluator. */
export interface ComponentSample {
  valid: boolean;
  lastTick: number;
  source: "live" | "frozen" | "invalid" | "missing";
}

export type Samples = Record<string, ComponentSample>;

export interface EvalResult {
  ok: Record<string, boolean>;
  availableMask: bigint;
  navigationAvailable: boolean;
  targetMmS: number;
  reason: 0 | 1;
}

export interface MachineRunInputs {
  tick: number;
  requestId: number;
  proposedMmS: number;
  samples: Samples;
}

export interface MachineRunOutputs {
  tick: number;
  requestId: number;
  availableMask: string;
  targetMmS: number;
  reason: 0 | 1;
  evalNs: number;
  ipcNs: number;
  transportStatus: "OK" | "TIMEOUT" | "MALFORMED" | "DISCONNECTED";
}

export interface MachineRunState {
  tick: number;
  xMm: number;
  vMmS: number;
  goalMm: number;
  targetMmS: number;
  ages: Record<string, number | null>;
  valid: Record<string, boolean>;
  fault: string | null;
}

export type EventSource = "guest_supervisor" | "host" | "host_derived_from_guest";

export interface TraceEvent {
  runId: string;
  eventId: number;
  tick: number;
  source: EventSource;
  type:
    | "run_started"
    | "component_unavailable"
    | "component_available"
    | "capability_revoked"
    | "capability_restored"
    | "command_limited"
    | "controlled_stop"
    | "transport_error"
    | "goal_reached"
    | "run_ended"
    | "fault_injected"
    | "fault_cleared";
  node: string;
  parentEventIds: number[];
  payload: Record<string, string | number | boolean | null>;
}

export interface FaultWindow {
  node: string;
  kind: string;
  startTick: number;
  endTick: number;
}

export interface RunMeta {
  schemaVersion: 1;
  runId: string;
  label: string;
  specHash: string;
  buildId: string;
  mode: "LIVE_QNX" | "SIMULATED";
  stepMs: number;
  seed: number;
  initialXmm: number;
  goalMm: number;
  maxTicks: number;
  faults: FaultWindow[];
  parentRunId: string | null;
  forkTick: number | null;
  status: "RUNNING" | "COMPLETED" | "STOPPED" | "FAILED";
  startedAt: string;
}

export interface RunMetrics {
  ticks: number;
  durationMs: number;
  goalReached: boolean;
  finalDistanceMm: number;
  revokedTicks: number;
  stoppedTicks: number;
  firstRevocationTick: number | null;
  detectionDelayMs: number | null;
  stopDurationMs: number | null;
  maxSpeedMmS: number;
  policyViolations: number;
  transportErrors: number;
  p50EvalUs: number;
  p95EvalUs: number;
  p99EvalUs: number;
  maxEvalUs: number;
  p50IpcUs: number;
  p95IpcUs: number;
  p99IpcUs: number;
  maxIpcUs: number;
  samples: number;
}

export interface MachineRun {
  meta: RunMeta;
  inputs: MachineRunInputs[];
  outputs: MachineRunOutputs[];
  states: MachineRunState[];
  events: TraceEvent[];
  checkpoints: number[];
  metrics: RunMetrics;
  /** Handy per-tick lookup for the timeline. */
  eventsByTick: Map<number, TraceEvent[]>;
}

export interface RuntimeStatus {
  connected: boolean;
  os: string | null;
  specHash: string | null;
  buildId: string | null;
  lastError: string | null;
}

export interface ReplayReport {
  runId: string;
  comparedTicks: number;
  mismatches: number;
  firstMismatchTick: number | null;
  note: string;
}

export const DEFAULT_SPEC_YAML = `schema_version: 1
machine: warehouse_bot
step_ms: 20

components:
  lidar:   {kind: sensor,   max_age_ticks: 5}
  imu:     {kind: sensor,   max_age_ticks: 3}
  motor:   {kind: actuator, max_age_ticks: 5}
  battery: {kind: power,    max_age_ticks: 10}
  planner: {kind: service,  max_age_ticks: 2}

capabilities:
  localization:
    all_of: [lidar, imu]
  locomotion:
    all_of: [motor, battery]
  navigation:
    all_of: [localization, locomotion, planner]

control:
  requires: navigation
  max_speed_mm_s: 800
  fallback: zero_velocity_target
  ipc_timeout_ms: 20
`;
