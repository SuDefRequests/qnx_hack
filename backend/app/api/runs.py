"""Run lifecycle endpoints."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Query

from ..dependencies import Container, get_container
from ..schemas.api import StartRunRequest

router = APIRouter(tags=["runs"])
RUN_ID = r"^[0-9a-f-]{36}$"


@router.post("/runs", status_code=201, summary="Start a run (one active run at a time; 409 if busy, 503 if LIVE_QNX unavailable)")
def start_run(body: StartRunRequest, c: Container = Depends(get_container)):
    return c.runs.start_run(body.scenario, body.mode, [f.model_dump() for f in body.faults], body.label,
                            body.max_ticks, body.seed, body.goal_mm, body.realtime, body.wait)


@router.get("/runs", summary="List recorded runs")
def list_runs(kind: Optional[str] = Query(None, pattern="^(run|replay|fork)$"),
              status: Optional[str] = Query(None, pattern="^(CREATED|RUNNING|COMPLETED|STOPPED|FAILED)$"),
              scenario: Optional[str] = Query(None, pattern=r"^(E0[1-5]|CUSTOM)$"),
              mode: Optional[str] = Query(None, pattern="^(SIMULATED|LIVE_QNX|HARDWARE|HARDWARE_EMULATED)$"),
              parent_run_id: Optional[str] = Query(None, pattern=RUN_ID),
              limit: int = Query(50, ge=1, le=500), offset: int = Query(0, ge=0),
              c: Container = Depends(get_container)):
    return {"runs": c.runs.list_runs(kind=kind, status=status, scenario=scenario, mode=mode,
                                     parent_run_id=parent_run_id, limit=limit, offset=offset)}


@router.get("/runs/{run_id}", summary="Run metadata + metrics; full=true includes the whole trace (MachineRun shape)")
def get_run(run_id: str, full: bool = False, c: Container = Depends(get_container)):
    return c.runs.run_detail(run_id, full)


@router.post("/runs/{run_id}/stop", summary="Stop further logical advancement of the active run")
def stop_run(run_id: str, c: Container = Depends(get_container)):
    return c.runs.stop(run_id)


@router.get("/runs/{run_id}/status", summary="Lifecycle status and current tick")
def run_status(run_id: str, c: Container = Depends(get_container)):
    return c.runs.status(run_id)


@router.get("/runs/{run_id}/summary", summary="Metadata, metrics, event counts, completeness, replays, experiments")
def run_summary(run_id: str, c: Container = Depends(get_container)):
    return c.runs.summary(run_id)
