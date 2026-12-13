import { useMemo } from "react";
import { Controls, Handle, MiniMap, Position, ReactFlow } from "@xyflow/react";
import type { Edge, Node, NodeProps } from "@xyflow/react";
import type { MachineGraph } from "@aion/engine";

export type NodeStatus = "ok" | "warn" | "bad" | "neutral";

interface CapNodeData extends Record<string, unknown> {
  label: string;
  kind: "component" | "resource" | "capability";
  /** Most specific ontology class (Sensor, ElectricalPower, Capability, ...). */
  cls: string;
  status: NodeStatus;
  selected?: boolean;
}

type CapNode = Node<CapNodeData, "cap">;

function CapNodeView({ data }: NodeProps<CapNode>) {
  return (
    <div className={`cap-node cap-${data.kind} node-${data.status} ${data.selected ? "is-selected" : ""}`}>
      <Handle type="target" position={Position.Top} className="cap-handle" />
      <span className="cap-dot" aria-hidden="true" />
      <span className="cap-text">
        <span className="cap-label">{data.label}</span>
        <span className="cap-class">{data.cls}</span>
      </span>
      <Handle type="source" position={Position.Bottom} className="cap-handle" />
    </div>
  );
}

const nodeTypes = { cap: CapNodeView };

const NODE_W = 146;

export function CapabilityGraph({
  graph,
  statusOf,
  selectedId,
  onSelect,
  height = 280,
  interactive = true,
  showControls = false,
  showMiniMap = false,
}: {
  graph: MachineGraph;
  statusOf: (nodeId: string) => NodeStatus;
  selectedId?: string | null;
  onSelect?: (nodeId: string) => void;
  height?: number;
  interactive?: boolean;
  showControls?: boolean;
  showMiniMap?: boolean;
}) {
  const { nodes, edges } = useMemo(() => {
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const depth = new Map<string, number>();
    const depthOf = (id: string, seen = new Set<string>()): number => {
      if (depth.has(id)) return depth.get(id)!;
      if (seen.has(id)) return 0;
      seen.add(id);
      const parents = graph.edges.filter((e) => e.target === id).map((e) => e.source);
      const node = byId.get(id);
      // Rows follow the dependency order: battery -> drive_power -> motor -> locomotion.
      const d = parents.length === 0 ? (node?.kind === "capability" ? 1 : 0) : 1 + Math.max(...parents.map((p) => depthOf(p, new Set(seen))));
      depth.set(id, d);
      return d;
    };
    for (const n of graph.nodes) depthOf(n.id);
    const maxDepth = Math.max(...[...depth.values()], 0);

    const groups = new Map<number, string[]>();
    for (const n of graph.nodes) {
      const d = depth.get(n.id) ?? 0;
      groups.set(d, [...(groups.get(d) ?? []), n.id]);
    }

    const maxPerRow = Math.max(...[...groups.values()].map((g) => g.length));
    const rowW = Math.max(600, maxPerRow * (NODE_W + 40));
    const nodes: CapNode[] = [];
    for (const [d, ids] of [...groups.entries()].sort((a, b) => b[0] - a[0])) {
      const sorted = ids.sort((a, b) => (byId.get(a)?.index ?? 0) - (byId.get(b)?.index ?? 0));
      const total = sorted.length * NODE_W + (sorted.length - 1) * 40;
      const startX = (rowW - total) / 2;
      sorted.forEach((id, i) => {
        const def = byId.get(id)!;
        nodes.push({
          id,
          type: "cap",
          // Dependency flows upward: the composite capability sits on top.
          position: { x: startX + i * (NODE_W + 40), y: (maxDepth - d) * 118 },
          data: {
            label: id,
            kind: def.kind,
            cls: def.classes[0] ?? def.kind,
            status: statusOf(id),
            selected: selectedId === id,
          },
          style: { width: NODE_W },
          draggable: false,
          selectable: interactive,
        });
      });
    }

    const edges: Edge[] = graph.edges.map((e) => {
      const targetStatus = statusOf(e.target);
      const stroke =
        targetStatus === "bad"
          ? "var(--graph-edge-bad)"
          : targetStatus === "warn"
            ? "var(--warning)"
            : targetStatus === "ok"
              ? "var(--graph-edge-strong)"
              : "var(--graph-edge)";
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        type: "smoothstep",
        animated: targetStatus === "bad",
        style: {
          stroke,
          strokeWidth: 1.3,
          strokeDasharray: targetStatus === "bad" ? "4 3" : undefined,
        },
        // requires_all is the default reading of an arrow; name every other ontology relation.
        label: e.relation !== "requires_all" ? e.relation : undefined,
        labelStyle: { fill: "var(--graph-meta)", fontSize: 12 },
        labelBgStyle: { fill: "var(--graph-bg)" },
      };
    });

    return { nodes, edges };
  }, [graph, statusOf, selectedId, interactive]);

  return (
    <div className="cap-graph" style={{ height }}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ padding: 0.3 }}
        minZoom={0.2}
        maxZoom={1.6}
        nodesDraggable={false}
        nodesConnectable={false}
        edgesFocusable={false}
        onNodeClick={(_, node) => onSelect?.(node.id)}
        proOptions={{ hideAttribution: false }}
      >
        {showControls && <Controls showInteractive={false} position="bottom-left" />}
        {showMiniMap && <MiniMap pannable zoomable position="bottom-right" ariaLabel="Machine graph minimap" />}
      </ReactFlow>
    </div>
  );
}
