"""Compiler endpoints. Generated source is never reported as a compiled binary."""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends, Query

from ..dependencies import Container, get_container
from ..errors import NotFound
from ..repositories import compilations as compile_repo
from ..schemas.api import CompileRequest

router = APIRouter(tags=["compiler"])


def _record(row):
    return {
        "compile_id": row.id, "ok": row.ok, "spec_hash": row.spec_hash,
        "diagnostics": json.loads(row.diagnostics_json), "stages": json.loads(row.stages_json),
        "artifact_dir": row.artifact_dir, "artifact_hashes": json.loads(row.artifact_hashes_json),
        "duration_ms": row.duration_ms, "created_at": row.created_at.isoformat(),
    }


@router.post("/compile", summary="Validate and generate capabilities.hpp, graph.json, manifest.json, generated_tests.cpp")
def compile_spec(body: CompileRequest, c: Container = Depends(get_container)):
    return c.machine.compile(body.yaml)


@router.get("/compile/status", summary="Generated / compiled / deployed / connected state")
def compile_status(c: Container = Depends(get_container)):
    rt = c.runtime.status()
    attempt = c.machine.last_attempt
    return {
        "compiling": c.machine.compiling,
        "building": rt["building"],
        "last_compile_id": c.machine.last_attempt_id,
        "last_compile_ok": attempt.ok if attempt else None,
        "last_compile_at": c.machine.last_compile_at,
        "current_spec_hash": c.machine.current_spec_hash(),
        "deployed_spec_hash": rt["deployed_spec_hash"],
        "pipeline": rt["pipeline"],
        "latest_build": rt["latest_build"],
        "latest_host_check": rt["latest_host_check"],
        "latest_deployment": rt["latest_deployment"],
    }


@router.get("/compile/artifacts", summary="Published artifacts for a spec hash (default: current)")
def artifacts(spec_hash: str = Query(None, pattern=r"^[0-9a-f]{64}$"), c: Container = Depends(get_container)):
    return c.machine.artifacts(spec_hash)


@router.get("/compile/diagnostics", summary="Diagnostics of the latest compile attempt")
def diagnostics(c: Container = Depends(get_container)):
    attempt = c.machine.last_attempt
    if attempt is None:
        raise NotFound("no compile attempt yet")
    return {"compile_id": c.machine.last_attempt_id, "ok": attempt.ok,
            "diagnostics": [d.to_dict() for d in attempt.diagnostics], "stages": attempt.stages}


@router.get("/compile/history", summary="Compilation records")
def history(limit: int = Query(30, ge=1, le=200), c: Container = Depends(get_container)):
    return {"compilations": [_record(r) for r in compile_repo.history(limit)]}


@router.get("/compile/{compile_id}", summary="One compilation record")
def get_compile(compile_id: str, c: Container = Depends(get_container)):
    row = compile_repo.get(compile_id)
    if row is None:
        raise NotFound(f"compilation {compile_id} not found")
    return _record(row)
