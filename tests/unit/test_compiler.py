"""Machine DSL validation and compiler output."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from app.compiler.graph import topological_order
from app.compiler.pipeline import compile_spec
from app.compiler.spec import parse_spec
from conftest import HAS_CXX, REDUNDANT, WAREHOUSE, graph_of


def errors(text: str):
    spec, diags = parse_spec(text)
    assert spec is None, "expected the specification to be rejected"
    return [(d.code, d.path, d.message) for d in diags]


def test_valid_specification():
    spec, diags = parse_spec(WAREHOUSE)
    assert spec is not None and diags == []
    assert spec.machine == "warehouse_bot"
    assert spec.control.requires == "navigation"


def test_invalid_yaml():
    assert errors("components: [unclosed\n")[0][0] == "E_YAML"


def test_duplicate_yaml_keys():
    text = WAREHOUSE.replace("  imu:\n    kind: sensor", "  lidar:\n    kind: sensor", 1)
    errs = errors(text)
    assert errs[0][0] == "E_YAML" and "duplicate key" in errs[0][2]


def test_yaml_aliases_rejected():
    text = WAREHOUSE.replace("  lidar:\n    kind: sensor\n    max_age_ticks: 5", "  lidar: &a\n    kind: sensor\n    max_age_ticks: 5\n  camera: *a")
    assert "aliases" in errors(text)[0][2]


def test_unknown_field():
    text = WAREHOUSE.replace("    max_age_ticks: 5\n", "    max_age_ticks: 5\n    color: red\n", 1)
    assert any(code == "E_UNKNOWN_FIELD" and path == "components.lidar.color" for code, path, _ in errors(text))


@pytest.mark.parametrize("dep", ["sonar", "teleport"])
def test_unknown_dependency(dep):
    text = WAREHOUSE.replace("all_of: [lidar, imu]", f"all_of: [lidar, {dep}]")
    assert any(code == "E_UNKNOWN_DEPENDENCY" for code, _, _ in errors(text))


def test_unknown_capability_in_control():
    text = WAREHOUSE.replace("requires: navigation", "requires: flight")
    assert any(path == "control.requires" for _, path, _ in errors(text))


def test_dependency_cycle():
    text = WAREHOUSE.replace("all_of: [lidar, imu]", "all_of: [lidar, imu, navigation]")
    assert any(code == "E_CYCLE" for code, _, _ in errors(text))


def test_self_dependency():
    text = WAREHOUSE.replace("all_of: [motor, battery]", "all_of: [motor, battery, locomotion]")
    assert any(code == "E_SELF_DEPENDENCY" for code, _, _ in errors(text))


@pytest.mark.parametrize("age", ["-1", "1001", "true", "2.5", '"5"'])
def test_invalid_age(age):
    text = WAREHOUSE.replace("max_age_ticks: 5", f"max_age_ticks: {age}", 1)
    assert any(path == "components.lidar.max_age_ticks" for _, path, _ in errors(text))


def test_empty_dependencies():
    text = WAREHOUSE.replace("all_of: [lidar, imu]", "all_of: []")
    assert any(code == "E_EMPTY_DEPENDENCIES" for code, _, _ in errors(text))


def test_name_collision():
    text = WAREHOUSE.replace("  planner:\n    kind: service", "  localization:\n    kind: service").replace(
        "planner]", "localization]")
    codes = [code for code, _, _ in errors(text)]
    assert "E_NAME_COLLISION" in codes


def test_unsupported_fallback_and_speed():
    text = WAREHOUSE.replace("fallback: zero_velocity_target", "fallback: coast").replace("max_speed_mm_s: 800", "max_speed_mm_s: 900")
    paths = [p for _, p, _ in errors(text)]
    assert "control.fallback" in paths and "control.max_speed_mm_s" in paths


def test_size_limit():
    text = WAREHOUSE + "#" + "x" * (64 * 1024)
    assert errors(text)[0][0] == "E_LIMIT"


def test_diagnostics_carry_line_numbers():
    text = WAREHOUSE.replace("all_of: [lidar, imu]", "all_of: [lidar, sonar]")
    spec, diags = parse_spec(text)
    assert spec is None and diags[0].line is not None and diags[0].line > 1


def test_topological_sort_is_lexicographic():
    order = topological_order(["z", "b", "a", "c"], {"c": ["a"], "z": ["b"]})
    assert order == ["a", "b", "c", "z"]


def test_stable_node_indexing(warehouse_graph):
    g = warehouse_graph
    assert g.node_order == ["battery", "imu", "lidar", "motor", "planner", "localization", "locomotion", "navigation"]
    assert g.index["navigation"] == 7


def test_hash_and_output_independent_of_key_order(tmp_path):
    reordered = WAREHOUSE.replace(
        "  lidar:\n    kind: sensor\n    max_age_ticks: 5\n\n  imu:\n    kind: sensor\n    max_age_ticks: 3\n",
        "  imu:\n    max_age_ticks: 3\n    kind: sensor\n\n  lidar:\n    max_age_ticks: 5\n    kind: sensor\n",
    ).replace("all_of: [lidar, imu]", "all_of: [imu, lidar]")
    assert reordered != WAREHOUSE
    a, b = compile_spec(WAREHOUSE), compile_spec(reordered)
    assert a.spec_hash == b.spec_hash
    for name in ("capabilities.hpp", "graph.json", "generated_tests.cpp"):
        assert a.artifacts[name] == b.artifacts[name]


def test_artifacts_published_once(tmp_path):
    a = compile_spec(WAREHOUSE, tmp_path)
    b = compile_spec(WAREHOUSE, tmp_path)
    assert a.artifact_dir == b.artifact_dir and b.reused_existing
    assert sorted(p.name for p in a.artifact_dir.iterdir()) == ["capabilities.hpp", "generated_tests.cpp", "graph.json", "manifest.json"]
    assert not any(p.name.startswith(".tmp") for p in tmp_path.iterdir())


def test_failed_compile_publishes_nothing(tmp_path):
    out = compile_spec("schema_version: 2\n", tmp_path)
    assert not out.ok and list(tmp_path.iterdir()) == []


def test_different_graphs_generate_different_policies():
    a, b = compile_spec(WAREHOUSE), compile_spec(REDUNDANT)
    assert a.spec_hash != b.spec_hash
    ha, hb = a.artifacts["capabilities.hpp"], b.artifacts["capabilities.hpp"]
    assert "ok[NODE_LOCALIZATION] = (ok[NODE_IMU] && ok[NODE_LIDAR]);" in ha
    assert "ok[NODE_LOCALIZATION] = (ok[NODE_IMU]) && (ok[NODE_CAMERA] || ok[NODE_LIDAR]);" in hb
    # changing one dependency changes the generated rule and hash
    changed = compile_spec(WAREHOUSE.replace("all_of: [localization, locomotion, planner]", "all_of: [localization, locomotion]"))
    assert changed.spec_hash != a.spec_hash
    assert "ok[NODE_NAVIGATION] = (ok[NODE_LOCALIZATION] && ok[NODE_LOCOMOTION]);" in changed.artifacts["capabilities.hpp"]


def test_manifest_contents():
    import json
    out = compile_spec(WAREHOUSE)
    m = json.loads(out.artifacts["manifest.json"])
    assert m["spec_hash"] == out.spec_hash and m["component_count"] == 5 and m["capability_count"] == 3
    assert m["artifacts"]["capabilities.hpp"]["sha256"] == out.artifact_hashes["capabilities.hpp"]
    assert m["status"] == "generated"


@pytest.mark.skipif(not HAS_CXX, reason="no host C++ compiler")
@pytest.mark.parametrize("text", [WAREHOUSE, REDUNDANT], ids=["warehouse", "redundant"])
def test_generated_cpp_tests_pass_natively(text, tmp_path):
    out = compile_spec(text, tmp_path)
    d = out.artifact_dir
    exe = tmp_path / "t"
    build = subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror", "-I", str(d), str(d / "generated_tests.cpp"), "-o", str(exe)],
                           capture_output=True, text=True)
    assert build.returncode == 0, build.stderr
    run = subprocess.run([str(exe)], capture_output=True, text=True)
    assert run.returncode == 0 and run.stdout.startswith("PASS"), run.stdout
