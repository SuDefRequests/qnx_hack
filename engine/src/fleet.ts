/**
 * The fleet catalog (specifications/fleet.yaml): which machines exist, where their
 * compiled artifacts and QNX processes live, and their mission geometry.
 *
 * Mission geometry is a polyline of waypoints. The plant is one-dimensional: its state
 * is the distance travelled along the planned path (xMm). poseAt() maps that recorded
 * path coordinate to a position and heading for the digital twin, so every pose the
 * twin shows comes from a recorded plant state; the goal is the path length.
 */
import { parse } from "yaml";
import { FLEET_SPEC_YAML, FLEET_YAML } from "./fleet-data.ts";
import type { FaultWindow } from "./spec.ts";

/** A catalogue fault schedule (same shape as the handbook scenarios in scenarios.ts). */
export interface FleetScenario {
  id: string;
  label: string;
  description: string;
  faults: FaultWindow[];
}

export type MachineKind = "amr" | "arm" | "rover" | "drone";
export const MACHINE_KINDS: readonly MachineKind[] = ["amr", "arm", "rover", "drone"];

export interface Mission {
  name: string;
  maxTicks: number;
  /** Waypoints in metres (x, y, z); z is up. */
  waypoints: [number, number, number][];
  /** Path length in mm: the plant goal. */
  goalMm: number;
}

export interface FleetMachine {
  id: string;
  name: string;
  kind: MachineKind;
  /** Spec file name under specifications/. */
  spec: string;
  workspace: string;
  environment: string;
  port: number;
  generated: string;
  build: string;
  targetDir: string;
  supervisorName: string;
  mission: Mission;
  /** Empty for the reference machine, which uses the handbook SCENARIOS. */
  scenarios: FleetScenario[];
}

function fail(message: string): never {
  throw new Error(`fleet.yaml: ${message}`);
}

export function pathLengthMm(waypoints: [number, number, number][]): number {
  let total = 0;
  for (let i = 1; i < waypoints.length; i += 1) {
    const [a, b] = [waypoints[i - 1], waypoints[i]];
    total += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  return Math.round(total * 1000);
}

export function parseFleet(text: string): FleetMachine[] {
  const raw = parse(text) as { schema_version?: unknown; machines?: unknown };
  if (raw?.schema_version !== 1) fail("schema_version must be 1");
  if (!Array.isArray(raw.machines) || raw.machines.length === 0) fail("machines must be a non-empty list");
  const seen = new Set<string>();
  const ports = new Set<number>();
  return raw.machines.map((m: Record<string, unknown>, i: number): FleetMachine => {
    const at = `machines[${i}]`;
    const str = (k: string) => (typeof m[k] === "string" && (m[k] as string).length ? (m[k] as string) : fail(`${at}.${k} must be text`));
    const id = str("id");
    if (!/^[a-z][a-z0-9_]*$/.test(id) || seen.has(id)) fail(`${at}.id must be a unique snake_case name`);
    seen.add(id);
    const kind = str("kind") as MachineKind;
    if (!MACHINE_KINDS.includes(kind)) fail(`${at}.kind must be one of ${MACHINE_KINDS.join(", ")}`);
    const port = m.port;
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535 || ports.has(port)) fail(`${at}.port must be a unique TCP port`);
    ports.add(port);
    const mission = m.mission as Record<string, unknown> | undefined;
    if (!mission || typeof mission !== "object") fail(`${at}.mission is required`);
    const wps = mission.waypoints;
    if (!Array.isArray(wps) || wps.length < 2 || wps.some((w) => !Array.isArray(w) || w.length !== 3 || w.some((x) => typeof x !== "number"))) {
      fail(`${at}.mission.waypoints must be at least two [x, y, z] points`);
    }
    const waypoints = wps as [number, number, number][];
    const maxTicks = mission.max_ticks;
    if (typeof maxTicks !== "number" || !Number.isInteger(maxTicks) || maxTicks < 10 || maxTicks > 5000) fail(`${at}.mission.max_ticks must be 10..5000`);
    const spec = str("spec");
    if (!FLEET_SPEC_YAML[spec]) fail(`${at}.spec ${spec} is not embedded (run node scripts/embed.mjs)`);
    return {
      id,
      name: str("name"),
      kind,
      spec,
      workspace: str("workspace"),
      environment: str("environment"),
      port,
      generated: str("generated"),
      build: str("build"),
      targetDir: str("target_dir"),
      supervisorName: str("supervisor_name"),
      mission: { name: typeof mission.name === "string" ? mission.name : id, maxTicks, waypoints, goalMm: pathLengthMm(waypoints) },
      scenarios: parseScenarios(m.scenarios, `${at}.scenarios`, maxTicks),
    };
  });
}

function parseScenarios(raw: unknown, at: string, maxTicks: number): FleetScenario[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail(`${at} must be a list`);
  return raw.map((s: Record<string, unknown>, i: number) => {
    const p = `${at}[${i}]`;
    if (typeof s.id !== "string" || typeof s.label !== "string" || !Array.isArray(s.faults)) fail(`${p} needs id, label and faults`);
    const faults = (s.faults as Record<string, unknown>[]).map((f, j): FaultWindow => {
      const q = `${p}.faults[${j}]`;
      const int = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi ? v : fail(`${q}: ${String(v)} out of range`));
      if (typeof f.node !== "string" || typeof f.kind !== "string") fail(`${q} needs node and kind`);
      const startTick = int(f.start, 1, maxTicks - 1);
      const endTick = int(f.end, startTick + 1, maxTicks);
      return {
        node: f.node,
        kind: f.kind,
        startTick,
        endTick,
        ...(f.delay !== undefined ? { delayTicks: int(f.delay, 0, 50) } : {}),
        ...(f.jitter !== undefined ? { jitterTicks: int(f.jitter, 0, 20) } : {}),
      };
    });
    return { id: s.id, label: s.label, description: typeof s.description === "string" ? s.description : "", faults };
  });
}

/** The fleet embedded in this build. The first machine is the default. */
export const FLEET: FleetMachine[] = parseFleet(FLEET_YAML);

export function fleetMachine(id: string): FleetMachine | undefined {
  return FLEET.find((m) => m.id === id);
}

export function fleetSpecYaml(machine: FleetMachine): string {
  return FLEET_SPEC_YAML[machine.spec];
}

export interface Pose {
  /** Position in metres, z up. */
  x: number;
  y: number;
  z: number;
  /** Heading of the current segment in the x-y plane (rad, 0 = +x). */
  heading: number;
  /** Climb of the current segment (rad). */
  pitch: number;
  /** Index of the segment the pose lies on. */
  segment: number;
}

/** Position on the mission path at a path coordinate in mm (clamped to the path). */
export function poseAt(mission: Pick<Mission, "waypoints">, sMm: number): Pose {
  const w = mission.waypoints;
  let left = Math.max(0, sMm) / 1000;
  for (let i = 1; i < w.length; i += 1) {
    const [a, b] = [w[i - 1], w[i]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const flat = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (left <= len || i === w.length - 1) {
      const t = len === 0 ? 1 : Math.min(1, left / len);
      return {
        x: a[0] + (b[0] - a[0]) * t,
        y: a[1] + (b[1] - a[1]) * t,
        z: a[2] + (b[2] - a[2]) * t,
        heading: flat > 1e-9 ? Math.atan2(b[1] - a[1], b[0] - a[0]) : headingBefore(w, i),
        pitch: Math.atan2(b[2] - a[2], flat),
        segment: i - 1,
      };
    }
    left -= len;
  }
  const last = w[w.length - 1];
  return { x: last[0], y: last[1], z: last[2], heading: 0, pitch: 0, segment: 0 };
}

/** Heading of the last segment before i that moves in the plane (vertical segments keep it). */
function headingBefore(w: [number, number, number][], i: number): number {
  for (let j = i + 1; j < w.length; j += 1) {
    const [a, b] = [w[j - 1], w[j]];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-9) return Math.atan2(b[1] - a[1], b[0] - a[0]);
  }
  for (let j = i - 1; j >= 1; j -= 1) {
    const [a, b] = [w[j - 1], w[j]];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-9) return Math.atan2(b[1] - a[1], b[0] - a[0]);
  }
  return 0;
}
