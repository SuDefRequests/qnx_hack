import type { MachineGraph } from "../engine/spec";
import type { NodeStatus } from "./CapabilityGraph";

const MIN_W = 330;
const NODE_W = 138;
const GAP = 24;
const TITLE_CHARS = 16;
const NODE_H = 46;
const ROW_GAP = 64;
/** A preview is a glance, not the full graph: bigger machines show the control capability and its nearest prerequisites. */
const MAX_SHOWN = 6;
/** Wider levels wrap onto extra rows so node text stays legible when the SVG scales to the card. */
const MAX_PER_ROW = 3;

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
  const allCapIds = graph.nodes.filter((n) => n.kind === "capability").map((n) => n.id);
  const allCapEdges = graph.edges.filter((e) => allCapIds.includes(e.source) && allCapIds.includes(e.target));

  // Which capabilities to draw: everything for small machines, otherwise the control capability
  // and its nearest capability prerequisites (breadth-first), topped up in node order.
  let capIds = allCapIds;
  if (allCapIds.length > MAX_SHOWN) {
    const root = graph.requires && allCapIds.includes(graph.requires) ? graph.requires : allCapIds[allCapIds.length - 1];
    const picked = [root];
    const queue = [root];
    while (queue.length > 0 && picked.length < MAX_SHOWN) {
      const id = queue.shift()!;
      for (const e of allCapEdges) {
        if (e.target === id && !picked.includes(e.source) && picked.length < MAX_SHOWN) {
          picked.push(e.source);
          queue.push(e.source);
        }
      }
    }
    for (const id of allCapIds) if (picked.length < MAX_SHOWN && !picked.includes(id)) picked.push(id);
    capIds = allCapIds.filter((id) => picked.includes(id));
  }
  const hidden = allCapIds.filter((id) => !capIds.includes(id));
  const hiddenBad = hidden.filter((id) => statusOf(id) === "bad").length;
  const capEdges = allCapEdges.filter((e) => capIds.includes(e.source) && capIds.includes(e.target));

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

  const widest = Math.min(MAX_PER_ROW, Math.max(1, ...[...levels.values()].map((ids) => ids.length)));
  const W = Math.max(MIN_W, widest * NODE_W + (widest - 1) * GAP + 16);
  const positions = new Map<string, { x: number; y: number }>();
  let row = 0;
  for (const [, ids] of [...levels.entries()].sort((a, b) => a[0] - b[0])) {
    for (let r = 0; r < ids.length; r += MAX_PER_ROW) {
      const chunk = ids.slice(r, r + MAX_PER_ROW);
      const total = chunk.length * NODE_W + (chunk.length - 1) * GAP;
      const startX = (W - total) / 2;
      chunk.forEach((id, i) => {
        positions.set(id, { x: startX + i * (NODE_W + GAP), y: 16 + row * (NODE_H + ROW_GAP) });
      });
      row += 1;
    }
  }
  const footerH = hidden.length > 0 ? 26 : 0;
  const height = 16 + Math.max(1, row) * (NODE_H + ROW_GAP) - ROW_GAP + 16 + footerH;
  const componentInputs = (id: string) =>
    graph.edges
      .filter((e) => e.target === id && graph.nodes.find((n) => n.id === e.source)?.kind === "component")
      .map((e) => e.source);
  const capabilityInputs = (id: string) => capEdges.filter((e) => e.target === id).map((e) => e.source);
  const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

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
        // Coloured by the prerequisite: a red edge reads "this input is down".
        const bad = statusOf(e.source) === "bad";
        return (
          <path
            key={e.id}
            d={`M${x1},${y1} C${x1},${y1 + 26} ${x2},${y2 - 26} ${x2},${y2}`}
            className={`cap-preview-edge ${bad ? "is-bad" : ""}`}
            strokeDasharray={e.relation === "any_of" ? "6 4" : undefined}
          />
        );
      })}
      {capIds.map((id) => {
        const p = positions.get(id)!;
        const status = statusOf(id);
        const inputs = componentInputs(id);
        const sub = inputs.length ? inputs.join(" · ") : `from ${capabilityInputs(id).length} ${capabilityInputs(id).length === 1 ? "capability" : "capabilities"}`;
        return (
          <g key={id} className={`cap-preview-node is-${status}`} transform={`translate(${p.x}, ${p.y})`}>
            <title>{`${id}: ${[...inputs, ...capabilityInputs(id)].join(", ")}`}</title>
            <rect width={NODE_W} height={NODE_H} rx="9" />
            <circle cx="13" cy="17" r="3.4" className="cap-preview-dot" />
            <text x="23" y="21" className="cap-preview-title">
              {clip(id, TITLE_CHARS)}
            </text>
            <text x="13" y="35" className="cap-preview-sub">
              {clip(sub, 22)}
            </text>
          </g>
        );
      })}
      {hidden.length > 0 && (
        <text x={W / 2} y={height - 10} textAnchor="middle" className="cap-preview-sub" style={{ fontSize: 14 }}>
          {`+${hidden.length} more ${hidden.length === 1 ? "capability" : "capabilities"}${
            hiddenBad > 0 ? ` (${hiddenBad} revoked)` : ""
          } in the builder`}
        </text>
      )}
    </svg>
  );
}
