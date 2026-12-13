"""End-to-end workflow through the HTTP API.

SIMULATED variant always runs. The LIVE_QNX variant (build -> deploy ->
HELLO -> runs on the guest) runs only with a configured guest and toolchain:
    AION_QNX_LIVE_TESTS=1 QNX_GUEST_HOST=... pytest tests/end_to_end
"""

from __future__ import annotations

import io
import os
import zipfile

import pytest

from conftest import WAREHOUSE


def workflow(client, mode):
    assert client.get("/health").json()["status"] == "ok"
    v = client.post("/machine/validate", json={"yaml": WAREHOUSE}).json()
    assert v["ok"]
    graph = client.get("/graph").json()["graph"]
    assert graph["topologicalOrder"] == ["battery", "imu", "lidar", "motor", "planner", "localization", "locomotion", "navigation"]
    comp = client.post("/compile", json={"yaml": WAREHOUSE}).json()
    assert comp["ok"] and "capabilities.hpp" in comp["artifacts"]

    nominal = client.post("/runs", json={"scenario": "E01", "mode": mode, "wait": True}).json()
    assert client.get(f"/runs/{nominal['run_id']}/metrics").json()["metrics"]["goalReached"]

    faulted = client.post("/runs", json={"scenario": "E02", "mode": mode, "wait": True}).json()
    rid = faulted["run_id"]
    run = client.get(f"/runs/{rid}?full=true").json()
    assert run["meta"]["mode"] == mode
    out205 = next(o for o in run["outputs"] if o["tick"] == 205)
    assert out205["targetMmS"] == 0 and not (int(out205["availableMask"]) >> 7) & 1

    cg = client.get(f"/runs/{rid}/causal-graph").json()
    assert [e["type"] for e in cg["chain"]][-1] == "controlled_stop" and cg["affected_components"] == ["lidar"]

    rep = client.post(f"/runs/{rid}/replay", json={"wait": True}).json()["replay"]
    assert rep["mismatching_ticks"] == 0 and rep["total_ticks"] == 500

    fk = client.post(f"/runs/{rid}/fork", json={"patch": {"op": "modify", "end_tick": 230}, "wait": True}).json()
    cmp = client.get(f"/experiments/{fk['experiment_id']}/compare").json()
    assert cmp["metrics"]["goalReached"]["counterfactual"] is True and cmp["divergence_tick"] == 230

    z = zipfile.ZipFile(io.BytesIO(client.get(f"/runs/{rid}/export").content))
    assert any(n.endswith("metrics.json") for n in z.namelist())


def test_end_to_end_simulated(client):
    workflow(client, "SIMULATED")


@pytest.mark.skipif(not (os.environ.get("QNX_GUEST_HOST") and os.environ.get("AION_QNX_LIVE_TESTS") == "1"),
                    reason="needs a QNX SDP 8.0 toolchain and a deployed guest")
def test_end_to_end_live_qnx(settings, client):
    import importlib
    settings.qnx_guest_host = os.environ["QNX_GUEST_HOST"]
    client.post("/compile", json={"yaml": WAREHOUSE})
    build = client.post("/runtime/build", json={"kind": "qnx"}).json()
    assert build["ok"], build["log"]
    dep = client.post("/runtime/deploy", json={"action": "deploy"}).json()
    assert dep["ok"] and dep["verified_hello"], dep["log"]
    workflow(client, "LIVE_QNX")
