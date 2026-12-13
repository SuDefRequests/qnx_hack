import type { FaultWindow } from "./spec.ts";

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
];

export const FAULT_KINDS = ["dropout", "stale", "delay", "unavailable", "invalid"] as const;

export function scenarioById(id: string): Scenario | undefined {
  return SCENARIOS.find((s) => s.id === id);
}
