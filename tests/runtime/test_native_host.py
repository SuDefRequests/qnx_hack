"""Native runtime code compiled with the host compiler: ABI, wire parsing,
request validation, policy service, reply validation. The QNX-only IPC
(MsgSend/MsgReceive) is covered by test_qnx_live.py against a real guest."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from app.compiler.pipeline import compile_spec
from conftest import HAS_CXX, REDUNDANT, ROOT, WAREHOUSE


@pytest.mark.skipif(not HAS_CXX, reason="no host C++ compiler")
@pytest.mark.parametrize("text", [WAREHOUSE, REDUNDANT], ids=["warehouse", "redundant"])
def test_host_runtime_checks(text, tmp_path):
    out = compile_spec(text, tmp_path / "gen")
    exe = tmp_path / "rt"
    build = subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror", "-I", str(out.artifact_dir),
                            "-I", str(ROOT / "runtime" / "include"), str(ROOT / "runtime" / "tests" / "host_runtime_test.cpp"),
                            "-o", str(exe)], capture_output=True, text=True)
    assert build.returncode == 0, build.stderr
    run = subprocess.run([str(exe)], capture_output=True, text=True)
    assert run.returncode == 0 and run.stdout.startswith("PASS"), run.stdout
