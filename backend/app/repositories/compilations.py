"""Compilation records."""

from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from sqlalchemy import select

from ..database.db import session_scope
from ..models import Compilation


def add(compile_id: str, spec_id: Optional[int], spec_hash: Optional[str], ok: bool, diagnostics: List[Dict[str, Any]],
        stages: List[Dict[str, Any]], artifact_dir: Optional[str], artifact_hashes: Dict[str, str], duration_ms: float) -> Compilation:
    with session_scope() as s:
        row = Compilation(
            id=compile_id, spec_id=spec_id, spec_hash=spec_hash, ok=ok,
            diagnostics_json=json.dumps(diagnostics), stages_json=json.dumps(stages),
            artifact_dir=artifact_dir, artifact_hashes_json=json.dumps(artifact_hashes), duration_ms=duration_ms,
        )
        s.add(row)
        return row


def get(compile_id: str) -> Optional[Compilation]:
    with session_scope() as s:
        return s.get(Compilation, compile_id)


def latest(ok_only: bool = False) -> Optional[Compilation]:
    with session_scope() as s:
        q = select(Compilation)
        if ok_only:
            q = q.where(Compilation.ok.is_(True))
        return s.scalars(q.order_by(Compilation.created_at.desc()).limit(1)).first()


def latest_for_hash(spec_hash: str) -> Optional[Compilation]:
    with session_scope() as s:
        return s.scalars(
            select(Compilation).where(Compilation.spec_hash == spec_hash, Compilation.ok.is_(True))
            .order_by(Compilation.created_at.desc()).limit(1)
        ).first()


def history(limit: int = 50) -> List[Compilation]:
    with session_scope() as s:
        return list(s.scalars(select(Compilation).order_by(Compilation.created_at.desc()).limit(limit)))
