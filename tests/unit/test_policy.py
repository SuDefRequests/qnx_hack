"""Reference evaluator semantics (mirrors the generated C++)."""

from __future__ import annotations

import pytest

from app.policy.evaluator import CompiledPolicy
from conftest import REDUNDANT, graph_of

FULL = 0b11111


def last_for(g, tick, **override):
    return [override.get(c, tick) for c in g.component_order]


def test_nominal(warehouse_graph):
    p = CompiledPolicy(warehouse_graph)
    d = p.decide(FULL, last_for(warehouse_graph, 100), 100, 500)
    assert d.available_mask == 0xFF and d.target_mm_s == 500 and d.reason == 0


def test_age_equal_max_is_fresh_and_max_plus_one_is_stale(warehouse_graph):
    p = CompiledPolicy(warehouse_graph)
    g = warehouse_graph
    ok, _ = p.evaluate(FULL, last_for(g, 100, lidar=95), 100)
    assert ok[g.index["lidar"]] and ok[g.index["navigation"]]
    ok, _ = p.evaluate(FULL, last_for(g, 100, lidar=94), 100)
    assert not ok[g.index["lidar"]] and not ok[g.index["localization"]] and not ok[g.index["navigation"]]


def test_future_sample_unavailable(warehouse_graph):
    p = CompiledPolicy(warehouse_graph)
    ok, _ = p.evaluate(FULL, last_for(warehouse_graph, 100, imu=101), 100)
    assert not ok[warehouse_graph.index["imu"]]


def test_missing_and_invalid(warehouse_graph):
    g = warehouse_graph
    p = CompiledPolicy(g)
    ok, _ = p.evaluate(FULL, last_for(g, 100, motor=-1), 100)
    assert not ok[g.index["motor"]] and not ok[g.index["locomotion"]]
    mask = FULL & ~(1 << g.index["battery"])
    d = p.decide(mask, last_for(g, 100), 100, 800)
    assert d.target_mm_s == 0 and d.reason == 1


def test_any_of():
    g = graph_of(REDUNDANT)
    p = CompiledPolicy(g)
    full = (1 << g.ncomp) - 1
    ok, _ = p.evaluate(full, last_for(g, 50, lidar=-1), 50)
    assert ok[g.index["localization"]] and ok[g.index["obstacle_detection"]]  # camera covers
    ok, _ = p.evaluate(full, last_for(g, 50, lidar=-1, camera=-1), 50)
    assert not ok[g.index["localization"]] and not ok[g.index["navigation"]]


def test_speed_clamp_and_negative(warehouse_graph):
    p = CompiledPolicy(warehouse_graph)
    assert p.decide(FULL, last_for(warehouse_graph, 10), 10, 5000).target_mm_s == 800
    with pytest.raises(ValueError):
        p.decide(FULL, last_for(warehouse_graph, 10), 10, -1)
