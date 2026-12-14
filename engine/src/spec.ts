/**
 * Machine model types. A machine specification is a knowledge graph: typed entities
 * (instances of aion-core ontology classes) plus the relations between them. The
 * compiled MachineGraph carries the deterministic evaluation plan and command law
 * that MORPHEUS derives from the ontology's relation and action semantics; the TS
 * evaluator, the generated C++ and CHRONOS all execute that same plan.
 */

/** Ontology display category of a component (sensor, actuator, power, service). */
export type ComponentKind = string;

/** One entity of the knowledge graph. `relations` maps an ontology property to its objects. */
export interface EntityDef {
  id: string;
  /** Ontology class (most specific), e.g. "Sensor". */
  class: string;
  relations: Record<string, string[]>;
  /** Ontology annotations (label, description): text for people, never compiled. */
  annotations?: Record<string, string>;
}

export interface ComponentDef extends EntityDef {
  kind: ComponentKind;
  max_age_ticks: number;
}

export type ResourceDef = EntityDef;
export type CapabilityDef = EntityDef;

/** A protective fallback: while `when_lost` is unavailable, apply `action`. */
export interface DegradedRule {
  when_lost: string;
  action: string;
  speed_limit_mm_s: number;
}

export interface ControlDef {
  /** Capability that gates motion. */
  requires: string;
  /** Ontology action applied when `requires` is lost. */
  on_loss: string;
  max_speed_mm_s: number;
  ipc_timeout_ms: number;
  degraded: DegradedRule[];
}

export interface MachineSpec {
  schema_version: 2;
  /** Ontology reference, e.g. "aion-core@1". */
  ontology: string;
  machine: string;
  step_ms: number;
  components: ComponentDef[];
  resources: ResourceDef[];
  capabilities: CapabilityDef[];
  control: ControlDef;
}

export type NodeKind = "component" | "resource" | "capability";

export interface GraphNode {
  id: string;
  label: string;
  kind: NodeKind;
  /** Bit position in availability masks. */
  index: number;
  /** Ontology class and all its superclasses, most specific first. */
  classes: string[];
  componentKind?: ComponentKind;
  maxAgeTicks?: number;
}

/** Availability flows from `source` (the dependency) to `target` (the dependent). */
export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  /** Ontology property the edge comes from, e.g. "requires_all", "consumes", "provides". */
  relation: string;
  combine: "all" | "any";
}

/** One group of inputs combined by one ontology relation. */
export interface RuleGroup {
  property: string;
  combine: "all" | "any";
  inputs: string[];
}

/**
 * How one node's availability is computed: an observed component must have a fresh
 * sample, and every group must hold (all: every input; any: at least one input).
 */
export interface EvalRule {
  node: string;
  observed: boolean;
  groups: RuleGroup[];
}

/** One fallback in the compiled command law, with its ontology reason code. */
export interface CompiledFallback {
  whenLost: string;
  action: string;
  reason: number;
  limitMmS: number;
  /** The action commands zero: it overrides the gate's on-loss action and every cap. */
  zero: boolean;
}

/** The control law MORPHEUS compiles from `control` and the ontology's actions. */
export interface CommandLaw {
  gate: string;
  maxSpeedMmS: number;
  nominalReason: number;
  onLoss: { action: string; reason: number };
  degraded: CompiledFallback[];
  /** Reason code -> ontology action, for decoding replies. */
  reasons: Record<number, string>;
}

export interface MachineGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  componentOrder: string[];
  resourceOrder: string[];
  capabilityOrder: string[];
  /** Evaluation order over all nodes (dependencies first). */
  topologicalOrder: string[];
  plan: EvalRule[];
  law: CommandLaw;
  specHash: string;
  ontology: { ref: string; version: string; hash: string };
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
  source: "live" | "frozen" | "invalid" | "lagged" | "missing";
}

export type Samples = Record<string, ComponentSample>;

export interface EvalResult {
  ok: Record<string, boolean>;
  availableMask: bigint;
  /** The control gate capability (control.requires) is available. */
  navigationAvailable: boolean;
  targetMmS: number;
  /** Ontology action reason code: 0 nominal, else the fallback applied. */
  reason: number;
  /** Ontology action applied ("nominal", "zero_velocity_target", "speed_limit", ...). */
  action: string;
}

export interface MachineRunInputs {
  tick: number;
  requestId: number;
  proposedMmS: number;
  samples: Samples;
}

export type TransportStatus = "OK" | "TIMEOUT" | "MALFORMED" | "DISCONNECTED" | "GUEST_ERROR";

export interface MachineRunOutputs {
  tick: number;
  requestId: number;
  /** Decimal uint64 returned by the policy; null when no valid reply arrived. */
  availableMask: string | null;
  /** Command applied to the plant. Always 0 unless transportStatus is OK. */
  targetMmS: number;
  /** Ontology action reason code (0 nominal); null when no valid reply arrived. */
  reason: number | null;
  /** Policy evaluation time measured where the policy ran (guest or host). */
  evalNs: number | null;
  /** Native IPC round trip measured by the guest bridge; null when not measured. */
  ipcNs: number | null;
  transportStatus: TransportStatus;
  /** Guest ERR code or host-side validation code when transportStatus is not OK. */
  errorCode?: string;
  /** Host shadow evaluator agrees with the returned mask; null when not checked. */
  shadowMatch?: boolean | null;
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
    | "resource_lost"
    | "resource_restored"
    | "command_limited"
    | "command_restored"
    | "controlled_stop"
    | "transport_error"
    | "goal_reached"
    | "run_ended"
    | "fault_injected"
    | "fault_cleared"
    | "policy_violation"
    | "shadow_mismatch";
  node: string;
  parentEventIds: number[];
  payload: Record<string, string | number | boolean | null>;
}

export interface FaultWindow {
  node: string;
  kind: string;
  startTick: number;
  endTick: number;
  /** Failure modes whose effect lags samples (latency): base delay, in ticks (default 3). */
  delayTicks?: number;
  /** Deterministic jitter added to the delay, uniform in -jitter..+jitter ticks (default 2). */
  jitterTicks?: number;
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
  /** Plant speed before the first recorded step (non-zero for forks). */
  initialVMmS: number;
  /** Command in force before the first recorded step (non-zero for forks). */
  initialTargetMmS: number;
  goalMm: number;
  maxTicks: number;
  faults: FaultWindow[];
  parentRunId: string | null;
  forkTick: number | null;
  /** Catalogue scenario this run was started from (null for custom faults and forks). */
  scenarioId?: string | null;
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
  /** Replies whose command contradicted their own mask; zeroed by the host. */
  policyViolations: number;
  transportErrors: number;
  /** Ticks where the returned mask differs from the host shadow evaluator. */
  shadowMismatches: number;
  /** Where evalNs was measured: "guest" (QNX supervisor) or "host" (local evaluator). */
  evalSource: "guest" | "host";
  p50EvalUs: number | null;
  p95EvalUs: number | null;
  p99EvalUs: number | null;
  maxEvalUs: number | null;
  /** Null when no native IPC round trip was measured (no QNX guest). */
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
  /** Up to 50 mismatching ticks, for inspection. */
  mismatchTicks?: number[];
  /** Policy backend the inputs were resent to. */
  mode?: "LIVE_QNX" | "SIMULATED";
  buildId?: string;
  transportErrors?: number;
}

export { DEFAULT_SPEC_YAML } from "./default-spec.ts";
