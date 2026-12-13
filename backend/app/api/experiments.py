"""Counterfactual experiment endpoints."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Query

from ..dependencies import Container, get_container
from ..schemas.api import ForkRequest

router = APIRouter(tags=["experiments"])


@router.post("/runs/{run_id}/fork", status_code=201,
             summary="Restore a checkpoint, apply exactly one fault-schedule patch, execute a new run")
def fork(run_id: str, body: ForkRequest, c: Container = Depends(get_container)):
    return c.runs.fork(run_id, body.fork_tick, body.patch.model_dump(), body.label, body.realtime, body.wait)


@router.get("/experiments", summary="Counterfactual experiments")
def list_experiments(run_id: Optional[str] = Query(None, pattern=r"^[0-9a-f-]{36}$"), c: Container = Depends(get_container)):
    return {"experiments": c.runs.list_experiments(run_id)}


@router.get("/experiments/{experiment_id}", summary="One experiment (parent, fork tick, patch, schedules)")
def get_experiment(experiment_id: str, c: Container = Depends(get_container)):
    return c.runs.get_experiment(experiment_id)


@router.get("/experiments/{experiment_id}/compare", summary="Original vs counterfactual metrics from stored traces")
def compare(experiment_id: str, c: Container = Depends(get_container)):
    return c.runs.compare(experiment_id)
