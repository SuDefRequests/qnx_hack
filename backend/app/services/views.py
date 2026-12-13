"""Conversions from stored snake_case trace records to the Studio's TypeScript
shapes (``studio/src/engine/spec.ts``: RunMeta, MachineRunInputs, ...)."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

NEVER = 10**9


def fault_to_front(f: Dict[str, Any]) -> Dict[str, Any]:
    end = f.get("end_tick")
    return {
        "faultId": f.get("fault_id"),
        "node": f["node"],
        "kind": f["kind"],
        "startTick": f["start_tick"],
        "endTick": None if end is None or end >= NEVER else end,
        "params": f.get("params") or {},
        "origin": f.get("origin", "scheduled"),
    }


def meta_to_front(meta: Dict[str, Any]) -> Dict[str, Any]:
    initial = meta.get("initial_state") or {}
    return {
        "schemaVersion": meta.get("schema_version", 1),
        "runId": meta["run_id"],
        "label": meta.get("label", ""),
        "scenario": meta.get("scenario"),
        "kind": meta.get("kind", "run"),
        "specHash": meta["spec_hash"],
        "requires": meta.get("requires"),
        "buildId": meta.get("build_id"),
        "mode": meta["mode"],
        "evalSource": meta.get("eval_source"),
        "stepMs": meta["step_ms"],
        "seed": meta.get("seed", 0),
        "initialXmm": initial.get("x_mm", 0),
        "initialTick": initial.get("tick", 0),
        "goalMm": meta["goal_mm"],
        "maxTicks": meta["max_ticks"],
        "faults": [fault_to_front(f) for f in meta.get("faults", [])],
        "faultHistory": meta.get("fault_history", []),
        "parentRunId": meta.get("parent_run_id"),
        "forkTick": meta.get("fork_tick"),
        "experimentId": meta.get("experiment_id"),
        "patch": meta.get("patch"),
        "replayOf": meta.get("replay_of"),
        "status": meta["status"],
        "traceComplete": meta.get("trace_complete", False),
        "error": meta.get("error"),
        "startedAt": meta.get("started_at"),
        "endedAt": meta.get("ended_at"),
    }


def input_to_front(rec: Dict[str, Any], component_order: List[str]) -> Dict[str, Any]:
    samples = {}
    sources = rec.get("sources") or ["live"] * len(component_order)
    for i, comp in enumerate(component_order):
        last = rec["last_tick"][i]
        valid = bool((rec["valid_mask"] >> i) & 1)
        src = sources[i] if i < len(sources) else "live"
        if last < 0 and valid:
            src = "missing"
        samples[comp] = {"valid": valid, "lastTick": last, "source": src}
    return {
        "tick": rec["tick"],
        "requestId": rec["request_id"],
        "proposedMmS": rec["proposed_mm_s"],
        "validMask": rec["valid_mask"],
        "lastTick": rec["last_tick"],
        "samples": samples,
    }


def output_to_front(rec: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "tick": rec["tick"],
        "requestId": rec["request_id"],
        "availableMask": rec["available_mask"] if rec.get("available_mask") is not None else "0",
        "maskKnown": rec.get("available_mask") is not None,
        "targetMmS": rec["target_mm_s"],
        "reason": rec["reason"] if rec.get("reason") is not None else 1,
        "evalNs": rec.get("eval_ns"),
        "ipcNs": rec.get("ipc_ns"),
        "transportStatus": rec.get("transport_status", "OK"),
        "error": rec.get("error"),
    }


def state_to_front(rec: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "tick": rec["tick"],
        "xMm": rec["x_mm"],
        "vMmS": rec["v_mm_s"],
        "goalMm": rec["goal_mm"],
        "targetMmS": rec["target_mm_s"],
        "proposedMmS": rec.get("proposed_mm_s"),
        "ages": rec.get("ages", {}),
        "valid": rec.get("valid", {}),
        "lastTick": rec.get("last_tick", {}),
        "fault": rec.get("fault"),
        "activeFaults": rec.get("active_faults", []),
        "plannerPhase": rec.get("planner_phase"),
    }


def event_to_front(rec: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "runId": rec["run_id"],
        "eventId": rec["event_id"],
        "sequence": rec.get("sequence", rec["event_id"]),
        "tick": rec["tick"],
        "source": rec["source"],
        "type": rec["type"],
        "node": rec["node"],
        "parentEventIds": rec.get("parent_event_ids", []),
        "payload": rec.get("payload", {}),
    }


def checkpoint_summary(rec: Dict[str, Any]) -> Dict[str, Any]:
    st = rec["state"]
    return {
        "tick": rec["tick"],
        "reason": rec.get("reason"),
        "xMm": st["x_mm"],
        "vMmS": st["v_mm_s"],
        "nextRequestId": st.get("next_request_id"),
        "faultSchedule": [fault_to_front(f) for f in rec.get("fault_schedule", [])],
    }


def empty_metrics() -> Dict[str, Any]:
    return {
        "ticks": 0, "durationMs": 0, "goalReached": False, "finalDistanceMm": 0, "revokedTicks": 0, "stoppedTicks": 0,
        "firstRevocationTick": None, "detectionDelayMs": None, "stopDurationMs": None, "maxSpeedMmS": 0,
        "policyViolations": 0, "transportErrors": 0, "p50EvalUs": None, "p95EvalUs": None, "p99EvalUs": None,
        "maxEvalUs": None, "p50IpcUs": None, "p95IpcUs": None, "p99IpcUs": None, "maxIpcUs": None, "samples": 0,
    }


def metrics_or_empty(m: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    return m if m is not None else empty_metrics()
