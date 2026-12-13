"""Host client for aion_controller (TCP, newline-delimited ASCII).

See contracts/controller_protocol.md. Command replies and the per-tick record
stream share one socket: a reader thread splits them. Every line from the
robot is validated before use; anything unexpected poisons the connection.
"""

from __future__ import annotations

import queue
import re
import socket
import threading
from dataclasses import dataclass
from typing import Any, Dict, List, Optional

MAX_LINE = 4096
STREAM_PREFIXES = ("T ", "HW ", "START ", "END ")
_HELLO_RE = re.compile(
    r"^HELLO 1 ([0-9a-f]{64}) ([A-Za-z0-9._\-]{1,47}) ([0-9]{1,2}) (qnx|host) ([A-Za-z0-9._\-]{1,24}) ([A-Za-z0-9._\-]{1,24})$"
)
_STATUS_TOKEN = re.compile(r"^([a-z_]{1,24})=(-?[0-9]{1,20}|[a-z]{1,12})$")
_INT = r"-?(?:0|[1-9][0-9]{0,19})"
_PHASES = ("cruise", "approach", "obstacle", "arrived")


class ControllerError(Exception):
    """The controller refused a command (``ERR ...``)."""

    def __init__(self, reply: str):
        super().__init__(reply)
        parts = reply.split()
        self.reason = parts[-1] if parts else "unknown"


class ControllerUnavailable(Exception):
    """Connection failed, closed or produced malformed data."""


@dataclass(frozen=True)
class Hello:
    spec_hash: str
    build_id: str
    ncomp: int
    platform: str   # qnx | host
    board: str      # MCU board name, "-" if the MCU has not identified itself
    firmware: str

    @property
    def emulated(self) -> bool:
        return self.platform != "qnx" or self.board in ("emulator", "-")


@dataclass(frozen=True)
class TickRecord:
    tick: int
    request_id: int
    valid_mask: int
    frozen_mask: int
    invalid_mask: int
    proposed_mm_s: int
    phase: str
    status: str
    available_mask: int
    target_mm_s: int
    reason: int
    eval_ns: int
    ipc_ns: int
    x_mm: int
    v_mm_s: int
    front_mm: int
    mcu_flags: int
    jitter_us: int
    link: bool
    last_ticks: List[int]


def parse_tick(line: str, ncomp: int) -> TickRecord:
    parts = line.split(" ")
    if len(parts) != 20 + ncomp or parts[0] != "T":
        raise ControllerUnavailable(f"malformed tick record ({len(parts)} fields)")
    nums = parts[1:7] + parts[9:20] + parts[20:]
    for n in nums:
        if not re.fullmatch(_INT, n):
            raise ControllerUnavailable(f"malformed number in tick record: {n!r}")
    if parts[7] not in _PHASES or not re.fullmatch(r"[A-Z_]{2,24}", parts[8]):
        raise ControllerUnavailable("malformed phase/status in tick record")
    v = [int(x) for x in parts[1:7]]
    w = [int(x) for x in parts[9:20]]
    lasts = [int(x) for x in parts[20:]]
    rec = TickRecord(v[0], v[1], v[2], v[3], v[4], v[5], parts[7], parts[8], w[0], w[1], w[2], w[3], w[4], w[5], w[6],
                     w[7], w[8], w[9], w[10] == 1, lasts)
    if rec.tick < 0 or rec.request_id <= 0 or rec.target_mm_s < 0 or any(x < -1 or x > rec.tick for x in lasts):
        raise ControllerUnavailable("tick record values out of range")
    return rec


class ControllerClient:
    def __init__(self, host: str, port: int, connect_timeout_s: float = 1.0, command_timeout_s: float = 2.0):
        self.host = host
        self.port = port
        self.connect_timeout_s = connect_timeout_s
        self.command_timeout_s = command_timeout_s
        self.sock: Optional[socket.socket] = None
        self.replies: "queue.Queue[Optional[str]]" = queue.Queue()
        self.stream: "queue.Queue[Optional[str]]" = queue.Queue()
        self._cmd_lock = threading.Lock()
        self._send_lock = threading.Lock()
        self._reader: Optional[threading.Thread] = None
        self._hb_stop = threading.Event()
        self._hb: Optional[threading.Thread] = None
        self.closed_reason: Optional[str] = None
        self.hello: Optional[Hello] = None

    # ------------------------------------------------------------------
    @property
    def connected(self) -> bool:
        return self.sock is not None and self.closed_reason is None

    def connect(self) -> Hello:
        try:
            self.sock = socket.create_connection((self.host, self.port), timeout=self.connect_timeout_s)
            self.sock.settimeout(None)
            self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError as exc:
            self.sock = None
            raise ControllerUnavailable(f"cannot connect to controller {self.host}:{self.port}: {exc}") from exc
        self.closed_reason = None
        self._reader = threading.Thread(target=self._read_loop, name="aion-hw-reader", daemon=True)
        self._reader.start()
        reply = self.command("HELLO")
        m = _HELLO_RE.match(reply)
        if not m:
            self.close("malformed HELLO")
            raise ControllerUnavailable(f"unexpected HELLO reply: {reply[:120]!r}")
        self.hello = Hello(m.group(1), m.group(2), int(m.group(3)), m.group(4), m.group(5), m.group(6))
        return self.hello

    def _read_loop(self) -> None:
        buf = b""
        sock = self.sock
        try:
            while sock is not None:
                data = sock.recv(8192)
                if not data:
                    raise ControllerUnavailable("controller closed the connection")
                buf += data
                while b"\n" in buf:
                    raw, buf = buf.split(b"\n", 1)
                    line = raw.decode("ascii").rstrip("\r")
                    (self.stream if line.startswith(STREAM_PREFIXES) else self.replies).put(line)
                if len(buf) > MAX_LINE:
                    raise ControllerUnavailable("line exceeds 4 KiB")
        except (OSError, UnicodeDecodeError, ControllerUnavailable) as exc:
            if self.closed_reason is None:
                self.closed_reason = str(exc) or type(exc).__name__
        finally:
            self.replies.put(None)
            self.stream.put(None)

    def _send(self, line: str) -> None:
        if not self.connected:
            raise ControllerUnavailable(self.closed_reason or "not connected")
        try:
            with self._send_lock:
                self.sock.sendall((line + "\n").encode("ascii"))  # type: ignore[union-attr]
        except OSError as exc:
            self.close(f"send failed: {exc}")
            raise ControllerUnavailable(f"send failed: {exc}") from exc

    def command(self, line: str) -> str:
        with self._cmd_lock:
            while True:  # discard replies left over from a timed-out command
                try:
                    stale = self.replies.get_nowait()
                except queue.Empty:
                    break
                if stale is None:
                    raise ControllerUnavailable(self.closed_reason or "connection closed")
            self._send(line)
            try:
                reply = self.replies.get(timeout=self.command_timeout_s)
            except queue.Empty as exc:
                self.close(f"no reply to {line.split()[0]}")
                raise ControllerUnavailable(f"controller did not answer {line.split()[0]}") from exc
            if reply is None:
                raise ControllerUnavailable(self.closed_reason or "connection closed")
            if reply.startswith("ERR"):
                raise ControllerError(reply)
            return reply

    # ------------------------------------------------------------------
    def status(self) -> Dict[str, Any]:
        reply = self.command("STATUS")
        parts = reply.split(" ")
        if parts[0] != "STATUS":
            raise ControllerUnavailable(f"unexpected STATUS reply: {reply[:80]!r}")
        out: Dict[str, Any] = {}
        for tok in parts[1:]:
            m = _STATUS_TOKEN.match(tok)
            if not m:
                raise ControllerUnavailable(f"malformed STATUS token {tok!r}")
            out[m.group(1)] = int(m.group(2)) if m.group(2).lstrip("-").isdigit() else m.group(2)
        return out

    def bind(self, index: int, source: str) -> None:
        self.command(f"BIND {int(index)} {source}")

    def calibrate(self, key: str, value: int) -> None:
        self.command(f"CAL {key} {int(value)}")

    def arm(self) -> None:
        self.command("ARM")

    def disarm(self) -> None:
        self.command("DISARM")

    def stop(self) -> None:
        self.command("STOP")

    def fault(self, fault_id: str, comp_index: int, effect: str, start: int, end: int) -> None:
        self.command(f"FAULT {fault_id} {int(comp_index)} {effect} {int(start)} {int(end)}")

    def cancel(self, fault_id: str) -> None:
        self.command(f"CANCEL {fault_id}")

    def run(self, max_ticks: int, goal_mm: int, max_speed_mm_s: int) -> None:
        while True:  # drop records of an earlier run
            try:
                self.stream.get_nowait()
            except queue.Empty:
                break
        self.command(f"RUN {int(max_ticks)} {int(goal_mm)} {int(max_speed_mm_s)}")

    def next_stream(self, timeout: float) -> Optional[str]:
        """Next record line; '' on timeout; None if the connection closed."""
        try:
            return self.stream.get(timeout=timeout)
        except queue.Empty:
            return ""

    # heartbeat: the controller stops the robot if the host goes quiet for 1 s
    def start_heartbeat(self, period_s: float = 0.25) -> None:
        self._hb_stop.clear()

        def beat() -> None:
            while not self._hb_stop.wait(period_s):
                try:
                    self.command("PING")
                except (ControllerError, ControllerUnavailable):
                    return

        self._hb = threading.Thread(target=beat, name="aion-hw-heartbeat", daemon=True)
        self._hb.start()

    def stop_heartbeat(self) -> None:
        self._hb_stop.set()

    def close(self, reason: str = "closed by host") -> None:
        self._hb_stop.set()
        if self.closed_reason is None:
            self.closed_reason = reason
        sock, self.sock = self.sock, None
        if sock is not None:
            try:
                sock.sendall(b"QUIT\n")
            except OSError:
                pass
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            sock.close()
