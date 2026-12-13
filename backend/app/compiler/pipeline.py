"""Compiler pipeline: YAML -> validated spec -> graph -> C++/JSON artifacts.

Artifacts are written to a temporary directory and only published (atomic
rename) after every artifact has been generated successfully. Published
artifact directories are keyed by spec hash and never overwritten.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from .codegen import COMPILER_NAME, COMPILER_VERSION, emit_capabilities_header, emit_generated_tests
from .graph import MachineGraph
from .spec import Diagnostic, MachineSpec, parse_spec

ARTIFACT_NAMES = ("capabilities.hpp", "graph.json", "manifest.json", "generated_tests.cpp")
STAGES = (
    "parse",
    "schema_validation",
    "graph_construction",
    "cycle_detection",
    "topological_sort",
    "node_indexing",
    "policy_generation",
    "cpp_generation",
    "artifact_generation",
    "hashing",
)


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


@dataclass
class CompileOutcome:
    ok: bool
    diagnostics: List[Diagnostic]
    spec: Optional[MachineSpec] = None
    graph: Optional[MachineGraph] = None
    spec_hash: Optional[str] = None
    artifacts: Dict[str, str] = field(default_factory=dict)
    artifact_hashes: Dict[str, str] = field(default_factory=dict)
    artifact_dir: Optional[Path] = None
    stages: List[Dict[str, Any]] = field(default_factory=list)
    duration_ms: float = 0.0
    reused_existing: bool = False


def _graph_json(graph: MachineGraph) -> str:
    return json.dumps(graph.to_graph_json(), indent=2, sort_keys=False) + "\n"


def generate_artifacts(graph: MachineGraph, generated_at: Optional[str] = None) -> Dict[str, str]:
    header = emit_capabilities_header(graph)
    graph_json = _graph_json(graph)
    tests = emit_generated_tests(graph)
    content = {"capabilities.hpp": header, "graph.json": graph_json, "generated_tests.cpp": tests}
    hashes = {name: {"sha256": sha256_text(text), "bytes": len(text.encode("utf-8"))} for name, text in content.items()}
    combined = sha256_text("".join(hashes[n]["sha256"] for n in sorted(hashes)))
    manifest = {
        "schema_version": graph.spec.schema_version,
        "compiler": COMPILER_NAME,
        "compiler_version": COMPILER_VERSION,
        "machine": graph.spec.machine,
        "spec_hash": graph.spec_hash,
        "content_hash": combined,
        "component_count": graph.ncomp,
        "capability_count": graph.ncap,
        "node_count": graph.nnode,
        "control_requires": graph.spec.control.requires,
        "artifacts": hashes,
        "generated_at": generated_at or datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "status": "generated",
        "note": "Generated source only. A native binary exists only after scripts/build_qnx.sh succeeds.",
    }
    content["manifest.json"] = json.dumps(manifest, indent=2) + "\n"
    return content


def _publish(artifacts: Dict[str, str], target: Path) -> bool:
    """Write into a temp dir next to ``target`` and atomically rename it.

    Returns False if ``target`` already existed (artifacts are immutable).
    """
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        return False
    tmp = Path(tempfile.mkdtemp(prefix=".tmp-", dir=str(target.parent)))
    try:
        for name in ARTIFACT_NAMES:
            (tmp / name).write_text(artifacts[name], encoding="utf-8")
        os.replace(tmp, target)
        return True
    except OSError:
        shutil.rmtree(tmp, ignore_errors=True)
        if target.exists():  # a concurrent compile published the same hash
            return False
        raise


def read_published(target: Path) -> Dict[str, str]:
    return {name: (target / name).read_text(encoding="utf-8") for name in ARTIFACT_NAMES}


def compile_spec(text: str, output_root: Optional[Path] = None) -> CompileOutcome:
    t0 = time.perf_counter()
    stages: List[Dict[str, Any]] = []

    def stage(name: str, ok: bool, detail: str = "") -> None:
        stages.append({"stage": name, "ok": ok, "detail": detail})

    spec, diagnostics = parse_spec(text)
    if spec is None:
        failed = "parse" if any(d.code == "E_YAML" or d.code == "E_LIMIT" and d.path == "$" for d in diagnostics) else "schema_validation"
        if any(d.code == "E_CYCLE" for d in diagnostics):
            failed = "cycle_detection"
        for name in STAGES:
            if name == failed:
                stage(name, False, f"{len([d for d in diagnostics if d.severity == 'error'])} error(s)")
                break
            stage(name, True)
        return CompileOutcome(False, diagnostics, stages=stages, duration_ms=(time.perf_counter() - t0) * 1000)

    stage("parse", True)
    stage("schema_validation", True)
    spec_hash = spec.spec_hash()
    graph = MachineGraph(spec, spec_hash)
    stage("graph_construction", True, f"{graph.nnode} nodes, {len(graph.edges())} edges")
    stage("cycle_detection", True, "acyclic")
    stage("topological_sort", True, " -> ".join(graph.capability_order))
    stage("node_indexing", True, ", ".join(f"{n}={i}" for n, i in graph.index.items()))

    artifacts = generate_artifacts(graph)
    stage("policy_generation", True, f"control requires {spec.control.requires}")
    stage("cpp_generation", True, "capabilities.hpp, generated_tests.cpp")

    artifact_dir: Optional[Path] = None
    reused = False
    if output_root is not None:
        artifact_dir = output_root / spec_hash
        published = _publish(artifacts, artifact_dir)
        if not published:
            reused = True
            artifacts = read_published(artifact_dir)
    stage("artifact_generation", True, str(artifact_dir) if artifact_dir else "in memory")
    hashes = {name: sha256_text(t) for name, t in artifacts.items()}
    stage("hashing", True, f"spec {spec_hash[:12]}")

    return CompileOutcome(
        ok=True,
        diagnostics=diagnostics,
        spec=spec,
        graph=graph,
        spec_hash=spec_hash,
        artifacts=artifacts,
        artifact_hashes=hashes,
        artifact_dir=artifact_dir,
        stages=stages,
        duration_ms=round((time.perf_counter() - t0) * 1000, 3),
        reused_existing=reused,
    )
