"""Bench tests for the hardware path, end to end:

    API -> HardwareService -> TCP -> aion_controller (host build, real code)
        -> pty -> rover emulator (ESP32 protocol + simulated rover)

Everything but the QNX MsgSend hop and the physical devices is the code that
runs on the robot. Runs are labelled HARDWARE_EMULATED.
"""

from __future__ import annotations

import json
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest

from conftest import HAS_CXX, ROOT, ROVER

pytestmark = pytest.mark.skipif(not HAS_CXX, reason="host C++ compiler required")


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _wait(cond, timeout: float, what: str):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        v = cond()
        if v:
            return v
        time.sleep(0.05)
    raise AssertionError(f"timed out waiting for {what}")


class Bench:
    def __init__(self, emu_port: int):
        self.emu_port = emu_port

    def emu(self, line: str) -> str:
        with socket.create_connection(("127.0.0.1", self.emu_port), timeout=2) as s:
            s.sendall((line + "\n").encode())
            return s.makefile().readline().strip()

    def emu_status(self) -> dict:
        return json.loads(self.emu("status"))


@pytest.fixture
def bench(settings, tmp_path):
    from app.compiler.pipeline import compile_spec

    outcome = compile_spec(ROVER, settings.generated_dir)
    gen = settings.generated_dir / outcome.spec_hash
    exe = tmp_path / "aion_controller"
    cxx = shutil.which("c++") or shutil.which("clang++")
    subprocess.run([cxx, "-std=c++17", "-O2", "-Wall", "-Wextra", "-Werror", "-DAION_HOST_BUILD",
                    '-DAION_BUILD_ID="bench-test"', "-I", str(gen), "-I", str(ROOT / "runtime" / "include"),
                    str(ROOT / "runtime" / "controller.cpp"), "-o", str(exe), "-lpthread"], check=True)
    emu_port, ctl_port = _free_port(), _free_port()
    pty_file = tmp_path / "pty"
    emu = subprocess.Popen([sys.executable, str(ROOT / "tools" / "rover_emulator.py"), "--path-file", str(pty_file),
                            "--control-port", str(emu_port)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    ctl = None
    try:
        _wait(lambda: pty_file.exists() and pty_file.read_text(), 10, "emulator pty")
        ctl = subprocess.Popen([str(exe), "-d", pty_file.read_text(), "-p", str(ctl_port), "-b", "127.0.0.1"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        def listening():
            try:
                socket.create_connection(("127.0.0.1", ctl_port), timeout=0.2).close()
                return True
            except OSError:
                return False

        _wait(listening, 10, "controller port")
        settings.hw_host, settings.hw_port = "127.0.0.1", ctl_port
        yield Bench(emu_port)
    finally:
        for p in (ctl, emu):
            if p is not None:
                p.terminate()
                try:
                    p.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    p.kill()


def _ready(client) -> dict:
    r = client.post("/machine/specification", json={"yaml": ROVER})
    assert r.status_code == 201, r.text
    st = client.post("/hardware/connect").json()
    assert st["connected"] and st["configured"], st
    assert st["mode"] == "HARDWARE_EMULATED" and st["controller"]["platform"] == "host"
    _wait(lambda: client.get("/hardware/status").json()["robot"]["link"] == 1, 5, "MCU link")
    return st


def _arm(client):
    r = client.post("/hardware/arm")
    assert r.status_code == 200, r.text
    assert r.json()["armed"]


def _wait_done(client, run_id: str, timeout: float = 30) -> str:
    return _wait(lambda: (lambda s: s if s not in ("CREATED", "RUNNING") else None)(
        client.get(f"/runs/{run_id}/status").json()["status"]), timeout, "run end")


def test_goal_run_recorded_and_conformant(bench, client):
    _ready(client)
    r = client.post("/runs", json={"scenario": "CUSTOM", "mode": "HARDWARE", "goal_mm": 600, "max_ticks": 600, "wait": True})
    assert r.status_code == 409 and "not armed" in r.json()["error"]["message"]
    _arm(client)
    r = client.post("/runs", json={"scenario": "CUSTOM", "mode": "HARDWARE", "goal_mm": 600, "max_ticks": 600, "wait": True})
    assert r.status_code == 201, r.text
    run = r.json()
    assert run["mode"] == "HARDWARE_EMULATED" and run["status"] == "COMPLETED", run
    detail = client.get(f"/runs/{run['run_id']}?full=true").json()
    m = detail["metrics"]
    assert m["goalReached"] and m["policyViolations"] == 0 and m["transportErrors"] == 0
    assert m["ipcMeasured"] is False and m["evalSource"] == "host_controller_build"  # host build: no QNX IPC claimed
    assert detail["meta"]["mode"] == "HARDWARE_EMULATED"
    states = detail["states"]
    assert states[0]["tick"] == 0 and len(states) == m["ticks"]
    assert [s["tick"] for s in states] == list(range(len(states)))
    # every run ends disarmed
    assert client.get("/hardware/status").json()["armed"] is False

    rep = client.post(f"/runs/{run['run_id']}/replay", json={"wait": True}).json()["replay"]
    assert rep["mismatching_ticks"] == 0 and rep["matching_ticks"] == rep["total_ticks"] == m["ticks"]


def test_estop_causal_chain(bench, client):
    _ready(client)
    _arm(client)
    run = client.post("/runs", json={"scenario": "CUSTOM", "mode": "HARDWARE", "goal_mm": 20000, "max_ticks": 2000}).json()
    rid = run["run_id"]
    _wait(lambda: (client.get(f"/runs/{rid}/status").json().get("current_tick") or 0) > 60, 10, "rover moving")
    assert bench.emu("estop on") == "OK"
    try:
        assert _wait_done(client, rid) == "STOPPED"
    finally:
        bench.emu("estop off")
    cg = client.get(f"/runs/{rid}/causal-graph").json()
    chain = [(e["type"], e["node"]) for e in cg["chain"]]
    assert chain[0] == ("estop_engaged", "motor_power"), chain
    assert ("component_unavailable", "motor_power") in chain
    assert ("capability_revoked", "locomotion") in chain and ("capability_revoked", "navigation") in chain
    assert chain[-1][0] == "controlled_stop"
    m = client.get(f"/runs/{rid}/metrics").json()["metrics"]
    assert m["detectionDelayMs"] == 0 and m["plantStopMs"] is not None and m["policyViolations"] == 0
    assert client.get(f"/runs/{rid}").json()["meta"]["status"] == "STOPPED"
    _wait(lambda: abs(bench.emu_status()["v_mm_s"]) < 1, 5, "wheels stopped")


def test_fault_injected_on_robot(bench, client):
    _ready(client)
    _arm(client)
    r = client.post("/runs", json={"scenario": "CUSTOM", "mode": "HARDWARE", "goal_mm": 20000, "max_ticks": 120,
                                   "faults": [{"node": "lidar", "kind": "stale", "start_tick": 50}], "wait": True})
    assert r.status_code == 201, r.text
    rid = r.json()["run_id"]
    events = client.get(f"/runs/{rid}/events", params={"limit": 5000}).json()["events"]
    injected = next(e for e in events if e["type"] == "fault_injected")
    lost = next(e for e in events if e["type"] == "component_unavailable" and e["node"] == "lidar")
    assert injected["tick"] == 50 and 50 <= lost["tick"] <= 59  # max_age 8 + one 10 Hz sweep
    assert injected["eventId"] in lost["parentEventIds"]
    cg = client.get(f"/runs/{rid}/causal-graph").json()
    assert [e["type"] for e in cg["chain"]][0] == "fault_injected"
    assert cg["chain"][-1]["type"] == "controlled_stop"


def test_host_link_loss_stops_robot(bench, client):
    _ready(client)
    _arm(client)
    rid = client.post("/runs", json={"scenario": "CUSTOM", "mode": "HARDWARE", "goal_mm": 20000, "max_ticks": 2000}).json()["run_id"]
    _wait(lambda: bench.emu_status()["v_mm_s"] > 100, 10, "rover moving")
    client.app.state.container.hardware.client.close("test: cable pulled")  # operator link dies
    assert _wait_done(client, rid) == "FAILED"
    _wait(lambda: not bench.emu_status()["armed"], 3, "robot disarmed")
    _wait(lambda: abs(bench.emu_status()["v_mm_s"]) < 1, 5, "wheels stopped")
    meta = client.get(f"/runs/{rid}").json()["meta"]
    assert meta["status"] == "FAILED"


def test_mcu_unplugged_revokes_navigation(bench, client):
    _ready(client)
    _arm(client)
    rid = client.post("/runs", json={"scenario": "CUSTOM", "mode": "HARDWARE", "goal_mm": 20000, "max_ticks": 200}).json()["run_id"]
    _wait(lambda: (client.get(f"/runs/{rid}/status").json().get("current_tick") or 0) > 40, 10, "rover moving")
    bench.emu("unplug")
    try:
        _wait_done(client, rid)
    finally:
        bench.emu("plug")
    events = client.get(f"/runs/{rid}/events", params={"limit": 5000}).json()["events"]
    types = [e["type"] for e in events]
    assert "mcu_link_lost" in types and "controlled_stop" in types
    stop = next(e for e in events if e["type"] == "controlled_stop")
    link = next(e for e in events if e["type"] == "mcu_link_lost")
    assert link["tick"] <= stop["tick"] <= link["tick"] + 10
    # the stale encoders are attributed to the lost link, not left as unknown evidence
    enc = next(e for e in events if e["type"] == "component_unavailable" and e["node"] == "encoders")
    assert link["eventId"] in enc["parentEventIds"]
