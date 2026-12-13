"""Recorded-input replay.

Re-sends the *recorded* STEP requests (same request ids, ticks, masks,
last-sample ticks and proposals) to an evaluator matching the original run
(the same QNX build for LIVE_QNX runs), re-advances the plant from the
original initial state using the replayed targets, and compares the
normalized tuple

    (tick, available_mask, target_mm_s, reason, x_mm, v_mm_s)

Run ids, wall-clock times, eval_ns and ipc_ns are excluded. This reproduces
policy decisions and plant evolution for identical inputs; it does not claim
to reproduce scheduler timing.

For physical (hardware) runs the plant is the real robot and cannot be
re-stepped: the recorded x/v are carried over and only the policy decision
(tick, mask, target, reason) is compared - a conformance check of the guest's
decisions against the reference policy for the exact recorded inputs.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Tuple

from ..compiler.graph import MachineGraph
from ..recorder.trace import TraceRecorder, TraceWriteError
from ..runtime.evaluators import PolicyEvaluator
from ..simulator.plant import SimState, plant_step

MAX_MISMATCH_DETAILS = 50
Tuple6 = Tuple[int, Optional[str], int, Optional[int], int, int]


def normalized(output: Dict[str, Any], state: Optional[Dict[str, Any]]) -> Tuple6:
    return (
        int(output["tick"]),
        None if output.get("available_mask") is None else str(output["available_mask"]),
        int(output.get("target_mm_s") or 0),
        output.get("reason"),
        int(state["x_mm"]) if state else -1,
        int(state["v_mm_s"]) if state else -1,
    )


@dataclass
class ReplaySummary:
    total_ticks: int = 0
    matching_ticks: int = 0
    mismatching_ticks: int = 0
    first_mismatch_tick: Optional[int] = None
    transport_errors: int = 0
    skipped_ticks: int = 0
    status: str = "COMPLETED"
    error: Optional[str] = None
    mismatches: List[Dict[str, Any]] = field(default_factory=list)
    compared_fields: List[str] = field(default_factory=lambda: ["tick", "available_mask", "target_mm_s", "reason", "x_mm", "v_mm_s"])

    @property
    def mismatch_pct(self) -> float:
        return round(100.0 * self.mismatching_ticks / self.total_ticks, 3) if self.total_ticks else 0.0

    def to_dict(self) -> Dict[str, Any]:
        return {
            "total_ticks": self.total_ticks,
            "matching_ticks": self.matching_ticks,
            "mismatching_ticks": self.mismatching_ticks,
            "mismatch_pct": self.mismatch_pct,
            "first_mismatch_tick": self.first_mismatch_tick,
            "transport_errors": self.transport_errors,
            "skipped_ticks": self.skipped_ticks,
            "status": self.status,
            "error": self.error,
            "mismatches": self.mismatches,
            "compared_fields": list(self.compared_fields),
            "excluded_fields": ["run_id", "wall_clock", "eval_ns", "ipc_ns", "host_timestamps"],
        }


class ReplayEngine:
    def __init__(
        self,
        run_id: str,
        source_run_id: str,
        graph: MachineGraph,
        evaluator: PolicyEvaluator,
        recorder: TraceRecorder,
        initial: SimState,
        inputs: List[Dict[str, Any]],
        outputs: List[Dict[str, Any]],
        states: List[Dict[str, Any]],
        stop_event: threading.Event,
        publish: Optional[Callable[[str, Dict[str, Any]], None]] = None,
        physical_plant: bool = False,
    ):
        self.run_id = run_id
        self.source_run_id = source_run_id
        self.graph = graph
        self.evaluator = evaluator
        self.recorder = recorder
        self.state = initial
        self.inputs = inputs
        self.outputs = outputs
        self.states_by_tick = {s["tick"]: s for s in states}
        self.stop_event = stop_event
        self.publish = publish or (lambda _t, _p: None)
        self.event_id = 0
        self.summary = ReplaySummary()
        self.physical_plant = physical_plant
        if physical_plant:
            self.summary.compared_fields = ["tick", "available_mask", "target_mm_s", "reason"]

    def emit(self, tick: int, etype: str, node: str, payload: Dict[str, Any], parents: Optional[List[int]] = None) -> int:
        self.event_id += 1
        rec = {"event_id": self.event_id, "sequence": self.event_id, "run_id": self.run_id, "tick": tick, "source": "host",
               "type": etype, "node": node, "parent_event_ids": parents or [], "payload": payload}
        self.recorder.event(rec)
        self.publish("event", rec)
        return self.event_id

    def run(self) -> ReplaySummary:
        s = self.summary
        st = self.state
        first_tick = self.inputs[0]["tick"] if self.inputs else st.tick
        try:
            self.emit(first_tick, "run_started", "run", {"mode": self.evaluator.mode, "replay_of": self.source_run_id,
                                                         "recorded_requests": len(self.inputs)})
            last_tick = first_tick
            for inp, out in zip(self.inputs, self.outputs):
                if self.stop_event.is_set():
                    s.status = "STOPPED"
                    break
                tick = inp["tick"]
                last_tick = tick
                if out.get("transport_status") != "OK":
                    # the original request never received an accepted reply
                    s.skipped_ticks += 1
                    continue
                self.recorder.input(dict(inp))
                res = self.evaluator.step(inp["request_id"], tick, inp["valid_mask"], inp["last_tick"], inp["proposed_mm_s"])
                if not res.ok:
                    s.transport_errors += 1
                    self.recorder.output({"tick": tick, "request_id": inp["request_id"], "available_mask": None,
                                          "target_mm_s": 0, "reason": None, "eval_ns": None, "ipc_ns": res.ipc_ns,
                                          "transport_status": res.transport_status, "error_code": res.error_code,
                                          "error": res.error})
                    self.emit(tick, "transport_error", "transport", {"status": res.transport_status, "error": res.error,
                                                                     "request_id": inp["request_id"]})
                    s.status = "FAILED"
                    s.error = f"replay transport failure at tick {tick}: {res.error}"
                    break
                mask = int(res.available_mask or 0)
                self.recorder.output({"tick": tick, "request_id": inp["request_id"], "available_mask": str(mask),
                                      "target_mm_s": res.target_mm_s, "reason": res.reason, "eval_ns": res.eval_ns,
                                      "ipc_ns": res.ipc_ns, "transport_status": "OK", "error_code": None, "error": None})
                recorded_state = self.states_by_tick.get(tick)
                if self.physical_plant and recorded_state is not None:
                    x, v = int(recorded_state["x_mm"]), int(recorded_state["v_mm_s"])
                else:
                    x, v = plant_step(st.x_mm, st.v_mm_s, res.target_mm_s, st.goal_mm, self.graph.spec.step_ms)
                st.x_mm, st.v_mm_s = x, v
                state_rec = {"tick": tick, "x_mm": x, "v_mm_s": v, "goal_mm": st.goal_mm, "target_mm_s": res.target_mm_s,
                             "proposed_mm_s": inp["proposed_mm_s"], "ages": {}, "valid": {}, "last_tick": {},
                             "fault": None, "active_faults": [], "planner_phase": None}
                for i, comp in enumerate(self.graph.component_order):
                    valid = bool((inp["valid_mask"] >> i) & 1)
                    last = inp["last_tick"][i]
                    state_rec["valid"][comp] = valid
                    state_rec["last_tick"][comp] = last
                    state_rec["ages"][comp] = tick - last if valid and last >= 0 else None
                self.recorder.state(state_rec)

                expected = normalized(out, self.states_by_tick.get(tick))
                actual = normalized({"tick": tick, "available_mask": str(mask), "target_mm_s": res.target_mm_s,
                                     "reason": res.reason}, state_rec)
                s.total_ticks += 1
                if expected == actual:
                    s.matching_ticks += 1
                else:
                    s.mismatching_ticks += 1
                    if s.first_mismatch_tick is None:
                        s.first_mismatch_tick = tick
                    fields = ["tick", "available_mask", "target_mm_s", "reason", "x_mm", "v_mm_s"]
                    diff = [f for f, a, b in zip(fields, expected, actual) if a != b]
                    if len(s.mismatches) < MAX_MISMATCH_DETAILS:
                        s.mismatches.append({"tick": tick, "fields": diff, "recorded": list(expected), "replayed": list(actual)})
                    self.emit(tick, "replay_mismatch", "run", {"fields": ",".join(diff), "request_id": inp["request_id"]})
                self.recorder.flush()
            self.emit(last_tick, "run_ended", "run", {"status": s.status, "matching_ticks": s.matching_ticks,
                                                      "mismatching_ticks": s.mismatching_ticks})
            self.recorder.flush()
        except TraceWriteError as exc:
            s.status = "FAILED"
            s.error = f"trace write failed: {exc}"
        except Exception as exc:
            s.status = "FAILED"
            s.error = f"{type(exc).__name__}: {exc}"
        return s
