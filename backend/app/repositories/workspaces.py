"""Workspaces (robot projects)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Dict, List, Optional

from sqlalchemy import func, select, update

from ..database.db import session_scope
from ..models import Experiment, Run, Specification, Workspace


def create(workspace_id: str, name: str, template: Optional[str]) -> Workspace:
    with session_scope() as s:
        row = Workspace(id=workspace_id, name=name, template=template, is_active=False)
        s.add(row)
        return row


def get(workspace_id: str) -> Optional[Workspace]:
    with session_scope() as s:
        row = s.get(Workspace, workspace_id)
        return row if row is not None and row.archived_at is None else None


def active() -> Optional[Workspace]:
    with session_scope() as s:
        return s.scalars(select(Workspace).where(Workspace.is_active.is_(True), Workspace.archived_at.is_(None))).first()


def list_all() -> List[Workspace]:
    with session_scope() as s:
        return list(s.scalars(select(Workspace).where(Workspace.archived_at.is_(None)).order_by(Workspace.created_at)))


def set_active(workspace_id: str) -> None:
    with session_scope() as s:
        s.execute(update(Workspace).values(is_active=False))
        s.execute(update(Workspace).where(Workspace.id == workspace_id).values(is_active=True))


def archive(workspace_id: str) -> None:
    with session_scope() as s:
        row = s.get(Workspace, workspace_id)
        if row is not None:
            row.archived_at = datetime.now(timezone.utc)
            row.is_active = False


def counts() -> Dict[str, Dict[str, int]]:
    """Run / experiment / spec-version counts per workspace, for the switcher."""
    out: Dict[str, Dict[str, int]] = {}
    with session_scope() as s:
        for model, key in ((Run, "runs"), (Experiment, "experiments"), (Specification, "spec_versions")):
            for ws, n in s.execute(select(model.workspace_id, func.count()).group_by(model.workspace_id)):
                out.setdefault(ws or "", {})[key] = n
    return out
