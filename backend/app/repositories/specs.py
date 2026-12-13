"""Specification versions (one history per workspace)."""

from __future__ import annotations

from typing import List, Optional

from sqlalchemy import func, select, update

from ..database.db import session_scope
from ..models import Specification


def save_version(workspace_id: str, machine: str, spec_hash: str, yaml_text: str, canonical_json: str,
                 make_current: bool = True) -> Specification:
    with session_scope() as s:
        scoped = Specification.workspace_id == workspace_id
        latest = s.scalars(select(Specification).where(scoped).order_by(Specification.version.desc()).limit(1)).first()
        if latest is not None and latest.yaml_text == yaml_text:
            if make_current and not latest.is_current:
                s.execute(update(Specification).where(scoped).values(is_current=False))
                latest.is_current = True
            return latest
        version = (s.scalar(select(func.max(Specification.version)).where(scoped)) or 0) + 1
        if make_current:
            s.execute(update(Specification).where(scoped).values(is_current=False))
        row = Specification(
            workspace_id=workspace_id, version=version, machine=machine, spec_hash=spec_hash, yaml_text=yaml_text,
            canonical_json=canonical_json, is_current=make_current,
        )
        s.add(row)
        s.flush()
        return row


def current(workspace_id: str) -> Optional[Specification]:
    with session_scope() as s:
        return s.scalars(
            select(Specification)
            .where(Specification.workspace_id == workspace_id, Specification.is_current.is_(True))
            .order_by(Specification.version.desc())
        ).first()


def by_hash(spec_hash: str) -> Optional[Specification]:
    """Any workspace: a spec hash fully determines the graph, so historical runs stay inspectable."""
    with session_scope() as s:
        return s.scalars(
            select(Specification).where(Specification.spec_hash == spec_hash).order_by(Specification.id.desc())
        ).first()


def list_versions(workspace_id: str, limit: int = 50) -> List[Specification]:
    with session_scope() as s:
        return list(s.scalars(
            select(Specification).where(Specification.workspace_id == workspace_id)
            .order_by(Specification.version.desc()).limit(limit)
        ))
