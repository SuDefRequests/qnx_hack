import type { MachineGraph } from "@aion/engine";
import type { NodeStatus } from "./CapabilityGraph";

const MIN_W = 330;
const NODE_W = 138;
const NODE_H = 46;
const ROW_GAP = 64;

/**
 * Compact, data-driven preview of the capability spine. Component inputs are
 * listed inside each capability; the full editable graph lives in the builder.
 */
export function CapabilityPreview({
  graph,
  statusOf,
}: {
  graph: MachineGraph;
  statusOf: (nodeId: string) => NodeStatus;
}) {
  const capIds = graph.nodes.filter((n) => n.kind === "capability").map((n) => n.id);
  const capEdges = graph.edges.filter((e) => capIds.includes(e.source) && capIds.includes(e.target));
  const depth = new Map<string, number>();
  const depthOf = (id: string, seen = new Set<string>()): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const parents = capEdges.filter((e) => e.target === id).map((e) => e.source);
    const d = parents.length === 0 ? 0 : 1 + Math.max(...parents.map((p) => depthOf(p, new Set(seen))));
    depth.set(id, d);
    return d;
  };
  for (const id of capIds) depthOf(id);

  const levels = new Map<number, string[]>();
  for (const id of capIds) levels.set(depth.get(id) ?? 0, [...(levels.get(depth.get(id) ?? 0) ?? []), id]);

  const widest = Math.max(...[...levels.values()].map((ids) => ids.length), 1);
  const W = Math.max(MIN_W, widest * NODE_W + (widest - 1) * 24 + 24);
  const positions = new Map<string, { x: number; y: number }>();
  for (const [level, ids] of levels) {
    const total = ids.length * NODE_W + (ids.length - 1) * 24;
    const startX = (W - total) / 2;
    ids.forEach((id, i) => {
      positions.set(id, { x: startX + i * (NODE_W + 24), y: 16 + level * (NODE_H + ROW_GAP) });
    });
  }
  const height = 16 + (Math.max(...[...levels.keys()], 0) + 1) * (NODE_H + ROW_GAP) - ROW_GAP + 16;
  const componentInputs = (id: string) =>
    graph.edges
      .filter((e) => e.target === id && graph.nodes.find((n) => n.id === e.source)?.kind === "component")
      .map((e) => e.source);

  return (
    <svg
      className="cap-preview"
      viewBox={`0 0 ${W} ${height}`}
      role="img"
      aria-label="Capability dependency preview"
    >
      {capEdges.map((e) => {
        const a = positions.get(e.source);
        const b = positions.get(e.target);
        if (!a || !b) return null;
        const x1 = a.x + NODE_W / 2;
        const y1 = a.y + NODE_H;
        const x2 = b.x + NODE_W / 2;
        const y2 = b.y;
        const bad = statusOf(e.target) === "bad";
        return (
          <path
            key={e.id}
            d={`M${x1},${y1} C${x1},${y1 + 26} ${x2},${y2 - 26} ${x2},${y2}`}
            className={`cap-preview-edge ${bad ? "is-bad" : ""}`}
          />
        );
      })}
      {capIds.map((id) => {
        const p = positions.get(id)!;
        const status = statusOf(id);
        const inputs = componentInputs(id);
        const sub = inputs.length ? inputs.join(" · ") : "no component inputs";
        return (
          <g key={id} className={`cap-preview-node is-${status}`} transform={`translate(${p.x}, ${p.y})`}>
            <rect width={NODE_W} height={NODE_H} rx="9" />
            <circle cx="13" cy="17" r="3.4" className="cap-preview-dot" />
            <text x="23" y="21" className="cap-preview-title">
              {id}
            </text>
            <text x="13" y="35" className="cap-preview-sub">
              {sub.length > 22 ? `${sub.slice(0, 21)}…` : sub}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
