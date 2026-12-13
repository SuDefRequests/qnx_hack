"""System endpoints."""

from __future__ import annotations

import platform
import sys
from datetime import datetime, timezone

from fastapi import APIRouter, Depends

from ..compiler.codegen import COMPILER_NAME, COMPILER_VERSION
from ..database.db import session_scope
from ..dependencies import Container, get_container
from ..repositories import runs as run_repo

router = APIRouter(tags=["system"])


@router.get("/health", summary="Liveness and database check")
def health(c: Container = Depends(get_container)):
    db_ok = True
    try:
        with session_scope() as s:
            s.execute(__import__("sqlalchemy").text("SELECT 1"))
    except Exception:
        db_ok = False
    return {
        "status": "ok" if db_ok else "degraded",
        "database": "ok" if db_ok else "error",
        "spec_compiled": c.machine.current_spec_hash() is not None,
        "time": datetime.now(timezone.utc).isoformat(),
    }


@router.get("/system/info", summary="Backend versions, configuration and capabilities")
def system_info(c: Container = Depends(get_container)):
    tc = c.runtime.toolchain()
    a = c.runs.active
    return {
        "name": "AION host backend",
        "version": "1.0.0",
        "compiler": f"{COMPILER_NAME} {COMPILER_VERSION}",
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "protocol_version": 1,
        "guest_port": c.settings.qnx_guest_port,
        "execution_modes": {
            "LIVE_QNX": {"available": c.runtime.connection["connected"], "description": "native policy evaluation on the QNX guest"},
            "SIMULATED": {"available": True, "description": "host reference evaluator; results are labelled simulated"},
        },
        "toolchain": {k: tc[k] for k in ("qnx_available", "variant", "host_cxx", "ssh_available", "guest_configured", "reason")},
        "runs_recorded": run_repo.count(),
        "active_run_id": a.run_id if a and not a.done.is_set() else None,
        "telemetry_seq": c.telemetry.seq,
        "limits": {"yaml_bytes": 64 * 1024, "components": 32, "capabilities": 32, "max_ticks": 5000, "line_bytes": 4096},
        "disclaimer": "Prototype: no certified safety, no hard real-time guarantee, no physical robot validation.",
    }
