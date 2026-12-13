export type ComponentKind = "sensor" | "actuator" | "power" | "service";

export type ConfigValue = string | number | boolean;

export interface ComponentDef {
  id: string;
  kind: ComponentKind;
  max_age_ticks: number;
  description?: string;
  /** Free-form hardware binding / calibration values (integers, booleans, short strings). */
  config?: Record<string, ConfigValue>;
}

export interface CapabilityDef {
  id: string;
  all_of: string[];
  any_of?: string[];
  description?: string;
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
  description?: string;
  config?: Record<string, ConfigValue>;
  /** Capabilities only: sorted prerequisites and the human-readable rule. */
  allOf?: string[];
  anyOf?: string[];
  rule?: string;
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
  requires?: string;
}

export interface Diagnostic {
  severity: "error" | "warning" | "info";
  path: string;
  message: string;
  line?: number | null;
  column?: number | null;
  code?: string;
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
  /** false when no accepted reply was recorded (transport failure): the mask is unknown, not empty. */
  maskKnown?: boolean;
  targetMmS: number;
  reason: 0 | 1;
  evalNs: number;
  ipcNs: number;
  transportStatus: "OK" | "TIMEOUT" | "MALFORMED" | "DISCONNECTED" | "GUEST_ERROR";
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

/** "hardware": reported by the robot controller (e-stop, power, MCU link). */
export type EventSource = "guest_supervisor" | "host" | "host_derived_from_guest" | "hardware";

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
    | "fault_cleared"
    | "command_restored"
    | "replay_mismatch"
    // physical robot (recorded by aion_controller)
    | "estop_engaged"
    | "estop_released"
    | "motor_power_lost"
    | "motor_power_restored"
    | "mcu_link_lost"
    | "mcu_link_restored"
    | "mcu_watchdog"
    | "motor_fault";
  node: string;
  parentEventIds: number[];
  payload: Record<string, string | number | boolean | null>;
}

export interface FaultWindow {
  node: string;
  kind: string;
  startTick: number;
  /** Exclusive end tick; null = until the run ends (host API). */
  endTick: number | null;
  /** Server-assigned id (host API only). */
  faultId?: string;
}

export interface RunMeta {
  schemaVersion: 1;
  runId: string;
  label: string;
  specHash: string;
  buildId: string;
  /** HARDWARE = physical robot; HARDWARE_EMULATED = controller code against the bench emulator. */
  mode: "LIVE_QNX" | "SIMULATED" | "HARDWARE" | "HARDWARE_EMULATED";
  stepMs: number;
  seed: number;
  initialXmm: number;
  goalMm: number;
  maxTicks: number;
  faults: FaultWindow[];
  parentRunId: string | null;
  forkTick: number | null;
  status: "CREATED" | "RUNNING" | "COMPLETED" | "STOPPED" | "FAILED";
  startedAt: string;
  /** Host API extras. */
  kind?: "run" | "replay" | "fork";
  scenario?: string;
  experimentId?: string | null;
  traceComplete?: boolean;
  /** Capability the motion command depends on (control.requires of the run's spec). */
  requires?: string;
  replayOf?: string | null;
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
  /** null when not measured (e.g. no IPC in SIMULATED runs). */
  p50EvalUs: number | null;
  p95EvalUs: number | null;
  p99EvalUs: number | null;
  maxEvalUs: number | null;
  p50IpcUs: number | null;
  p95IpcUs: number | null;
  p99IpcUs: number | null;
  maxIpcUs: number | null;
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

export interface PipelineState {
  generated: "done" | "missing";
  compiled: "done" | "running" | "failed" | "missing";
  deployed: "done" | "missing";
  connected: "done" | "mismatch" | "missing";
}

export interface BuildSummary {
  buildId: string;
  kind: "qnx" | "host_check";
  specHash: string;
  status: string;
  summary: string | null;
  variant: string | null;
  createdAt: string;
}

export interface RuntimeStatus {
  connected: boolean;
  os: string | null;
  /** Spec hash reported by the guest (deployed), not the host's current spec. */
  specHash: string | null;
  buildId: string | null;
  lastError: string | null;
  /** Host API extras; absent for the in-browser engine. */
  currentSpecHash?: string | null;
  liveExecutionAvailable?: boolean;
  pipeline?: PipelineState;
  latestBuild?: BuildSummary | null;
  latestHostCheck?: BuildSummary | null;
  toolchainReason?: string | null;
  guestEndpoint?: string | null;
}

/** Robot operator link (host API /hardware/status). */
export interface HardwareStatus {
  configuredEndpoint: string | null;
  connected: boolean;
  mode: "HARDWARE" | "HARDWARE_EMULATED" | null;
  controller: { buildId: string; platform: string; board: string; firmware: string; emulated: boolean } | null;
  hashMatch: boolean;
  configured: boolean;
  armed: boolean;
  readyToRun: boolean;
  runActive: boolean;
  /** Live robot readout: link, e-stop and motor-power flags, odometry, loop timing. */
  robot: {
    phase: string;
    link: number;
    frontMm: number;
    xMm: number;
    vMmS: number;
    jitterMaxUs: number;
    badFrames: number;
    flagNames?: Record<string, boolean>;
  } | null;
  profileProblems: string[];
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
