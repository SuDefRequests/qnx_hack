"""TCP client for the QNX guest bridge (one connection per active run).

Blocking by design: it is only ever called from the run worker thread or via
``asyncio.to_thread``, never on the FastAPI event loop.
"""

from __future__ import annotations

import socket
import time
from typing import Optional, Sequence, Union

from .wire import (
    MAX_LINE_BYTES,
    ErrReply,
    Hello,
    OkReply,
    ProtocolError,
    decode_line,
    format_step,
    parse_hello,
    parse_step_response,
)


class TransportError(Exception):
    """Connection-level failure (timeout, EOF, reset, oversize)."""

    def __init__(self, status: str, message: str):
        super().__init__(message)
        self.status = status  # TIMEOUT | DISCONNECTED | MALFORMED


class QnxClient:
    def __init__(
        self,
        host: str,
        port: int,
        connect_timeout_s: float = 1.0,
        read_timeout_s: float = 0.5,
    ):
        self.host = host
        self.port = port
        self.connect_timeout_s = connect_timeout_s
        self.read_timeout_s = read_timeout_s
        self._sock: Optional[socket.socket] = None
        self._buf = b""
        self.hello_info: Optional[Hello] = None
        self.broken = False

    # ------------------------------------------------------------------
    def connect(self) -> Hello:
        try:
            self._sock = socket.create_connection((self.host, self.port), timeout=self.connect_timeout_s)
        except socket.timeout as exc:
            raise TransportError("TIMEOUT", f"connection to {self.host}:{self.port} timed out") from exc
        except OSError as exc:
            raise TransportError("DISCONNECTED", f"cannot connect to {self.host}:{self.port}: {exc.strerror or exc}") from exc
        self._sock.settimeout(self.read_timeout_s)
        self._sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self._send(b"HELLO\n")
        line = self._readline()
        if line.startswith("ERR "):
            self.close()
            raise ProtocolError(f"guest refused HELLO: {line}")
        self.hello_info = parse_hello(line)
        return self.hello_info

    def _send(self, data: bytes) -> None:
        if self._sock is None or self.broken:
            raise TransportError("DISCONNECTED", "not connected")
        try:
            self._sock.sendall(data)
        except socket.timeout as exc:
            self._fail()
            raise TransportError("TIMEOUT", "send timed out") from exc
        except OSError as exc:
            self._fail()
            raise TransportError("DISCONNECTED", f"send failed: {exc}") from exc

    def _readline(self) -> str:
        assert self._sock is not None
        deadline = time.monotonic() + self.read_timeout_s
        while b"\n" not in self._buf:
            if len(self._buf) >= MAX_LINE_BYTES:
                self._fail()
                raise TransportError("MALFORMED", "guest response exceeds 4 KiB")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                self._fail()
                raise TransportError("TIMEOUT", "guest response timed out")
            self._sock.settimeout(remaining)
            try:
                chunk = self._sock.recv(MAX_LINE_BYTES - len(self._buf))
            except socket.timeout as exc:
                self._fail()
                raise TransportError("TIMEOUT", "guest response timed out") from exc
            except OSError as exc:
                self._fail()
                raise TransportError("DISCONNECTED", f"receive failed: {exc}") from exc
            if not chunk:
                self._fail()
                raise TransportError("DISCONNECTED", "guest closed the connection")
            self._buf += chunk
        raw, _, self._buf = self._buf.partition(b"\n")
        text = decode_line(raw)
        if text is None:
            self._fail()
            raise TransportError("MALFORMED", "guest response contains non-ASCII bytes")
        return text

    def _fail(self) -> None:
        """Any transport failure poisons the connection: a late reply can never
        be read and matched to a later request."""
        self.broken = True
        if self._sock is not None:
            try:
                self._sock.close()
            except OSError:
                pass
        self._sock = None
        self._buf = b""

    # ------------------------------------------------------------------
    def step(
        self,
        request_id: int,
        tick: int,
        valid_mask: int,
        last_ticks: Sequence[int],
        proposed_mm_s: int,
        nnode: int,
        max_speed_mm_s: int,
    ) -> Union[OkReply, ErrReply]:
        self._send(format_step(request_id, tick, valid_mask, last_ticks, proposed_mm_s))
        line = self._readline()
        try:
            reply = parse_step_response(line, nnode, max_speed_mm_s)
        except ProtocolError:
            self._fail()
            raise
        if isinstance(reply, OkReply):
            if reply.request_id != request_id or reply.tick != tick:
                self._fail()
                raise ProtocolError(
                    f"reply for request {reply.request_id}@{reply.tick} does not match {request_id}@{tick}"
                )
        elif reply.request_id not in (0, request_id):
            self._fail()
            raise ProtocolError(f"ERR for request {reply.request_id} does not match {request_id}")
        return reply

    def close(self) -> None:
        if self._sock is not None and not self.broken:
            try:
                self._sock.sendall(b"QUIT\n")
            except OSError:
                pass
        if self._sock is not None:
            try:
                self._sock.close()
            except OSError:
                pass
        self._sock = None
        self.broken = True
