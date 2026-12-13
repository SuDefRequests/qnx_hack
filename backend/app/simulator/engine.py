"""Deterministic run engine: samples -> faults -> planner -> policy -> plant.

Per logical tick:
  1. generate component samples      6. validate the response
  2. update component ages           7. advance the plant with the accepted target only
  3. apply scheduled faults          8. record the resulting state
  4. planner proposal                9. emit events (components, capabilities in
  5. send the request (evaluator)       topological order, then controller)
                                    10. publish telemetry

The engine is evaluator-agnostic: LIVE_QNX runs pass a QnxEvaluator and the
native guest decides; SIMULATED runs pass the labelled host evaluator.
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional

from ..compiler.graph import MachineGraph
from ..fault_injection.faults import (
    FREEZE_KINDS,
    Fault,
    FaultValidationError,
    active_fault,
    validate_schedule,
)
from ..policy.evaluator import CompiledPolicy
from ..recorder.trace import TraceRecorder, TraceWriteError
from ..runtime.evaluators import MODE_LIVE, PolicyEvaluator
from .plant import SimState, plant_step, planner_proposal

CHECKPOINT_EVERY = 50

Publish = Callable[[str, Dict[str, Any]], None]


class LiveSchedule:
    """Fault schedule that may be changed while a run executes (future ticks only)."""

    def __init__(self, faults: List[Fault], graph: MachineGraph, max_ticks: int):
        validate_schedule(faults, graph)
        self._lock = threading.Lock()
        # Hardware runs forward live changes to the robot; a rejection raises FaultValidationError.
        self.on_add: Optional[Callable[[Fault], None]] = None
        self.on_remove: Optional[Callable[[Fault], None]] = None
        self._faults = list(faults)
        self.graph = graph
        self.max_ticks = max_ticks
        self.current_tick = -1
        self.history: List[Dict[str, Any]] = [
            {"action": "scheduled", "at_tick": None, "fault": f.to_dict()} for f in faults
        ]

    def snapshot(self) -> List[Fault]:
        with self._lock:
            return list(self._faults)

    def begin_tick(self, tick: int) -> List[Fault]:
        with self._lock:
            self.current_tick = tick
            return list(self._faults)

    def add(self, fault: Fault) -> None:
        with self._lock:
            if fault.start_tick <= self.current_tick:
                raise FaultValidationError(
                    f"tick {fault.start_tick} is not in the future (run is at tick {self.current_tick})"
                )
            if fault.start_tick >= self.max_ticks:
                raise FaultValidationError(f"start_tick must be < max_ticks ({self.max_ticks})")
            validate_schedule(self._faults + [fault], self.graph)
            if self.on_add is not None:
                self.on_add(fault)
            self._faults.append(fault)
            self.history.append({"action": "added", "at_tick": self.current_tick, "fault": fault.to_dict()})

    def remove(self, fault_id: str) -> Fault:
        with self._lock:
            for f in self._faults:
                if f.fault_id == fault_id:
                    if f.start_tick <= self.current_tick:
                        raise FaultValidationError("fault already started; it cannot be cancelled retroactively")
                    if self.on_remove is not None:
                        self.on_remove(f)
                    self._faults.remove(f)
                    self.history.append({"action": "cancelled", "at_tick": self.current_tick, "fault": f.to_dict()})
                    return f
        raise KeyError(fault_id)


@dataclass
class RunOutcome:
    status: str  # COMPLETED | STOPPED | FAILED
    error: Optional[str]
    trace_complete: bool
    final_state: SimState
    last_tick: int
    goal_reached: bool


class RunEngine:
    def __init__(
        self,
        run_id: str,
        graph: MachineGraph,
        evaluator: PolicyEvaluator,
        recorder: TraceRecorder,
        schedule: LiveSchedule,
        state: SimState,
        max_ticks: int,
        stop_event: threading.Event,
        publish: Optional[Publish] = None,
        pace_s: float = 0.0,
        run_started_payload: Optional[Dict[str, Any]] = None,
    ):
        self.run_id = run_id
        self.graph = graph
        self.spec = graph.spec
        self.policy = CompiledPolicy(graph)
        self.evaluator = evaluator
        self.recorder = recorder
        self.schedule = schedule
        self.state = state
        self.max_ticks = max_ticks
        self.stop_event = stop_event
        self.publish = publish or (lambda _t, _p: None)
        self.pace_s = pace_s
        self.run_started_payload = run_started_payload or {}
        self.live = evaluator.mode == MODE_LIVE
        self.derived_source = "host_derived_from_guest" if self.live else "host"
        self.event_id = 0
        self.unavail_evidence: Dict[str, int] = {}
        self.avail_evidence: Dict[str, int] = {}
        self.fault_events: Dict[str, int] = {}
        self.last_revocation: Dict[str, int] = {}

    # ------------------------------------------------------------------
    def emit(self, tick: int, source: str, etype: str, node: str, parents: List[int], payload: Dict[str, Any]) -> int:
        self.event_id += 1
        record = {
            "event_id": self.event_id,
            "sequence": self.event_id,
            "run_id": self.run_id,
            "tick": tick,
            "source": source,
            "type": etype,
            "node": node,
            "parent_event_ids": sorted(set(parents)),
            "payload": payload,
        }
        self.recorder.event(record)
        self.publish("event", record)
        return self.event_id

    def _checkpoint(self, faults: List[Fault], reason: str) -> None:
        self.recorder.checkpoint(
            {
                "tick": self.state.tick,
                "reason": reason,
                "state": self.state.to_dict(),
                "fault_schedule": [f.to_dict() for f in faults],
                "next_event_id": self.event_id + 1,
            }
        )

    # ------------------------------------------------------------------
    def _baseline(self) -> None:
        """Availability at the start, so only genuine transitions become events."""
        if self.state.prev_available:
            return
        st = self.state
        valid_mask = sum(1 << i for i, c in enumerate(self.graph.component_order) if st.valid.get(c, False))
        last = [st.last_tick.get(c, -1) for c in self.graph.component_order]
        # First samples are taken at the first tick: evaluate as if fresh.
        fresh_last = [st.tick if v < 0 else v for v in last]
        ok, _mask = self.policy.evaluate(valid_mask, fresh_last, st.tick)
        st.prev_available = {n: ok[i] for i, n in enumerate(self.graph.node_order)}

    def run(self) -> RunOutcome:
        st = self.state
        status = "COMPLETED"
        error: Optional[str] = None
        trace_complete = True
        goal_reached = False
        last_tick = st.tick
        try:
            self._baseline()
            self.emit(st.tick, "host", "run_started", "run", [], {
                "mode": self.evaluator.mode,
                "goal_mm": st.goal_mm,
                "seed": st.seed,
                "start_tick": st.tick,
                "start_x_mm": st.x_mm,
                "spec_hash": self.graph.spec_hash,
                "build_id": self.evaluator.build_id,
                **self.run_started_payload,
            })
            # Faults already active at a restored checkpoint (forks): re-announce them
            # from the restored schedule so causal links stay within this run.
            for f in sorted(self.schedule.snapshot(), key=lambda f: (f.start_tick, f.node)):
                if f.start_tick < st.tick < f.end_tick:
                    self.fault_events[f.fault_id] = self.emit(st.tick, "host", "fault_injected", f.node, [], {
                        "fault_id": f.fault_id, "kind": f.kind, "effect": f.effect, "start_tick": f.start_tick,
                        "end_tick": None if f.end_tick >= 10**9 else f.end_tick, "origin": f.origin,
                        "restored_from_checkpoint": True,
                    })
            next_deadline = time.monotonic()
            while st.tick < self.max_ticks:
                if self.stop_event.is_set():
                    status = "STOPPED"
                    break
                tick = st.tick
                faults = self.schedule.begin_tick(tick)
                starting = [f for f in faults if f.start_tick == tick]
                if tick % CHECKPOINT_EVERY == 0 or starting:
                    self._checkpoint(faults, "fault_boundary" if starting else "periodic")

                # fault boundary events (host actions)
                for f in sorted(starting, key=lambda f: (f.node, f.fault_id)):
                    eid = self.emit(tick, "host", "fault_injected", f.node, [], {
                        "fault_id": f.fault_id, "kind": f.kind, "effect": f.effect,
                        "start_tick": f.start_tick,
                        "end_tick": None if f.end_tick >= 10**9 else f.end_tick,
                        "origin": f.origin,
                    })
                    self.fault_events[f.fault_id] = eid
                for f in sorted((f for f in faults if f.end_tick == tick), key=lambda f: (f.node, f.fault_id)):
                    parents = [self.fault_events[f.fault_id]] if f.fault_id in self.fault_events else []
                    self.emit(tick, "host", "fault_cleared", f.node, parents, {"fault_id": f.fault_id, "kind": f.kind, "end_tick": f.end_tick})

                # 1-3. component samples, ages, faults
                sources: List[str] = []
                active_by_comp: Dict[str, Fault] = {}
                for comp in self.graph.component_order:
                    f = active_fault(faults, comp, tick)
                    if f is None:
                        st.valid[comp] = True
                        st.last_tick[comp] = tick
                        sources.append("live")
                    elif f.kind in FREEZE_KINDS:
                        st.valid[comp] = True
                        sources.append("frozen")
                        active_by_comp[comp] = f
                    else:
                        st.valid[comp] = False
                        sources.append("invalid")
                        active_by_comp[comp] = f
                valid_mask = sum(1 << i for i, c in enumerate(self.graph.component_order) if st.valid[c])
                last = [st.last_tick[c] for c in self.graph.component_order]

                # 4. planner
                proposed, phase = planner_proposal(st.x_mm, st.goal_mm, self.spec.control.max_speed_mm_s)
                st.planner = {"phase": phase, "last_proposal_mm_s": proposed}

                # 5. request
                request_id = st.next_request_id
                st.next_request_id += 1
                self.recorder.input({
                    "tick": tick, "request_id": request_id, "valid_mask": valid_mask,
                    "last_tick": last, "proposed_mm_s": proposed, "sources": sources,
                })
                result = self.evaluator.step(request_id, tick, valid_mask, last, proposed)

                # 6. validate
                if result.ok and (result.request_id != request_id or result.tick != tick):
                    result = result.__class__(False, request_id, tick, None, 0, None, None, result.ipc_ns,
                                              "MALFORMED", None, "response does not match the request")
                if not result.ok:
                    self.recorder.output({
                        "tick": tick, "request_id": request_id, "available_mask": None, "target_mm_s": 0,
                        "reason": None, "eval_ns": None, "ipc_ns": result.ipc_ns,
                        "transport_status": result.transport_status, "error_code": result.error_code,
                        "error": result.error,
                    })
                    terr = self.emit(tick, "host", "transport_error", "transport", [], {
                        "request_id": request_id, "status": result.transport_status,
                        "code": result.error_code, "error": result.error,
                    })
                    if st.prev_target_mm_s > 0:
                        self.emit(tick, "host", "controlled_stop", self.spec.control.requires, [terr], {
                            "from_mm_s": st.prev_target_mm_s, "to_mm_s": 0, "reason": "transport_error",
                            "request_id": request_id,
                        })
                    status = "FAILED"
                    error = f"guest communication failed at tick {tick}: {result.error}"
                    self.publish("error", {"tick": tick, "message": error, "transport_status": result.transport_status})
                    last_tick = tick
                    break

                mask = int(result.available_mask or 0)
                self.recorder.output({
                    "tick": tick, "request_id": request_id, "available_mask": str(mask),
                    "target_mm_s": result.target_mm_s, "reason": result.reason,
                    "eval_ns": result.eval_ns, "ipc_ns": result.ipc_ns,
                    "transport_status": "OK", "error_code": None, "error": None,
                })

                # 7. plant (accepted target only)
                x, v = plant_step(st.x_mm, st.v_mm_s, result.target_mm_s, st.goal_mm, self.spec.step_ms)

                # 9. events
                ok_now = {n: bool((mask >> i) & 1) for i, n in enumerate(self.graph.node_order)}
                self._component_events(tick, request_id, ok_now, active_by_comp)
                self._capability_events(tick, request_id, ok_now, mask)
                self._controller_events(tick, request_id, result.target_mm_s, result.reason, proposed)

                # 8. state
                st.x_mm, st.v_mm_s = x, v
                ages = {c: (tick - st.last_tick[c]) if st.valid[c] and st.last_tick[c] >= 0 else None
                        for c in self.graph.component_order}
                fault_label = None
                for comp in self.graph.component_order:
                    if comp in active_by_comp:
                        fault_label = active_by_comp[comp].label()
                state_record = {
                    "tick": tick, "x_mm": x, "v_mm_s": v, "goal_mm": st.goal_mm,
                    "target_mm_s": result.target_mm_s, "proposed_mm_s": proposed,
                    "ages": ages, "valid": dict(st.valid), "last_tick": dict(st.last_tick),
                    "fault": fault_label,
                    "active_faults": sorted(f.fault_id for f in active_by_comp.values()),
                    "planner_phase": phase,
                }
                self.recorder.state(state_record)
                st.prev_available = ok_now
                st.prev_target_mm_s = result.target_mm_s
                last_tick = tick

                if x >= st.goal_mm:
                    goal_reached = True
                    self.emit(tick, "host", "goal_reached", "run", [], {"x_mm": x, "goal_mm": st.goal_mm})

                # 10. telemetry
                self.recorder.flush()
                self.publish("tick", {
                    "tick": tick, "x_mm": x, "v_mm_s": v, "target_mm_s": result.target_mm_s,
                    "available_mask": str(mask), "reason": result.reason,
                    "eval_ns": result.eval_ns, "ipc_ns": result.ipc_ns, "mode": self.evaluator.mode,
                })
                st.tick += 1
                if goal_reached:
                    break
                if self.pace_s > 0:
                    next_deadline += self.pace_s
                    delay = next_deadline - time.monotonic()
                    if delay > 0:
                        self.stop_event.wait(delay)
        except TraceWriteError as exc:
            status = "FAILED"
            error = f"trace write failed: {exc}"
            trace_complete = False
        except Exception as exc:  # recorded, never swallowed silently
            status = "FAILED"
            error = f"{type(exc).__name__}: {exc}"
        try:
            self.emit(last_tick, "host", "run_ended", "run", [], {
                "status": status, "goal_reached": goal_reached, "final_x_mm": st.x_mm, "error": error,
            })
            self.recorder.flush()
        except TraceWriteError as exc:
            trace_complete = False
            error = error or f"trace write failed: {exc}"
            status = "FAILED"
        return RunOutcome(status, error, trace_complete, st, last_tick, goal_reached)

    # ------------------------------------------------------------------
    def _extra_parents(self, comp: str) -> List[int]:
        """Additional causal evidence for a component becoming unavailable (hardware runs)."""
        return []

    def _component_events(self, tick: int, request_id: int, ok_now: Dict[str, bool], active: Dict[str, Fault]) -> None:
        st = self.state
        for i, comp in enumerate(self.graph.component_order):
            was = st.prev_available.get(comp)
            now = ok_now[comp]
            if was is None or was == now:
                continue
            if not now:
                parents = []
                f = active.get(comp)
                if f is not None and f.fault_id in self.fault_events:
                    parents.append(self.fault_events[f.fault_id])
                parents += self._extra_parents(comp)
                last = st.last_tick[comp]
                eid = self.emit(tick, self.derived_source, "component_unavailable", comp, parents, {
                    "reason": self.policy.component_reason(i, st.valid[comp], last, tick),
                    "age_ticks": (tick - last) if last >= 0 else None,
                    "max_age_ticks": self.policy.max_age[i],
                    "last_sample_tick": last,
                    "valid": st.valid[comp],
                    "request_id": request_id,
                    "evidence": "guest_mask" if self.live else "host_reference_mask",
                })
                self.unavail_evidence[comp] = eid
            else:
                parents = [self.unavail_evidence[comp]] if comp in self.unavail_evidence else []
                eid = self.emit(tick, self.derived_source, "component_available", comp, parents, {
                    "age_ticks": tick - st.last_tick[comp], "request_id": request_id,
                })
                self.avail_evidence[comp] = eid

    def _capability_events(self, tick: int, request_id: int, ok_now: Dict[str, bool], mask: int) -> None:
        st = self.state
        for cap_id in self.graph.capability_order:
            was = st.prev_available.get(cap_id)
            now = ok_now[cap_id]
            if was is None or was == now:
                continue
            cap = self.spec.capability(cap_id)
            rule = self.graph.rule_text(cap_id)
            if not now:
                contributors = [d for d in sorted(cap.all_of) if not ok_now[d]]
                if cap.any_of and not any(ok_now[d] for d in cap.any_of):
                    contributors += sorted(cap.any_of)
                parents = [self.unavail_evidence[d] for d in contributors if d in self.unavail_evidence]
                unknown = [d for d in contributors if d not in self.unavail_evidence]
                eid = self.emit(tick, self.derived_source, "capability_revoked", cap_id, parents, {
                    "available": False,
                    "rule": rule,
                    "reason": "dependency_unavailable" if contributors else "unknown",
                    "unavailable_prerequisites": ",".join(contributors),
                    "unknown_evidence": ",".join(unknown),
                    "request_id": request_id,
                    "available_mask": str(mask),
                })
                self.unavail_evidence[cap_id] = eid
                self.last_revocation[cap_id] = eid
            else:
                restored = [d for d in (*cap.all_of, *cap.any_of) if ok_now[d] and not st.prev_available.get(d, True)]
                parents = [self.avail_evidence[d] for d in restored if d in self.avail_evidence]
                if cap_id in self.last_revocation:
                    parents.append(self.last_revocation[cap_id])
                eid = self.emit(tick, self.derived_source, "capability_restored", cap_id, parents, {
                    "available": True,
                    "rule": rule,
                    "reason": "dependencies_available",
                    "restored_prerequisites": ",".join(sorted(restored)),
                    "request_id": request_id,
                    "available_mask": str(mask),
                })
                self.avail_evidence[cap_id] = eid

    def _controller_events(self, tick: int, request_id: int, target: int, reason: Optional[int], proposed: int) -> None:
        st = self.state
        requires = self.spec.control.requires
        if st.prev_target_mm_s > 0 and target == 0 and reason == 1:
            parent = self.last_revocation.get(requires)
            self.emit(tick, self.derived_source, "controlled_stop", requires, [parent] if parent else [], {
                "from_mm_s": st.prev_target_mm_s,
                "to_mm_s": 0,
                "reason": "capability_unavailable",
                "evidence": "capability_revoked" if parent else "unknown",
                "request_id": request_id,
            })
        elif st.prev_target_mm_s == 0 and target > 0 and st.tick > 0 and requires in self.avail_evidence and reason == 0:
            self.emit(tick, self.derived_source, "command_restored", requires, [self.avail_evidence[requires]], {
                "from_mm_s": 0, "to_mm_s": target, "request_id": request_id,
            })
        if reason == 0 and target < proposed:
            self.emit(tick, self.derived_source, "command_limited", requires, [], {
                "proposed_mm_s": proposed, "target_mm_s": target, "limit_mm_s": self.spec.control.max_speed_mm_s,
                "request_id": request_id,
            })
