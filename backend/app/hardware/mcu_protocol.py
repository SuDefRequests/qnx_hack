"""ESP32 <-> aion_controller serial protocol (v1).

Mirrors ``runtime/include/mcu_link.hpp`` and ``firmware/aion_mcu/aion_mcu.ino``.
ASCII lines, 115200 8N1, each ``$<body>*<CRC16 hex>\\n`` where the CRC is
CRC-16/CCITT-FALSE over ``<body>`` (the characters between ``$`` and ``*``).

  MCU -> QNX  $T,<seq>,<mcu_ms>,<flags>,<lidar_seq>,<front_mm>,<enc_seq>,<left>,<right>,<cmd_ack>   50 Hz
  MCU -> QNX  $I,<firmware>,<proto>,<board>                                                       boot + on $Q
  QNX -> MCU  $C,<seq>,<target_ticks_s>,<cmd_flags>                                                every tick
  QNX -> MCU  $Q                                                                                    identify
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Optional, Union

PROTO_VERSION = 1
MAX_FRAME = 128

# $T flags
F_MOTOR_POWER = 1 << 0   # motor supply present after the e-stop contactor
F_ESTOP = 1 << 1         # e-stop button pressed (aux contact)
F_WATCHDOG = 1 << 2      # MCU zeroed the motors: no valid $C for > 100 ms
F_LIDAR_OK = 1 << 3      # LiDAR packets arriving with a good CRC
F_ENC_OK = 1 << 4        # encoder readings plausible
F_MOTOR_FAULT = 1 << 5   # driver fault / stall detected
F_ARMED = 1 << 6         # MCU motor output enabled

# $C flags
C_ARM = 1 << 0

FLAG_NAMES = {
    F_MOTOR_POWER: "motor_power", F_ESTOP: "estop", F_WATCHDOG: "watchdog", F_LIDAR_OK: "lidar_ok",
    F_ENC_OK: "enc_ok", F_MOTOR_FAULT: "motor_fault", F_ARMED: "armed",
}

_FRAME_RE = re.compile(r"^\$([A-Z](?:,[A-Za-z0-9._\-]{1,24}){0,12})\*([0-9A-F]{4})$")


class FrameError(ValueError):
    pass


def crc16_ccitt(data: bytes) -> int:
    crc = 0xFFFF
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def encode(body: str) -> bytes:
    raw = body.encode("ascii")
    return b"$" + raw + b"*" + f"{crc16_ccitt(raw):04X}".encode("ascii") + b"\n"


@dataclass(frozen=True)
class Telemetry:
    seq: int
    mcu_ms: int
    flags: int
    lidar_seq: int
    front_mm: int
    enc_seq: int
    left: int
    right: int
    cmd_ack: int

    def has(self, flag: int) -> bool:
        return bool(self.flags & flag)


@dataclass(frozen=True)
class Info:
    firmware: str
    proto: int
    board: str


@dataclass(frozen=True)
class Command:
    seq: int
    target_ticks_s: int
    flags: int


Frame = Union[Telemetry, Info, Command]


def _int(s: str, lo: int, hi: int) -> int:
    if not re.fullmatch(r"-?(0|[1-9][0-9]{0,10})", s):
        raise FrameError(f"bad integer {s!r}")
    v = int(s)
    if not lo <= v <= hi:
        raise FrameError(f"value {v} out of range")
    return v


U32 = (0, 2**32 - 1)
I32 = (-(2**31), 2**31 - 1)


def parse(line: Union[str, bytes]) -> Frame:
    if isinstance(line, bytes):
        try:
            line = line.decode("ascii")
        except UnicodeDecodeError as exc:
            raise FrameError("non-ASCII frame") from exc
    line = line.rstrip("\r\n")
    if len(line) > MAX_FRAME:
        raise FrameError("frame too long")
    m = _FRAME_RE.match(line)
    if not m:
        raise FrameError("malformed frame")
    body, crc = m.group(1), int(m.group(2), 16)
    if crc16_ccitt(body.encode("ascii")) != crc:
        raise FrameError("CRC mismatch")
    parts = body.split(",")
    kind = parts[0]
    if kind == "T" and len(parts) == 10:
        return Telemetry(_int(parts[1], *U32), _int(parts[2], *U32), _int(parts[3], 0, 255), _int(parts[4], *U32),
                         _int(parts[5], -1, 65535), _int(parts[6], *U32), _int(parts[7], *I32), _int(parts[8], *I32),
                         _int(parts[9], *U32))
    if kind == "I" and len(parts) == 4:
        return Info(parts[1], _int(parts[2], 0, 255), parts[3])
    if kind == "C" and len(parts) == 4:
        return Command(_int(parts[1], *U32), _int(parts[2], -100000, 100000), _int(parts[3], 0, 255))
    raise FrameError(f"unknown frame {kind!r} with {len(parts) - 1} fields")


def telemetry_line(t: Telemetry) -> bytes:
    return encode(f"T,{t.seq},{t.mcu_ms},{t.flags},{t.lidar_seq},{t.front_mm},{t.enc_seq},{t.left},{t.right},{t.cmd_ack}")


def info_line(firmware: str, board: str) -> bytes:
    return encode(f"I,{firmware},{PROTO_VERSION},{board}")


def command_line(seq: int, target_ticks_s: int, flags: int) -> bytes:
    return encode(f"C,{seq},{target_ticks_s},{flags}")


def decode_flags(flags: int) -> dict:
    return {name: bool(flags & bit) for bit, name in FLAG_NAMES.items()}


def try_parse(line: Union[str, bytes]) -> Optional[Frame]:
    try:
        return parse(line)
    except FrameError:
        return None
