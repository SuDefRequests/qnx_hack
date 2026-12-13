"""Run metadata index (the traces themselves live on disk)."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from sqlalchemy import select

from ..database.db import session_scope
from ..models import Run

ACTIVE = ("CREATED", "RUNNING")
TRANSITIONS = {
    "CREATED": {"RUNNING", "FAILED", "STOPPED"},
    "RUNNING": {"COMPLETED", "STOPPED", "FAILED"},
    "COMPLETED": set(),
    "STOPPED": set(),
    "FAILED": set(),
}


class InvalidTransition(Exception):
    pass


def create(run_id: str, label: str, scenario: str, kind: str, mode: str, spec_hash: str, build_id: str,
           faults: List[Dict[str, Any]], parent_run_id: Optional[str] = None, fork_tick: Optional[int] = None,
           experiment_id: Optional[str] = None, workspace_id: Optional[str] = None) -> Run:
    with session_scope() as s:
        row = Run(run_id=run_id, workspace_id=workspace_id, label=label, scenario=scenario, kind=kind, mode=mode, status="CREATED",
                  spec_hash=spec_hash, build_id=build_id, parent_run_id=parent_run_id, fork_tick=fork_tick,
                  experiment_id=experiment_id, faults_json=json.dumps(faults))
        s.add(row)
        return row


def transition(run_id: str, new_status: str, **fields: Any) -> Run:
    with session_scope() as s:
        row = s.get(Run, run_id)
        if row is None:
            raise KeyError(run_id)
        if new_status != row.status and new_status not in TRANSITIONS[row.status]:
            raise InvalidTransition(f"{row.status} -> {new_status} is not allowed")
        row.status = new_status
        for k, v in fields.items():
            setattr(row, k, v)
        if new_status in ("COMPLETED", "STOPPED", "FAILED"):
            row.ended_at = datetime.now(timezone.utc)
        return row


def update_fields(run_id: str, **fields: Any) -> None:
    with session_scope() as s:
        row = s.get(Run, run_id)
        if row is not None:
            for k, v in fields.items():
                setattr(row, k, v)


def get(run_id: str) -> Optional[Run]:
    with session_scope() as s:
        return s.get(Run, run_id)


def list_runs(kind: Optional[str] = None, status: Optional[str] = None, scenario: Optional[str] = None,
              mode: Optional[str] = None, parent_run_id: Optional[str] = None, limit: int = 50, offset: int = 0,
              workspace_id: Optional[str] = None) -> List[Run]:
    with session_scope() as s:
        q = select(Run)
        if workspace_id:
            q = q.where(Run.workspace_id == workspace_id)
        if kind:
            q = q.where(Run.kind == kind)
        if status:
            q = q.where(Run.status == status)
        if scenario:
            q = q.where(Run.scenario == scenario)
        if mode:
            q = q.where(Run.mode == mode)
        if parent_run_id:
            q = q.where(Run.parent_run_id == parent_run_id)
        return list(s.scalars(q.order_by(Run.created_at.desc()).offset(offset).limit(limit)))


def count() -> int:
    with session_scope() as s:
        return len(list(s.scalars(select(Run.run_id))))


def mark_interrupted() -> int:
    """Runs left active by a previous process are recorded as FAILED (incomplete)."""
    n = 0
    with session_scope() as s:
        for row in s.scalars(select(Run).where(Run.status.in_(ACTIVE))):
            row.status = "FAILED"
            row.error = "backend restarted while the run was active; trace incomplete"
            row.trace_complete = False
            row.ended_at = datetime.now(timezone.utc)
            n += 1
    return n
