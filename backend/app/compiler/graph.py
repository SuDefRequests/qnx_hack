"""Dependency graph construction, cycle detection and deterministic ordering.

Node order (the frozen contract shared with the generated C++ ``enum Node``):
components sorted alphabetically, then capabilities in topological order with
lexicographic tie-breaking. Edges always point prerequisite -> dependent.
"""

from __future__ import annotations

import heapq
from typing import Any, Dict, List, Optional, Sequence

from .spec import MachineSpec


def find_cycle(deps: Dict[str, Sequence[str]]) -> Optional[List[str]]:
    """Returns one dependency cycle (closed path) if any exists, else None."""
    WHITE, GREY, BLACK = 0, 1, 2
    colour = {n: WHITE for n in deps}
    stack: List[str] = []

    def visit(node: str) -> Optional[List[str]]:
        colour[node] = GREY
        stack.append(node)
        for dep in sorted(set(deps.get(node, ()))):
            if dep not in colour:
                continue
            if colour[dep] == GREY:
                start = stack.index(dep)
                return stack[start:] + [dep]
            if colour[dep] == WHITE:
                found = visit(dep)
                if found:
                    return found
        stack.pop()
        colour[node] = BLACK
        return None

    for node in sorted(deps):
        if colour[node] == WHITE:
            found = visit(node)
            if found:
                return found
    return None


def topological_order(nodes: Sequence[str], deps: Dict[str, Sequence[str]]) -> List[str]:
    """Kahn's algorithm, smallest identifier first among ready nodes.

    ``deps[n]`` lists prerequisites of ``n``. Raises ValueError on a cycle.
    """
    node_set = set(nodes)
    children: Dict[str, List[str]] = {n: [] for n in nodes}
    indegree: Dict[str, int] = {n: 0 for n in nodes}
    for child in nodes:
        for parent in sorted(set(deps.get(child, ()))):
            if parent in node_set:
                children[parent].append(child)
                indegree[child] += 1
    ready = [n for n in nodes if indegree[n] == 0]
    heapq.heapify(ready)
    order: List[str] = []
    while ready:
        n = heapq.heappop(ready)
        order.append(n)
        for child in children[n]:
            indegree[child] -= 1
            if indegree[child] == 0:
                heapq.heappush(ready, child)
    if len(order) != len(nodes):
        remaining = sorted(n for n in nodes if n not in order)
        raise ValueError("dependency cycle among: " + ", ".join(remaining))
    return order


class MachineGraph:
    """Indexed graph used by the compiler, evaluator, simulator and debugger."""

    def __init__(self, spec: MachineSpec, spec_hash: str):
        self.spec = spec
        self.spec_hash = spec_hash
        self.component_order: List[str] = sorted(spec.component_ids)
        cap_ids = spec.capability_ids
        cap_set = set(cap_ids)
        cap_deps = {c.id: [d for d in (*c.all_of, *c.any_of) if d in cap_set] for c in spec.capabilities}
        self.capability_order: List[str] = topological_order(sorted(cap_ids), cap_deps)
        self.node_order: List[str] = self.component_order + self.capability_order
        self.index: Dict[str, int] = {n: i for i, n in enumerate(self.node_order)}
        self.ncomp = len(self.component_order)
        self.ncap = len(self.capability_order)
        self.nnode = self.ncomp + self.ncap
        self.requires_index = self.index[spec.control.requires]

    def is_component(self, node_id: str) -> bool:
        return node_id in self.index and self.index[node_id] < self.ncomp

    def kind_of(self, node_id: str) -> str:
        return "component" if self.is_component(node_id) else "capability"

    def rule_text(self, cap_id: str) -> str:
        cap = self.spec.capability(cap_id)
        parts = []
        if cap.all_of:
            parts.append("all_of(" + ", ".join(sorted(cap.all_of)) + ")")
        if cap.any_of:
            parts.append("any_of(" + ", ".join(sorted(cap.any_of)) + ")")
        return f"{cap_id} := " + " AND ".join(parts)

    def edges(self) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        for cap_id in self.capability_order:
            cap = self.spec.capability(cap_id)
            for dep in sorted(cap.all_of):
                out.append({"id": f"{dep}->{cap_id}:all_of", "source": dep, "target": cap_id, "relation": "all_of"})
            for dep in sorted(cap.any_of):
                out.append({"id": f"{dep}->{cap_id}:any_of", "source": dep, "target": cap_id, "relation": "any_of"})
        return out

    def dependents(self, node_id: str) -> List[str]:
        return [e["target"] for e in self.edges() if e["source"] == node_id]

    def nodes(self) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        for node_id in self.node_order:
            i = self.index[node_id]
            if i < self.ncomp:
                comp = self.spec.component(node_id)
                entry: Dict[str, Any] = {
                    "id": node_id,
                    "label": node_id,
                    "kind": "component",
                    "index": i,
                    "componentKind": comp.kind,
                    "maxAgeTicks": comp.max_age_ticks,
                }
                if comp.description:
                    entry["description"] = comp.description
                if comp.config:
                    entry["config"] = dict(comp.config)
            else:
                cap = self.spec.capability(node_id)
                entry = {
                    "id": node_id,
                    "label": node_id,
                    "kind": "capability",
                    "index": i,
                    "allOf": sorted(cap.all_of),
                    "anyOf": sorted(cap.any_of),
                    "rule": self.rule_text(node_id),
                }
                if cap.description:
                    entry["description"] = cap.description
            out.append(entry)
        return out

    def to_frontend(self) -> Dict[str, Any]:
        """Shape of ``MachineGraph`` in ``studio/src/engine/spec.ts``."""
        return {
            "nodes": self.nodes(),
            "edges": self.edges(),
            "componentOrder": list(self.component_order),
            "topologicalOrder": list(self.node_order),
            "specHash": self.spec_hash,
            "requires": self.spec.control.requires,
        }

    def to_graph_json(self) -> Dict[str, Any]:
        """``graph.json`` artifact content (snake_case, stable)."""
        nodes = []
        for n in self.nodes():
            entry: Dict[str, Any] = {"id": n["id"], "type": n["kind"], "index": n["index"]}
            if n["kind"] == "component":
                entry["component_kind"] = n["componentKind"]
                entry["max_age_ticks"] = n["maxAgeTicks"]
            else:
                entry["all_of"] = n["allOf"]
                entry["any_of"] = n["anyOf"]
            nodes.append(entry)
        return {
            "schema_version": 1,
            "spec_hash": self.spec_hash,
            "machine": self.spec.machine,
            "component_order": self.component_order,
            "topological_order": self.node_order,
            "control": {"requires": self.spec.control.requires, "requires_index": self.requires_index},
            "nodes": nodes,
            "edges": [{"from": e["source"], "to": e["target"], "relation": e["relation"]} for e in self.edges()],
            "limits": {
                "max_components": 32,
                "max_capabilities": 32,
                "max_nodes": 64,
                "max_speed_mm_s": self.spec.control.max_speed_mm_s,
                "ipc_timeout_ms": self.spec.control.ipc_timeout_ms,
            },
        }
