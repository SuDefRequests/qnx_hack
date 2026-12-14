/**
 * 2D mission map: the machine's mission path from fleet.yaml, projected onto the plane in
 * which it spans the most, with the recorded trajectory coloured by the law's decision at
 * every tick. No three.js, so it is cheap enough for summary panels.
 */
import { useMemo } from "react";
import { poseAt, type FleetMachine, type MachineGraph } from "@aion/engine";
import type { RunLike } from "../../lib/run";
import { outputStatus } from "./frame";
import { statusColor, type Status } from "./palette";

type Axis = 0 | 1 | 2;
const AXIS_NAME = ["x", "y", "z"] as const;

interface Props {
  machine: FleetMachine;
  run: RunLike;
  graph: MachineGraph;
  /** Draw the trajectory up to this tick and the machine marker at it. */
  tick: number;
  height?: number;
  className?: string;
}

/** The two axes along which the waypoints spread the most, in x, y, z order. */
function planeOf(waypoints: [number, number, number][]): [Axis, Axis] {
  const extent = ([0, 1, 2] as Axis[]).map((a) => {
    const v = waypoints.map((w) => w[a]);
    return Math.max(...v) - Math.min(...v);
  });
  const order = ([0, 1, 2] as Axis[]).sort((a, b) => extent[b] - extent[a]);
  const [u, v] = [order[0], order[1]].sort() as [Axis, Axis];
  return [u, v];
}

export function MissionMap({ machine, run, graph, tick, height = 150, className = "" }: Props) {
  const wp = machine.mission.waypoints;
  const [u, v] = useMemo(() => planeOf(wp), [wp]);
  const width = 320;
  const pad = 14;

  const project = useMemo(() => {
    const us = wp.map((w) => w[u]);
    const vs = wp.map((w) => w[v]);
    const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
    const span = Math.max(u1 - u0, v1 - v0, 1e-6);
    const scale = Math.min((width - 2 * pad) / Math.max(u1 - u0, span * 0.05), (height - 2 * pad) / Math.max(v1 - v0, span * 0.05));
    const ox = (width - (u1 - u0) * scale) / 2;
    const oy = (height - (v1 - v0) * scale) / 2;
    // SVG y grows downwards; flip so +v points up.
    return (p: [number, number, number]) => [ox + (p[u] - u0) * scale, height - (oy + (p[v] - v0) * scale)] as const;
  }, [wp, u, v, height]);

  const planned = wp.map((w) => project(w).join(",")).join(" ");

  /** Consecutive ticks with the same status become one polyline. */
  const runs = useMemo(() => {
    const out: { status: Status; points: string }[] = [];
    const outputs = new Map(run.outputs.map((o) => [o.tick, o]));
    let current: { status: Status; pts: string[] } | null = null;
    for (const s of run.states) {
      if (s.tick > tick) break;
      const status = outputStatus(graph, outputs.get(s.tick));
      const p = poseAt(machine.mission, s.xMm);
      const pt = project([p.x, p.y, p.z]).map((n) => n.toFixed(1)).join(",");
      if (!current || current.status !== status) {
        if (current) out.push({ status: current.status, points: current.pts.join(" ") });
        current = { status, pts: current ? [current.pts[current.pts.length - 1], pt] : [pt] };
      } else current.pts.push(pt);
    }
    if (current) out.push({ status: current.status, points: current.pts.join(" ") });
    return out;
  }, [run, graph, machine.mission, project, tick]);

  const state = run.states.filter((s) => s.tick <= tick).at(-1);
  const pose = poseAt(machine.mission, state?.xMm ?? 0);
  const [mx, my] = project([pose.x, pose.y, pose.z]);
  const status = outputStatus(graph, run.outputs.filter((o) => o.tick <= tick).at(-1));
  const [sx, sy] = project(wp[0]);
  const [gx, gy] = project(wp[wp.length - 1]);

  return (
    <figure className={`mission-map ${className}`}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${machine.mission.name}: ${machine.name} at ${(pose.x).toFixed(2)}, ${pose.y.toFixed(2)}, ${pose.z.toFixed(2)} m, ${status}`}
      >
        <defs>
          <pattern id="mm-grid" width="16" height="16" patternUnits="userSpaceOnUse">
            <path d="M16 0H0V16" fill="none" stroke="var(--line)" strokeWidth="0.6" />
          </pattern>
        </defs>
        <rect width={width} height={height} fill="url(#mm-grid)" rx="8" />
        <polyline points={planned} fill="none" stroke="var(--text-3)" strokeWidth="1.5" strokeDasharray="4 4" opacity="0.7" />
        {runs.map((r, i) => (
          <polyline key={i} points={r.points} fill="none" stroke={statusColor(r.status)} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        ))}
        <circle cx={sx} cy={sy} r="4" fill="var(--panel)" stroke="var(--text-3)" strokeWidth="1.5" />
        <rect x={gx - 4.5} y={gy - 4.5} width="9" height="9" fill="var(--panel)" stroke="var(--text-3)" strokeWidth="1.5" transform={`rotate(45 ${gx} ${gy})`} />
        <circle cx={mx} cy={my} r="9" fill={statusColor(status)} opacity="0.18" />
        <circle cx={mx} cy={my} r="5" fill={statusColor(status)} stroke="var(--panel)" strokeWidth="2" />
      </svg>
      <figcaption className="mission-map-caption">
        <span>
          {AXIS_NAME[u]}–{AXIS_NAME[v]} plane · {wp.length} waypoints
        </span>
        <span className="mission-map-key">
          {(["nominal", "limited", "stopped"] as Status[]).map((s) => (
            <span key={s}>
              <i style={{ background: statusColor(s) }} aria-hidden="true" />
              {s}
            </span>
          ))}
        </span>
      </figcaption>
    </figure>
  );
}
