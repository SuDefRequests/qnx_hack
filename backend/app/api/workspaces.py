"""Workspace endpoints (robot projects and built-in templates)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Path

from ..dependencies import Container, get_container
from ..schemas.api import CreateWorkspaceRequest

router = APIRouter(tags=["workspaces"])
WS_ID = r"^(default|[0-9a-f-]{36})$"


@router.get("/workspaces", summary="Workspaces and which one is active")
def list_workspaces(c: Container = Depends(get_container)):
    return c.workspaces.list()


@router.get("/workspaces/templates", summary="Built-in robot starters (Machine DSL text)")
def templates(c: Container = Depends(get_container)):
    return {"templates": c.workspaces.templates()}


@router.post("/workspaces", status_code=201,
             summary="Create a workspace from YAML, make it active, compile it and record a SIMULATED baseline")
def create(body: CreateWorkspaceRequest, c: Container = Depends(get_container)):
    return c.workspaces.create(body.name, body.template, body.yaml, body.run_baseline)


@router.post("/workspaces/{workspace_id}/activate", summary="Switch the active workspace (recompiles its spec)")
def activate(workspace_id: str = Path(..., pattern=WS_ID), c: Container = Depends(get_container)):
    return c.workspaces.activate(workspace_id)


@router.delete("/workspaces/{workspace_id}", summary="Archive a workspace (traces are retained)")
def delete(workspace_id: str = Path(..., pattern=WS_ID), c: Container = Depends(get_container)):
    return c.workspaces.delete(workspace_id)
