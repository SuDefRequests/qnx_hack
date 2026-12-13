"""Host TCP client against an in-test guest double (exercises transport handling only)."""

from __future__ import annotations

import socket
import threading

import pytest

from app.policy.evaluator import CompiledPolicy
from app.runtime.evaluators import QnxEvaluator
from app.runtime.qnx_client import QnxClient, TransportError
from app.runtime.wire import ErrReply, OkReply, ProtocolError, format_step, parse_hello, parse_step_response

HASH = "a" * 64


class GuestDouble:
    """Speaks the wire protocol with scripted behaviour. Test-only."""

    def __init__(self, graph, behaviour="ok", spec_hash=None):
        self.policy = CompiledPolicy(graph)
        self.behaviour = behaviour
        self.spec_hash = spec_hash or graph.spec_hash
        self.sock = socket.socket()
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(1)
        self.port = self.sock.getsockname()[1]
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        try:
            self._serve()
        except OSError:
            pass  # the client closed a poisoned connection

    def _serve(self):
        conn, _ = self.sock.accept()
        f = conn.makefile("rwb")
        for raw in f:
            line = raw.decode().strip()
            if line == "HELLO":
                f.write(f"HELLO 1 {self.spec_hash} b-test\n".encode()); f.flush()
            elif line == "QUIT":
                break
            elif line.startswith("STEP"):
                t = line.split()
                rid, tick, mask = int(t[1]), int(t[2]), int(t[3])
                last, speed = [int(x) for x in t[4:-1]], int(t[-1])
                if self.behaviour == "silent":
                    continue
                if self.behaviour == "eof":
                    break
                if self.behaviour == "garbage":
                    f.write(b"OK nope\n"); f.flush(); continue
                if self.behaviour == "wrong_id":
                    rid += 1
                if self.behaviour == "err":
                    f.write(f"ERR {rid} 7 20000000\n".encode()); f.flush(); continue
                if self.behaviour == "oversize":
                    f.write(b"9" * 5000); f.flush(); continue
                d = self.policy.decide(mask, last, tick, speed)
                f.write(f"OK {rid} {tick} {d.available_mask} {d.target_mm_s} {d.reason} 900 15000\n".encode()); f.flush()
        conn.close()


def test_format_and_parse():
    assert format_step(1, 10, 31, [10, 9, -1], 800) == b"STEP 1 10 31 10 9 -1 800\n"
    with pytest.raises(ValueError):
        format_step(1, 10, 31, [10], -5)
    assert parse_hello(f"HELLO 1 {HASH} b-1").spec_hash == HASH
    with pytest.raises(ProtocolError):
        parse_hello("HELLO 2 xyz b")
    assert isinstance(parse_step_response("OK 3 10 255 800 0 1 2", 8, 800), OkReply)
    assert isinstance(parse_step_response("ERR 3 7 99", 8, 800), ErrReply)
    for bad in ("OK 3 10 256 800 0 1 2", "OK 3 10 255 900 0 1 2", "OK 3 10 255 5 1 1 2", "OK 03 10 1 0 1 1 2", "OK -3 1 1 0 1 1 1"):
        with pytest.raises(ProtocolError):
            parse_step_response(bad, 8, 800)


def evaluator(graph, guest):
    ev = QnxEvaluator(graph, "127.0.0.1", guest.port, "b-test", read_timeout_s=0.3)
    ev.open()
    return ev


def test_live_step_ok(warehouse_graph):
    ev = evaluator(warehouse_graph, GuestDouble(warehouse_graph))
    r = ev.step(1, 10, 31, [10] * 5, 800)
    assert r.ok and r.target_mm_s == 800 and r.available_mask == 0xFF and r.eval_ns == 900 and r.ipc_ns == 15000
    ev.close()


def test_hash_mismatch_rejected(warehouse_graph):
    with pytest.raises(ProtocolError):
        evaluator(warehouse_graph, GuestDouble(warehouse_graph, spec_hash=HASH))


@pytest.mark.parametrize("behaviour,status", [("silent", "TIMEOUT"), ("eof", "DISCONNECTED"), ("garbage", "MALFORMED"),
                                              ("wrong_id", "MALFORMED"), ("err", "TIMEOUT"), ("oversize", "MALFORMED")])
def test_transport_failures_never_authorize(warehouse_graph, behaviour, status):
    ev = evaluator(warehouse_graph, GuestDouble(warehouse_graph, behaviour))
    r = ev.step(1, 10, 31, [10] * 5, 800)
    assert not r.ok and r.target_mm_s == 0 and r.transport_status == status
    if behaviour != "err":
        # the connection is poisoned: a late reply can never be matched to a later request
        r2 = ev.step(2, 11, 31, [11] * 5, 800)
        assert not r2.ok and r2.transport_status == "DISCONNECTED"


def test_connect_refused():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    with pytest.raises(TransportError):
        QnxClient("127.0.0.1", port, 0.5, 0.5).connect()
