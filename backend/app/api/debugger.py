"""Telemetry and debugging endpoints (historical inspection; read-only)."""

from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response

from ..dependencies import Container, get_container
from ..schemas.api import ReplayRequest

router = APIRouter(tags=["debugger"])
BIG = 10**9


@router.get("/runs/{run_id}/events", summary="Events after since_event_id (paginated, filterable)")
def events(run_id: str, since_event_id: int = Query(0, ge=0), limit: int = Query(500, ge=1, le=5000),
           type: Optional[List[str]] = Query(None), node: Optional[str] = Query(None, pattern=r"^[a-z][a-z0-9_]{0,31}$"),
           from_tick: Optional[int] = Query(None, ge=0), to_tick: Optional[int] = Query(None, ge=0),
           c: Container = Depends(get_container)):
    return c.runs.events(run_id, since_event_id, limit, type, node, from_tick, to_tick)


@router.get("/runs/{run_id}/states", summary="Recorded plant/component states in [from_tick, to_tick]")
def states(run_id: str, from_tick: int = Query(0, ge=0), to_tick: int = Query(BIG, ge=0),
           limit: int = Query(5000, ge=1, le=20000), c: Container = Depends(get_container)):
    return c.runs.records(run_id, "states", from_tick, to_tick, limit)


@router.get("/runs/{run_id}/inputs", summary="Recorded STEP requests")
def inputs(run_id: str, from_tick: int = Query(0, ge=0), to_tick: int = Query(BIG, ge=0),
           limit: int = Query(5000, ge=1, le=20000), c: Container = Depends(get_container)):
    return c.runs.records(run_id, "inputs", from_tick, to_tick, limit)


@router.get("/runs/{run_id}/outputs", summary="Recorded guest replies / transport results")
def outputs(run_id: str, from_tick: int = Query(0, ge=0), to_tick: int = Query(BIG, ge=0),
            limit: int = Query(5000, ge=1, le=20000), c: Container = Depends(get_container)):
    return c.runs.records(run_id, "outputs", from_tick, to_tick, limit)


@router.get("/runs/{run_id}/inspect", summary="Historical state, evidence and nearest checkpoint at one tick")
def inspect(run_id: str, tick: int = Query(..., ge=0), c: Container = Depends(get_container)):
    return c.runs.inspect(run_id, tick)


@router.get("/runs/{run_id}/causal-graph", summary="Dependency-based causal DAG for a failure event (default: first stop)")
def causal_graph(run_id: str, event_id: Optional[int] = Query(None, ge=1), c: Container = Depends(get_container)):
    return c.runs.causal_graph(run_id, event_id)


@router.get("/runs/{run_id}/checkpoints", summary="Checkpoint ticks (full=true returns complete pre-step state)")
def checkpoints(run_id: str, full: bool = False, c: Container = Depends(get_container)):
    return c.runs.checkpoints(run_id, full)


@router.get("/runs/{run_id}/metrics", summary="Metrics computed from the stored trace")
def metrics(run_id: str, c: Container = Depends(get_container)):
    return c.runs.metrics(run_id)


@router.get("/runs/{run_id}/export", summary="Zip of the trace, metrics, generated artifacts and experiments",
            response_class=Response)
def export(run_id: str, c: Container = Depends(get_container)):
    data = c.runs.export(run_id)
    return Response(data, media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="aion-run-{run_id}.zip"'})


@router.post("/runs/{run_id}/replay", status_code=201, summary="Recorded-input replay (stored as a new run)")
def replay(run_id: str, body: Optional[ReplayRequest] = None, c: Container = Depends(get_container)):
    return c.runs.replay(run_id, (body or ReplayRequest()).wait)


@router.get("/runs/{run_id}/replay-status", summary="Latest replay result for a run")
def replay_status(run_id: str, c: Container = Depends(get_container)):
    return c.runs.replay_status(run_id)
