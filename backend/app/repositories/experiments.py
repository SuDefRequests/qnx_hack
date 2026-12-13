"""Counterfactual experiments and replay results."""

from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from sqlalchemy import or_, select

from ..database.db import session_scope
from ..models import Experiment, ReplayResult


def add_experiment(exp_id: str, name: str, parent_run_id: str, child_run_id: str, requested_fork_tick: Optional[int],
                   checkpoint_tick: int, patch: Dict[str, Any], original: List[Dict[str, Any]],
                   modified: List[Dict[str, Any]], spec_hash: str, build_id: str,
                   workspace_id: Optional[str] = None) -> Experiment:
    with session_scope() as s:
        row = Experiment(id=exp_id, workspace_id=workspace_id, name=name, parent_run_id=parent_run_id, child_run_id=child_run_id,
                         requested_fork_tick=requested_fork_tick, checkpoint_tick=checkpoint_tick,
                         patch_json=json.dumps(patch), original_faults_json=json.dumps(original),
                         modified_faults_json=json.dumps(modified), spec_hash=spec_hash, build_id=build_id)
        s.add(row)
        return row


def get_experiment(exp_id: str) -> Optional[Experiment]:
    with session_scope() as s:
        return s.get(Experiment, exp_id)


def list_experiments(run_id: Optional[str] = None, limit: int = 50, workspace_id: Optional[str] = None) -> List[Experiment]:
    with session_scope() as s:
        q = select(Experiment)
        if workspace_id and not run_id:
            q = q.where(Experiment.workspace_id == workspace_id)
        if run_id:
            q = q.where(or_(Experiment.parent_run_id == run_id, Experiment.child_run_id == run_id))
        return list(s.scalars(q.order_by(Experiment.created_at.desc()).limit(limit)))


def add_replay(rep_id: str, source_run_id: str, replay_run_id: Optional[str], status: str, mode: str, total: int,
               matching: int, mismatching: int, first_mismatch: Optional[int], transport_errors: int,
               details: Dict[str, Any]) -> ReplayResult:
    with session_scope() as s:
        row = ReplayResult(id=rep_id, source_run_id=source_run_id, replay_run_id=replay_run_id, status=status,
                           mode=mode, total_ticks=total, matching_ticks=matching, mismatching_ticks=mismatching,
                           first_mismatch_tick=first_mismatch, transport_errors=transport_errors,
                           details_json=json.dumps(details))
        s.add(row)
        return row


def latest_replay(source_run_id: str) -> Optional[ReplayResult]:
    with session_scope() as s:
        return s.scalars(select(ReplayResult).where(ReplayResult.source_run_id == source_run_id)
                         .order_by(ReplayResult.created_at.desc()).limit(1)).first()
