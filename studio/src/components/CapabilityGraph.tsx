import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Controls, Handle, MarkerType, MiniMap, Panel, Position, ReactFlow, useReactFlow } from "@xyflow/react";
import type { RefObject } from "react";
import type { Edge, Node, NodeProps } from "@xyflow/react";
import type { GraphNode, MachineGraph } from "../engine/spec";

export type NodeStatus = "ok" | "warn" | "bad" | "neutral";

interface CapNodeData extends Record<string, unknown> {
  label: string;
  meta: string;
  kind: "component" | "capability";
  status: NodeStatus;
  selected?: boolean;
}

type CapNode = Node<CapNodeData, "cap">;

function CapNodeView({ data }: NodeProps<CapNode>) {
  return (
    <div
      className={`cap-node cap-${data.kind} node-${data.status} ${data.selected ? "is-selected" : ""}`}
      title={`${data.label} · ${data.meta}`}
    >
      <Handle type="target" position={Position.Top} className="cap-handle" isConnectable={false} />
      <span className="cap-dot" aria-hidden="true" />
      <span className="cap-text">
        <span className="cap-label">{data.label}</span>
        <span className="cap-meta">{data.meta}</span>
      </span>
      <Handle type="source" position={Position.Bottom} className="cap-handle" isConnectable={false} />
    </div>
  );
}

const nodeTypes = { cap: CapNodeView };

const NODE_W = 168;
const NODE_H = 54;
const GAP_X = 36;
const GAP_Y = 64;
/** Wider levels wrap onto extra rows so large machines stay legible instead of shrinking to fit. */
const MAX_PER_ROW = 5;

/** Graphs above this size cannot be read when fitted whole, so they open on the control capability instead. */
const LARGE_GRAPH_NODES = 14;
const FOCUS_MAX_NODES = 10;
const FOCUS_MIN_ZOOM = 0.5;
const FIT_PADDING = 28;
/** Extra room kept clear for the legend (top) and the zoom controls (bottom). */
const KEY_PAD = 40;
const CONTROLS_PAD = 0;
const FIT_MAX_ZOOM = 1.15;

interface Placed {
  id: string;
  x: number;
  y: number;
}

/**
 * Layered layout, top-down: components are level 0, a capability sits one level above its deepest
 * prerequisite, and the composite capability ends up on top. Nodes inside a level are ordered by
 * the average position of their neighbours (a few barycentre sweeps) to keep edge crossings low.
 * Pure function of the graph: no measuring, so the graph is correct on the very first render.
 */
function layoutGraph(graph: MachineGraph, maxPerRow: number = MAX_PER_ROW): { placed: Placed[]; width: number; height: number } {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  for (const e of graph.edges) {
    if (!byId.has(e.source) || !byId.has(e.target)) continue;
    parents.set(e.target, [...(parents.get(e.target) ?? []), e.source]);
    children.set(e.source, [...(children.get(e.source) ?? []), e.target]);
  }

  const level = new Map<string, number>();
  const levelOf = (id: string, trail: Set<string>): number => {
    const known = level.get(id);
    if (known !== undefined) return known;
    if (trail.has(id)) return 0; // cycles are rejected by the compiler; never recurse forever
    const node = byId.get(id)!;
    let d = 0;
    if (node.kind === "capability") {
      const ps = parents.get(id) ?? [];
      d = 1 + (ps.length ? Math.max(...ps.map((p) => levelOf(p, new Set(trail).add(id)))) : 0);
    }
    level.set(id, d);
    return d;
  };
  for (const n of graph.nodes) levelOf(n.id, new Set());

  const maxLevel = Math.max(0, ...level.values());
  const rows: string[][] = Array.from({ length: maxLevel + 1 }, () => []);
  for (const n of [...graph.nodes].sort((a, b) => a.index - b.index)) rows[level.get(n.id) ?? 0].push(n.id);

  const order = new Map<string, number>();
  const settle = () => rows.forEach((row) => row.forEach((id, i) => order.set(id, i)));
  settle();
  const bary = (id: string, neighbours: Map<string, string[]>): number => {
    const ns = neighbours.get(id) ?? [];
    return ns.length ? ns.reduce((s, n) => s + (order.get(n) ?? 0), 0) / ns.length : (order.get(id) ?? 0);
  };
  for (let sweep = 0; sweep < 4; sweep++) {
    const down = sweep % 2 === 0;
    const levels = down ? rows.map((_, i) => i).slice(1) : rows.map((_, i) => i).slice(0, -1).reverse();
    for (const li of levels) {
      const row = rows[li];
      const keyed = row.map((id, i) => ({ id, i, k: bary(id, down ? parents : children) }));
      keyed.sort((a, b) => a.k - b.k || a.i - b.i);
      rows[li] = keyed.map((x) => x.id);
      rows[li].forEach((id, i) => order.set(id, i));
    }
  }

  const widest = Math.min(maxPerRow, Math.max(1, ...rows.map((r) => r.length)));
  const rowW = widest * NODE_W + (widest - 1) * GAP_X;
  const placed: Placed[] = [];
  let y = 0;
  for (let li = rows.length - 1; li >= 0; li--) {
    const ids = rows[li];
    for (let r = 0; r < ids.length; r += maxPerRow) {
      const row = ids.slice(r, r + maxPerRow);
      const total = row.length * NODE_W + (row.length - 1) * GAP_X;
      const startX = (rowW - total) / 2;
      row.forEach((id, i) => placed.push({ id, x: startX + i * (NODE_W + GAP_X), y }));
      y += NODE_H + (r + maxPerRow < ids.length ? 24 : GAP_Y);
    }
  }
  return { placed, width: rowW, height: Math.max(NODE_H, y - GAP_Y) };
}

/**
 * Nodes to frame for a large graph: the capability the controller requires and its nearest
 * prerequisites (breadth-first along incoming edges), so the first view is legible and the
 * minimap / controls reach the rest.
 */
function focusNodeIds(graph: MachineGraph): string[] | null {
  if (graph.nodes.length <= LARGE_GRAPH_NODES) return null;
  const root = graph.requires ?? graph.topologicalOrder[graph.topologicalOrder.length - 1];
  if (!root) return null;
  const incoming = new Map<string, string[]>();
  for (const e of graph.edges) incoming.set(e.target, [...(incoming.get(e.target) ?? []), e.source]);
  const picked: string[] = [];
  const seen = new Set<string>([root]);
  const queue = [root];
  while (queue.length > 0 && picked.length < FOCUS_MAX_NODES) {
    const id = queue.shift()!;
    picked.push(id);
    for (const parent of incoming.get(id) ?? []) {
      if (!seen.has(parent)) {
        seen.add(parent);
        queue.push(parent);
      }
    }
  }
  return picked;
}

function boundsOf(placed: Placed[]): { x: number; y: number; width: number; height: number } {
  if (placed.length === 0) return { x: 0, y: 0, width: NODE_W, height: NODE_H };
  const x0 = Math.min(...placed.map((p) => p.x));
  const y0 = Math.min(...placed.map((p) => p.y));
  const x1 = Math.max(...placed.map((p) => p.x + NODE_W));
  const y1 = Math.max(...placed.map((p) => p.y + NODE_H));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

interface Pad {
  top: number;
  bottom: number;
}

function fitZoom(b: { width: number; height: number }, w: number, h: number, pad: Pad): number {
  return Math.min(
    Math.min(w / (b.width + FIT_PADDING * 2), h / (b.height + pad.top + pad.bottom)),
    FIT_MAX_ZOOM,
  );
}

function nodeMeta(n: GraphNode): string {
  if (n.kind === "component") return `${n.componentKind ?? "component"} · age ≤ ${n.maxAgeTicks ?? "?"}`;
  const all = n.allOf?.length ?? 0;
  const any = n.anyOf?.length ?? 0;
  if (all && any) return `all_of ${all} · any_of ${any}`;
  if (any) return `any_of ${any}`;
  return `all_of ${all}`;
}

/**
 * Frames the graph by computing the viewport itself, from the layout and the container size.
 * It never waits for React Flow to measure nodes (that wait is what left the graph unframed and
 * edge-less after a tab switch), and it re-frames whenever the container changes size, including
 * the moment a hidden container becomes visible.
 */
function AutoFit({
  container,
  bounds,
  focus,
  onFitted,
  refit,
  pad,
}: {
  container: RefObject<HTMLDivElement | null>;
  bounds: { x: number; y: number; width: number; height: number };
  focus: boolean;
  onFitted: () => void;
  refit: number;
  pad: Pad;
}) {
  const { setViewport } = useReactFlow();
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const fit = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w < 40 || h < 40) return; // hidden or collapsed: the observer fires again when it has a size
      const bw = bounds.width + FIT_PADDING * 2;
      const bh = bounds.height + pad.top + pad.bottom;
      const zoom = Math.min(Math.max(Math.min(w / bw, h / bh), focus ? FOCUS_MIN_ZOOM : 0.1), FIT_MAX_ZOOM);
      const cx = bounds.x + bounds.width / 2;
      const cy = bounds.y + bounds.height / 2;
      // Centre inside the free band between the legend and the controls.
      const bandMid = pad.top + (h - pad.top - pad.bottom) / 2;
      // When even the minimum zoom cannot show the whole focus, start from its top (the capability the
      // controller requires) rather than centring and cutting that node off.
      const fits = bh * zoom <= h + 0.5;
      const y = fits ? bandMid - cy * zoom : pad.top - bounds.y * zoom;
      void setViewport({ x: w / 2 - cx * zoom, y, zoom }, { duration: 0 });
      onFitted();
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [container, bounds.x, bounds.y, bounds.width, bounds.height, focus, onFitted, setViewport, refit, pad.top, pad.bottom]);
  return null;
}

const STATUS_STROKE: Record<NodeStatus, string> = {
  ok: "var(--graph-edge-strong)",
  warn: "var(--warning)",
  bad: "var(--graph-edge-bad)",
  neutral: "var(--graph-edge)",
};

export function CapabilityGraph({
  graph,
  statusOf,
  selectedId,
  onSelect,
  height = 280,
  interactive = true,
  showControls = false,
  showMiniMap = false,
  showLegend,
  statusNote,
}: {
  graph: MachineGraph;
  statusOf: (nodeId: string) => NodeStatus;
  selectedId?: string | null;
  onSelect?: (nodeId: string) => void;
  height?: number;
  interactive?: boolean;
  showControls?: boolean;
  showMiniMap?: boolean;
  /** Defaults to on whenever the controls are shown. */
  showLegend?: boolean;
  /** Shown instead of the status legend when the colours carry no run information. */
  statusNote?: string;
}) {
  const focus = useMemo(() => focusNodeIds(graph), [graph]);
  const showKey = showLegend ?? showControls;
  const padTop = showKey ? FIT_PADDING + KEY_PAD : FIT_PADDING;
  const padBottom = showControls ? FIT_PADDING + CONTROLS_PAD : FIT_PADDING;
  const pad = useMemo<Pad>(() => ({ top: padTop, bottom: padBottom }), [padTop, padBottom]);
  const [fitted, setFitted] = useState(false);
  const onFitted = useCallback(() => setFitted(true), []);
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const read = () => setSize({ w: Math.round(el.clientWidth / 20) * 20, h: Math.round(el.clientHeight / 20) * 20 });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Wrap wide levels so the whole graph is shown at the largest zoom this container allows:
  // a wide, short card wants wide rows; a narrow, tall one wants many short rows.
  const layout = useMemo(() => {
    if (focus || !size || size.w < 40 || size.h < 40) return layoutGraph(graph);
    let best = layoutGraph(graph, 8);
    let bestZoom = fitZoom(boundsOf(best.placed), size.w, size.h, pad);
    for (let k = 7; k >= 2; k--) {
      const candidate = layoutGraph(graph, k);
      const zoom = fitZoom(boundsOf(candidate.placed), size.w, size.h, pad);
      if (zoom > bestZoom + 0.02) {
        best = candidate;
        bestZoom = zoom;
      }
    }
    return best;
  }, [graph, focus, size, pad]);

  const bounds = useMemo(
    () => boundsOf(focus ? layout.placed.filter((p) => focus.includes(p.id)) : layout.placed),
    [layout, focus],
  );

  const statuses = useMemo(() => new Map(graph.nodes.map((n) => [n.id, statusOf(n.id)])), [graph, statusOf]);

  const nodes = useMemo<CapNode[]>(() => {
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    return layout.placed.map((p) => {
      const def = byId.get(p.id)!;
      return {
        id: p.id,
        type: "cap",
        position: { x: p.x, y: p.y },
        width: NODE_W,
        height: NODE_H,
        // Declared handle positions let edges render on the first frame instead of after React Flow measures the DOM.
        handles: [
          { type: "target", position: Position.Top, x: NODE_W / 2, y: 0, width: 1, height: 1 },
          { type: "source", position: Position.Bottom, x: NODE_W / 2, y: NODE_H - 1, width: 1, height: 1 },
        ],
        data: {
          label: p.id,
          meta: nodeMeta(def),
          kind: def.kind,
          status: statuses.get(p.id) ?? "neutral",
          selected: selectedId === p.id,
        },
        draggable: false,
        selectable: interactive,
      };
    });
  }, [graph, layout, statuses, selectedId, interactive]);

  const edges = useMemo<Edge[]>(
    () =>
      graph.edges.map((e) => {
        // An edge is coloured by its prerequisite: a red edge reads "this input is down".
        const source = statuses.get(e.source) ?? "neutral";
        const target = statuses.get(e.target) ?? "neutral";
        const stroke = source === "neutral" ? STATUS_STROKE.neutral : source === "ok" ? (target === "ok" ? STATUS_STROKE.ok : STATUS_STROKE.neutral) : STATUS_STROKE[source];
        const anyOf = e.relation === "any_of";
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          type: "smoothstep",
          markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: stroke },
          style: { stroke, strokeWidth: source === "ok" ? 1.4 : 1.8, strokeDasharray: anyOf ? "6 4" : undefined },
          zIndex: source === "bad" ? 2 : 1,
        };
      }),
    [graph, statuses],
  );

  const noStatus = [...statuses.values()].every((s) => s === "neutral");

  return (
    <div className="cap-graph" style={{ height }} ref={containerRef}>
      <ReactFlow
        key={graph.specHash}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        defaultViewport={{ x: 0, y: 0, zoom: 1 }}
        minZoom={0.1}
        maxZoom={1.6}
        nodesDraggable={false}
        nodesConnectable={false}
        edgesFocusable={false}
        elementsSelectable={interactive}
        onNodeClick={(_, node) => onSelect?.(node.id)}
        proOptions={{ hideAttribution: true }}
        style={{ opacity: fitted ? 1 : 0, transition: "opacity 120ms" }}
      >
        <AutoFit container={containerRef} bounds={bounds} focus={!!focus} onFitted={onFitted} refit={graph.nodes.length} pad={pad} />
        {showControls && <Controls showInteractive={false} position="top-right" />}
        {showMiniMap && !!focus && (
          <MiniMap pannable zoomable position="bottom-right" style={{ width: 120, height: 80 }} ariaLabel="Machine graph minimap" />
        )}
        {showKey && (
          <Panel position="top-left" className="cap-legend" aria-label="Graph legend">
            {noStatus ? (
              <span className="cap-legend-item">{statusNote ?? "No run data for this specification"}</span>
            ) : (
              <>
                <span className="cap-legend-item"><i className="lg-dot lg-ok" />available</span>
                <span className="cap-legend-item"><i className="lg-dot lg-warn" />stale</span>
                <span className="cap-legend-item"><i className="lg-dot lg-bad" />down</span>
              </>
            )}
            <span className="cap-legend-item"><i className="lg-line" />all_of</span>
            <span className="cap-legend-item"><i className="lg-line lg-dash" />any_of</span>
            {focus && <span className="cap-legend-item">showing the control capability's neighbourhood · pan or use the minimap</span>}
          </Panel>
        )}
      </ReactFlow>
    </div>
  );
}
