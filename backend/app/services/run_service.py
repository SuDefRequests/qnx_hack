"""Run orchestration: lifecycle, faults, replay, counterfactual forks.

One active run at a time (runs, replays and forks share the slot). Execution
happens on a worker thread so blocking TCP I/O never touches the event loop.
State machine: CREATED -> RUNNING -> COMPLETED | STOPPED | FAILED.
"""

from __future__ import annotations

import io
import json
import logging
import threading
import uuid
import zipfile
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional

from ..compiler.graph import MachineGraph
from ..config import Settings
from ..debugger.causal import CausalAnalyzer
from ..errors import BadRequest, Conflict, GuestUnavailable, NotFound, ValidationFailed
from ..experiments.compare import compare_runs
from ..fault_injection.faults import (
    NEVER,
    SCENARIOS,
    Fault,
    FaultValidationError,
    make_fault,
    schedule_from_dicts,
    schedule_to_dicts,
    scenario_faults,
    validate_schedule,
)
from ..recorder.metrics import compute_metrics
from ..recorder.trace import TraceNotFound, TraceReader, TraceRecorder, TraceWriteError
from ..replay.replay import ReplayEngine
from ..repositories import experiments as exp_repo
from ..repositories import runs as run_repo
from ..runtime.evaluators import (
    HARDWARE_MODES,
    MODE_HW,
    MODE_LIVE,
    MODE_SIM,
    PolicyEvaluator,
    QnxEvaluator,
    SimulatedEvaluator,
)
from ..runtime.qnx_client import TransportError
from ..runtime.wire import ProtocolError
from ..simulator.engine import LiveSchedule, RunEngine
from ..simulator.hardware_engine import HardwareRun, HardwareRunEngine
from ..simulator.plant import DEFAULT_GOAL_MM, MAX_TICKS, SimState
from . import views
from .machine_service import MachineService
from .runtime_service import RuntimeService
from .telemetry import TelemetryHub

log = logging.getLogger("aion.runs")
DISCLAIMERS = {
    MODE_SIM: "Simulated plant; not a certified safety or hard real-time result.",
    MODE_LIVE: "Native QNX policy evaluation; plant is simulated; not safety certified.",
    "HARDWARE": "Physical robot: policy evaluated by the QNX supervisor on the robot; state measured by the "
                "robot's sensors. Engineering record, not a safety certification.",
    "HARDWARE_EMULATED": "Bench run: the real controller code against the emulated rover and/or a host build. "
                         "Not a physical or QNX result.",
}
MAX_TICKS_LIMIT = 5000


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class ActiveRun:
    run_id: str
    kind: str
    thread: threading.Thread
    stop_event: threading.Event
    schedule: Optional[LiveSchedule] = None
    done: threading.Event = field(default_factory=threading.Event)
    current_tick: int = 0


class RunService:
    def __init__(self, settings: Settings, machine: MachineService, runtime: RuntimeService, telemetry: TelemetryHub,
                 hardware: Optional[Any] = None):
        self.settings = settings
        self.hardware = hardware
        self.machine = machine
        self.runtime = runtime
        self.telemetry = telemetry
        self._lock = threading.Lock()
        self.active: Optional[ActiveRun] = None

    # ------------------------------------------------------------------
    # helpers
    # ------------------------------------------------------------------
    def reader(self, run_id: str) -> TraceReader:
        try:
            return TraceReader(self.settings.runs_dir, run_id)
        except TraceNotFound as exc:
            raise NotFound(f"run {run_id} not found") from exc

    def _publish(self, run_id: str) -> Callable[[str, Dict[str, Any]], None]:
        def publish(msg_type: str, payload: Dict[str, Any]) -> None:
            self.telemetry.publish(msg_type, payload, run_id=run_id)
        return publish

    def _evaluator(self, mode: str, graph: MachineGraph, build_id: Optional[str] = None) -> PolicyEvaluator:
        if mode == MODE_SIM:
            return SimulatedEvaluator(graph)
        if mode == MODE_HW:
            if self.hardware is None:
                raise GuestUnavailable("hardware support is not enabled")
            return self.hardware.session(graph)
        if mode != MODE_LIVE:
            raise BadRequest(f"unknown execution mode {mode}")
        conn = self.runtime.require_live(graph.spec_hash, build_id)
        ev = QnxEvaluator(graph, self.settings.qnx_guest_host or "", self.settings.qnx_guest_port, conn["build_id"],
                          self.settings.qnx_connect_timeout_s, self.settings.qnx_read_timeout_s)
        try:
            ev.open()
        except (TransportError, ProtocolError) as exc:
            self.runtime.mark_failure(f"run connection failed: {exc}")
            raise GuestUnavailable(f"live QNX execution unavailable: {exc}") from exc
        return ev

    def _workspace_of(self, run_id: str, meta: Dict[str, Any]) -> Optional[str]:
        """Replays and forks belong to the workspace of the run they derive from."""
        if meta.get("workspace_id"):
            return meta["workspace_id"]
        row = run_repo.get(run_id)
        return row.workspace_id if row is not None and row.workspace_id else self.machine.workspace_id

    def _claim(self) -> None:
        if self.active is not None and not self.active.done.is_set():
            raise Conflict(f"run {self.active.run_id} is active; stop it or wait for it to finish",
                           {"active_run_id": self.active.run_id})

    def _base_meta(self, run_id: str, label: str, scenario: str, kind: str, graph: MachineGraph,
                   evaluator: PolicyEvaluator, state: SimState, max_ticks: int, faults: List[Fault]) -> Dict[str, Any]:
        return {
            "schema_version": 1,
            "run_id": run_id,
            "workspace_id": self.machine.workspace_id,
            "label": label,
            "scenario": scenario,
            "kind": kind,
            "spec_hash": graph.spec_hash,
            "machine": graph.spec.machine,
            "build_id": evaluator.build_id,
            "mode": evaluator.mode,
            "eval_source": evaluator.eval_source,
            "ipc_measured": evaluator.ipc_measured,
            "step_ms": graph.spec.step_ms,
            "seed": state.seed,
            "goal_mm": state.goal_mm,
            "max_ticks": max_ticks,
            "initial_state": state.to_dict(),
            "requires": graph.spec.control.requires,
            "requires_index": graph.requires_index,
            "component_order": graph.component_order,
            "node_order": graph.node_order,
            "faults": schedule_to_dicts(faults),
            "fault_history": [],
            "parent_run_id": None,
            "fork_tick": None,
            "experiment_id": None,
            "patch": None,
            "replay_of": None,
            "status": "CREATED",
            "trace_complete": False,
            "error": None,
            "created_at": _now(),
            "started_at": None,
            "ended_at": None,
            "disclaimer": DISCLAIMERS.get(evaluator.mode, DISCLAIMERS[MODE_LIVE]),
            "hardware": evaluator.describe() if isinstance(evaluator, HardwareRun) else None,
        }

    # ------------------------------------------------------------------
    # start / execute
    # ------------------------------------------------------------------
    def start_run(self, scenario: str, mode: str, faults_in: List[Dict[str, Any]], label: Optional[str],
                  max_ticks: int, seed: int, goal_mm: int, realtime: bool, wait: bool) -> Dict[str, Any]:
        graph = self.machine.current_graph()
        if not (1 <= max_ticks <= MAX_TICKS_LIMIT):
            raise ValidationFailed(f"max_ticks must be 1..{MAX_TICKS_LIMIT}")
        if not (100 <= goal_mm <= 1_000_000):
            raise ValidationFailed("goal_mm must be 100..1000000")
        try:
            faults = scenario_faults(scenario, graph, max_ticks) if scenario in SCENARIOS else []
            if scenario not in SCENARIOS and scenario != "CUSTOM":
                raise FaultValidationError(f"unknown scenario {scenario}")
            for f in faults_in:
                faults.append(make_fault(graph, f["node"], f["kind"], f["start_tick"], f.get("end_tick"),
                                         f.get("duration_ticks"), f.get("params"), max_ticks))
            validate_schedule(faults, graph)
        except FaultValidationError as exc:
            raise ValidationFailed(str(exc)) from exc
        default_label = SCENARIOS[scenario]["label"] if scenario in SCENARIOS else "Custom experiment"
        with self._lock:
            self._claim()
            evaluator = self._evaluator(mode, graph)
            state = SimState.initial(graph.component_order, goal_mm=goal_mm, seed=seed)
            return self._launch("run", scenario, label or default_label, graph, evaluator, state, faults, max_ticks,
                                realtime, wait)

    def _launch(self, kind: str, scenario: str, label: str, graph: MachineGraph, evaluator: PolicyEvaluator,
                state: SimState, faults: List[Fault], max_ticks: int, realtime: bool, wait: bool,
                extra_meta: Optional[Dict[str, Any]] = None, on_done: Optional[Callable[[Dict[str, Any]], None]] = None,
                replay_engine: Optional[Callable[..., Any]] = None) -> Dict[str, Any]:
        run_id = str(uuid.uuid4())
        try:
            recorder = TraceRecorder(self.settings.runs_dir, run_id)
        except TraceWriteError as exc:
            evaluator.close()
            raise BadRequest(str(exc)) from exc
        meta = self._base_meta(run_id, label, scenario, kind, graph, evaluator, state, max_ticks, faults)
        meta.update(extra_meta or {})
        recorder.write_meta(meta)
        run_repo.create(run_id, label, scenario, kind, evaluator.mode, graph.spec_hash, evaluator.build_id,
                        meta["faults"], meta.get("parent_run_id"), meta.get("fork_tick"), meta.get("experiment_id"),
                        workspace_id=meta.get("workspace_id"))
        schedule = LiveSchedule(faults, graph, max_ticks)
        stop_event = threading.Event()
        holder: Dict[str, Any] = {"replay_engine": replay_engine} if replay_engine else {}

        def target() -> None:
            try:
                self._execute(run_id, kind, graph, evaluator, recorder, schedule, state, max_ticks, stop_event,
                              realtime, meta, holder)
            finally:
                if on_done is not None:
                    try:
                        on_done(holder)
                    except Exception:  # pragma: no cover - logged
                        log.exception("post-run hook failed for %s", run_id)
                active.done.set()

        if isinstance(evaluator, HardwareRun) and self.hardware is not None:
            self.hardware.run_active = True
        thread = threading.Thread(target=target, name=f"aion-run-{run_id[:8]}", daemon=True)
        active = ActiveRun(run_id, kind, thread, stop_event, schedule)
        self.active = active
        thread.start()
        if wait:
            active.done.wait(timeout=600)
        row = run_repo.get(run_id)
        return {"run_id": run_id, "status": row.status if row else "CREATED", "mode": evaluator.mode, "kind": kind,
                "spec_hash": graph.spec_hash, "build_id": evaluator.build_id}

    def _execute(self, run_id: str, kind: str, graph: MachineGraph, evaluator: PolicyEvaluator, recorder: TraceRecorder,
                 schedule: LiveSchedule, state: SimState, max_ticks: int, stop_event: threading.Event, realtime: bool,
                 meta: Dict[str, Any], holder: Dict[str, Any]) -> None:
        publish = self._publish(run_id)
        run_repo.transition(run_id, "RUNNING")
        meta["status"] = "RUNNING"
        meta["started_at"] = _now()
        status, error, complete = "FAILED", None, False
        try:
            recorder.write_meta(meta)
            publish("run_status", {"run_id": run_id, "status": "RUNNING", "kind": kind, "mode": evaluator.mode})
            if isinstance(evaluator, HardwareRun):
                engine = HardwareRunEngine(run_id, graph, evaluator, recorder, schedule, state, max_ticks, stop_event,
                                           publish, run_started_payload={"kind": kind})
                outcome = engine.run()
                status, error, complete = outcome.status, outcome.error, outcome.trace_complete
                meta["controller_reason"] = engine.end_reason
            elif kind == "replay":
                summary = holder["replay_engine"](recorder, stop_event, publish)
                holder["replay_summary"] = summary
                status = summary.status
                error = summary.error
                complete = summary.status != "FAILED" or summary.error is None or "trace write" not in (summary.error or "")
            else:
                engine = RunEngine(run_id, graph, evaluator, recorder, schedule, state, max_ticks, stop_event, publish,
                                   pace_s=graph.spec.step_ms / 1000.0 if realtime else 0.0,
                                   run_started_payload={"kind": kind, "parent_run_id": meta.get("parent_run_id"),
                                                        "fork_tick": meta.get("fork_tick")})
                outcome = engine.run()
                status, error, complete = outcome.status, outcome.error, outcome.trace_complete
                if status == "FAILED" and evaluator.mode == MODE_LIVE and error and "guest communication" in error:
                    self.runtime.mark_failure(error)
        except Exception as exc:
            log.exception("run %s crashed", run_id)
            status, error, complete = "FAILED", f"{type(exc).__name__}: {exc}", False
        finally:
            evaluator.close()
            if isinstance(evaluator, HardwareRun) and self.hardware is not None:
                self.hardware.run_active = False
        meta["status"] = status
        meta["error"] = error
        meta["ended_at"] = _now()
        meta["trace_complete"] = complete
        meta["faults"] = schedule_to_dicts(schedule.snapshot())
        meta["fault_history"] = schedule.history
        metrics = None
        try:
            recorder.flush()
            reader = TraceReader(self.settings.runs_dir, run_id)
            metrics = compute_metrics(meta, reader.all("inputs.jsonl"), reader.all("outputs.jsonl"),
                                      reader.all("states.jsonl"), reader.all("events.jsonl"),
                                      graph.requires_index, graph.spec.control.max_speed_mm_s)
            if kind == "replay" and "replay_summary" in holder:
                metrics["replay"] = holder["replay_summary"].to_dict()
        except Exception as exc:  # metrics failure leaves the trace marked incomplete
            log.exception("metrics for %s failed", run_id)
            meta["trace_complete"] = False
            meta["error"] = (error + "; " if error else "") + f"metrics failed: {exc}"
        try:
            recorder.finalize(meta, metrics)
        except TraceWriteError as exc:
            meta["trace_complete"] = False
            meta["error"] = (meta["error"] + "; " if meta["error"] else "") + str(exc)
        run_repo.transition(run_id, status, trace_complete=meta["trace_complete"], error=meta["error"],
                            goal_reached=bool(metrics and metrics.get("goalReached")),
                            metrics_json=json.dumps(metrics) if metrics else None,
                            faults_json=json.dumps(meta["faults"]))
        holder["meta"] = meta
        holder["metrics"] = metrics
        publish("run_status", {"run_id": run_id, "status": status, "kind": kind, "error": meta["error"],
                               "trace_complete": meta["trace_complete"], "metrics": metrics})
        if kind == "fork":
            publish("experiment_completed", {"run_id": run_id, "experiment_id": meta.get("experiment_id"),
                                             "parent_run_id": meta.get("parent_run_id"), "status": status})

    # ------------------------------------------------------------------
    # control
    # ------------------------------------------------------------------
    def stop(self, run_id: str) -> Dict[str, Any]:
        row = run_repo.get(run_id)
        if row is None:
            raise NotFound(f"run {run_id} not found")
        a = self.active
        if a is None or a.run_id != run_id or a.done.is_set():
            raise Conflict(f"run {run_id} is not active (status {row.status})")
        a.stop_event.set()
        a.done.wait(timeout=10)
        row = run_repo.get(run_id)
        return {"run_id": run_id, "status": row.status if row else "STOPPED"}

    def status(self, run_id: str) -> Dict[str, Any]:
        row = run_repo.get(run_id)
        if row is None:
            raise NotFound(f"run {run_id} not found")
        a = self.active
        live = a is not None and a.run_id == run_id and not a.done.is_set()
        current_tick = a.schedule.current_tick if live and a.schedule else None
        return {"run_id": run_id, "status": row.status, "kind": row.kind, "mode": row.mode, "active": live,
                "current_tick": current_tick, "trace_complete": row.trace_complete, "error": row.error,
                "telemetry_seq": self.telemetry.seq}

    # ------------------------------------------------------------------
    # faults
    # ------------------------------------------------------------------
    def add_fault(self, run_id: str, body: Dict[str, Any]) -> Dict[str, Any]:
        row = run_repo.get(run_id)
        if row is None:
            raise NotFound(f"run {run_id} not found")
        a = self.active
        if a is None or a.run_id != run_id or a.done.is_set() or a.schedule is None:
            raise Conflict(f"faults can only be injected into the active run (run {run_id} is {row.status}); "
                           "schedule faults when starting a run, or fork a recorded run")
        graph = a.schedule.graph
        try:
            fault = make_fault(graph, body["node"], body["kind"], body["start_tick"], body.get("end_tick"),
                               body.get("duration_ticks"), body.get("params"), a.schedule.max_ticks, origin="injected_live")
            a.schedule.add(fault)
        except FaultValidationError as exc:
            raise ValidationFailed(str(exc)) from exc
        self.telemetry.publish("fault_scheduled", {"fault": fault.to_dict(), "at_tick": a.schedule.current_tick}, run_id)
        return {"run_id": run_id, "fault": views.fault_to_front(fault.to_dict()), "scheduled_at_tick": a.schedule.current_tick}

    def remove_fault(self, run_id: str, fault_id: str) -> Dict[str, Any]:
        a = self.active
        if a is None or a.run_id != run_id or a.done.is_set() or a.schedule is None:
            raise Conflict("faults can only be cancelled on the active run")
        try:
            f = a.schedule.remove(fault_id)
        except KeyError as exc:
            raise NotFound(f"fault {fault_id} not found") from exc
        except FaultValidationError as exc:
            raise Conflict(str(exc)) from exc
        self.telemetry.publish("fault_cancelled", {"fault": f.to_dict(), "at_tick": a.schedule.current_tick}, run_id)
        return {"run_id": run_id, "cancelled": views.fault_to_front(f.to_dict())}

    def list_faults(self, run_id: str) -> Dict[str, Any]:
        a = self.active
        if a is not None and a.run_id == run_id and not a.done.is_set() and a.schedule is not None:
            faults = schedule_to_dicts(a.schedule.snapshot())
            history = a.schedule.history
            current = a.schedule.current_tick
        else:
            meta = self.reader(run_id).meta()
            faults, history, current = meta.get("faults", []), meta.get("fault_history", []), None
        return {"run_id": run_id, "current_tick": current, "faults": [views.fault_to_front(f) for f in faults],
                "history": history, "kinds": {"freeze": ["dropout", "stale", "delay"], "invalid": ["unavailable", "invalid"]}}

    # ------------------------------------------------------------------
    # reads
    # ------------------------------------------------------------------
    def list_runs(self, all_workspaces: bool = False, **filters: Any) -> List[Dict[str, Any]]:
        """Runs of the active workspace (or of every workspace)."""
        if not all_workspaces:
            filters["workspace_id"] = self.machine.workspace_id
        out = []
        for row in run_repo.list_runs(**filters):
            metrics = json.loads(row.metrics_json) if row.metrics_json else None
            out.append({
                "run_id": row.run_id, "label": row.label, "scenario": row.scenario, "kind": row.kind, "mode": row.mode,
                "status": row.status, "spec_hash": row.spec_hash, "build_id": row.build_id,
                "parent_run_id": row.parent_run_id, "fork_tick": row.fork_tick, "experiment_id": row.experiment_id,
                "trace_complete": row.trace_complete, "goal_reached": row.goal_reached, "error": row.error,
                "created_at": row.created_at.isoformat(), "ended_at": row.ended_at.isoformat() if row.ended_at else None,
                "faults": [views.fault_to_front(f) for f in json.loads(row.faults_json or "[]")],
                "metrics": metrics,
            })
        return out

    def run_detail(self, run_id: str, full: bool) -> Dict[str, Any]:
        r = self.reader(run_id)
        meta = r.meta()
        out: Dict[str, Any] = {
            "meta": views.meta_to_front(meta),
            "metrics": views.metrics_or_empty(r.metrics()),
            "historical": meta["status"] not in ("CREATED", "RUNNING"),
        }
        if full:
            order = meta["component_order"]
            out["inputs"] = [views.input_to_front(x, order) for x in r.iter("inputs.jsonl")]
            out["outputs"] = [views.output_to_front(x) for x in r.iter("outputs.jsonl")]
            out["states"] = [views.state_to_front(x) for x in r.iter("states.jsonl")]
            out["events"] = [views.event_to_front(x) for x in r.iter("events.jsonl")]
            out["checkpoints"] = [c["tick"] for c in r.iter("checkpoints.jsonl")]
        return out

    def summary(self, run_id: str) -> Dict[str, Any]:
        r = self.reader(run_id)
        meta = r.meta()
        events = r.all("events.jsonl")
        counts: Dict[str, int] = {}
        for e in events:
            counts[e["type"]] = counts.get(e["type"], 0) + 1
        replay = exp_repo.latest_replay(run_id)
        return {
            "meta": views.meta_to_front(meta),
            "metrics": r.metrics(),
            "event_counts": counts,
            "completeness": r.completeness() if meta["status"] not in ("CREATED", "RUNNING") else None,
            "latest_replay": self._replay_dict(replay) if replay else None,
            "experiments": [self._experiment_dict(e) for e in exp_repo.list_experiments(run_id)],
        }

    def events(self, run_id: str, since_event_id: int, limit: int, types: Optional[List[str]], node: Optional[str],
               from_tick: Optional[int], to_tick: Optional[int]) -> Dict[str, Any]:
        r = self.reader(run_id)
        out = []
        last_id = since_event_id
        has_more = False
        for e in r.iter("events.jsonl"):
            if e["event_id"] <= since_event_id:
                continue
            if types and e["type"] not in types:
                continue
            if node and e["node"] != node:
                continue
            if from_tick is not None and e["tick"] < from_tick:
                continue
            if to_tick is not None and e["tick"] > to_tick:
                continue
            if len(out) >= limit:
                has_more = True
                break
            out.append(views.event_to_front(e))
            last_id = e["event_id"]
        return {"run_id": run_id, "events": out, "next_since_event_id": last_id if has_more else None,
                "has_more": has_more, "historical": self._historical(run_id)}

    def records(self, run_id: str, name: str, from_tick: int, to_tick: int, limit: int) -> Dict[str, Any]:
        r = self.reader(run_id)
        meta = r.meta()
        rows = r.by_tick(f"{name}.jsonl", from_tick, to_tick)
        has_more = len(rows) > limit
        rows = rows[:limit]
        conv = {
            "states": views.state_to_front,
            "outputs": views.output_to_front,
            "inputs": lambda x: views.input_to_front(x, meta["component_order"]),
        }[name]
        return {"run_id": run_id, name: [conv(x) for x in rows], "has_more": has_more,
                "next_from_tick": rows[-1]["tick"] + 1 if has_more and rows else None,
                "historical": self._historical(run_id)}

    def checkpoints(self, run_id: str, full: bool) -> Dict[str, Any]:
        r = self.reader(run_id)
        items = r.all("checkpoints.jsonl")
        return {"run_id": run_id, "checkpoints": items if full else [views.checkpoint_summary(c) for c in items]}

    def metrics(self, run_id: str) -> Dict[str, Any]:
        r = self.reader(run_id)
        m = r.metrics()
        if m is None:
            raise Conflict("metrics are computed when the run finishes")
        replay = exp_repo.latest_replay(run_id)
        if replay is not None:
            m = dict(m)
            m["replayMismatches"] = replay.mismatching_ticks
        return {"run_id": run_id, "metrics": m}

    def inspect(self, run_id: str, tick: int) -> Dict[str, Any]:
        """Historical state at ``tick``: recorded records only; never touches live state."""
        r = self.reader(run_id)
        meta = r.meta()
        graph = self.machine.graph_for_hash(meta["spec_hash"])
        cps = [c for c in r.iter("checkpoints.jsonl") if c["tick"] <= tick]
        analyzer = CausalAnalyzer(graph, [], r.by_tick("inputs.jsonl", tick, tick), r.by_tick("outputs.jsonl", tick, tick),
                                  r.by_tick("states.jsonl", tick, tick))
        ev = analyzer.tick_evidence(tick)
        return {
            "run_id": run_id,
            "historical": True,
            "tick": tick,
            "input": views.input_to_front(ev["input"], meta["component_order"]) if ev["input"] else None,
            "output": views.output_to_front(ev["output"]) if ev["output"] else None,
            "state": views.state_to_front(ev["state"]) if ev["state"] else None,
            "output_mask": ev["output_mask"],
            "guest_matches_reference": ev["guest_matches_reference"],
            "events": [views.event_to_front(e) for e in r.iter("events.jsonl") if e["tick"] == tick],
            "nearest_checkpoint": views.checkpoint_summary(cps[-1]) if cps else None,
            "capabilities": {cap: analyzer.capability_evidence(cap, tick) for cap in graph.capability_order},
            "components": {c: analyzer.component_evidence(c, tick) for c in graph.component_order},
        }

    def causal_graph(self, run_id: str, event_id: Optional[int]) -> Dict[str, Any]:
        r = self.reader(run_id)
        meta = r.meta()
        graph = self.machine.graph_for_hash(meta["spec_hash"])
        analyzer = CausalAnalyzer(graph, r.all("events.jsonl"), r.all("inputs.jsonl"), r.all("outputs.jsonl"),
                                  r.all("states.jsonl"))
        if event_id is not None and event_id not in analyzer.by_id:
            raise NotFound(f"event {event_id} not found in run {run_id}")
        result = analyzer.explain(event_id)
        order = meta["component_order"]
        for node in result["nodes"]:
            node["event"] = views.event_to_front(node["event"])
            te = node["tick_evidence"]
            te["input"] = views.input_to_front(te["input"], order) if te["input"] else None
            te["output"] = views.output_to_front(te["output"]) if te["output"] else None
            te["state"] = views.state_to_front(te["state"]) if te["state"] else None
        result["chain"] = [views.event_to_front(e) for e in result["chain"]]
        if result["failure"]:
            result["failure"] = views.event_to_front(result["failure"])
        result["run_id"] = run_id
        result["mode"] = meta["mode"]
        result["historical"] = True
        return result

    def _historical(self, run_id: str) -> bool:
        a = self.active
        return not (a is not None and a.run_id == run_id and not a.done.is_set())

    def export(self, run_id: str) -> bytes:
        r = self.reader(run_id)
        meta = r.meta()
        if meta["status"] in ("CREATED", "RUNNING"):
            raise Conflict("export is available after the run finishes")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for p in sorted(r.dir.iterdir()):
                if p.is_file():
                    z.write(p, f"run-{run_id}/{p.name}")
            gen = self.settings.generated_dir / meta["spec_hash"]
            if gen.is_dir():
                for p in sorted(gen.iterdir()):
                    z.write(p, f"run-{run_id}/generated/{p.name}")
            exps = [self._experiment_dict(e) for e in exp_repo.list_experiments(run_id)]
            replays = exp_repo.latest_replay(run_id)
            z.writestr(f"run-{run_id}/experiments.json", json.dumps(
                {"experiments": exps, "latest_replay": self._replay_dict(replays) if replays else None}, indent=2))
            z.writestr(f"run-{run_id}/completeness.json", json.dumps(r.completeness(), indent=2))
        return buf.getvalue()

    # ------------------------------------------------------------------
    # replay
    # ------------------------------------------------------------------
    def replay(self, run_id: str, wait: bool) -> Dict[str, Any]:
        src = self.reader(run_id)
        meta = src.meta()
        if meta["status"] in ("CREATED", "RUNNING"):
            raise Conflict("cannot replay a run that is still active")
        if meta.get("kind") == "replay":
            raise BadRequest("replay the original run, not a replay")
        comp = src.completeness()
        if not comp["complete"]:
            raise Conflict("trace is incomplete; replay refused", comp)
        graph = self.machine.graph_for_hash(meta["spec_hash"])
        inputs, outputs, states = src.all("inputs.jsonl"), src.all("outputs.jsonl"), src.all("states.jsonl")
        initial = SimState.from_dict(meta["initial_state"])
        with self._lock:
            self._claim()
            physical = meta["mode"] in HARDWARE_MODES
            if meta["mode"] == MODE_LIVE:
                try:
                    evaluator = self._evaluator(MODE_LIVE, graph, meta["build_id"])
                except (GuestUnavailable, Conflict) as exc:
                    exp_repo.add_replay(str(uuid.uuid4()), run_id, None, "UNAVAILABLE", MODE_LIVE, 0, 0, 0, None, 0,
                                        {"error": exc.message})
                    raise GuestUnavailable(f"native replay needs the matching QNX build {meta['build_id']}: {exc.message}") from exc
            else:
                evaluator = SimulatedEvaluator(graph)

            def replay_engine(recorder, stop_event, publish):
                engine = ReplayEngine(recorder.run_id, run_id, graph, evaluator, recorder, initial.copy(), inputs, outputs,
                                      states, stop_event, publish, physical_plant=physical)
                return engine.run()

            def on_done(holder: Dict[str, Any]) -> None:
                s = holder.get("replay_summary")
                rid = holder.get("meta", {}).get("run_id")
                if s is None:
                    return
                exp_repo.add_replay(str(uuid.uuid4()), run_id, rid, s.status, meta["mode"], s.total_ticks,
                                    s.matching_ticks, s.mismatching_ticks, s.first_mismatch_tick, s.transport_errors,
                                    s.to_dict())
                self.telemetry.publish("replay_completed", {"source_run_id": run_id, "replay_run_id": rid, **s.to_dict()}, rid)

            result = self._launch(
                "replay", meta.get("scenario", "CUSTOM"), f"Replay of {meta.get('label', run_id)}", graph, evaluator,
                initial.copy(), schedule_from_dicts(meta.get("faults", [])), meta["max_ticks"], False, wait,
                extra_meta={"replay_of": run_id, "parent_run_id": run_id, "seed": meta.get("seed"),
                            "workspace_id": self._workspace_of(run_id, meta),
                            "replay_kind": "policy_conformance" if physical else "full",
                            "replay_note": ("recorded robot inputs re-evaluated by the host reference policy; the "
                                            "physical plant is not re-simulated") if physical else None},
                on_done=on_done, replay_engine=replay_engine,
            )
        result["source_run_id"] = run_id
        result["replay"] = self.replay_status(run_id)["replay"] if wait else None
        return result

    # ------------------------------------------------------------------
    # fork
    # ------------------------------------------------------------------
    def fork(self, run_id: str, fork_tick: Optional[int], patch: Dict[str, Any], label: Optional[str], realtime: bool,
             wait: bool) -> Dict[str, Any]:
        src = self.reader(run_id)
        meta = src.meta()
        if meta["status"] in ("CREATED", "RUNNING"):
            raise Conflict("cannot fork a run that is still active")
        if meta.get("kind") == "replay":
            raise BadRequest("fork the original run, not a replay")
        graph = self.machine.graph_for_hash(meta["spec_hash"])
        original = schedule_from_dicts(meta.get("faults", []))
        try:
            modified, affected_tick, applied = apply_patch(original, patch, graph, meta["max_ticks"])
        except FaultValidationError as exc:
            raise ValidationFailed(str(exc)) from exc
        limit = affected_tick if fork_tick is None else fork_tick
        if fork_tick is not None and fork_tick > affected_tick:
            raise BadRequest(f"fork tick {fork_tick} is after tick {affected_tick}, the first tick the patch changes")
        checkpoints = [c for c in src.iter("checkpoints.jsonl") if c["tick"] <= limit]
        if not checkpoints:
            raise BadRequest(f"no checkpoint at or before tick {limit}")
        cp = checkpoints[-1]
        state = SimState.from_dict(cp["state"])
        exp_id = str(uuid.uuid4())
        with self._lock:
            self._claim()
            physical = meta["mode"] in HARDWARE_MODES
            # a recorded physical run cannot be re-driven: its counterfactual is simulated from the checkpoint
            evaluator = SimulatedEvaluator(graph) if physical else self._evaluator(
                meta["mode"], graph, meta["build_id"] if meta["mode"] == MODE_LIVE else None)
            name = label or f"Fork of {meta.get('label', run_id)} at tick {cp['tick']}"
            workspace_id = self._workspace_of(run_id, meta)
            extra = {
                "workspace_id": workspace_id,
                "parent_run_id": run_id, "fork_tick": cp["tick"], "experiment_id": exp_id, "patch": applied,
                "original_faults": schedule_to_dicts(original), "requested_fork_tick": fork_tick,
                "checkpoint_reason": cp.get("reason"),
                "counterfactual_model": "simulated_plant_from_hardware_checkpoint" if physical else None,
            }

            result = self._launch("fork", meta.get("scenario", "CUSTOM"), name, graph, evaluator, state, modified,
                                  meta["max_ticks"], realtime, False, extra_meta=extra)
            exp_repo.add_experiment(exp_id, name, run_id, result["run_id"], fork_tick, cp["tick"], applied,
                                    schedule_to_dicts(original), schedule_to_dicts(modified), graph.spec_hash,
                                    evaluator.build_id, workspace_id=workspace_id)
        if wait and self.active is not None:
            self.active.done.wait(timeout=600)
        row = run_repo.get(result["run_id"])
        result.update({"experiment_id": exp_id, "status": row.status if row else result["status"],
                       "checkpoint_tick": cp["tick"], "patch": applied, "parent_run_id": run_id})
        return result

    # ------------------------------------------------------------------
    # experiments
    # ------------------------------------------------------------------
    @staticmethod
    def _experiment_dict(e) -> Dict[str, Any]:
        return {
            "experiment_id": e.id, "name": e.name, "parent_run_id": e.parent_run_id, "child_run_id": e.child_run_id,
            "requested_fork_tick": e.requested_fork_tick, "checkpoint_tick": e.checkpoint_tick,
            "patch": json.loads(e.patch_json),
            "original_faults": [views.fault_to_front(f) for f in json.loads(e.original_faults_json)],
            "modified_faults": [views.fault_to_front(f) for f in json.loads(e.modified_faults_json)],
            "spec_hash": e.spec_hash, "build_id": e.build_id, "created_at": e.created_at.isoformat(),
        }

    @staticmethod
    def _replay_dict(r) -> Dict[str, Any]:
        details = json.loads(r.details_json or "{}")
        return {
            "replay_id": r.id, "source_run_id": r.source_run_id, "replay_run_id": r.replay_run_id, "status": r.status,
            "mode": r.mode, "total_ticks": r.total_ticks, "matching_ticks": r.matching_ticks,
            "mismatching_ticks": r.mismatching_ticks,
            "mismatch_pct": round(100.0 * r.mismatching_ticks / r.total_ticks, 3) if r.total_ticks else 0.0,
            "first_mismatch_tick": r.first_mismatch_tick, "transport_errors": r.transport_errors,
            "mismatches": details.get("mismatches", []), "error": details.get("error"),
            "created_at": r.created_at.isoformat(),
        }

    def replay_status(self, run_id: str) -> Dict[str, Any]:
        self.reader(run_id)
        r = exp_repo.latest_replay(run_id)
        a = self.active
        running = None
        if a is not None and a.kind == "replay" and not a.done.is_set():
            m = self.reader(a.run_id).meta()
            if m.get("replay_of") == run_id:
                running = a.run_id
        return {"run_id": run_id, "replay": self._replay_dict(r) if r else None, "running_replay_run_id": running}

    def list_experiments(self, run_id: Optional[str]) -> List[Dict[str, Any]]:
        out = []
        for e in exp_repo.list_experiments(run_id, workspace_id=self.machine.workspace_id):
            d = self._experiment_dict(e)
            row = run_repo.get(e.child_run_id)
            d["status"] = row.status if row else None
            out.append(d)
        return out

    def get_experiment(self, exp_id: str) -> Dict[str, Any]:
        e = exp_repo.get_experiment(exp_id)
        if e is None:
            raise NotFound(f"experiment {exp_id} not found")
        d = self._experiment_dict(e)
        row = run_repo.get(e.child_run_id)
        d["status"] = row.status if row else None
        return d

    def compare(self, exp_id: str) -> Dict[str, Any]:
        e = exp_repo.get_experiment(exp_id)
        if e is None:
            raise NotFound(f"experiment {exp_id} not found")
        a, b = self.reader(e.parent_run_id), self.reader(e.child_run_id)
        am, bm = a.metrics(), b.metrics()
        if am is None or bm is None:
            raise Conflict("both runs must have finished before they can be compared")
        am, bm = dict(am), dict(bm)
        for m, rid in ((am, e.parent_run_id), (bm, e.child_run_id)):
            rep = exp_repo.latest_replay(rid)
            m["replayMismatches"] = rep.mismatching_ticks if rep else None
        meta_a, meta_b = a.meta(), b.meta()
        result = compare_runs(meta_a, am, a.all("states.jsonl"), meta_b, bm, b.all("states.jsonl"), meta_a["step_ms"])
        result["experiment_id"] = exp_id
        return result


# ----------------------------------------------------------------------
# patch application (exactly one validated modification)
# ----------------------------------------------------------------------


def apply_patch(original: List[Fault], patch: Dict[str, Any], graph: MachineGraph, max_ticks: int):
    """Returns (modified schedule, first affected tick, normalized patch)."""
    op = patch.get("op")
    if op == "modify":
        fid = patch.get("fault_id")
        if fid is None and len(original) == 1:
            fid = original[0].fault_id
        target = next((f for f in original if f.fault_id == fid), None)
        if target is None:
            raise FaultValidationError(f"fault {fid} not found in the original schedule")
        changes = {k: patch[k] for k in ("start_tick", "end_tick") if patch.get(k) is not None}
        if patch.get("duration_ticks") is not None:
            changes["end_tick"] = changes.get("start_tick", target.start_tick) + int(patch["duration_ticks"])
        if patch.get("kind") is not None:
            changes["kind"] = patch["kind"]
        if not changes:
            raise FaultValidationError("modify patch changes nothing")
        new = make_fault(graph, target.node, changes.get("kind", target.kind), int(changes.get("start_tick", target.start_tick)),
                         int(changes.get("end_tick", target.end_tick)) if changes.get("end_tick", target.end_tick) < NEVER else None,
                         params=target.params, max_ticks=max_ticks, origin="fork_patch", fault_id=target.fault_id)
        if new == target:
            raise FaultValidationError("modify patch changes nothing")
        affected = []
        if new.start_tick != target.start_tick or new.kind != target.kind:
            affected.append(min(new.start_tick, target.start_tick))
        if new.end_tick != target.end_tick:
            affected.append(min(new.end_tick, target.end_tick))
        modified = [new if f.fault_id == target.fault_id else f for f in original]
        normalized = {"op": "modify", "fault_id": target.fault_id, "before": target.to_dict(), "after": new.to_dict()}
    elif op == "remove":
        fid = patch.get("fault_id")
        target = next((f for f in original if f.fault_id == fid), None)
        if target is None:
            raise FaultValidationError(f"fault {fid} not found in the original schedule")
        modified = [f for f in original if f.fault_id != fid]
        affected = [target.start_tick]
        normalized = {"op": "remove", "fault_id": fid, "before": target.to_dict(), "after": None}
    elif op == "add":
        f = patch.get("fault") or {}
        try:
            new = make_fault(graph, f["node"], f["kind"], int(f["start_tick"]), f.get("end_tick"), f.get("duration_ticks"),
                             f.get("params"), max_ticks, origin="fork_patch")
        except KeyError as exc:
            raise FaultValidationError(f"added fault is missing {exc}") from exc
        modified = original + [new]
        affected = [new.start_tick]
        normalized = {"op": "add", "fault_id": new.fault_id, "before": None, "after": new.to_dict()}
    else:
        raise FaultValidationError("patch.op must be one of modify, remove, add")
    validate_schedule(modified, graph)
    return modified, min(affected), normalized
