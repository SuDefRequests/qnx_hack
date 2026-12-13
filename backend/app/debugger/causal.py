"""Dependency-based causal diagnosis from recorded evidence.

Nothing here is generated prose or guesswork: every node of the returned DAG
is a recorded event, and every explanation field is computed from the
recorded STEP input, the recorded guest output mask and the generated
dependency rule for the node. Missing evidence is reported as unknown.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from ..compiler.graph import MachineGraph
from ..policy.evaluator import CompiledPolicy

FAILURE_TYPES = ("controlled_stop", "transport_error", "capability_revoked", "component_unavailable")


def decode_mask(graph: MachineGraph, mask: Optional[str]) -> Dict[str, Any]:
    if mask is None:
        return {"mask": None, "binary": None, "available": [], "unavailable": list(graph.node_order)}
    m = int(mask)
    available = [n for i, n in enumerate(graph.node_order) if (m >> i) & 1]
    unavailable = [n for i, n in enumerate(graph.node_order) if not (m >> i) & 1]
    return {"mask": str(m), "binary": format(m, f"0{graph.nnode}b"), "available": available, "unavailable": unavailable}


class CausalAnalyzer:
    def __init__(self, graph: MachineGraph, events: List[Dict[str, Any]], inputs: List[Dict[str, Any]],
                 outputs: List[Dict[str, Any]], states: List[Dict[str, Any]]):
        self.graph = graph
        self.policy = CompiledPolicy(graph)
        self.events = events
        self.by_id = {e["event_id"]: e for e in events}
        self.inputs = {r["tick"]: r for r in inputs}
        self.outputs = {r["tick"]: r for r in outputs}
        self.states = {r["tick"]: r for r in states}

    # ------------------------------------------------------------------
    def failure_candidates(self) -> List[Dict[str, Any]]:
        requires = self.graph.spec.control.requires
        out = []
        for e in self.events:
            if e["type"] in ("controlled_stop", "transport_error") or (
                e["type"] == "capability_revoked" and e["node"] == requires
            ):
                out.append(e)
        return out

    def default_failure(self) -> Optional[Dict[str, Any]]:
        candidates = self.failure_candidates()
        for etype in ("controlled_stop", "transport_error", "capability_revoked"):
            for e in candidates:
                if e["type"] == etype:
                    return e
        return None

    # ------------------------------------------------------------------
    def component_evidence(self, comp: str, tick: int) -> Dict[str, Any]:
        i = self.graph.index[comp]
        inp = self.inputs.get(tick)
        if inp is None:
            return {"node": comp, "kind": "component", "known": False, "reason": "unknown (no recorded input at this tick)"}
        valid = bool((inp["valid_mask"] >> i) & 1)
        last = int(inp["last_tick"][i])
        max_age = self.policy.max_age[i]
        age = tick - last if last >= 0 else None
        out = self.outputs.get(tick)
        guest_ok = None
        if out and out.get("available_mask") is not None:
            guest_ok = bool((int(out["available_mask"]) >> i) & 1)
        return {
            "node": comp,
            "kind": "component",
            "known": True,
            "valid": valid,
            "last_sample_tick": last,
            "age_ticks": age,
            "max_age_ticks": max_age,
            "source": (inp.get("sources") or [None] * self.graph.ncomp)[i],
            "rule": f"{comp} := valid AND 0 <= last_tick <= tick AND tick - last_tick <= {max_age}",
            "rule_result": self.policy.component_ok(i, valid, last, tick),
            "guest_available": guest_ok,
            "reason": self.policy.component_reason(i, valid, last, tick),
        }

    def capability_evidence(self, cap: str, tick: int) -> Dict[str, Any]:
        spec_cap = self.graph.spec.capability(cap)
        out = self.outputs.get(tick)
        mask = int(out["available_mask"]) if out and out.get("available_mask") is not None else None

        def avail(node: str) -> Optional[bool]:
            return None if mask is None else bool((mask >> self.graph.index[node]) & 1)

        prereqs = []
        for relation, deps in (("all_of", spec_cap.all_of), ("any_of", spec_cap.any_of)):
            for d in sorted(deps):
                prereqs.append({"node": d, "relation": relation, "kind": self.graph.kind_of(d), "available": avail(d)})
        all_ok = all(p["available"] for p in prereqs if p["relation"] == "all_of") if mask is not None else None
        any_list = [p for p in prereqs if p["relation"] == "any_of"]
        any_ok = (not any_list or any(p["available"] for p in any_list)) if mask is not None else None
        failing = [p["node"] for p in prereqs if p["relation"] == "all_of" and p["available"] is False]
        if any_list and any_ok is False:
            failing += [p["node"] for p in any_list]
        return {
            "node": cap,
            "kind": "capability",
            "known": mask is not None,
            "rule": self.graph.rule_text(cap),
            "prerequisites": prereqs,
            "all_of_satisfied": all_ok,
            "any_of_satisfied": any_ok,
            "unavailable_prerequisites": failing,
            "guest_available": avail(cap),
        }

    def tick_evidence(self, tick: int) -> Dict[str, Any]:
        inp = self.inputs.get(tick)
        out = self.outputs.get(tick)
        reference = None
        consistent = None
        if inp is not None:
            ok, ref_mask = self.policy.evaluate(inp["valid_mask"], inp["last_tick"], tick)
            reference = str(ref_mask)
            if out and out.get("available_mask") is not None:
                consistent = int(out["available_mask"]) == ref_mask
        return {
            "tick": tick,
            "input": inp,
            "output": out,
            "state": self.states.get(tick),
            "output_mask": decode_mask(self.graph, out.get("available_mask") if out else None),
            "reference_mask": reference,
            "guest_matches_reference": consistent,
        }

    # ------------------------------------------------------------------
    def explain(self, event_id: Optional[int] = None) -> Dict[str, Any]:
        failure = self.by_id.get(event_id) if event_id is not None else self.default_failure()
        if failure is None:
            return {
                "failure_event_id": None, "failure": None, "nodes": [], "edges": [], "chain": [],
                "affected_components": [], "affected_capabilities": [], "unknown_evidence": [],
                "summary": "No failure event (controlled stop, transport error or required-capability revocation) was recorded.",
                "candidates": [],
            }
        visited: Dict[int, Dict[str, Any]] = {}
        edges: List[Dict[str, int]] = []
        unknown: List[Dict[str, Any]] = []
        order: List[int] = []

        def visit(eid: int) -> None:
            if eid in visited:
                return
            e = self.by_id.get(eid)
            if e is None:
                unknown.append({"event_id": eid, "reason": "referenced parent event not found in trace"})
                return
            visited[eid] = e
            for p in e["parent_event_ids"]:
                edges.append({"from": p, "to": eid})
                visit(p)
            order.append(eid)

        visit(failure["event_id"])

        nodes = []
        affected_components: List[str] = []
        affected_capabilities: List[str] = []
        for eid in order:
            e = visited[eid]
            tick = e["tick"]
            node_info: Dict[str, Any] = {"event": e, "tick": tick, "request_id": e["payload"].get("request_id")}
            if e["type"] in ("component_unavailable", "component_available") and self.graph.is_component(e["node"]):
                node_info["evidence"] = self.component_evidence(e["node"], tick)
                node_info["dependency_rule"] = node_info["evidence"]["rule"]
                if e["type"] == "component_unavailable" and e["node"] not in affected_components:
                    affected_components.append(e["node"])
            elif e["type"] in ("capability_revoked", "capability_restored") and e["node"] in self.graph.index:
                node_info["evidence"] = self.capability_evidence(e["node"], tick)
                node_info["dependency_rule"] = node_info["evidence"]["rule"]
                if e["type"] == "capability_revoked" and e["node"] not in affected_capabilities:
                    affected_capabilities.append(e["node"])
                for name in filter(None, str(e["payload"].get("unknown_evidence") or "").split(",")):
                    unknown.append({"event_id": eid, "node": name,
                                    "reason": f"{name} was unavailable but no transition event for it was recorded in this run"})
            elif e["type"] == "controlled_stop":
                node_info["evidence"] = {"command": {"from_mm_s": e["payload"].get("from_mm_s"), "to_mm_s": 0},
                                         "control_requires": self.graph.spec.control.requires,
                                         "fallback": self.graph.spec.control.fallback}
                node_info["dependency_rule"] = f"target := {self.graph.spec.control.requires} ? min(proposed, {self.graph.spec.control.max_speed_mm_s}) : 0"
                if not e["parent_event_ids"]:
                    unknown.append({"event_id": eid, "reason": "no recorded revocation or transport error precedes this stop"})
            elif e["type"] == "transport_error":
                node_info["evidence"] = {"status": e["payload"].get("status"), "error": e["payload"].get("error"),
                                         "code": e["payload"].get("code")}
                node_info["dependency_rule"] = "transport failure => no accepted reply => zero target, run stops advancing"
            elif e["type"] == "fault_injected":
                node_info["evidence"] = {"fault_id": e["payload"].get("fault_id"), "kind": e["payload"].get("kind"),
                                         "effect": e["payload"].get("effect")}
                node_info["dependency_rule"] = "host fault schedule (sample generator), not a policy rule"
            node_info["tick_evidence"] = self.tick_evidence(tick)
            nodes.append(node_info)

        chain = [visited[eid] for eid in order]
        summary = self._summary(failure, chain, unknown)
        return {
            "failure_event_id": failure["event_id"],
            "failure": failure,
            "tick": failure["tick"],
            "request_id": failure["payload"].get("request_id"),
            "nodes": nodes,
            "edges": edges,
            "chain": chain,
            "affected_components": affected_components,
            "affected_capabilities": affected_capabilities,
            "unknown_evidence": unknown,
            "failure_reason": failure["payload"].get("reason") or failure["payload"].get("status") or failure["type"],
            "summary": summary,
            "candidates": [{"event_id": c["event_id"], "tick": c["tick"], "type": c["type"], "node": c["node"]}
                           for c in self.failure_candidates()],
        }

    @staticmethod
    def _summary(failure: Dict[str, Any], chain: List[Dict[str, Any]], unknown: List[Dict[str, Any]]) -> str:
        """Deterministic sentence assembled from the chain's recorded facts."""
        parts = []
        for e in chain:
            p = e["payload"]
            if e["type"] == "fault_injected":
                parts.append(f"tick {e['tick']}: fault {p.get('kind')} injected on {e['node']} (event {e['event_id']})")
            elif e["type"] == "component_unavailable":
                age = p.get("age_ticks")
                parts.append(f"tick {e['tick']}: {e['node']} unavailable ({p.get('reason')}, age {age} > max {p.get('max_age_ticks')})"
                             if p.get("reason") == "stale_sample" else f"tick {e['tick']}: {e['node']} unavailable ({p.get('reason')})")
            elif e["type"] == "capability_revoked":
                parts.append(f"tick {e['tick']}: {e['node']} revoked by rule [{p.get('rule')}] because {p.get('unavailable_prerequisites') or 'unknown'} unavailable")
            elif e["type"] == "controlled_stop":
                parts.append(f"tick {e['tick']}: command {p.get('from_mm_s')} -> 0 mm/s ({p.get('reason')})")
            elif e["type"] == "transport_error":
                parts.append(f"tick {e['tick']}: transport error {p.get('status')}")
            elif e.get("source") == "hardware":
                what = e["type"].replace("_", " ")
                parts.append(f"tick {e['tick']}: robot reported {what}" + (f" ({p.get('affects')})" if p.get("affects") else ""))
        text = "; ".join(parts)
        if unknown:
            text += f". Unknown evidence: {len(unknown)} item(s)."
        return text
