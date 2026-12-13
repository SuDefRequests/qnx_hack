"""QNX runtime endpoints: build, deploy, connect. No arbitrary commands."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query

from ..dependencies import Container, get_container
from ..schemas.api import BuildRequest, DeployRequest

router = APIRouter(tags=["runtime"])


@router.get("/runtime/status", summary="Guest connection, deployed vs current spec hash, toolchain")
def status(c: Container = Depends(get_container)):
    return c.runtime.status()


@router.get("/runtime/build", summary="Build history and toolchain detection")
def build_info(c: Container = Depends(get_container)):
    return c.runtime.build_info()


@router.post("/runtime/build", status_code=201,
             summary="Build native binaries with q++ (kind=qnx) or verify generated code with the host compiler (kind=host_check)")
def build(body: BuildRequest, c: Container = Depends(get_container)):
    return c.runtime.build(body.kind)


@router.post("/runtime/deploy", summary="Copy, start or stop the supervisor and bridge on the configured guest")
def deploy(body: DeployRequest, c: Container = Depends(get_container)):
    return c.runtime.deploy(body.action, body.build_id)


@router.post("/runtime/connect", summary="HELLO handshake with the guest bridge; verifies spec hash and build id")
def connect(c: Container = Depends(get_container)):
    return c.runtime.connect()


@router.post("/runtime/disconnect", summary="Mark the guest disconnected (no further LIVE_QNX runs)")
def disconnect(c: Container = Depends(get_container)):
    return c.runtime.disconnect()


@router.get("/runtime/logs", summary="Runtime log ring buffer and a build log")
def logs(build_id: str = Query(None, pattern=r"^[A-Za-z0-9._-]{1,47}$"), limit: int = Query(200, ge=1, le=500),
         c: Container = Depends(get_container)):
    return {"logs": list(c.runtime.logs)[-limit:], "build_log": c.runtime.build_log(build_id)}
