"""Machine DSL: safe YAML loading and strict validation.

The YAML text is only ever parsed as data (PyYAML SafeLoader subclass). It is
never evaluated as Python or C++. Every problem becomes a structured
diagnostic carrying the document path and, where known, the line/column.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

import yaml

MAX_YAML_BYTES = 64 * 1024
MAX_COMPONENTS = 32
MAX_CAPABILITIES = 32
MAX_AGE_TICKS = 1000
MAX_SPEED_LIMIT_MM_S = 800
MAX_IPC_TIMEOUT_MS = 1000
ID_RE = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
COMPONENT_KINDS = ("sensor", "actuator", "power", "service")
FALLBACKS = ("zero_velocity_target",)
CONFIG_KEY_RE = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
MAX_CONFIG_ENTRIES = 16
MAX_CONFIG_STRING = 128

TOP_KEYS = ("schema_version", "machine", "step_ms", "components", "capabilities", "control")
COMPONENT_KEYS = ("kind", "max_age_ticks", "description", "config")
CAPABILITY_KEYS = ("all_of", "any_of", "description")
CONTROL_KEYS = ("requires", "max_speed_mm_s", "fallback", "ipc_timeout_ms")


@dataclass
class Diagnostic:
    severity: str
    path: str
    message: str
    line: Optional[int] = None
    column: Optional[int] = None
    code: str = "E_SPEC"

    def to_dict(self) -> Dict[str, Any]:
        return {
            "severity": self.severity,
            "path": self.path,
            "message": self.message,
            "line": self.line,
            "column": self.column,
            "code": self.code,
        }


@dataclass(frozen=True)
class Component:
    id: str
    kind: str
    max_age_ticks: int
    description: Optional[str] = None
    config: Tuple[Tuple[str, Any], ...] = ()


@dataclass(frozen=True)
class Capability:
    id: str
    all_of: Tuple[str, ...]
    any_of: Tuple[str, ...] = ()
    description: Optional[str] = None


@dataclass(frozen=True)
class Control:
    requires: str
    max_speed_mm_s: int
    fallback: str
    ipc_timeout_ms: int


@dataclass(frozen=True)
class MachineSpec:
    schema_version: int
    machine: str
    step_ms: int
    components: Tuple[Component, ...]
    capabilities: Tuple[Capability, ...]
    control: Control

    def component(self, cid: str) -> Component:
        for c in self.components:
            if c.id == cid:
                return c
        raise KeyError(cid)

    def capability(self, cid: str) -> Capability:
        for c in self.capabilities:
            if c.id == cid:
                return c
        raise KeyError(cid)

    @property
    def component_ids(self) -> List[str]:
        return [c.id for c in self.components]

    @property
    def capability_ids(self) -> List[str]:
        return [c.id for c in self.capabilities]

    def canonical(self) -> Dict[str, Any]:
        """Order-independent canonical form (sorted ids and dependency lists)."""
        comps = []
        for c in sorted(self.components, key=lambda c: c.id):
            entry: Dict[str, Any] = {"id": c.id, "kind": c.kind, "max_age_ticks": c.max_age_ticks}
            if c.description:
                entry["description"] = c.description
            if c.config:
                entry["config"] = {k: v for k, v in sorted(c.config)}
            comps.append(entry)
        caps = []
        for c in sorted(self.capabilities, key=lambda c: c.id):
            entry = {"id": c.id, "all_of": sorted(c.all_of)}
            if c.any_of:
                entry["any_of"] = sorted(c.any_of)
            if c.description:
                entry["description"] = c.description
            caps.append(entry)
        return {
            "schema_version": self.schema_version,
            "machine": self.machine,
            "step_ms": self.step_ms,
            "components": comps,
            "capabilities": caps,
            "control": {
                "requires": self.control.requires,
                "max_speed_mm_s": self.control.max_speed_mm_s,
                "fallback": self.control.fallback,
                "ipc_timeout_ms": self.control.ipc_timeout_ms,
            },
        }

    def canonical_json(self) -> str:
        return canonical_json(self.canonical())

    def spec_hash(self) -> str:
        return hashlib.sha256(self.canonical_json().encode("utf-8")).hexdigest()

    def to_frontend(self) -> Dict[str, Any]:
        """Shape of ``MachineSpec`` in ``studio/src/engine/spec.ts``."""
        canon = self.canonical()
        for cap in canon["capabilities"]:
            cap.setdefault("all_of", [])
        return canon


def canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


# --------------------------------------------------------------------------
# Safe loader: duplicate keys, aliases and non-string keys are rejected.
# --------------------------------------------------------------------------


class SpecYamlError(Exception):
    def __init__(self, message: str, line: Optional[int] = None, column: Optional[int] = None):
        super().__init__(message)
        self.line = line
        self.column = column


class _StrictLoader(yaml.SafeLoader):
    """SafeLoader that refuses duplicate keys, aliases and complex keys."""

    def compose_node(self, parent, index):  # type: ignore[override]
        if self.check_event(yaml.AliasEvent):
            event = self.peek_event()
            raise SpecYamlError(
                "YAML aliases are not allowed in machine specifications",
                event.start_mark.line + 1,
                event.start_mark.column + 1,
            )
        return super().compose_node(parent, index)

    def construct_mapping(self, node, deep=False):  # type: ignore[override]
        if not isinstance(node, yaml.MappingNode):
            raise SpecYamlError("expected a mapping", node.start_mark.line + 1, node.start_mark.column + 1)
        seen: Dict[Any, Any] = {}
        for key_node, _value_node in node.value:
            if not isinstance(key_node, yaml.ScalarNode):
                raise SpecYamlError("mapping keys must be plain strings", key_node.start_mark.line + 1, key_node.start_mark.column + 1)
            key = self.construct_object(key_node, deep=deep)
            if not isinstance(key, str):
                raise SpecYamlError(
                    f"mapping key {key!r} must be a string",
                    key_node.start_mark.line + 1,
                    key_node.start_mark.column + 1,
                )
            if key in seen:
                raise SpecYamlError(
                    f'duplicate key "{key}"',
                    key_node.start_mark.line + 1,
                    key_node.start_mark.column + 1,
                )
            seen[key] = True
        return super().construct_mapping(node, deep=deep)


def _collect_marks(node: Any, path: str, marks: Dict[str, Tuple[int, int]]) -> None:
    marks.setdefault(path, (node.start_mark.line + 1, node.start_mark.column + 1))
    if isinstance(node, yaml.MappingNode):
        for key_node, value_node in node.value:
            key = key_node.value if isinstance(key_node, yaml.ScalarNode) else "?"
            child = key if path == "$" else f"{path}.{key}"
            marks[child] = (key_node.start_mark.line + 1, key_node.start_mark.column + 1)
            _collect_marks(value_node, child, marks)
    elif isinstance(node, yaml.SequenceNode):
        for i, item in enumerate(node.value):
            _collect_marks(item, f"{path}[{i}]", marks)


def load_yaml(text: str) -> Tuple[Any, Dict[str, Tuple[int, int]]]:
    """Parse YAML safely; returns (data, path→(line, column))."""
    loader = _StrictLoader(text)
    try:
        node = loader.get_single_node()
        marks: Dict[str, Tuple[int, int]] = {}
        if node is None:
            return None, marks
        _collect_marks(node, "$", marks)
        data = loader.construct_document(node)
        return data, marks
    except SpecYamlError:
        raise
    except yaml.MarkedYAMLError as exc:
        mark = exc.problem_mark
        raise SpecYamlError(
            f"YAML syntax error: {exc.problem or exc}",
            mark.line + 1 if mark else None,
            mark.column + 1 if mark else None,
        ) from None
    except yaml.YAMLError as exc:
        raise SpecYamlError(f"YAML error: {exc}") from None
    finally:
        loader.dispose()


# --------------------------------------------------------------------------
# Validation
# --------------------------------------------------------------------------


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


class _Validator:
    def __init__(self, marks: Dict[str, Tuple[int, int]]):
        self.marks = marks
        self.diagnostics: List[Diagnostic] = []

    def error(self, path: str, message: str, code: str = "E_SPEC") -> None:
        line, col = self.marks.get(path, (None, None))
        if line is None:
            # fall back to the closest parent with a known location
            parent = path
            while "." in parent and line is None:
                parent = parent.rsplit(".", 1)[0]
                line, col = self.marks.get(parent, (None, None))
        self.diagnostics.append(Diagnostic("error", path, message, line, col, code))

    def check_keys(self, value: Dict[str, Any], allowed: Tuple[str, ...], path: str) -> None:
        for key in value:
            if key not in allowed:
                child = key if path == "$" else f"{path}.{key}"
                self.error(child, f'unknown field "{key}"', "E_UNKNOWN_FIELD")

    def int_field(self, value: Any, path: str, lo: int, hi: int) -> Optional[int]:
        if not _is_int(value):
            self.error(path, f"must be an integer {lo}..{hi}", "E_TYPE")
            return None
        if value < lo or value > hi:
            self.error(path, f"must be an integer {lo}..{hi}", "E_RANGE")
            return None
        return int(value)


def validate_data(raw: Any, marks: Optional[Dict[str, Tuple[int, int]]] = None) -> Tuple[Optional[MachineSpec], List[Diagnostic]]:
    v = _Validator(marks or {})
    if not isinstance(raw, dict):
        v.error("$", "specification must be a mapping", "E_TYPE")
        return None, v.diagnostics
    v.check_keys(raw, TOP_KEYS, "$")
    for key in TOP_KEYS:
        if key not in raw:
            v.error(key, "required", "E_REQUIRED")

    if "schema_version" in raw and (not _is_int(raw["schema_version"]) or raw["schema_version"] != 1):
        v.error("schema_version", "must be 1", "E_SCHEMA_VERSION")
    machine = raw.get("machine")
    if "machine" in raw and (not isinstance(machine, str) or not ID_RE.match(machine)):
        v.error("machine", "must be lowercase snake_case (max 32 characters)", "E_IDENTIFIER")
    step_ms = v.int_field(raw["step_ms"], "step_ms", 1, 1000) if "step_ms" in raw else None

    # ---- components -----------------------------------------------------
    components: List[Component] = []
    raw_components = raw.get("components")
    if "components" in raw and not isinstance(raw_components, dict):
        v.error("components", "must be a mapping of component id to definition", "E_TYPE")
        raw_components = {}
    raw_components = raw_components or {}
    if "components" in raw and not (1 <= len(raw_components) <= MAX_COMPONENTS):
        v.error("components", f"must contain 1..{MAX_COMPONENTS} components", "E_LIMIT")
    for cid, value in raw_components.items():
        path = f"components.{cid}"
        if not ID_RE.match(cid):
            v.error(path, "identifier must be lowercase snake_case (max 32 characters)", "E_IDENTIFIER")
        if not isinstance(value, dict):
            v.error(path, "must be a mapping", "E_TYPE")
            continue
        v.check_keys(value, COMPONENT_KEYS, path)
        kind = value.get("kind")
        if kind not in COMPONENT_KINDS:
            v.error(f"{path}.kind", f"must be one of {', '.join(COMPONENT_KINDS)}", "E_ENUM")
        if "max_age_ticks" not in value:
            v.error(f"{path}.max_age_ticks", "required", "E_REQUIRED")
            age = None
        else:
            age = v.int_field(value["max_age_ticks"], f"{path}.max_age_ticks", 0, MAX_AGE_TICKS)
        description = value.get("description")
        if description is not None and (not isinstance(description, str) or len(description) > 200):
            v.error(f"{path}.description", "must be a string of at most 200 characters", "E_TYPE")
            description = None
        config_items: List[Tuple[str, Any]] = []
        config = value.get("config")
        if config is not None:
            if not isinstance(config, dict) or len(config) > MAX_CONFIG_ENTRIES:
                v.error(f"{path}.config", f"must be a mapping of at most {MAX_CONFIG_ENTRIES} scalar entries", "E_TYPE")
            else:
                for ck, cv in config.items():
                    cpath = f"{path}.config.{ck}"
                    if not CONFIG_KEY_RE.match(ck):
                        v.error(cpath, "config keys must be lowercase snake_case", "E_IDENTIFIER")
                    elif isinstance(cv, bool) or _is_int(cv) or (isinstance(cv, str) and len(cv) <= MAX_CONFIG_STRING):
                        config_items.append((ck, cv))
                    elif isinstance(cv, float):
                        v.error(cpath, "floating-point values are not allowed; use integer units", "E_TYPE")
                    else:
                        v.error(cpath, "must be a boolean, integer or short string", "E_TYPE")
        if kind in COMPONENT_KINDS and age is not None and ID_RE.match(cid):
            components.append(Component(cid, kind, age, description, tuple(sorted(config_items))))

    # ---- capabilities ---------------------------------------------------
    capabilities: List[Capability] = []
    raw_caps = raw.get("capabilities")
    if "capabilities" in raw and not isinstance(raw_caps, dict):
        v.error("capabilities", "must be a mapping of capability id to rule", "E_TYPE")
        raw_caps = {}
    raw_caps = raw_caps or {}
    if "capabilities" in raw and not (1 <= len(raw_caps) <= MAX_CAPABILITIES):
        v.error("capabilities", f"must contain 1..{MAX_CAPABILITIES} capabilities", "E_LIMIT")

    component_names = set(raw_components.keys())
    capability_names = set(raw_caps.keys())
    for name in sorted(component_names & capability_names):
        v.error(f"capabilities.{name}", f'"{name}" is used by both a component and a capability', "E_NAME_COLLISION")

    for cid, value in raw_caps.items():
        path = f"capabilities.{cid}"
        if not ID_RE.match(cid):
            v.error(path, "identifier must be lowercase snake_case (max 32 characters)", "E_IDENTIFIER")
        if not isinstance(value, dict):
            v.error(path, "must be a mapping with all_of and/or any_of", "E_TYPE")
            continue
        v.check_keys(value, CAPABILITY_KEYS, path)
        lists: Dict[str, List[str]] = {}
        ok = True
        for key in ("all_of", "any_of"):
            if key not in value:
                continue
            items = value[key]
            lpath = f"{path}.{key}"
            if not isinstance(items, list) or len(items) == 0:
                v.error(lpath, "must be a non-empty list", "E_EMPTY_DEPENDENCIES")
                ok = False
                continue
            seen = set()
            clean: List[str] = []
            for i, dep in enumerate(items):
                ipath = f"{lpath}[{i}]"
                if not isinstance(dep, str):
                    v.error(ipath, "must be a string identifier", "E_TYPE")
                    ok = False
                    continue
                if dep == cid:
                    v.error(ipath, f'capability "{cid}" cannot depend on itself', "E_SELF_DEPENDENCY")
                    ok = False
                    continue
                if dep not in component_names and dep not in capability_names:
                    v.error(ipath, f'unknown dependency "{dep}"', "E_UNKNOWN_DEPENDENCY")
                    ok = False
                    continue
                if dep in seen:
                    v.error(ipath, f'duplicate dependency "{dep}"', "E_DUPLICATE_DEPENDENCY")
                    ok = False
                    continue
                seen.add(dep)
                clean.append(dep)
            lists[key] = clean
        if "all_of" not in value and "any_of" not in value:
            v.error(path, "must declare all_of and/or any_of", "E_EMPTY_DEPENDENCIES")
            ok = False
        both = set(lists.get("all_of", [])) & set(lists.get("any_of", []))
        for dep in sorted(both):
            v.error(path, f'"{dep}" appears in both all_of and any_of', "E_DUPLICATE_DEPENDENCY")
            ok = False
        description = value.get("description")
        if description is not None and (not isinstance(description, str) or len(description) > 200):
            v.error(f"{path}.description", "must be a string of at most 200 characters", "E_TYPE")
            description = None
        if ok and ID_RE.match(cid):
            capabilities.append(Capability(cid, tuple(lists.get("all_of", [])), tuple(lists.get("any_of", [])), description))

    # ---- cycles -----------------------------------------------------------
    from .graph import find_cycle  # local import to avoid a cycle at import time

    cap_deps = {c.id: [d for d in (*c.all_of, *c.any_of) if d in capability_names] for c in capabilities}
    cycle = find_cycle(cap_deps)
    if cycle:
        v.error("capabilities", f"dependency cycle: {' -> '.join(cycle)}", "E_CYCLE")

    # ---- control ----------------------------------------------------------
    control: Optional[Control] = None
    raw_control = raw.get("control")
    if "control" in raw and not isinstance(raw_control, dict):
        v.error("control", "must be a mapping", "E_TYPE")
    elif isinstance(raw_control, dict):
        v.check_keys(raw_control, CONTROL_KEYS, "control")
        for key in CONTROL_KEYS:
            if key not in raw_control:
                v.error(f"control.{key}", "required", "E_REQUIRED")
        requires = raw_control.get("requires")
        if "requires" in raw_control and (not isinstance(requires, str) or requires not in capability_names):
            v.error("control.requires", "must reference a declared capability", "E_UNKNOWN_DEPENDENCY")
        speed = v.int_field(raw_control["max_speed_mm_s"], "control.max_speed_mm_s", 1, MAX_SPEED_LIMIT_MM_S) if "max_speed_mm_s" in raw_control else None
        fallback = raw_control.get("fallback")
        if "fallback" in raw_control and fallback not in FALLBACKS:
            v.error("control.fallback", f"unsupported fallback; must be one of {', '.join(FALLBACKS)}", "E_POLICY")
        timeout = v.int_field(raw_control["ipc_timeout_ms"], "control.ipc_timeout_ms", 1, MAX_IPC_TIMEOUT_MS) if "ipc_timeout_ms" in raw_control else None
        if isinstance(requires, str) and requires in capability_names and speed is not None and timeout is not None and fallback in FALLBACKS:
            control = Control(requires, speed, str(fallback), timeout)

    if any(d.severity == "error" for d in v.diagnostics) or control is None or step_ms is None:
        if not v.diagnostics:
            v.error("$", "specification is incomplete", "E_REQUIRED")
        return None, v.diagnostics

    spec = MachineSpec(
        schema_version=1,
        machine=str(machine),
        step_ms=step_ms,
        components=tuple(sorted(components, key=lambda c: c.id)),
        capabilities=tuple(sorted(capabilities, key=lambda c: c.id)),
        control=control,
    )
    return spec, v.diagnostics


def parse_spec(text: str) -> Tuple[Optional[MachineSpec], List[Diagnostic]]:
    """Parse and validate YAML (JSON is valid YAML) text into a MachineSpec."""
    if not isinstance(text, str):
        return None, [Diagnostic("error", "$", "specification must be text", code="E_TYPE")]
    size = len(text.encode("utf-8"))
    if size > MAX_YAML_BYTES:
        return None, [Diagnostic("error", "$", f"YAML exceeds the 64 KiB limit ({size} bytes)", code="E_LIMIT")]
    if not text.strip():
        return None, [Diagnostic("error", "$", "specification is empty", code="E_REQUIRED")]
    try:
        raw, marks = load_yaml(text)
    except SpecYamlError as exc:
        return None, [Diagnostic("error", "$", f"YAML: {exc}", exc.line, exc.column, "E_YAML")]
    return validate_data(raw, marks)


def spec_from_canonical(canon: Dict[str, Any]) -> MachineSpec:
    """Rebuild a spec from its stored canonical JSON (already validated)."""
    raw = {
        "schema_version": canon["schema_version"],
        "machine": canon["machine"],
        "step_ms": canon["step_ms"],
        "components": {
            c["id"]: {k: c[k] for k in ("kind", "max_age_ticks", "description", "config") if k in c}
            for c in canon["components"]
        },
        "capabilities": {
            c["id"]: {k: c[k] for k in ("all_of", "any_of", "description") if k in c and c[k]}
            for c in canon["capabilities"]
        },
        "control": canon["control"],
    }
    spec, diags = validate_data(raw)
    if spec is None:
        raise ValueError("stored specification no longer validates: " + "; ".join(d.message for d in diags))
    return spec
