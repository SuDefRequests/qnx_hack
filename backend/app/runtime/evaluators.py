"""Policy evaluators used by the run engine.

* ``QnxEvaluator``  - LIVE_QNX: every STEP goes to the native supervisor on the
  QNX guest through the bridge. Failures are reported, never papered over.
* ``SimulatedEvaluator`` - SIMULATED: the host reference evaluator, explicitly
  labelled; used for offline development, tests and seeded demo traces.

There is deliberately no fallback from one to the other.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Optional, Sequence

from ..compiler.graph import MachineGraph
from ..policy.evaluator import CompiledPolicy
from .qnx_client import QnxClient, TransportError
from .wire import ErrReply, OkReply, ProtocolError

MODE_LIVE = "LIVE_QNX"
MODE_SIM = "SIMULATED"
# Physical robot: aion_controller (QNX build) driving a real ESP32 I/O board.
MODE_HW = "HARDWARE"
# Same controller code against the bench emulator or a host build: never reported as physical.
MODE_HW_EMU = "HARDWARE_EMULATED"
HARDWARE_MODES = (MODE_HW, MODE_HW_EMU)


@dataclass(frozen=True)
class StepResult:
    ok: bool
    request_id: int
    tick: int
    available_mask: Optional[int]
    target_mm_s: int
    reason: Optional[int]
    eval_ns: Optional[int]
    ipc_ns: Optional[int]
    transport_status: str  # OK | TIMEOUT | MALFORMED | DISCONNECTED | GUEST_ERROR
    error_code: Optional[int] = None
    error: Optional[str] = None


class PolicyEvaluator:
    mode: str = ""
    build_id: str = ""
    spec_hash: str = ""
    eval_source: str = ""
    ipc_measured: bool = False

    def open(self) -> None:  # pragma: no cover - interface
        pass

    def step(self, request_id: int, tick: int, valid_mask: int, last_ticks: Sequence[int], proposed_mm_s: int) -> StepResult:
        raise NotImplementedError

    def close(self) -> None:
        pass


class SimulatedEvaluator(PolicyEvaluator):
    mode = MODE_SIM
    eval_source = "host_python_reference"
    ipc_measured = False

    def __init__(self, graph: MachineGraph):
        self.policy = CompiledPolicy(graph)
        self.spec_hash = graph.spec_hash
        self.build_id = "simulated"

    def step(self, request_id, tick, valid_mask, last_ticks, proposed_mm_s) -> StepResult:
        t0 = time.perf_counter_ns()
        d = self.policy.decide(valid_mask, last_ticks, tick, proposed_mm_s)
        eval_ns = time.perf_counter_ns() - t0
        return StepResult(True, request_id, tick, d.available_mask, d.target_mm_s, d.reason, eval_ns, None, "OK")


class QnxEvaluator(PolicyEvaluator):
    mode = MODE_LIVE
    eval_source = "guest_clock_monotonic"
    ipc_measured = True

    def __init__(self, graph: MachineGraph, host: str, port: int, expected_build_id: str,
                 connect_timeout_s: float = 1.0, read_timeout_s: float = 0.5):
        self.graph = graph
        self.spec_hash = graph.spec_hash
        self.build_id = expected_build_id
        self.client = QnxClient(host, port, connect_timeout_s, read_timeout_s)
        self.max_speed = graph.spec.control.max_speed_mm_s

    def open(self) -> None:
        hello = self.client.connect()
        if hello.spec_hash != self.spec_hash:
            self.client.close()
            raise ProtocolError(f"guest runs spec {hello.spec_hash[:12]}, expected {self.spec_hash[:12]}")
        if hello.build_id != self.build_id:
            self.client.close()
            raise ProtocolError(f"guest runs build {hello.build_id}, expected {self.build_id}")

    def step(self, request_id, tick, valid_mask, last_ticks, proposed_mm_s) -> StepResult:
        try:
            reply = self.client.step(request_id, tick, valid_mask, last_ticks, proposed_mm_s,
                                     self.graph.nnode, self.max_speed)
        except TransportError as exc:
            return StepResult(False, request_id, tick, None, 0, None, None, None, exc.status, None, str(exc))
        except ProtocolError as exc:
            return StepResult(False, request_id, tick, None, 0, None, None, None, "MALFORMED", None, str(exc))
        if isinstance(reply, ErrReply):
            status = "TIMEOUT" if reply.code == 7 else "GUEST_ERROR"
            return StepResult(False, request_id, tick, None, 0, None, None, reply.ipc_ns, status, reply.code,
                              f"guest error {reply.name}")
        assert isinstance(reply, OkReply)
        return StepResult(True, request_id, tick, reply.available_mask, reply.target_mm_s, reply.reason,
                          reply.eval_ns, reply.ipc_ns, "OK")

    def close(self) -> None:
        self.client.close()
