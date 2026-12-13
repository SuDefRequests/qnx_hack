"""Deterministic plant, fault injection, recorder, checkpoints, causal events."""

from __future__ import annotations

import os
import threading
import uuid

import pytest

from app.debugger.causal import CausalAnalyzer
from app.fault_injection.faults import FaultValidationError, make_fault, scenario_faults, validate_schedule
from app.recorder.metrics import compute_metrics
from app.recorder.trace import TraceReader, TraceRecorder
from app.runtime.evaluators import SimulatedEvaluator
from app.simulator.engine import LiveSchedule, RunEngine
from app.simulator.plant import SimState, plant_step


def run_sim(graph, faults, runs_root, max_ticks=500, state=None):
    run_id = str(uuid.uuid4())
    rec = TraceRecorder(runs_root, run_id)
    st = state or SimState.initial(graph.component_order)
    meta = {"run_id": run_id, "step_ms": 20, "goal_mm": st.goal_mm, "requires": "navigation",
            "initial_state": st.to_dict(), "faults": [f.to_dict() for f in faults], "trace_complete": True,
            "mode": "SIMULATED", "spec_hash": graph.spec_hash}
    rec.write_meta(meta)
    eng = RunEngine(run_id, graph, SimulatedEvaluator(graph), rec, LiveSchedule(faults, graph, max_ticks), st,
                    max_ticks, threading.Event())
    outcome = eng.run()
    r = TraceReader(runs_root, run_id)
    metrics = compute_metrics(meta, r.all("inputs.jsonl"), r.all("outputs.jsonl"), r.all("states.jsonl"),
                              r.all("events.jsonl"), graph.requires_index, 800)
    rec.finalize(meta, metrics)
    return outcome, TraceReader(runs_root, run_id), metrics


def first(events, etype, node):
    return next((e for e in events if e["type"] == etype and e["node"] == node), None)


def test_plant_step_bounds():
    assert plant_step(0, 0, 800, 6000) == (0, 20)
    assert plant_step(0, 790, 2000, 6000)[1] == 800
    assert plant_step(0, 10, 0, 6000)[1] == 0  # never negative
    assert plant_step(5990, 800, 800, 6000) == (6000, 0)  # goal reached stops


def test_nominal_reaches_goal_without_revocation(warehouse_graph, tmp_path):
    outcome, r, m = run_sim(warehouse_graph, [], tmp_path)
    assert outcome.status == "COMPLETED" and m["goalReached"] and m["revokedTicks"] == 0
    assert m["policyViolations"] == 0 and m["maxSpeedMmS"] == 800
    assert not any(e["type"] == "capability_revoked" for e in r.all("events.jsonl"))


def test_deterministic_fixed_step(warehouse_graph, tmp_path):
    faults = scenario_faults("E02", warehouse_graph, 500)
    _, a, _ = run_sim(warehouse_graph, faults, tmp_path)
    _, b, _ = run_sim(warehouse_graph, faults, tmp_path)
    strip = lambda rows: [{k: v for k, v in x.items() if k not in ("eval_ns", "run_id")} for x in rows]
    for name in ("inputs.jsonl", "outputs.jsonl", "states.jsonl"):
        assert strip(a.all(name)) == strip(b.all(name))
    assert [(e["tick"], e["type"], e["node"]) for e in a.all("events.jsonl")] == [(e["tick"], e["type"], e["node"]) for e in b.all("events.jsonl")]


@pytest.mark.parametrize("scenario,component,revoke_tick,capability", [
    ("E02", "lidar", 205, "localization"),
    ("E03", "imu", 203, "localization"),
    ("E04", "motor", 200, "locomotion"),
    ("E05", "planner", 202, None),
])
def test_fault_scenarios_revoke_at_exact_tick(warehouse_graph, tmp_path, scenario, component, revoke_tick, capability):
    _, r, m = run_sim(warehouse_graph, scenario_faults(scenario, warehouse_graph, 500), tmp_path)
    events = r.all("events.jsonl")
    comp = first(events, "component_unavailable", component)
    nav = first(events, "capability_revoked", "navigation")
    assert comp["tick"] == revoke_tick and nav["tick"] == revoke_tick
    assert m["firstRevocationTick"] == revoke_tick
    assert m["detectionDelayMs"] == (revoke_tick - 200) * 20
    out = next(o for o in r.all("outputs.jsonl") if o["tick"] == revoke_tick)
    assert out["target_mm_s"] == 0 and out["reason"] == 1
    prev = next(o for o in r.all("outputs.jsonl") if o["tick"] == revoke_tick - 1)
    assert prev["target_mm_s"] > 0
    if capability:
        cap = first(events, "capability_revoked", capability)
        assert comp["event_id"] in cap["parent_event_ids"] and cap["event_id"] in nav["parent_event_ids"]
    else:
        assert comp["event_id"] in nav["parent_event_ids"]
    stop = first(events, "controlled_stop", "navigation")
    assert stop["tick"] == revoke_tick and nav["event_id"] in stop["parent_event_ids"]
    states = r.all("states.jsonl")
    after = [s for s in states if s["tick"] >= revoke_tick]
    assert all(b["v_mm_s"] <= a["v_mm_s"] for a, b in zip(after, after[1:]))  # decelerates, never accelerates
    assert max(a["v_mm_s"] - b["v_mm_s"] for a, b in zip(after, after[1:])) <= 20  # 1000 mm/s^2


def test_multiple_simultaneous_faults(warehouse_graph, tmp_path):
    faults = [make_fault(warehouse_graph, "lidar", "unavailable", 200), make_fault(warehouse_graph, "motor", "unavailable", 200)]
    _, r, _ = run_sim(warehouse_graph, faults, tmp_path)
    events = r.all("events.jsonl")
    nav = first(events, "capability_revoked", "navigation")
    loc, lco = first(events, "capability_revoked", "localization"), first(events, "capability_revoked", "locomotion")
    assert set(nav["parent_event_ids"]) == {loc["event_id"], lco["event_id"]}
    assert nav["payload"]["unavailable_prerequisites"] == "localization,locomotion"


def test_restoration_after_fault_window(warehouse_graph, tmp_path):
    faults = [make_fault(warehouse_graph, "lidar", "dropout", 200, end_tick=230)]
    _, r, m = run_sim(warehouse_graph, faults, tmp_path)
    events = r.all("events.jsonl")
    restored = first(events, "capability_restored", "navigation")
    assert restored["tick"] == 230 and m["goalReached"]
    assert first(events, "fault_cleared", "lidar")["tick"] == 230


def test_event_ordering_and_ids(warehouse_graph, tmp_path):
    _, r, _ = run_sim(warehouse_graph, scenario_faults("E02", warehouse_graph, 500), tmp_path)
    events = r.all("events.jsonl")
    assert [e["event_id"] for e in events] == list(range(1, len(events) + 1))
    ids = {e["event_id"] for e in events}
    assert all(p in ids and p < e["event_id"] for e in events for p in e["parent_event_ids"])
    at = [e["type"] for e in events if e["tick"] == 205]
    assert at.index("component_unavailable") < at.index("capability_revoked") < at.index("controlled_stop")
    caps = [e["node"] for e in events if e["tick"] == 205 and e["type"] == "capability_revoked"]
    assert caps == ["localization", "navigation"]  # topological order


def test_checkpoints_and_restoration(warehouse_graph, tmp_path):
    faults = scenario_faults("E02", warehouse_graph, 500)
    _, r, _ = run_sim(warehouse_graph, faults, tmp_path)
    cps = r.all("checkpoints.jsonl")
    assert [c["tick"] for c in cps] == [0, 50, 100, 150, 200, 250, 300, 350, 400, 450]
    cp = next(c for c in cps if c["tick"] == 200)
    assert cp["reason"] == "fault_boundary" and cp["state"]["last_tick"]["lidar"] == 199
    # resuming from the checkpoint reproduces the original suffix exactly
    _, r2, _ = run_sim(warehouse_graph, faults, tmp_path, state=SimState.from_dict(cp["state"]))
    orig = [(s["tick"], s["x_mm"], s["v_mm_s"]) for s in r.all("states.jsonl") if s["tick"] >= 200]
    again = [(s["tick"], s["x_mm"], s["v_mm_s"]) for s in r2.all("states.jsonl")]
    assert orig == again


def test_trace_completeness_and_read_only(warehouse_graph, tmp_path):
    _, r, _ = run_sim(warehouse_graph, [], tmp_path)
    assert r.completeness()["complete"]
    assert not os.access(r.dir / "events.jsonl", os.W_OK)


def test_causal_graph_from_evidence(warehouse_graph, tmp_path):
    _, r, _ = run_sim(warehouse_graph, scenario_faults("E02", warehouse_graph, 500), tmp_path)
    a = CausalAnalyzer(warehouse_graph, r.all("events.jsonl"), r.all("inputs.jsonl"), r.all("outputs.jsonl"), r.all("states.jsonl"))
    res = a.explain()
    assert res["failure"]["type"] == "controlled_stop"
    assert [e["type"] for e in res["chain"]] == ["fault_injected", "component_unavailable", "capability_revoked",
                                                  "capability_revoked", "controlled_stop"]
    lidar = next(n for n in res["nodes"] if n["event"]["type"] == "component_unavailable")
    ev = lidar["evidence"]
    assert ev["age_ticks"] == 6 and ev["max_age_ticks"] == 5 and ev["rule_result"] is False
    assert lidar["tick_evidence"]["guest_matches_reference"] is True
    assert res["unknown_evidence"] == []


def test_missing_evidence_reported_unknown(warehouse_graph, tmp_path):
    _, r, _ = run_sim(warehouse_graph, scenario_faults("E02", warehouse_graph, 500), tmp_path)
    events = [e for e in r.all("events.jsonl") if e["type"] != "component_unavailable"]
    a = CausalAnalyzer(warehouse_graph, events, r.all("inputs.jsonl"), r.all("outputs.jsonl"), r.all("states.jsonl"))
    res = a.explain()
    assert any("not found" in u["reason"] for u in res["unknown_evidence"])


def test_fault_schedule_validation(warehouse_graph):
    with pytest.raises(FaultValidationError):
        make_fault(warehouse_graph, "localization", "dropout", 10)  # capabilities are not fault targets
    with pytest.raises(FaultValidationError):
        make_fault(warehouse_graph, "lidar", "explode", 10)
    with pytest.raises(FaultValidationError):
        make_fault(warehouse_graph, "lidar", "dropout", 50, end_tick=40)
    with pytest.raises(FaultValidationError):
        validate_schedule([make_fault(warehouse_graph, "lidar", "dropout", 10, 50),
                           make_fault(warehouse_graph, "lidar", "invalid", 40, 60)], warehouse_graph)


def test_live_schedule_future_only(warehouse_graph):
    s = LiveSchedule([], warehouse_graph, 500)
    s.begin_tick(100)
    with pytest.raises(FaultValidationError):
        s.add(make_fault(warehouse_graph, "imu", "stale", 100))
    f = make_fault(warehouse_graph, "imu", "stale", 150)
    s.add(f)
    s.begin_tick(150)
    with pytest.raises(FaultValidationError):
        s.remove(f.fault_id)
