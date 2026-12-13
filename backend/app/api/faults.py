"""Fault injection endpoints (active run, future ticks only)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Path

from ..dependencies import Container, get_container
from ..schemas.api import FaultIn

router = APIRouter(tags=["faults"])


@router.post("/runs/{run_id}/faults", status_code=201, summary="Schedule a fault on a future tick of the active run")
def add_fault(run_id: str, body: FaultIn, c: Container = Depends(get_container)):
    return c.runs.add_fault(run_id, body.model_dump())


@router.get("/runs/{run_id}/faults", summary="Fault schedule and history")
def list_faults(run_id: str, c: Container = Depends(get_container)):
    return c.runs.list_faults(run_id)


@router.delete("/runs/{run_id}/faults/{fault_id}", summary="Cancel a fault that has not started yet")
def remove_fault(run_id: str, fault_id: str = Path(..., pattern=r"^f-[0-9a-f]{10}$"), c: Container = Depends(get_container)):
    return c.runs.remove_fault(run_id, fault_id)
