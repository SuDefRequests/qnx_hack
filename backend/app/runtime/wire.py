"""Host side of the newline-delimited ASCII host<->guest protocol.

Mirrors ``runtime/include/wire.hpp``. All guest responses are validated
strictly; anything unexpected is a transport error and never authorizes a
command.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Optional, Sequence

PROTOCOL_VERSION = 1
MAX_LINE_BYTES = 4096
MAX_TICK = 1 << 40

_UINT = r"(?:0|[1-9][0-9]{0,19})"
_INT = r"(?:0|-?[1-9][0-9]{0,18})"
HELLO_RE = re.compile(r"^HELLO (\d+) ([0-9a-f]{64}) ([A-Za-z0-9._\-]{1,47})$")
OK_RE = re.compile(rf"^OK ({_UINT}) ({_UINT}) ({_UINT}) ({_INT}) ({_UINT}) ({_UINT}) ({_UINT})$")
ERR_RE = re.compile(rf"^ERR ({_UINT}) ({_UINT}) ({_UINT})$")

ERROR_NAMES = {
    0: "OK",
    1: "MALFORMED",
    2: "BAD_VERSION",
    3: "BAD_REQUEST_ID",
    4: "BAD_TICK",
    5: "BAD_MASK",
    6: "BAD_SPEED",
    7: "IPC_TIMEOUT",
    8: "IPC_ERROR",
    9: "SUPERVISOR_UNAVAILABLE",
    10: "OVERSIZE",
    11: "OUT_OF_ORDER",
    12: "REPLY_MISMATCH",
    13: "BAD_COMPONENT_COUNT",
    14: "RESERVED_NONZERO",
    15: "BUILD_MISMATCH",
}


class ProtocolError(Exception):
    """Malformed or mismatched guest response."""


@dataclass(frozen=True)
class Hello:
    version: int
    spec_hash: str
    build_id: str


@dataclass(frozen=True)
class OkReply:
    request_id: int
    tick: int
    available_mask: int
    target_mm_s: int
    reason: int
    eval_ns: int
    ipc_ns: int


@dataclass(frozen=True)
class ErrReply:
    request_id: int
    code: int
    ipc_ns: int

    @property
    def name(self) -> str:
        return ERROR_NAMES.get(self.code, f"UNKNOWN_{self.code}")


def format_step(request_id: int, tick: int, valid_mask: int, last_ticks: Sequence[int], proposed_mm_s: int) -> bytes:
    if request_id <= 0 or tick < 0 or tick > MAX_TICK or valid_mask < 0 or proposed_mm_s < 0:
        raise ValueError("invalid STEP fields")
    for last in last_ticks:
        if last < -1 or last > MAX_TICK:
            raise ValueError("invalid last-sample tick")
    parts = ["STEP", str(int(request_id)), str(int(tick)), str(int(valid_mask))]
    parts += [str(int(x)) for x in last_ticks]
    parts.append(str(int(proposed_mm_s)))
    line = " ".join(parts) + "\n"
    data = line.encode("ascii")
    if len(data) > MAX_LINE_BYTES:
        raise ValueError("STEP line exceeds 4 KiB")
    return data


def parse_hello(line: str) -> Hello:
    m = HELLO_RE.match(line)
    if not m:
        raise ProtocolError(f"malformed HELLO response: {line[:120]!r}")
    version = int(m.group(1))
    if version != PROTOCOL_VERSION:
        raise ProtocolError(f"unsupported protocol version {version}")
    return Hello(version, m.group(2), m.group(3))


def parse_step_response(line: str, nnode: int, max_speed_mm_s: int):
    """Returns OkReply or ErrReply; raises ProtocolError for anything else."""
    m = OK_RE.match(line)
    if m:
        rid, tick, mask, target, reason, eval_ns, ipc_ns = m.groups()
        reply = OkReply(int(rid), int(tick), int(mask), int(target), int(reason), int(eval_ns), int(ipc_ns))
        if reply.available_mask >> nnode:
            raise ProtocolError("available mask has bits beyond the node count")
        if reply.target_mm_s < 0 or reply.target_mm_s > max_speed_mm_s:
            raise ProtocolError("target speed outside [0, max_speed]")
        if reply.reason not in (0, 1):
            raise ProtocolError(f"unknown reason code {reply.reason}")
        if reply.reason != 0 and reply.target_mm_s != 0:
            raise ProtocolError("revoked reply carries a non-zero target")
        return reply
    m = ERR_RE.match(line)
    if m:
        return ErrReply(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    raise ProtocolError(f"malformed guest response: {line[:120]!r}")


def decode_line(raw: bytes) -> Optional[str]:
    try:
        text = raw.decode("ascii")
    except UnicodeDecodeError:
        return None
    if any(ord(c) < 0x20 or ord(c) > 0x7E for c in text):
        return None
    return text
