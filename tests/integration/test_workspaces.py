"""Workspaces: per-project spec history, runs and experiments; switch and archive."""

from __future__ import annotations

from conftest import WAREHOUSE


def _templates(client):
    r = client.get("/workspaces/templates")
    assert r.status_code == 200
    return {t["id"]: t for t in r.json()["templates"]}


def test_default_workspace_exists(client):
    body = client.get("/workspaces").json()
    assert body["active_id"] == "default"
    assert [w["id"] for w in body["workspaces"]] == ["default"]
    assert body["workspaces"][0]["machine"] == "warehouse_bot"


def test_templates_are_valid_specs(client):
    templates = _templates(client)
    assert {"warehouse_bot", "warehouse_amr_v2", "manipulator_arm", "quadruped_scout", "aion_rover"} <= set(templates)
    for t in templates.values():
        r = client.post("/machine/validate", json={"yaml": t["yaml"]})
        assert r.json()["ok"], (t["id"], r.json()["diagnostics"])


def test_create_switch_and_scope(client):
    base_run = client.post("/runs", json={"scenario": "E01", "wait": True}).json()["run_id"]
    arm = _templates(client)["manipulator_arm"]
    r = client.post("/workspaces", json={"name": "Arm cell", "template": "manipulator_arm", "yaml": arm["yaml"]})
    assert r.status_code == 201, r.text
    body = r.json()
    ws_id = body["active_id"]
    assert ws_id != "default"
    assert body["compile"]["ok"]
    assert body["baseline_run"]["status"] == "COMPLETED"

    # The active spec, graph and run list now belong to the new workspace.
    spec = client.get("/machine/specification").json()
    assert spec["workspace_id"] == ws_id and spec["spec"]["machine"] == "manipulator_arm"
    assert spec["version"] == 1
    assert client.get("/graph").json()["spec_hash"] == body["compile"]["spec_hash"]
    runs = client.get("/runs").json()["runs"]
    assert [r["run_id"] for r in runs] == [body["baseline_run"]["run_id"]]
    # The other workspace's run stays inspectable by id.
    assert client.get(f"/runs/{base_run}").status_code == 200

    # Faults are validated against the new machine's components.
    bad = client.post("/runs", json={"scenario": "E02", "wait": True})
    assert bad.status_code == 422
    ok = client.post("/runs", json={"scenario": "CUSTOM", "wait": True, "faults": [
        {"node": "gripper", "kind": "dropout", "start_tick": 100, "end_tick": 160}]})
    assert ok.status_code == 201, ok.text

    # A fork belongs to the workspace of its parent run.
    fork = client.post(f"/runs/{ok.json()['run_id']}/fork", json={"patch": {"op": "modify", "end_tick": 120}, "wait": True})
    assert fork.status_code == 201, fork.text
    assert len(client.get("/experiments").json()["experiments"]) == 1

    # Switch back: the original spec and runs return; experiments are scoped.
    back = client.post("/workspaces/default/activate").json()
    assert back["active_id"] == "default"
    assert client.get("/machine/specification").json()["spec"]["machine"] == "warehouse_bot"
    ids = [r["run_id"] for r in client.get("/runs").json()["runs"]]
    assert ids == [base_run]
    assert client.get("/experiments").json()["experiments"] == []

    # Saving a spec in one workspace does not touch the other's history.
    client.put("/machine/specification", json={"yaml": WAREHOUSE.replace("max_speed_mm_s: 800", "max_speed_mm_s: 700")})
    assert client.get("/machine/specification").json()["version"] == 2
    client.post(f"/workspaces/{ws_id}/activate")
    assert client.get("/machine/specification").json()["version"] == 1


def test_delete_rules(client):
    rover = _templates(client)["aion_rover"]
    ws_id = client.post("/workspaces", json={"name": "Rover", "yaml": rover["yaml"], "run_baseline": False}).json()["active_id"]
    assert client.delete(f"/workspaces/{ws_id}").status_code == 409  # active
    client.post("/workspaces/default/activate")
    r = client.delete(f"/workspaces/{ws_id}")
    assert r.status_code == 200
    assert [w["id"] for w in r.json()["workspaces"]] == ["default"]
    assert client.post(f"/workspaces/{ws_id}/activate").status_code == 404


def test_invalid_yaml_creates_nothing(client):
    r = client.post("/workspaces", json={"name": "Broken", "yaml": "machine: x\ncomponents: {}\n"})
    assert r.status_code == 422
    assert len(client.get("/workspaces").json()["workspaces"]) == 1
    assert client.post("/workspaces", json={"name": "x", "template": "../etc", "yaml": WAREHOUSE}).status_code == 422
