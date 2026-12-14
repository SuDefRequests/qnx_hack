/**
 * Shared geometry of the digital twins. World frame: metres, x forward, y left, z up
 * (the frame of the mission waypoints in specifications/fleet.yaml). three.js is y-up,
 * so a world point (x, y, z) is drawn at (x, z, -y).
 */
import { poseAt, type FleetMachine, type Pose } from "@aion/engine";

export type Vec3 = [number, number, number];

export const toThree = (x: number, y: number, z: number): Vec3 => [x, z, -y];

/** Deterministic outdoor terrain height (m) for the field rover's site. */
export function terrainHeight(x: number, y: number): number {
  return 0.14 * Math.sin(0.9 * x + 0.4) * Math.cos(0.7 * y) + 0.06 * Math.sin(2.1 * x + 1.3 * y) + 0.03 * Math.cos(3.7 * y - 0.8 * x);
}

/** Terrain slope as pitch/roll (rad) for a vehicle heading `heading` at (x, y). */
export function terrainAttitude(x: number, y: number, heading: number): { pitch: number; roll: number } {
  const e = 0.25;
  const fx = Math.cos(heading);
  const fy = Math.sin(heading);
  const front = terrainHeight(x + fx * e, y + fy * e) - terrainHeight(x - fx * e, y - fy * e);
  const left = terrainHeight(x - fy * e, y + fx * e) - terrainHeight(x + fy * e, y - fx * e);
  return { pitch: Math.atan2(front, 2 * e), roll: Math.atan2(left, 2 * e) };
}

/** The pose a twin is drawn at: the mission pose for the recorded path coordinate. */
export function twinPose(machine: FleetMachine, xMm: number): Pose {
  const p = poseAt(machine.mission, xMm);
  if (machine.kind === "rover") return { ...p, z: terrainHeight(p.x, p.y) };
  return p;
}

/** Mission polyline in three.js coordinates (terrain-following for the rover). */
export function pathPoints(machine: FleetMachine, step = 0.1): Vec3[] {
  const total = machine.mission.goalMm;
  const pts: Vec3[] = [];
  for (let s = 0; s <= total; s += step * 1000) {
    const p = twinPose(machine, s);
    pts.push(toThree(p.x, p.y, p.z + (machine.kind === "rover" ? 0.03 : machine.kind === "arm" ? 0 : 0.012)));
  }
  const end = twinPose(machine, total);
  pts.push(toThree(end.x, end.y, end.z + (machine.kind === "rover" ? 0.03 : machine.kind === "arm" ? 0 : 0.012)));
  return pts;
}

/* ---------------- six-axis arm ---------------- */

export const ARM = { shoulderHeight: 0.32, upper: 0.34, fore: 0.32, tool: 0.16 } as const;

export interface ArmJoints {
  /** Base yaw (rad). */
  q1: number;
  /** Shoulder elevation from horizontal (rad). */
  shoulder: number;
  /** Elbow bend (rad, positive folds the forearm down). */
  elbow: number;
  /** Wrist pitch relative to the forearm, keeping the tool vertical (rad). */
  wrist: number;
  /** False when the target was outside the reachable workspace and was clamped. */
  reachable: boolean;
}

/** Closed-form position IK, elbow up, tool pointing straight down at the TCP target. */
export function armIK(x: number, y: number, z: number): ArmJoints {
  const q1 = Math.atan2(y, x);
  const r = Math.hypot(x, y);
  const s = z + ARM.tool - ARM.shoulderHeight;
  let d = Math.hypot(r, s);
  const max = ARM.upper + ARM.fore - 1e-3;
  const reachable = d <= max;
  d = Math.min(d, max);
  const cosE = (d * d - ARM.upper ** 2 - ARM.fore ** 2) / (2 * ARM.upper * ARM.fore);
  const elbow = Math.acos(Math.max(-1, Math.min(1, cosE)));
  const shoulder = Math.atan2(s, r) + Math.atan2(ARM.fore * Math.sin(elbow), ARM.upper + ARM.fore * Math.cos(elbow));
  const forearm = shoulder - elbow;
  return { q1, shoulder, elbow, wrist: -Math.PI / 2 - forearm, reachable };
}

/** The arm's mission phase from the path segment: carrying from a pick to the next place. */
export function armCarrying(machine: FleetMachine, pose: Pose): boolean {
  const w = machine.mission.waypoints;
  // A pick is a waypoint at the pick bin height that the path leaves upward; carrying lasts until
  // the next waypoint at the place bin.
  const pick = w[0];
  const isPick = (p: Vec3) => Math.abs(p[0] - pick[0]) < 1e-6 && Math.abs(p[1] - pick[1]) < 1e-6 && Math.abs(p[2] - pick[2]) < 1e-6;
  let carrying = false;
  for (let i = 0; i <= pose.segment && i < w.length; i += 1) {
    if (isPick(w[i] as Vec3)) carrying = true;
    else if (i > 0 && w[i][2] <= pick[2] + 1e-6) carrying = false;
  }
  return carrying;
}

/* ---------------- obstacles (for the synthetic LiDAR scan) ---------------- */

/** Axis-aligned obstacle footprint in world x/y (m). */
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const WAREHOUSE_RACKS: Rect[] = (() => {
  const out: Rect[] = [];
  for (let i = 0; i < 4; i += 1) {
    const x0 = -0.8 + i * 2.05;
    out.push({ x0, y0: 1.15, x1: x0 + 1.9, y1: 2.05 }, { x0, y0: -2.05, x1: x0 + 1.9, y1: -1.15 });
  }
  return out;
})();

export const ROVER_ROCKS: { x: number; y: number; r: number }[] = (() => {
  const out: { x: number; y: number; r: number }[] = [];
  let seed = 7;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < 46; i += 1) {
    const x = -2 + rnd() * 10;
    const y = -3.5 + rnd() * 8;
    const r = 0.06 + rnd() * 0.22;
    // keep the transect clear
    let near = false;
    for (let s = 0; s <= 6100; s += 150) {
      const p = poseAt({ waypoints: [[0, 0, 0], [2, 0.6, 0], [4, 0.2, 0], [5.5, 1.4, 0]] }, s);
      if (Math.hypot(p.x - x, p.y - y) < 0.75 + r) near = true;
    }
    if (!near) out.push({ x, y, r });
  }
  return out;
})();

/** Obstacles a 2D scanner on this machine can see, as segments in world x/y. */
export function scanSegments(machine: FleetMachine): [number, number, number, number][] {
  const segs: [number, number, number, number][] = [];
  const rect = (r: Rect) => {
    segs.push([r.x0, r.y0, r.x1, r.y0], [r.x1, r.y0, r.x1, r.y1], [r.x1, r.y1, r.x0, r.y1], [r.x0, r.y1, r.x0, r.y0]);
  };
  if (machine.environment === "warehouse") {
    WAREHOUSE_RACKS.forEach(rect);
    rect({ x0: 7.6, y0: -2.4, x1: 7.9, y1: 2.4 }); // end wall
  }
  if (machine.environment === "terrain") {
    for (const r of ROVER_ROCKS) {
      if (r.r < 0.12) continue; // below the scan plane
      const n = 8;
      for (let i = 0; i < n; i += 1) {
        const a0 = (i / n) * Math.PI * 2;
        const a1 = ((i + 1) / n) * Math.PI * 2;
        segs.push([r.x + r.r * Math.cos(a0), r.y + r.r * Math.sin(a0), r.x + r.r * Math.cos(a1), r.y + r.r * Math.sin(a1)]);
      }
    }
  }
  return segs;
}

/** Ray-casts a planar scan against segments; returns ranges (m), capped at maxRange. */
export function planarScan(x: number, y: number, heading: number, segs: [number, number, number, number][], beams = 360, maxRange = 8): number[] {
  const out: number[] = [];
  for (let i = 0; i < beams; i += 1) {
    const a = heading + (i / beams) * Math.PI * 2;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    let best = maxRange;
    for (const [x1, y1, x2, y2] of segs) {
      const ex = x2 - x1;
      const ey = y2 - y1;
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((x1 - x) * ey - (y1 - y) * ex) / den;
      const u = ((x1 - x) * dy - (y1 - y) * dx) / den;
      if (t > 0.05 && t < best && u >= 0 && u <= 1) best = t;
    }
    out.push(best);
  }
  return out;
}
