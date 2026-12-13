"""Fault schedules: validation, presets (E01-E05) and per-tick application.

A fault acts on the *sample generator* of one component, never on the policy:

* freeze kinds (``dropout``, ``stale``, ``delay``) stop the component from
  producing new samples, so its last-sample tick stays at ``start_tick - 1``
  and its age grows until the generated policy revokes it;
* invalid kinds (``unavailable``, ``invalid``) mark the component's sample as
  invalid immediately.

Windows are half-open: the fault is active for ``start_tick <= tick < end_tick``.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field, replace
from typing import Any, Dict, Iterable, List, Optional, Sequence

from ..compiler.graph import MachineGraph

FREEZE_KINDS = ("dropout", "stale", "delay")
INVALID_KINDS = ("unavailable", "invalid")
FAULT_KINDS = FREEZE_KINDS + INVALID_KINDS
NEVER = 10**9


class FaultValidationError(ValueError):
    pass


@dataclass(frozen=True)
class Fault:
    fault_id: str
    node: str
    kind: str
    start_tick: int
    end_tick: int  # exclusive; NEVER = until the run ends
    params: Dict[str, Any] = field(default_factory=dict)
    origin: str = "scheduled"  # scheduled | injected_live | fork_patch

    @property
    def effect(self) -> str:
        return "freeze" if self.kind in FREEZE_KINDS else "invalid"

    def active_at(self, tick: int) -> bool:
        return self.start_tick <= tick < self.end_tick

    def label(self) -> str:
        return f"{self.node}:{self.kind}"

    def to_dict(self) -> Dict[str, Any]:
        return {
            "fault_id": self.fault_id,
            "node": self.node,
            "kind": self.kind,
            "effect": self.effect,
            "start_tick": self.start_tick,
            "end_tick": self.end_tick,
            "duration_ticks": None if self.end_tick >= NEVER else self.end_tick - self.start_tick,
            "params": dict(self.params),
            "origin": self.origin,
        }

    @staticmethod
    def from_dict(d: Dict[str, Any]) -> "Fault":
        return Fault(
            fault_id=str(d["fault_id"]),
            node=str(d["node"]),
            kind=str(d["kind"]),
            start_tick=int(d["start_tick"]),
            end_tick=int(d["end_tick"]),
            params=dict(d.get("params") or {}),
            origin=str(d.get("origin", "scheduled")),
        )

    def to_frontend(self) -> Dict[str, Any]:
        return {
            "faultId": self.fault_id,
            "node": self.node,
            "kind": self.kind,
            "startTick": self.start_tick,
            "endTick": self.end_tick,
            "params": dict(self.params),
            "origin": self.origin,
        }


def new_fault_id() -> str:
    return "f-" + uuid.uuid4().hex[:10]


def make_fault(
    graph: MachineGraph,
    node: str,
    kind: str,
    start_tick: int,
    end_tick: Optional[int] = None,
    duration_ticks: Optional[int] = None,
    params: Optional[Dict[str, Any]] = None,
    max_ticks: int = 100000,
    origin: str = "scheduled",
    fault_id: Optional[str] = None,
) -> Fault:
    if node not in graph.index or not graph.is_component(node):
        raise FaultValidationError(f'unknown component "{node}" (faults target components)')
    if kind not in FAULT_KINDS:
        raise FaultValidationError(f'unsupported fault kind "{kind}"; expected one of {", ".join(FAULT_KINDS)}')
    if not isinstance(start_tick, int) or start_tick < 1:
        raise FaultValidationError("start_tick must be an integer >= 1")
    if start_tick >= max_ticks:
        raise FaultValidationError(f"start_tick must be < max_ticks ({max_ticks})")
    if end_tick is not None and duration_ticks is not None and end_tick != start_tick + duration_ticks:
        raise FaultValidationError("end_tick and duration_ticks disagree")
    if end_tick is None and duration_ticks is not None:
        end_tick = start_tick + duration_ticks
    if end_tick is None:
        end_tick = NEVER
    if end_tick <= start_tick:
        raise FaultValidationError("end_tick must be greater than start_tick")
    clean_params: Dict[str, Any] = {}
    for k, v in (params or {}).items():
        if not isinstance(k, str) or len(k) > 32 or not (isinstance(v, (int, str, bool)) and len(str(v)) <= 64):
            raise FaultValidationError("fault params must be short scalar values")
        clean_params[k] = v
    return Fault(fault_id or new_fault_id(), node, kind, start_tick, end_tick, clean_params, origin)


def validate_schedule(faults: Sequence[Fault], graph: MachineGraph) -> None:
    ids = set()
    for f in faults:
        if f.fault_id in ids:
            raise FaultValidationError(f"duplicate fault id {f.fault_id}")
        ids.add(f.fault_id)
        if not graph.is_component(f.node):
            raise FaultValidationError(f'unknown component "{f.node}"')
        if f.kind not in FAULT_KINDS:
            raise FaultValidationError(f'unsupported fault kind "{f.kind}"')
        if f.end_tick <= f.start_tick or f.start_tick < 1:
            raise FaultValidationError(f"fault {f.fault_id} has an invalid window")
    by_node: Dict[str, List[Fault]] = {}
    for f in faults:
        by_node.setdefault(f.node, []).append(f)
    for node, items in by_node.items():
        items.sort(key=lambda f: f.start_tick)
        for a, b in zip(items, items[1:]):
            if b.start_tick < a.end_tick:
                raise FaultValidationError(
                    f'faults {a.fault_id} and {b.fault_id} overlap on "{node}" '
                    f"([{a.start_tick},{a.end_tick}) and [{b.start_tick},{b.end_tick}))"
                )


def active_fault(faults: Iterable[Fault], node: str, tick: int) -> Optional[Fault]:
    for f in faults:
        if f.node == node and f.active_at(tick):
            return f
    return None


# --------------------------------------------------------------------------
# Presets: the handbook experiments. Expected revocation ticks follow from the
# machine's max_age_ticks (freeze at 199 -> revoked when age > max_age).
# --------------------------------------------------------------------------

SCENARIOS: Dict[str, Dict[str, Any]] = {
    "E01": {"label": "E01 nominal operation", "faults": []},
    "E02": {"label": "E02 LiDAR dropout", "faults": [{"node": "lidar", "kind": "dropout", "start_tick": 200}]},
    "E03": {"label": "E03 IMU stale", "faults": [{"node": "imu", "kind": "stale", "start_tick": 200}]},
    "E04": {"label": "E04 motor unavailable", "faults": [{"node": "motor", "kind": "unavailable", "start_tick": 200}]},
    "E05": {"label": "E05 planner delay", "faults": [{"node": "planner", "kind": "delay", "start_tick": 200}]},
}


def scenario_faults(scenario: str, graph: MachineGraph, max_ticks: int) -> List[Fault]:
    preset = SCENARIOS.get(scenario)
    if preset is None:
        raise FaultValidationError(f"unknown scenario {scenario}; expected one of {', '.join(SCENARIOS)} or CUSTOM")
    out = []
    for f in preset["faults"]:
        if not graph.is_component(f["node"]):
            raise FaultValidationError(f'scenario {scenario} needs component "{f["node"]}", which this machine does not declare')
        out.append(make_fault(graph, f["node"], f["kind"], f["start_tick"], f.get("end_tick"), max_ticks=max_ticks))
    return out


def schedule_to_dicts(faults: Sequence[Fault]) -> List[Dict[str, Any]]:
    return [f.to_dict() for f in sorted(faults, key=lambda f: (f.start_tick, f.node, f.fault_id))]


def schedule_from_dicts(items: Sequence[Dict[str, Any]]) -> List[Fault]:
    return [Fault.from_dict(d) for d in items]


def with_end(fault: Fault, end_tick: int) -> Fault:
    return replace(fault, end_tick=end_tick)
