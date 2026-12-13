"""Shared fixtures. Every test gets its own data/generated/build directories."""

from __future__ import annotations

import shutil
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from app.compiler.graph import MachineGraph  # noqa: E402
from app.compiler.spec import parse_spec  # noqa: E402
from app.config import Settings, override_settings  # noqa: E402

SPEC_DIR = ROOT / "compiler" / "specifications"
WAREHOUSE = (SPEC_DIR / "warehouse_bot.yaml").read_text()
REDUNDANT = (SPEC_DIR / "warehouse_bot_redundant.yaml").read_text()
ROVER = (SPEC_DIR / "rover_hw.yaml").read_text()
HAS_CXX = shutil.which("c++") is not None or shutil.which("clang++") is not None


def graph_of(text: str) -> MachineGraph:
    spec, diags = parse_spec(text)
    assert spec is not None, diags
    return MachineGraph(spec, spec.spec_hash())


@pytest.fixture
def warehouse_graph() -> MachineGraph:
    return graph_of(WAREHOUSE)


@pytest.fixture
def settings(tmp_path) -> Settings:
    s = Settings()
    s.data_dir = tmp_path / "data"
    s.generated_dir = tmp_path / "generated"
    s.build_dir = tmp_path / "build"
    s.seed_demo_runs = False
    s.qnx_guest_host = None
    s.hw_host = None
    s.ensure_dirs()
    override_settings(s)
    return s


@pytest.fixture
def client(settings):
    from fastapi.testclient import TestClient
    from app.main import create_app

    app = create_app(settings)
    with TestClient(app) as c:
        yield c
