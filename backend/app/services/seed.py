"""First-start demo traces: real executions of the SIMULATED mode (labelled as
such), so the Studio has recorded runs before a QNX guest is attached."""

from __future__ import annotations

import logging

from ..repositories import runs as run_repo
from .run_service import RunService

log = logging.getLogger("aion.seed")


def seed_demo_runs(runs: RunService) -> None:
    if run_repo.count() > 0:
        return
    log.info("seeding SIMULATED demo runs (E01, E03, E02, fork of E02, replay of E02)")
    runs.start_run("E01", "SIMULATED", [], None, 500, 42, 6000, False, True)
    runs.start_run("E03", "SIMULATED", [], None, 500, 42, 6000, False, True)
    e02 = runs.start_run("E02", "SIMULATED", [], None, 500, 42, 6000, False, True)
    runs.fork(e02["run_id"], None, {"op": "modify", "end_tick": 230}, "E02 fork: LiDAR repaired at tick 230", False, True)
    runs.replay(e02["run_id"], True)
