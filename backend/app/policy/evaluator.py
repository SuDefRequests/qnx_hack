"""Reference policy evaluator.

This is the host-side mirror of the ``evaluate``/``decide`` functions that the
compiler emits into ``capabilities.hpp``. It is used:

* as the oracle that generates the expected values in ``generated_tests.cpp``;
* by the explicitly labelled SIMULATED execution mode;
* by the causal debugger to re-derive which prerequisite failed.

It is never used to stand in for the QNX guest during a LIVE_QNX run.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import List, Sequence, Tuple

from ..compiler.graph import MachineGraph

REASON_AUTHORIZED = 0
REASON_CAPABILITY_UNAVAILABLE = 1
REASON_NAMES = {REASON_AUTHORIZED: "authorized", REASON_CAPABILITY_UNAVAILABLE: "capability_unavailable"}


@dataclass(frozen=True)
class Decision:
    ok: Tuple[bool, ...]
    available_mask: int
    target_mm_s: int
    reason: int


class CompiledPolicy:
    """Index-based policy compiled from a MachineGraph (no string lookups per tick)."""

    def __init__(self, graph: MachineGraph):
        self.graph = graph
        spec = graph.spec
        self.ncomp = graph.ncomp
        self.nnode = graph.nnode
        self.max_age: List[int] = [spec.component(c).max_age_ticks for c in graph.component_order]
        self.rules: List[Tuple[int, Tuple[int, ...], Tuple[int, ...]]] = []
        for cap_id in graph.capability_order:
            cap = spec.capability(cap_id)
            self.rules.append(
                (
                    graph.index[cap_id],
                    tuple(graph.index[d] for d in sorted(cap.all_of)),
                    tuple(graph.index[d] for d in sorted(cap.any_of)),
                )
            )
        self.requires = graph.requires_index
        self.max_speed = spec.control.max_speed_mm_s

    def component_ok(self, i: int, valid: bool, last_tick: int, tick: int) -> bool:
        return valid and 0 <= last_tick <= tick and (tick - last_tick) <= self.max_age[i]

    def evaluate(self, valid_mask: int, last_ticks: Sequence[int], tick: int) -> Tuple[Tuple[bool, ...], int]:
        if len(last_ticks) != self.ncomp:
            raise ValueError(f"expected {self.ncomp} last-sample ticks, got {len(last_ticks)}")
        ok = [False] * self.nnode
        for i in range(self.ncomp):
            ok[i] = self.component_ok(i, bool((valid_mask >> i) & 1), int(last_ticks[i]), tick)
        for idx, all_of, any_of in self.rules:
            all_ok = all(ok[d] for d in all_of)
            any_ok = (not any_of) or any(ok[d] for d in any_of)
            ok[idx] = all_ok and any_ok
        mask = 0
        for i, v in enumerate(ok):
            if v:
                mask |= 1 << i
        return tuple(ok), mask

    def decide(self, valid_mask: int, last_ticks: Sequence[int], tick: int, proposed_mm_s: int) -> Decision:
        if proposed_mm_s < 0:
            raise ValueError("negative proposed speed is invalid")
        ok, mask = self.evaluate(valid_mask, last_ticks, tick)
        if ok[self.requires]:
            return Decision(ok, mask, min(int(proposed_mm_s), self.max_speed), REASON_AUTHORIZED)
        return Decision(ok, mask, 0, REASON_CAPABILITY_UNAVAILABLE)

    def component_reason(self, i: int, valid: bool, last_tick: int, tick: int) -> str:
        """Why a component is unavailable, using only the request facts."""
        if not valid:
            return "invalid_sample"
        if last_tick < 0:
            return "missing_sample"
        if last_tick > tick:
            return "future_sample"
        if tick - last_tick > self.max_age[i]:
            return "stale_sample"
        return "available"
