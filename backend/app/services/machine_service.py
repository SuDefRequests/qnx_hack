"""Machine specification + compiler service (single source of truth for the graph)."""

from __future__ import annotations

import json
import logging
import threading
import uuid
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..compiler.graph import MachineGraph
from ..compiler.pipeline import ARTIFACT_NAMES, CompileOutcome, compile_spec, read_published
from ..compiler.spec import MachineSpec, parse_spec, spec_from_canonical
from ..config import Settings
from ..errors import NotFound, ValidationFailed
from ..repositories import compilations as compile_repo
from ..repositories import specs as spec_repo
from ..repositories import workspaces as ws_repo

log = logging.getLogger("aion.machine")


def display_path(path: Path, root: Path) -> str:
    try:
        return str(path.resolve().relative_to(root.resolve()))
    except ValueError:
        return str(path)


def diagnostics_to_dicts(diags) -> List[Dict[str, Any]]:
    return [d.to_dict() for d in diags]


@lru_cache(maxsize=64)
def _graph_from_canonical(canonical_json: str, spec_hash: str) -> MachineGraph:
    spec = spec_from_canonical(json.loads(canonical_json))
    if spec.spec_hash() != spec_hash:
        raise ValueError("stored specification hash mismatch")
    return MachineGraph(spec, spec_hash)


class MachineService:
    def __init__(self, settings: Settings):
        self.settings = settings
        self._lock = threading.Lock()
        self.workspace_id: str = "default"
        self.current_yaml: str = ""
        self.current_spec_id: Optional[int] = None
        self.current_version: Optional[int] = None
        self.last_compile: Optional[CompileOutcome] = None
        self.last_compile_id: Optional[str] = None
        self.last_compile_at: Optional[str] = None
        self.last_attempt: Optional[CompileOutcome] = None
        self.last_attempt_id: Optional[str] = None
        self.compiling = False

    # ------------------------------------------------------------------
    def bootstrap(self) -> None:
        ws = ws_repo.active() or (ws_repo.list_all() or [None])[0]
        if ws is None:
            raise RuntimeError("no workspace exists; the database migration should have created one")
        ws_repo.set_active(ws.id)
        self.load_workspace(ws.id)

    def load_workspace(self, workspace_id: str) -> None:
        """Make ``workspace_id`` current: its latest specification becomes the
        spec every run, build and comparison uses, and it is compiled now."""
        row = spec_repo.current(workspace_id)
        if row is None:
            text = self.settings.default_spec_path.read_text(encoding="utf-8")
            spec, diags = parse_spec(text)
            if spec is None:
                raise RuntimeError("bundled warehouse_bot specification is invalid: " + str(diagnostics_to_dicts(diags)))
            row = spec_repo.save_version(workspace_id, spec.machine, spec.spec_hash(), text, spec.canonical_json())
        with self._lock:
            self.workspace_id = workspace_id
            self.current_yaml = row.yaml_text
            self.current_spec_id = row.id
            self.current_version = row.version
            self.last_compile = None
            self.last_compile_id = None
        self.compile(None)

    # ------------------------------------------------------------------
    def validate(self, text: str) -> Dict[str, Any]:
        spec, diags = parse_spec(text)
        result: Dict[str, Any] = {"ok": spec is not None, "diagnostics": diagnostics_to_dicts(diags)}
        if spec is not None:
            h = spec.spec_hash()
            g = MachineGraph(spec, h)
            result.update({"spec_hash": h, "spec": spec.to_frontend(), "graph": g.to_frontend()})
        return result

    def save(self, text: str) -> Dict[str, Any]:
        spec, diags = parse_spec(text)
        if spec is None:
            raise ValidationFailed("machine specification is invalid", diagnostics_to_dicts(diags))
        with self._lock:
            row = spec_repo.save_version(self.workspace_id, spec.machine, spec.spec_hash(), text, spec.canonical_json())
            self.current_yaml = text
            self.current_spec_id = row.id
            self.current_version = row.version
        return self.specification()

    def specification(self) -> Dict[str, Any]:
        spec, diags = parse_spec(self.current_yaml)
        compiled = self.last_compile
        return {
            "workspace_id": self.workspace_id,
            "version": self.current_version,
            "yaml": self.current_yaml,
            "spec_hash": spec.spec_hash() if spec else None,
            "spec": spec.to_frontend() if spec else None,
            "diagnostics": diagnostics_to_dicts(diags),
            "compiled_spec_hash": compiled.spec_hash if compiled and compiled.ok else None,
            "versions": [
                {"version": r.version, "spec_hash": r.spec_hash, "machine": r.machine, "created_at": r.created_at.isoformat(),
                 "is_current": r.is_current}
                for r in spec_repo.list_versions(self.workspace_id, 20)
            ],
        }

    # ------------------------------------------------------------------
    def compile(self, text: Optional[str]) -> Dict[str, Any]:
        """Compile ``text`` (or the current spec). A successful compile of new
        text also stores it as the current specification version."""
        source = self.current_yaml if text is None else text
        self.compiling = True
        try:
            outcome = compile_spec(source, self.settings.generated_dir)
        finally:
            self.compiling = False
        compile_id = str(uuid.uuid4())
        spec_id = None
        if outcome.ok and text is not None and text != self.current_yaml:
            saved = self.save(text)
            spec_id = self.current_spec_id
            log.info("compiled and stored specification version %s", saved["version"])
        elif outcome.ok:
            spec_id = self.current_spec_id
        compile_repo.add(
            compile_id, spec_id, outcome.spec_hash, outcome.ok, diagnostics_to_dicts(outcome.diagnostics), outcome.stages,
            str(outcome.artifact_dir) if outcome.artifact_dir else None, outcome.artifact_hashes, outcome.duration_ms,
        )
        with self._lock:
            # last_attempt reports the latest compile (possibly failed); last_compile
            # is the successful compilation of the current spec that runs use.
            self.last_attempt = outcome
            self.last_attempt_id = compile_id
            self.last_compile_at = datetime.now(timezone.utc).isoformat()
            if outcome.ok:
                self.last_compile = outcome
                self.last_compile_id = compile_id
        return self.compile_response(outcome, compile_id)

    def compile_response(self, outcome: CompileOutcome, compile_id: Optional[str]) -> Dict[str, Any]:
        return {
            "compile_id": compile_id,
            "ok": outcome.ok,
            "status": "generated" if outcome.ok else "failed",
            "spec_hash": outcome.spec_hash,
            "spec": outcome.spec.to_frontend() if outcome.spec else None,
            "graph": outcome.graph.to_frontend() if outcome.graph else None,
            "diagnostics": diagnostics_to_dicts(outcome.diagnostics),
            "artifacts": outcome.artifacts,
            "artifact_hashes": outcome.artifact_hashes,
            "artifact_dir": display_path(outcome.artifact_dir, self.settings.root_dir) if outcome.artifact_dir else None,
            "stages": outcome.stages,
            "duration_ms": outcome.duration_ms,
            "reused_existing": outcome.reused_existing,
            "note": "Generated source only; see /runtime/build for native compilation.",
        }

    # ------------------------------------------------------------------
    def current_graph(self) -> MachineGraph:
        outcome = self.last_compile
        if outcome is None or not outcome.ok or outcome.graph is None:
            raise ValidationFailed("the current machine specification has not compiled successfully")
        return outcome.graph

    def current_spec_hash(self) -> Optional[str]:
        o = self.last_compile
        return o.spec_hash if o and o.ok else None

    def graph_for_hash(self, spec_hash: str) -> MachineGraph:
        current = self.last_compile
        if current and current.ok and current.spec_hash == spec_hash and current.graph is not None:
            return current.graph
        row = spec_repo.by_hash(spec_hash)
        if row is None:
            raise NotFound(f"no stored specification with hash {spec_hash[:12]}")
        return _graph_from_canonical(row.canonical_json, spec_hash)

    def artifact_dir_for(self, spec_hash: str) -> Path:
        d = self.settings.generated_dir / spec_hash
        if not all((d / n).is_file() for n in ARTIFACT_NAMES):
            raise NotFound(f"no generated artifacts for spec {spec_hash[:12]}; compile first")
        return d

    def artifacts(self, spec_hash: Optional[str] = None) -> Dict[str, Any]:
        h = spec_hash or self.current_spec_hash()
        if not h:
            raise NotFound("no successful compilation")
        d = self.artifact_dir_for(h)
        content = read_published(d)
        manifest = json.loads(content["manifest.json"])
        return {"spec_hash": h, "artifact_dir": display_path(d, self.settings.root_dir), "artifacts": content, "manifest": manifest}
