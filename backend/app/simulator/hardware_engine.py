"""Hardware run engine: records a run executed by aion_controller on the robot.

The 20 ms loop runs on the QNX target. This engine does not step anything; it
receives one record per tick (inputs the controller sent to the supervisor,
the supervisor's decision, and the measured robot state), validates it and
writes the same trace files as a simulated run, deriving component,
capability and controller events with the shared RunEngine code. Hardware
events (e-stop, motor power, MCU link, watchdog) become causal evidence.

The host never commands motion: losing this process or its connection makes
the controller stop the robot (1 s host timeout).
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from ..compiler.graph import MachineGraph
from ..fault_injection.faults import FREEZE_KINDS, Fault, FaultValidationError, active_fault
from ..hardware.controller_client import (
    ControllerClient,
    ControllerError,
    ControllerUnavailable,
    Hello,
    TickRecord,
    parse_tick,
)
from ..recorder.trace import TraceWriteError
from ..runtime.evaluators import MODE_HW, MODE_HW_EMU, PolicyEvaluator, StepResult
from .engine import CHECKPOINT_EVERY, RunEngine, RunOutcome

SILENCE_LIMIT_S = 3.0
NEVER_TICK = 1 << 40

HW_EVENT_TYPES = {
    "estop_engaged", "estop_released", "motor_power_lost", "motor_power_restored", "mcu_link_lost",
    "mcu_link_restored", "mcu_watchdog", "motor_fault",
}
# which bound hardware channels each event takes away (causal evidence)
HW_EVENT_AFFECTS = {
    "estop_engaged": ("mcu.motor_power",),
    "motor_power_lost": ("mcu.motor_power",),
    "mcu_watchdog": ("mcu.motor",),
    "motor_fault": ("mcu.motor",),
    "mcu_link_lost": ("mcu.lidar", "mcu.encoders", "mcu.motor", "mcu.motor_power"),
}
HW_EVENT_RESTORES = {
    "estop_released": ("mcu.motor_power",),
    "motor_power_restored": ("mcu.motor_power",),
    "mcu_link_restored": ("mcu.lidar", "mcu.encoders", "mcu.motor", "mcu.motor_power"),
}
END_STATUS = {"COMPLETED", "STOPPED", "FAILED"}


class HardwareRun(PolicyEvaluator):
    """Run metadata for a controller session. Decisions are made on the robot, so step() is never used."""

    def __init__(self, client: ControllerClient, hello: Hello, graph: MachineGraph, bindings: Dict[str, str]):
        self.client = client
        self.hello = hello
        self.bindings = bindings
        self.mode = MODE_HW_EMU if hello.emulated else MODE_HW
        self.spec_hash = graph.spec_hash
        self.build_id = hello.build_id
        self.qnx = hello.platform == "qnx"
        self.eval_source = "guest_clock_monotonic" if self.qnx else "host_controller_build"
        self.ipc_measured = self.qnx

    def step(self, request_id, tick, valid_mask, last_ticks, proposed_mm_s) -> StepResult:  # pragma: no cover
        raise RuntimeError("hardware runs are evaluated on the robot")

    def close(self) -> None:
        pass  # the operator connection outlives the run

    def describe(self) -> Dict[str, Any]:
        return {"platform": self.hello.platform, "board": self.hello.board, "firmware": self.hello.firmware,
                "controller_build": self.hello.build_id, "bindings": self.bindings}


class HardwareRunEngine(RunEngine):
    def __init__(self, run_id, graph, hw: HardwareRun, recorder, schedule, state, max_ticks, stop_event, publish=None,
                 run_started_payload=None):
        super().__init__(run_id, graph, hw, recorder, schedule, state, max_ticks, stop_event, publish, 0.0,
                         run_started_payload)
        self.hw = hw
        self.client = hw.client
        self.live = True
        self.derived_source = "host_derived_from_guest"
        self.source_of = {comp: hw.bindings.get(comp, "") for comp in graph.component_order}
        self.hw_evidence: Dict[str, int] = {}
        self.goal_reached = False
        self.end_reason: Optional[str] = None
        self.failed_status: Optional[str] = None
        schedule.on_add = self._forward_fault
        schedule.on_remove = self._forward_cancel

    # ------------------------------------------------------------------
    def _forward_fault(self, f: Fault) -> None:
        effect = "freeze" if f.kind in FREEZE_KINDS else "invalid"
        try:
            self.client.fault(f.fault_id, self.graph.index[f.node], effect, f.start_tick, min(f.end_tick, NEVER_TICK))
        except ControllerError as exc:
            raise FaultValidationError(f"controller rejected the fault: {exc.reason}") from exc
        except ControllerUnavailable as exc:
            raise FaultValidationError(f"controller unavailable: {exc}") from exc

    def _forward_cancel(self, f: Fault) -> None:
        try:
            self.client.cancel(f.fault_id)
        except (ControllerError, ControllerUnavailable) as exc:
            raise FaultValidationError(f"controller could not cancel the fault: {exc}") from exc

    def _extra_parents(self, comp: str) -> List[int]:
        return [self.hw_evidence[comp]] if comp in self.hw_evidence else []

    # ------------------------------------------------------------------
    def run(self) -> RunOutcome:
        st = self.state
        status, error, trace_complete = "COMPLETED", None, True
        last_tick = st.tick
        stop_sent = False
        try:
            self._baseline()
            self.emit(st.tick, "host", "run_started", "run", [], {
                "mode": self.hw.mode, "goal_mm": st.goal_mm, "start_tick": st.tick, "start_x_mm": st.x_mm,
                "spec_hash": self.graph.spec_hash, "build_id": self.hw.build_id, **self.hw.describe(),
                **self.run_started_payload,
            })
            for f in sorted(self.schedule.snapshot(), key=lambda f: (f.start_tick, f.node)):
                self._forward_fault(f)
            self.client.start_heartbeat()
            self.client.run(self.max_ticks, st.goal_mm, self.spec.control.max_speed_mm_s)
            silence = 0.0
            while True:
                if self.stop_event.is_set() and not stop_sent:
                    stop_sent = True
                    try:
                        self.client.stop()
                    except (ControllerError, ControllerUnavailable):
                        pass
                line = self.client.next_stream(0.5)
                if line is None:
                    status, error = "FAILED", f"controller connection lost: {self.client.closed_reason}"
                    self._transport_failure(last_tick, "DISCONNECTED", error)
                    break
                if line == "":
                    silence += 0.5
                    if silence >= SILENCE_LIMIT_S:
                        status, error = "FAILED", "controller sent no records for 3 s"
                        self._transport_failure(last_tick, "TIMEOUT", error)
                        try:
                            self.client.stop()
                        except (ControllerError, ControllerUnavailable):
                            pass
                        break
                    continue
                silence = 0.0
                if line.startswith("T "):
                    rec = parse_tick(line, self.graph.ncomp)
                    if rec.tick != st.tick:
                        raise ControllerUnavailable(f"tick record {rec.tick} out of sequence (expected {st.tick})")
                    self._tick(rec)
                    last_tick = rec.tick
                elif line.startswith("HW "):
                    self._hardware_event(line)
                elif line.startswith("END "):
                    parts = line.split(" ")
                    if len(parts) != 4 or parts[1] not in END_STATUS:
                        raise ControllerUnavailable(f"malformed END line {line[:80]!r}")
                    status, self.end_reason = parts[1], parts[3]
                    if self.failed_status:
                        status = "FAILED"
                    if status == "FAILED":
                        error = f"controller ended the run: {self.end_reason}"
                    break
                # START lines carry no trace data
        except TraceWriteError as exc:
            status, error, trace_complete = "FAILED", f"trace write failed: {exc}", False
            self._safe_stop()
        except ControllerError as exc:
            status, error = "FAILED", f"controller refused the run: {exc.reason}"
        except (ControllerUnavailable, FaultValidationError) as exc:
            status, error = "FAILED", str(exc)
            self._safe_stop()
        except Exception as exc:  # recorded, never swallowed silently
            status, error = "FAILED", f"{type(exc).__name__}: {exc}"
            self._safe_stop()
        finally:
            self.client.stop_heartbeat()
        try:
            self.emit(last_tick, "host", "run_ended", "run", [], {
                "status": status, "goal_reached": self.goal_reached, "final_x_mm": st.x_mm, "error": error,
                "controller_reason": self.end_reason,
            })
            self.recorder.flush()
        except TraceWriteError as exc:
            trace_complete, status = False, "FAILED"
            error = error or f"trace write failed: {exc}"
        return RunOutcome(status, error, trace_complete, st, last_tick, self.goal_reached)

    def _safe_stop(self) -> None:
        try:
            self.client.stop()
        except (ControllerError, ControllerUnavailable):
            pass

    def _transport_failure(self, tick: int, status: str, error: str) -> None:
        terr = self.emit(tick, "host", "transport_error", "transport", [], {"status": status, "error": error})
        self.publish("error", {"tick": tick, "message": error, "transport_status": status})
        if self.state.prev_target_mm_s > 0:
            # the controller stops the robot itself when the host link is lost
            self.emit(tick, "host", "controlled_stop", self.spec.control.requires, [terr], {
                "from_mm_s": self.state.prev_target_mm_s, "to_mm_s": 0, "reason": "host_link_lost",
                "evidence": "controller_host_timeout",
            })

    # ------------------------------------------------------------------
    def _hardware_event(self, line: str) -> None:
        parts = line.split(" ")
        if len(parts) < 3 or not parts[1].lstrip("-").isdigit() or parts[2] not in HW_EVENT_TYPES:
            raise ControllerUnavailable(f"malformed hardware event {line[:80]!r}")
        tick, etype = int(parts[1]), parts[2]
        detail = {}
        for kv in parts[3:]:
            k, _, v = kv.partition("=")
            if k and v and k.isidentifier() and len(v) <= 32:
                detail[k] = int(v) if v.isdigit() else v
        affected = [c for c, src in self.source_of.items() if src in HW_EVENT_AFFECTS.get(etype, ())]
        restored = [c for c, src in self.source_of.items() if src in HW_EVENT_RESTORES.get(etype, ())]
        node = (affected or restored or ["mcu"])[0] if etype not in ("mcu_link_lost", "mcu_link_restored") else "mcu"
        eid = self.emit(tick, "hardware", etype, node, [], {**detail, "affects": ",".join(affected or restored)})
        for c in affected:
            self.hw_evidence[c] = eid
        for c in restored:
            self.hw_evidence.pop(c, None)

    def _tick(self, rec: TickRecord) -> None:
        st = self.state
        tick = rec.tick
        faults = self.schedule.begin_tick(tick)
        starting = [f for f in faults if f.start_tick == tick]
        if tick % CHECKPOINT_EVERY == 0 or starting:
            self._checkpoint(faults, "fault_boundary" if starting else "periodic")
        for f in sorted(starting, key=lambda f: (f.node, f.fault_id)):
            self.fault_events[f.fault_id] = self.emit(tick, "host", "fault_injected", f.node, [], {
                "fault_id": f.fault_id, "kind": f.kind, "effect": f.effect, "start_tick": f.start_tick,
                "end_tick": None if f.end_tick >= 10**9 else f.end_tick, "origin": f.origin, "applied_by": "controller",
            })
        for f in sorted((f for f in faults if f.end_tick == tick), key=lambda f: (f.node, f.fault_id)):
            parents = [self.fault_events[f.fault_id]] if f.fault_id in self.fault_events else []
            self.emit(tick, "host", "fault_cleared", f.node, parents, {"fault_id": f.fault_id, "kind": f.kind, "end_tick": f.end_tick})

        sources: List[str] = []
        active_by_comp: Dict[str, Fault] = {}
        for i, comp in enumerate(self.graph.component_order):
            bit = 1 << i
            f = active_fault(faults, comp, tick)
            if rec.frozen_mask & bit:
                sources.append("frozen")
            elif rec.invalid_mask & bit:
                sources.append("invalid")
            else:
                sources.append("live" if rec.link or self.source_of.get(comp) == "controller.planner" else "no_link")
            if f is not None and (rec.frozen_mask | rec.invalid_mask) & bit:
                active_by_comp[comp] = f
            st.valid[comp] = bool(rec.valid_mask & bit)
            st.last_tick[comp] = rec.last_ticks[i]
        st.planner = {"phase": rec.phase, "last_proposal_mm_s": rec.proposed_mm_s}
        st.next_request_id = rec.request_id + 1
        self.recorder.input({"tick": tick, "request_id": rec.request_id, "valid_mask": rec.valid_mask,
                             "last_tick": list(rec.last_ticks), "proposed_mm_s": rec.proposed_mm_s, "sources": sources})
        ok = rec.status == "OK"
        ipc = rec.ipc_ns if self.hw.qnx else None
        mask = rec.available_mask if ok else 0
        self.recorder.output({
            "tick": tick, "request_id": rec.request_id, "available_mask": str(mask) if ok else None,
            "target_mm_s": rec.target_mm_s if ok else 0, "reason": rec.reason if ok else None,
            "eval_ns": rec.eval_ns if ok else None, "ipc_ns": ipc,
            "transport_status": "OK" if ok else "GUEST_ERROR", "error_code": None,
            "error": None if ok else f"supervisor {rec.status}",
        })
        if ok:
            ok_now = {n: bool((mask >> i) & 1) for i, n in enumerate(self.graph.node_order)}
            self._component_events(tick, rec.request_id, ok_now, active_by_comp)
            self._capability_events(tick, rec.request_id, ok_now, mask)
            self._controller_events(tick, rec.request_id, rec.target_mm_s, rec.reason, rec.proposed_mm_s)
            st.prev_available = ok_now
        else:
            self.failed_status = rec.status
            terr = self.emit(tick, "host_derived_from_guest", "transport_error", "transport", [], {
                "request_id": rec.request_id, "status": "GUEST_ERROR", "error": f"supervisor {rec.status}",
            })
            if st.prev_target_mm_s > 0:
                self.emit(tick, "host_derived_from_guest", "controlled_stop", self.spec.control.requires, [terr], {
                    "from_mm_s": st.prev_target_mm_s, "to_mm_s": 0, "reason": "supervisor_error", "request_id": rec.request_id,
                })

        st.x_mm, st.v_mm_s = rec.x_mm, rec.v_mm_s
        ages = {c: (tick - st.last_tick[c]) if st.valid[c] and st.last_tick[c] >= 0 else None for c in self.graph.component_order}
        fault_label = None
        for comp in self.graph.component_order:
            if comp in active_by_comp:
                fault_label = active_by_comp[comp].label()
        self.recorder.state({
            "tick": tick, "x_mm": rec.x_mm, "v_mm_s": rec.v_mm_s, "goal_mm": st.goal_mm,
            "target_mm_s": rec.target_mm_s if ok else 0, "proposed_mm_s": rec.proposed_mm_s,
            "ages": ages, "valid": dict(st.valid), "last_tick": dict(st.last_tick), "fault": fault_label,
            "active_faults": sorted(f.fault_id for f in active_by_comp.values()), "planner_phase": rec.phase,
            "hardware": {"front_mm": rec.front_mm, "mcu_flags": rec.mcu_flags, "mcu_link": rec.link,
                         "loop_late_us": rec.jitter_us},
        })
        st.prev_target_mm_s = rec.target_mm_s if ok else 0
        if rec.x_mm >= st.goal_mm and not self.goal_reached:
            self.goal_reached = True
            self.emit(tick, "host_derived_from_guest", "goal_reached", "run", [], {"x_mm": rec.x_mm, "goal_mm": st.goal_mm})
        self.recorder.flush()
        self.publish("tick", {
            "tick": tick, "x_mm": rec.x_mm, "v_mm_s": rec.v_mm_s, "target_mm_s": rec.target_mm_s if ok else 0,
            "available_mask": str(mask), "reason": rec.reason if ok else None, "eval_ns": rec.eval_ns if ok else None,
            "ipc_ns": ipc, "mode": self.hw.mode, "front_mm": rec.front_mm, "mcu_flags": rec.mcu_flags,
        })
        st.tick = tick + 1
