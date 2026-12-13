"""Live tests against a deployed QNX guest. Skipped unless explicitly enabled:

    AION_QNX_LIVE_TESTS=1 QNX_GUEST_HOST=<ip> pytest tests/runtime/test_qnx_live.py
"""

from __future__ import annotations

import os
import socket

import pytest

from app.runtime.qnx_client import QnxClient
from app.runtime.wire import ErrReply, OkReply

HOST = os.environ.get("QNX_GUEST_HOST")
PORT = int(os.environ.get("QNX_GUEST_PORT", "7070"))
pytestmark = pytest.mark.skipif(not (HOST and os.environ.get("AION_QNX_LIVE_TESTS") == "1"),
                                reason="no QNX guest configured (set AION_QNX_LIVE_TESTS=1 and QNX_GUEST_HOST)")


def raw(lines):
    with socket.create_connection((HOST, PORT), timeout=1.0) as s:
        s.settimeout(1.0)
        out = []
        for line in lines:
            s.sendall(line.encode() + b"\n")
            buf = b""
            while not buf.endswith(b"\n"):
                buf += s.recv(4096)
            out.append(buf.decode().strip())
        return out


def test_hello_and_nominal_step(warehouse_graph):
    c = QnxClient(HOST, PORT)
    hello = c.connect()
    if hello.spec_hash != warehouse_graph.spec_hash:
        pytest.skip("guest runs a different specification")
    r = c.step(1, 100, 0b11111, [100] * 5, 500, 8, 800)
    assert isinstance(r, OkReply) and r.target_mm_s == 500 and r.available_mask == 0xFF and r.eval_ns > 0
    r = c.step(2, 106, 0b11111, [100, 106, 106, 106, 106], 500, 8, 800)  # battery age 6 <= 10, ok
    assert r.target_mm_s == 500
    r = c.step(3, 112, 0b11111, [112, 112, 106, 112, 112], 500, 8, 800)  # lidar age 6 > 5
    assert r.target_mm_s == 0 and r.reason == 1
    c.close()


def test_guest_rejects_malformed_and_out_of_order():
    out = raw(["HELLO", "STEP 5 1 31 1 1 1 1 1 100", "STEP 4 2 31 2 2 2 2 2 100", "STEP x", "STEP 6 1 64 1 1 1 1 1 1",
               "STEP 7 1 31 1 1 1 1 1 -5"])
    assert out[0].startswith("HELLO 1 ")
    assert out[1].startswith("OK 5 1 ")
    assert out[2].startswith("ERR 4 11 ")  # out of order
    assert out[3].startswith("ERR ")
    assert out[4].startswith("ERR 6 5 ")  # mask beyond components
    assert out[5].startswith("ERR 7 6 ")  # negative speed
