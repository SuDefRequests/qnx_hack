"""Run metrics computed exclusively from stored trace records.

Definitions (step = meta.step_ms):

* revokedTicks         - outputs whose mask lacks the required capability bit
* firstRevocationTick  - tick of the first ``capability_revoked`` event for the
                         required capability
* detectionDelayMs     - (firstRevocationTick - injection tick) * step, where the
                         injection tick is the latest fault start <= revocation
* stopDurationMs       - ticks from each ``controlled_stop`` until the accepted
                         target becomes > 0 again (or the run ends), * step
* plantStopMs          - (first tick with v == 0 after the first revocation -
                         first revocation tick) * step
* policyViolations     - accepted outputs that authorise motion while the
                         required capability is revoked, exceed max speed, or
                         plant speeds above max speed
* eval/IPC percentiles - nearest-rank percentiles of recorded eval_ns / ipc_ns;
                         ``null`` when not measured (e.g. no IPC in SIMULATED)
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional



HARDWARE_FAULT_EVENTS = ("estop_engaged", "motor_power_lost", "mcu_link_lost", "mcu_watchdog", "motor_fault")

def _percentile(values: List[int], p: float) -> Optional[float]:
    if not values:
        return None
    ordered = sorted(values)
    rank = max(1, math.ceil(p / 100.0 * len(ordered)))
    return ordered[min(len(ordered), rank) - 1]


def _us(ns: Optional[float]) -> Optional[float]:
    return None if ns is None else round(ns / 1000.0, 1)


def compute_metrics(
    meta: Dict[str, Any],
    inputs: List[Dict[str, Any]],
    outputs: List[Dict[str, Any]],
    states: List[Dict[str, Any]],
    events: List[Dict[str, Any]],
    requires_index: int,
    max_speed_mm_s: int,
) -> Dict[str, Any]:
    physical = str(meta.get("mode", "")).startswith("HARDWARE")
    stop_eps = 5 if physical else 0  # measured wheel speed is never exactly zero on hardware
    step = int(meta["step_ms"])
    goal = int(meta["goal_mm"])
    initial_x = int(meta.get("initial_state", {}).get("x_mm", 0))
    accepted = [o for o in outputs if o.get("transport_status") == "OK"]
    req_bit = 1 << requires_index

    def available(o: Dict[str, Any]) -> bool:
        return (int(o["available_mask"]) & req_bit) != 0

    revoked_ticks = sum(1 for o in accepted if not available(o))
    first_revocation = next(
        (e["tick"] for e in events if e["type"] == "capability_revoked" and e["node"] == meta["requires"]),
        None,
    )
    injection_tick = None
    if first_revocation is not None:
        starts = [f["start_tick"] for f in meta.get("faults", []) if f["start_tick"] <= first_revocation]
        starts += [e["tick"] for e in events if e["type"] in HARDWARE_FAULT_EVENTS and e["tick"] <= first_revocation]
        injection_tick = max(starts) if starts else None
    detection_delay = (first_revocation - injection_tick) * step if first_revocation is not None and injection_tick is not None else None

    # controlled-stop windows
    stop_ticks = 0
    stop_start: Optional[int] = None
    stop_ticks_by_event = {e["tick"] for e in events if e["type"] == "controlled_stop"}
    for o in accepted:
        if o["tick"] in stop_ticks_by_event and stop_start is None:
            stop_start = o["tick"]
        elif stop_start is not None and o["target_mm_s"] > 0:
            stop_ticks += o["tick"] - stop_start
            stop_start = None
    last_tick = states[-1]["tick"] if states else (inputs[0]["tick"] if inputs else 0)
    if stop_start is not None:
        stop_ticks += last_tick - stop_start
    stop_duration = stop_ticks * step if stop_ticks_by_event else 0

    plant_stop = None
    if first_revocation is not None:
        for s in states:
            if s["tick"] >= first_revocation and abs(s["v_mm_s"]) <= stop_eps:
                plant_stop = (s["tick"] - first_revocation) * step
                break

    max_decel = 0
    for a, b in zip(states, states[1:]):
        max_decel = max(max_decel, (a["v_mm_s"] - b["v_mm_s"]) * 1000 // step)

    violations = 0
    for o in accepted:
        if (not available(o) and o["target_mm_s"] > 0) or o["target_mm_s"] > max_speed_mm_s or o["target_mm_s"] < 0:
            violations += 1
    overspeed = sum(1 for s in states if s["v_mm_s"] > max_speed_mm_s or s["v_mm_s"] < 0)
    if not physical:
        violations += overspeed  # the simulated plant can only exceed limits if the policy let it

    eval_ns = [o["eval_ns"] for o in accepted if o.get("eval_ns") is not None]
    ipc_ns = [o["ipc_ns"] for o in outputs if o.get("ipc_ns") is not None]
    final_x = states[-1]["x_mm"] if states else initial_x
    goal_reached = any(e["type"] == "goal_reached" for e in events)

    return {
        "ticks": len(states),
        "requests": len(inputs),
        "durationMs": len(states) * step,
        "goalReached": goal_reached,
        "finalXmm": final_x,
        "goalProgressMm": final_x - initial_x,
        "finalDistanceMm": max(0, goal - final_x),
        "finalSpeedMmS": states[-1]["v_mm_s"] if states else 0,
        "revokedTicks": revoked_ticks,
        "stoppedTicks": sum(1 for s in states if abs(s["v_mm_s"]) <= stop_eps),
        "firstRevocationTick": first_revocation,
        "injectionTick": injection_tick,
        "detectionDelayMs": detection_delay,
        "stopDurationMs": stop_duration,
        "plantStopMs": plant_stop,
        "maxDecelMmS2": max_decel,
        "maxSpeedMmS": max((s["v_mm_s"] for s in states), default=0),
        "policyViolations": violations,
        "measuredOverspeedTicks": overspeed if physical else None,
        "transportErrors": sum(1 for o in outputs if o.get("transport_status") != "OK"),
        "replayMismatches": None,
        "evalSource": meta.get("eval_source"),
        "ipcMeasured": bool(ipc_ns),
        "p50EvalUs": _us(_percentile(eval_ns, 50)),
        "p95EvalUs": _us(_percentile(eval_ns, 95)),
        "p99EvalUs": _us(_percentile(eval_ns, 99)),
        "maxEvalUs": _us(max(eval_ns) if eval_ns else None),
        "p50IpcUs": _us(_percentile(ipc_ns, 50)),
        "p95IpcUs": _us(_percentile(ipc_ns, 95)),
        "p99IpcUs": _us(_percentile(ipc_ns, 99)),
        "maxIpcUs": _us(max(ipc_ns) if ipc_ns else None),
        "samples": len(eval_ns),
    }
