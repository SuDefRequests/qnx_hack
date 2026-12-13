"""Machine Builder endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Path

from ..dependencies import Container, get_container
from ..errors import ValidationFailed
from ..schemas.api import SpecText

router = APIRouter(tags=["machine"])


@router.post("/machine/validate", summary="Validate YAML without storing it")
def validate(body: SpecText, c: Container = Depends(get_container)):
    return c.machine.validate(body.yaml)


def _store(body: SpecText, c: Container):
    result = c.machine.compile(body.yaml)
    if not result["ok"]:
        raise ValidationFailed("machine specification is invalid", result["diagnostics"])
    return {**c.machine.specification(), "compile": {k: result[k] for k in ("compile_id", "spec_hash", "status")}}


@router.post("/machine/specification", status_code=201, summary="Store a new specification version (validated and compiled)")
def create_spec(body: SpecText, c: Container = Depends(get_container)):
    return _store(body, c)


@router.put("/machine/specification", summary="Replace the current specification (new version)")
def update_spec(body: SpecText, c: Container = Depends(get_container)):
    return _store(body, c)


@router.get("/machine/specification", summary="Current specification, hash and version history")
def get_spec(c: Container = Depends(get_container)):
    return c.machine.specification()


@router.get("/graph", summary="Dependency graph of the compiled specification")
def graph(c: Container = Depends(get_container)):
    g = c.machine.current_graph()
    return {
        "spec_hash": g.spec_hash,
        "deployed_hash": c.runtime.connection["spec_hash"] if c.runtime.connection["connected"] else None,
        "graph": g.to_frontend(),
        "graph_json": g.to_graph_json(),
    }


@router.get("/graph/{spec_hash}", summary="Dependency graph of any stored specification (to decode historical runs)")
def graph_for_hash(spec_hash: str = Path(..., pattern=r"^[0-9a-f]{64}$"), c: Container = Depends(get_container)):
    g = c.machine.graph_for_hash(spec_hash)
    return {"spec_hash": g.spec_hash, "graph": g.to_frontend()}


@router.get("/machine/components", summary="Components with freshness limits and dependents")
def components(c: Container = Depends(get_container)):
    g = c.machine.current_graph()
    out = []
    for cid in g.component_order:
        comp = g.spec.component(cid)
        out.append({"id": cid, "name": cid, "kind": comp.kind, "index": g.index[cid], "max_age_ticks": comp.max_age_ticks,
                    "max_age_ms": comp.max_age_ticks * g.spec.step_ms, "description": comp.description,
                    "config": dict(comp.config), "dependents": g.dependents(cid)})
    return {"spec_hash": g.spec_hash, "components": out}


@router.get("/machine/capabilities", summary="Capabilities with rules and topological position")
def capabilities(c: Container = Depends(get_container)):
    g = c.machine.current_graph()
    out = []
    for i, cid in enumerate(g.capability_order):
        cap = g.spec.capability(cid)
        out.append({"id": cid, "index": g.index[cid], "topological_position": i, "all_of": sorted(cap.all_of),
                    "any_of": sorted(cap.any_of), "rule": g.rule_text(cid), "description": cap.description,
                    "dependents": g.dependents(cid), "required_for_motion": cid == g.spec.control.requires})
    return {"spec_hash": g.spec_hash, "control": {"requires": g.spec.control.requires,
            "max_speed_mm_s": g.spec.control.max_speed_mm_s, "fallback": g.spec.control.fallback,
            "ipc_timeout_ms": g.spec.control.ipc_timeout_ms}, "capabilities": out}
