"""Original vs counterfactual comparison, computed from both stored traces."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

METRIC_KEYS = (
    "goalReached",
    "finalDistanceMm",
    "goalProgressMm",
    "firstRevocationTick",
    "detectionDelayMs",
    "plantStopMs",
    "stopDurationMs",
    "revokedTicks",
    "maxDecelMmS2",
    "policyViolations",
    "transportErrors",
    "replayMismatches",
)


def _delta(a: Any, b: Any) -> Optional[float]:
    if isinstance(a, bool) or isinstance(b, bool) or a is None or b is None:
        return None
    return b - a


def compare_runs(
    original_meta: Dict[str, Any],
    original_metrics: Dict[str, Any],
    original_states: List[Dict[str, Any]],
    fork_meta: Dict[str, Any],
    fork_metrics: Dict[str, Any],
    fork_states: List[Dict[str, Any]],
    step_ms: int,
) -> Dict[str, Any]:
    o_by_tick = {s["tick"]: s for s in original_states}
    f_by_tick = {s["tick"]: s for s in fork_states}
    common = sorted(set(o_by_tick) & set(f_by_tick))
    common_end = common[-1] if common else None
    divergence = None
    for t in common:
        a, b = o_by_tick[t], f_by_tick[t]
        if a["x_mm"] != b["x_mm"] or a["v_mm_s"] != b["v_mm_s"] or a["target_mm_s"] != b["target_mm_s"]:
            divergence = t
            break

    metrics = {}
    for key in METRIC_KEYS:
        a, b = original_metrics.get(key), fork_metrics.get(key)
        metrics[key] = {"original": a, "counterfactual": b, "delta": _delta(a, b)}

    progress = None
    if common_end is not None:
        a, b = o_by_tick[common_end]["x_mm"], f_by_tick[common_end]["x_mm"]
        progress = {"tick": common_end, "original_x_mm": a, "counterfactual_x_mm": b, "delta_mm": b - a}

    findings: List[str] = []
    if progress and progress["delta_mm"] != 0:
        findings.append(
            f"At tick {common_end} the counterfactual is {abs(progress['delta_mm'])} mm "
            f"{'ahead of' if progress['delta_mm'] > 0 else 'behind'} the original."
        )
    if divergence is not None:
        findings.append(f"Trajectories diverge at tick {divergence} ({divergence * step_ms} ms).")
    elif common:
        findings.append("Trajectories are identical over the common tick range.")
    if original_metrics.get("goalReached") != fork_metrics.get("goalReached"):
        findings.append(
            f"Goal reached: original {'yes' if original_metrics.get('goalReached') else 'no'}, "
            f"counterfactual {'yes' if fork_metrics.get('goalReached') else 'no'}."
        )
    r = metrics["revokedTicks"]
    if r["delta"]:
        findings.append(f"Navigation revoked for {r['original']} ticks in the original vs {r['counterfactual']} in the counterfactual.")
    d = metrics["detectionDelayMs"]
    if d["original"] is not None:
        findings.append(f"Detection delay (first revocation - injection) is {d['original']} ms in the original"
                        + (f" and {d['counterfactual']} ms in the counterfactual." if d["counterfactual"] is not None else "."))
    s = metrics["stopDurationMs"]
    if s["delta"]:
        findings.append(f"Controlled-stop time changes by {s['delta']} ms ({s['original']} -> {s['counterfactual']} ms).")
    pv = metrics["policyViolations"]
    findings.append(f"Policy violations: {pv['original']} original, {pv['counterfactual']} counterfactual.")

    return {
        "original_run_id": original_meta["run_id"],
        "counterfactual_run_id": fork_meta["run_id"],
        "fork_tick": fork_meta.get("fork_tick"),
        "patch": fork_meta.get("patch"),
        "spec_hash": fork_meta.get("spec_hash"),
        "build_id": fork_meta.get("build_id"),
        "mode": fork_meta.get("mode"),
        "common_ticks": len(common),
        "common_end_tick": common_end,
        "divergence_tick": divergence,
        "progress": progress,
        "metrics": metrics,
        "findings": findings,
        "definitions": {
            "detectionDelayMs": "(first revocation tick - injection tick) x step_ms",
            "plantStopMs": "(first zero-speed tick after revocation - revocation tick) x step_ms",
            "stopDurationMs": "ticks from each controlled stop until the accepted target is > 0 again, x step_ms",
            "revokedTicks": "accepted outputs without the required capability bit",
            "policyViolations": "accepted outputs authorising motion while revoked or above max speed",
        },
    }
