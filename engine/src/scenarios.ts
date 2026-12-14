import { CORE_ONTOLOGY, failureModesFor, type Ontology } from "./ontology.ts";
import { FLEET } from "./fleet.ts";
import type { FaultWindow, MachineSpec } from "./spec.ts";

/** The handbook fault scenarios (p.17), shared by Studio and the host. */
export interface Scenario {
  id: string;
  label: string;
  description: string;
  faults: FaultWindow[];
}

export const SCENARIOS: Scenario[] = [
  { id: "nominal", label: "Nominal aisle run", description: "All components fresh; the robot drives the aisle to the goal.", faults: [] },
  {
    id: "lidar_dropout",
    label: "LiDAR dropout",
    description: "LiDAR sample frozen at tick 199 until 300; revoked when its age exceeds 5 ticks (205).",
    faults: [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }],
  },
  {
    id: "imu_stale",
    label: "IMU stale",
    description: "IMU sample frozen at tick 199 until 260; revoked when its age exceeds 3 ticks (203).",
    faults: [{ node: "imu", kind: "stale", startTick: 200, endTick: 260 }],
  },
  {
    id: "motor_unavailable",
    label: "Motor unavailable",
    description: "Motor service reports invalid from tick 200 to 240; locomotion revoked immediately.",
    faults: [{ node: "motor", kind: "unavailable", startTick: 200, endTick: 240 }],
  },
  {
    id: "planner_delay",
    label: "Planner deadline",
    description: "Planner response frozen at tick 199 until 230; exceeds its 2-tick validity at 202.",
    faults: [{ node: "planner", kind: "delay", startTick: 200, endTick: 230 }],
  },
  {
    id: "battery_unavailable",
    label: "Battery unavailable",
    description: "Battery reports invalid from tick 200 to 240; drive_power is lost, so the motor and locomotion follow on the same tick.",
    faults: [{ node: "battery", kind: "unavailable", startTick: 200, endTick: 240 }],
  },
  {
    id: "bumper_invalid",
    label: "Bumper fault (slow-down)",
    description: "Bumper reports invalid from tick 150 to 250; collision_guard is lost and the speed_limit fallback caps the robot at 300 mm/s instead of stopping it.",
    faults: [{ node: "bumper", kind: "invalid", startTick: 150, endTick: 250 }],
  },
];

/** Every failure mode the ontology defines. */
export const FAULT_KINDS: readonly string[] = Object.keys(CORE_ONTOLOGY.failureModes);

/**
 * Checks a fault against the ontology: the node must be a component and the
 * failure mode must apply to its class. Returns an error message, or null.
 */
export function checkFault(spec: MachineSpec, fault: { node: string; kind: string }, onto: Ontology = CORE_ONTOLOGY): string | null {
  const component = spec.components.find((c) => c.id === fault.node);
  if (!component) return `${fault.node} is not a component (faults are injected into observed components)`;
  if (!onto.failureModes[fault.kind]) return `unknown failure mode "${fault.kind}" (known: ${FAULT_KINDS.join(", ")})`;
  const allowed = failureModesFor(onto, component.class);
  if (!allowed.includes(fault.kind)) return `${fault.kind} does not apply to ${fault.node} (a ${component.class}); allowed: ${allowed.join(", ")}`;
  return null;
}

export function scenarioById(id: string, machine?: string): Scenario | undefined {
  return scenariosFor(machine).find((s) => s.id === id);
}

/** The scenario catalogue of a fleet machine: the handbook scenarios for the reference machine. */
export function scenariosFor(machine?: string): Scenario[] {
  const m = machine ? FLEET.find((x) => x.id === machine) : undefined;
  return m && m.scenarios.length ? m.scenarios : SCENARIOS;
}
