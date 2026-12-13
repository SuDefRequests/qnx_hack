"""HTTP/WebSocket API behaviour (SIMULATED mode; no QNX guest configured)."""

from __future__ import annotations

import hashlib
import io
import time
import zipfile

import pytest

from conftest import HAS_CXX, REDUNDANT, WAREHOUSE


def start(client, **body):
    body.setdefault("wait", True)
    r = client.post("/runs", json=body)
    assert r.status_code == 201, r.text
    return r.json()["run_id"]


def test_health_and_info(client):
    assert client.get("/health").json()["status"] == "ok"
    info = client.get("/system/info").json()
    assert info["execution_modes"]["LIVE_QNX"]["available"] is False
    assert info["execution_modes"]["SIMULATED"]["available"] is True


def test_machine_validate_and_spec_versions(client):
    ok = client.post("/machine/validate", json={"yaml": WAREHOUSE}).json()
    assert ok["ok"] and ok["graph"]["topologicalOrder"][-1] == "navigation"
    bad = client.post("/machine/validate", json={"yaml": WAREHOUSE.replace("imu]", "sonar]")}).json()
    assert not bad["ok"] and bad["diagnostics"][0]["code"] == "E_UNKNOWN_DEPENDENCY"
    r = client.put("/machine/specification", json={"yaml": "machine: x"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "validation_failed"
    r = client.post("/machine/specification", json={"yaml": REDUNDANT})
    assert r.status_code == 201 and r.json()["spec"]["machine"] == "warehouse_bot_redundant"
    assert len(client.get("/machine/specification").json()["versions"]) == 2
    caps = client.get("/machine/capabilities").json()
    assert {c["id"] for c in caps["capabilities"]} >= {"obstacle_detection", "manipulation"}
    assert client.get("/graph").json()["graph"]["specHash"] == r.json()["spec_hash"]


def test_unknown_fields_rejected(client):
    r = client.post("/runs", json={"scenario": "E01", "shell": "rm -rf /"})
    assert r.status_code == 422


def test_compile_endpoints(client):
    r = client.post("/compile", json={}).json()
    assert r["ok"] and set(r["artifacts"]) == {"capabilities.hpp", "graph.json", "manifest.json", "generated_tests.cpp"}
    assert r["status"] == "generated"
    status = client.get("/compile/status").json()
    assert status["pipeline"] == {"generated": "done", "compiled": "missing", "deployed": "missing", "connected": "missing"}
    assert client.get("/compile/artifacts").json()["manifest"]["spec_hash"] == r["spec_hash"]
    assert client.get(f"/compile/{r['compile_id']}").json()["ok"]
    bad = client.post("/compile", json={"yaml": "schema_version: 3"}).json()
    assert not bad["ok"] and client.get("/compile/diagnostics").json()["ok"] is False
    assert len(client.get("/compile/history").json()["compilations"]) >= 3
    assert client.get("/compile/nope").status_code == 404
    # a failed compile does not replace the active specification
    assert client.get("/graph").status_code == 200


def test_qnx_unavailable_is_reported(client):
    r = client.post("/runs", json={"scenario": "E01", "mode": "LIVE_QNX"})
    assert r.status_code == 503 and r.json()["error"]["code"] == "qnx_unavailable"
    assert client.post("/runtime/connect").status_code == 503
    assert client.post("/runtime/deploy", json={"action": "deploy"}).status_code == 503
    st = client.get("/runtime/status").json()
    assert st["connected"] is False and st["live_execution_available"] is False and st["last_error"]
    b = client.post("/runtime/build", json={"kind": "qnx"})
    if not st["toolchain"]["qnx_available"]:
        assert b.json()["status"] == "UNAVAILABLE" and b.json()["ok"] is False and b.json()["setup_instructions"]


@pytest.mark.skipif(not HAS_CXX, reason="no host C++ compiler")
def test_host_check_build(client):
    r = client.post("/runtime/build", json={"kind": "host_check"}).json()
    assert r["status"] == "SUCCEEDED", r["log"]
    assert r["artifacts"]["policy_tests"].startswith("PASS") and r["artifacts"]["runtime_tests"].startswith("PASS")
    assert client.get("/compile/status").json()["pipeline"]["compiled"] == "missing"  # host check is not a QNX build


def test_run_lifecycle_and_trace_endpoints(client):
    rid = start(client, scenario="E02")
    detail = client.get(f"/runs/{rid}?full=true").json()
    assert detail["meta"]["mode"] == "SIMULATED" and detail["meta"]["status"] == "COMPLETED"
    assert detail["historical"] and len(detail["states"]) == len(detail["inputs"]) == 500
    assert detail["metrics"]["firstRevocationTick"] == 205
    ev = client.get(f"/runs/{rid}/events", params={"limit": 3}).json()
    assert len(ev["events"]) == 3 and ev["has_more"]
    nxt = client.get(f"/runs/{rid}/events", params={"since_event_id": ev["next_since_event_id"], "limit": 1000}).json()
    assert nxt["events"][0]["eventId"] == 4
    revs = client.get(f"/runs/{rid}/events", params={"type": "capability_revoked"}).json()["events"]
    assert {e["node"] for e in revs} == {"localization", "navigation"}
    st = client.get(f"/runs/{rid}/states", params={"from_tick": 200, "to_tick": 210}).json()["states"]
    assert [s["tick"] for s in st] == list(range(200, 211))
    assert len(client.get(f"/runs/{rid}/inputs", params={"from_tick": 205, "to_tick": 205}).json()["inputs"]) == 1
    assert client.get(f"/runs/{rid}/outputs", params={"from_tick": 205, "to_tick": 205}).json()["outputs"][0]["targetMmS"] == 0
    insp = client.get(f"/runs/{rid}/inspect", params={"tick": 205}).json()
    assert insp["historical"] and insp["nearest_checkpoint"]["tick"] == 200 and "lidar" in insp["output_mask"]["unavailable"]
    cps = client.get(f"/runs/{rid}/checkpoints").json()["checkpoints"]
    assert cps[0]["tick"] == 0
    assert client.get(f"/runs/{rid}/metrics").json()["metrics"]["detectionDelayMs"] == 100
    summary = client.get(f"/runs/{rid}/summary").json()
    assert summary["completeness"]["complete"]
    assert client.get(f"/runs/{rid}/faults").json()["faults"][0]["node"] == "lidar"
    z = zipfile.ZipFile(io.BytesIO(client.get(f"/runs/{rid}/export").content))
    names = z.namelist()
    assert any(n.endswith("events.jsonl") for n in names) and any(n.endswith("generated/capabilities.hpp") for n in names)


def test_causal_graph_endpoint(client):
    rid = start(client, scenario="E03")
    cg = client.get(f"/runs/{rid}/causal-graph").json()
    assert cg["failure"]["type"] == "controlled_stop" and cg["affected_components"] == ["imu"]
    sel = next(c for c in cg["candidates"] if c["type"] == "capability_revoked")
    one = client.get(f"/runs/{rid}/causal-graph", params={"event_id": sel["event_id"]}).json()
    node = one["nodes"][-1]
    assert node["dependency_rule"].startswith("navigation :=") and node["tick_evidence"]["input"]["tick"] == 203
    assert client.get(f"/runs/{rid}/causal-graph", params={"event_id": 99999}).status_code == 404


def test_unknown_run_404(client):
    rid = "00000000-0000-4000-8000-000000000000"
    for path in ("", "/status", "/events", "/states", "/causal-graph", "/metrics", "/replay-status"):
        assert client.get(f"/runs/{rid}{path}").status_code == 404
    assert client.get("/runs/not-a-uuid").status_code == 404


def test_busy_conflict_live_faults_and_stop(client):
    rid = client.post("/runs", json={"scenario": "E01", "realtime": True}).json()["run_id"]
    time.sleep(0.3)
    assert client.post("/runs", json={"scenario": "E01"}).status_code == 409
    st = client.get(f"/runs/{rid}/status").json()
    assert st["active"] and st["status"] == "RUNNING"
    past = client.post(f"/runs/{rid}/faults", json={"node": "lidar", "kind": "dropout", "start_tick": 1})
    assert past.status_code == 422
    fut = client.post(f"/runs/{rid}/faults", json={"node": "imu", "kind": "stale", "start_tick": 300})
    assert fut.status_code == 201
    fid = fut.json()["fault"]["faultId"]
    assert client.delete(f"/runs/{rid}/faults/{fid}").status_code == 200
    near = st["current_tick"] + 60
    assert client.post(f"/runs/{rid}/faults", json={"node": "motor", "kind": "unavailable", "start_tick": near}).status_code == 201
    time.sleep((near - st["current_tick"]) * 0.02 + 0.5)
    stop = client.post(f"/runs/{rid}/stop").json()
    assert stop["status"] == "STOPPED"
    detail = client.get(f"/runs/{rid}?full=true").json()
    assert any(e["type"] == "fault_injected" and e["node"] == "motor" for e in detail["events"])
    assert any(h["action"] == "cancelled" for h in client.get(f"/runs/{rid}/faults").json()["history"])
    assert client.post(f"/runs/{rid}/stop").status_code == 409
    assert client.post(f"/runs/{rid}/faults", json={"node": "imu", "kind": "stale", "start_tick": 450}).status_code == 409


def test_replay_fork_compare_and_parent_immutability(client, settings):
    rid = start(client, scenario="E02")
    run_dir = settings.runs_dir / rid
    before = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in run_dir.iterdir()}

    rep = client.post(f"/runs/{rid}/replay", json={"wait": True})
    assert rep.status_code == 201
    r = rep.json()["replay"]
    assert r["total_ticks"] == 500 and r["mismatching_ticks"] == 0 and r["first_mismatch_tick"] is None
    assert client.get(f"/runs/{rid}/replay-status").json()["replay"]["matching_ticks"] == 500

    fault_id = client.get(f"/runs/{rid}/faults").json()["faults"][0]["faultId"]
    bad = client.post(f"/runs/{rid}/fork", json={"fork_tick": 240, "patch": {"op": "modify", "fault_id": fault_id, "end_tick": 230}})
    assert bad.status_code == 400  # fork tick after the first changed tick
    noop = client.post(f"/runs/{rid}/fork", json={"patch": {"op": "modify", "fault_id": fault_id}})
    assert noop.status_code == 422
    fk = client.post(f"/runs/{rid}/fork", json={"patch": {"op": "modify", "fault_id": fault_id, "end_tick": 230}, "wait": True})
    assert fk.status_code == 201, fk.text
    f = fk.json()
    assert f["checkpoint_tick"] == 200 and f["parent_run_id"] == rid and f["status"] == "COMPLETED"
    child = client.get(f"/runs/{f['run_id']}?full=true").json()
    assert child["meta"]["parentRunId"] == rid and child["meta"]["forkTick"] == 200
    assert child["meta"]["patch"]["after"]["end_tick"] == 230 and child["inputs"][0]["tick"] == 200
    assert child["metrics"]["goalReached"] is True

    cmp = client.get(f"/experiments/{f['experiment_id']}/compare").json()
    assert cmp["divergence_tick"] == 230
    assert cmp["metrics"]["goalReached"] == {"original": False, "counterfactual": True, "delta": None}
    assert cmp["metrics"]["revokedTicks"]["delta"] < 0 and cmp["metrics"]["replayMismatches"]["original"] == 0
    assert client.get("/experiments").json()["experiments"][0]["experiment_id"] == f["experiment_id"]
    assert client.get(f"/experiments/{f['experiment_id']}").json()["checkpoint_tick"] == 200

    after = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in run_dir.iterdir()}
    assert before == after  # parent run untouched by replay and fork


def test_websocket_observation_and_resync(client):
    with client.websocket_connect("/telemetry?since_seq=0") as ws:
        hello = ws.receive_json()
        assert hello["type"] == "hello" and hello["payload"]["observation_only"]
        start(client, scenario="E01", max_ticks=5)
        seqs, types = [], set()
        while "run_status" not in types or len(seqs) < 5:
            m = ws.receive_json()
            seqs.append(m["seq"])
            types.add(m["type"])
            if m["type"] == "run_status" and m["payload"]["status"] == "COMPLETED":
                break
        assert seqs == sorted(seqs) and len(set(seqs)) == len(seqs)
        ws.send_text("START RUN")  # commands are ignored
        ws.send_text("ping")
        while ws.receive_json()["type"] != "pong":
            pass
    with client.websocket_connect(f"/telemetry?since_seq={seqs[0]}") as ws:
        assert ws.receive_json()["type"] == "hello"
        assert ws.receive_json()["seq"] == seqs[0] + 1  # resynchronised from the buffer


def test_websocket_rejects_foreign_origin(client):
    from starlette.websockets import WebSocketDisconnect
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/telemetry", headers={"origin": "http://evil.example"}) as ws:
            ws.receive_json()
