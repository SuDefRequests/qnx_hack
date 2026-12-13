"""Workspaces: one robot project each, with its own specification history,
generated artifacts (content-addressed by spec hash), runs and experiments.

Switching changes the active spec for every view and recompiles it. Deleting
archives the workspace: it disappears from the switcher, but its recorded
traces are never modified or removed.
"""

from __future__ import annotations

import logging
import uuid
from typing import Any, Dict, List, Optional

from ..compiler.spec import parse_spec
from ..errors import BadRequest, Conflict, NotFound, ValidationFailed
from ..repositories import specs as spec_repo
from ..repositories import workspaces as ws_repo
from .machine_service import MachineService, diagnostics_to_dicts
from .run_service import RunService
from .templates import list_templates, template_ids

log = logging.getLogger("aion.workspaces")


class WorkspaceService:
    def __init__(self, machine: MachineService, runs: RunService, hardware: Optional[Any] = None):
        self.machine = machine
        self.runs = runs
        self.hardware = hardware

    # ------------------------------------------------------------------
    def templates(self) -> List[Dict[str, str]]:
        return list_templates()

    def list(self) -> Dict[str, Any]:
        counts = ws_repo.counts()
        out = []
        for w in ws_repo.list_all():
            spec = spec_repo.current(w.id)
            c = counts.get(w.id, {})
            out.append({
                "id": w.id, "name": w.name, "template": w.template, "active": w.id == self.machine.workspace_id,
                "machine": spec.machine if spec else None, "spec_hash": spec.spec_hash if spec else None,
                "spec_version": spec.version if spec else None, "created_at": w.created_at.isoformat(),
                "runs": c.get("runs", 0), "experiments": c.get("experiments", 0),
            })
        return {"active_id": self.machine.workspace_id, "workspaces": out}

    # ------------------------------------------------------------------
    def _ensure_idle(self, action: str) -> None:
        active = self.runs.active
        if active is not None and not active.done.is_set():
            raise Conflict(f"run {active.run_id} is active; stop it before you {action}",
                           {"active_run_id": active.run_id})
        if self.hardware is not None and self.hardware.client is not None:
            raise Conflict(f"a robot is connected; disconnect it before you {action} "
                           "(its controller is bound to this workspace's specification)")

    def create(self, name: str, template: Optional[str], yaml_text: str, run_baseline: bool) -> Dict[str, Any]:
        name = name.strip()
        if not name:
            raise BadRequest("workspace name must not be empty")
        if template is not None and template not in template_ids():
            raise BadRequest(f"unknown template {template}; expected one of {', '.join(template_ids())}")
        spec, diags = parse_spec(yaml_text)
        if spec is None:
            raise ValidationFailed("the initial machine specification is invalid", diagnostics_to_dicts(diags))
        self._ensure_idle("create and switch to a new workspace")
        ws_id = str(uuid.uuid4())
        ws_repo.create(ws_id, name, template)
        spec_repo.save_version(ws_id, spec.machine, spec.spec_hash(), yaml_text, spec.canonical_json())
        log.info("created workspace %s (%s) from %s", ws_id, name, template or "custom YAML")
        result = self.activate(ws_id)
        baseline = None
        if run_baseline:
            # A real SIMULATED execution of the new spec, so every view has a recorded run.
            baseline = self.runs.start_run("E01", "SIMULATED", [], "Baseline (no faults)", 500, 42, 6000, False, True)
        result["baseline_run"] = baseline
        return result

    def activate(self, workspace_id: str) -> Dict[str, Any]:
        if ws_repo.get(workspace_id) is None:
            raise NotFound(f"workspace {workspace_id} not found")
        if workspace_id != self.machine.workspace_id:
            self._ensure_idle("switch workspaces")
        ws_repo.set_active(workspace_id)
        self.machine.load_workspace(workspace_id)
        compiled = self.machine.last_attempt
        return {
            **self.list(),
            "compile": {"ok": bool(compiled and compiled.ok), "spec_hash": compiled.spec_hash if compiled else None},
        }

    def delete(self, workspace_id: str) -> Dict[str, Any]:
        if ws_repo.get(workspace_id) is None:
            raise NotFound(f"workspace {workspace_id} not found")
        if workspace_id == self.machine.workspace_id:
            raise Conflict("cannot delete the active workspace; switch to another one first")
        ws_repo.archive(workspace_id)
        log.info("archived workspace %s (traces retained)", workspace_id)
        return {**self.list(), "archived": workspace_id,
                "note": "The workspace is hidden; its recorded traces are retained unchanged on disk."}
