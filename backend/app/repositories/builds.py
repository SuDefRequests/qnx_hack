"""Native build and deployment records."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from sqlalchemy import select

from ..database.db import session_scope
from ..models import Build, Deployment


def create(build_id: str, kind: str, spec_hash: str, compile_id: Optional[str], variant: Optional[str],
           output_dir: Optional[str], status: str = "RUNNING") -> Build:
    with session_scope() as s:
        row = Build(id=build_id, kind=kind, spec_hash=spec_hash, compile_id=compile_id, variant=variant,
                    output_dir=output_dir, status=status)
        s.add(row)
        return row


def finish(build_id: str, status: str, exit_code: Optional[int], log_path: Optional[str], summary: str,
           artifacts: Dict[str, Any]) -> Optional[Build]:
    with session_scope() as s:
        row = s.get(Build, build_id)
        if row is None:
            return None
        row.status = status
        row.exit_code = exit_code
        row.log_path = log_path
        row.summary = summary
        row.artifacts_json = json.dumps(artifacts)
        row.finished_at = datetime.now(timezone.utc)
        return row


def get(build_id: str) -> Optional[Build]:
    with session_scope() as s:
        return s.get(Build, build_id)


def latest(kind: Optional[str] = None, spec_hash: Optional[str] = None, succeeded: bool = False) -> Optional[Build]:
    with session_scope() as s:
        q = select(Build)
        if kind:
            q = q.where(Build.kind == kind)
        if spec_hash:
            q = q.where(Build.spec_hash == spec_hash)
        if succeeded:
            q = q.where(Build.status == "SUCCEEDED")
        return s.scalars(q.order_by(Build.created_at.desc()).limit(1)).first()


def history(limit: int = 30) -> List[Build]:
    with session_scope() as s:
        return list(s.scalars(select(Build).order_by(Build.created_at.desc()).limit(limit)))


def add_deployment(dep_id: str, build_id: str, spec_hash: str, target: str, status: str, log: str,
                   verified_hello: bool) -> Deployment:
    with session_scope() as s:
        row = Deployment(id=dep_id, build_id=build_id, spec_hash=spec_hash, target=target, status=status, log=log,
                         verified_hello=verified_hello)
        s.add(row)
        return row


def latest_deployment() -> Optional[Deployment]:
    with session_scope() as s:
        return s.scalars(select(Deployment).order_by(Deployment.created_at.desc()).limit(1)).first()
