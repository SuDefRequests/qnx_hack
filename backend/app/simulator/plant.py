"""Deterministic 1D warehouse-aisle plant and planner (integer arithmetic only).

Headless: there is no visualisation here. 20 ms logical steps, 1000 mm/s^2
acceleration/deceleration (DV = 20 mm/s per step), speed clamped to
[0, MAX_SPEED_MM_S]. Position uses floor division (explicit rounding).
"""

from __future__ import annotations

import copy
from dataclasses import dataclass, field
from typing import Any, Dict, Tuple

DT_MS = 20
DV_MM_S = 20  # 1000 mm/s^2 * 20 ms
MAX_SPEED_MM_S = 800
MAX_TICKS = 500
DEFAULT_GOAL_MM = 6000
APPROACH_WINDOW_MM = 400


def plant_step(x_mm: int, v_mm_s: int, target_mm_s: int, goal_mm: int, dt_ms: int = DT_MS) -> Tuple[int, int]:
    """One plant update toward the accepted target. Never negative, never > max."""
    target = max(0, min(MAX_SPEED_MM_S, int(target_mm_s)))
    delta = max(-DV_MM_S, min(DV_MM_S, target - v_mm_s))
    v = max(0, min(MAX_SPEED_MM_S, v_mm_s + delta))
    x = min(goal_mm, x_mm + (v * dt_ms) // 1000)
    if x >= goal_mm:
        v = 0
    return x, v


def planner_proposal(x_mm: int, goal_mm: int, max_speed_mm_s: int) -> Tuple[int, str]:
    """Planner proposal and phase. Full speed down the aisle, then a terminal
    approach that covers the remaining gap (50 mm/s per mm of distance)."""
    remaining = max(0, goal_mm - x_mm)
    if remaining == 0:
        return 0, "arrived"
    if remaining <= APPROACH_WINDOW_MM:
        return max(0, min(max_speed_mm_s, remaining * 50)), "approach"
    return max_speed_mm_s, "cruise"


@dataclass
class SimState:
    """Complete pre-step state: everything needed to resume at ``tick``."""

    tick: int
    x_mm: int
    v_mm_s: int
    goal_mm: int
    valid: Dict[str, bool]
    last_tick: Dict[str, int]
    planner: Dict[str, Any] = field(default_factory=lambda: {"phase": "cruise", "last_proposal_mm_s": 0})
    prev_target_mm_s: int = 0
    prev_available: Dict[str, bool] = field(default_factory=dict)
    next_request_id: int = 1
    seed: int = 42
    rng_draws: int = 0  # the plant/planner are deterministic; no draws are consumed

    @staticmethod
    def initial(component_ids, goal_mm: int = DEFAULT_GOAL_MM, seed: int = 42, x_mm: int = 0) -> "SimState":
        return SimState(
            tick=0,
            x_mm=x_mm,
            v_mm_s=0,
            goal_mm=goal_mm,
            valid={c: True for c in component_ids},
            last_tick={c: -1 for c in component_ids},  # never sampled before tick 0
            seed=seed,
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "tick": self.tick,
            "x_mm": self.x_mm,
            "v_mm_s": self.v_mm_s,
            "goal_mm": self.goal_mm,
            "valid": dict(self.valid),
            "last_tick": dict(self.last_tick),
            "planner": dict(self.planner),
            "prev_target_mm_s": self.prev_target_mm_s,
            "prev_available": dict(self.prev_available),
            "next_request_id": self.next_request_id,
            "rng": {"seed": self.seed, "draws": self.rng_draws},
        }

    @staticmethod
    def from_dict(d: Dict[str, Any]) -> "SimState":
        rng = d.get("rng") or {}
        return SimState(
            tick=int(d["tick"]),
            x_mm=int(d["x_mm"]),
            v_mm_s=int(d["v_mm_s"]),
            goal_mm=int(d["goal_mm"]),
            valid={k: bool(v) for k, v in d["valid"].items()},
            last_tick={k: int(v) for k, v in d["last_tick"].items()},
            planner=dict(d.get("planner") or {}),
            prev_target_mm_s=int(d.get("prev_target_mm_s", 0)),
            prev_available={k: bool(v) for k, v in (d.get("prev_available") or {}).items()},
            next_request_id=int(d.get("next_request_id", 1)),
            seed=int(rng.get("seed", 42)),
            rng_draws=int(rng.get("draws", 0)),
        )

    def copy(self) -> "SimState":
        return copy.deepcopy(self)
