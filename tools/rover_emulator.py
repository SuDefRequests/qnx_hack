#!/usr/bin/env python3
"""Bench emulator for the AION rover I/O board (ESP32).

Speaks the exact serial protocol of ``firmware/aion_mcu`` on a pseudo-terminal,
so the real ``aion_controller`` binary can be exercised without hardware. It
emulates the wheels (first-order motor response, quadrature counts), the LiDAR
front sector (a wall at a configurable distance), the motor-supply sense line,
the e-stop contact and the firmware's 100 ms command watchdog.

It reports itself as board ``emulator``: the host labels every run that uses it
HARDWARE_EMULATED, never as a physical result.

    python3 tools/rover_emulator.py --path-file /tmp/aion_pty --control-port 7072

Control socket (localhost only), one command per line:
    estop on|off     power on|off     lidar on|off     unplug|plug
    obstacle <mm>|none                stall on|off     status
"""

from __future__ import annotations

import argparse
import json
import os
import select
import socket
import sys
import threading
import time
import tty
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from app.hardware import mcu_protocol as mp  # noqa: E402

FIRMWARE = "aion-emu-1.0.0"
BOARD = "emulator"


class Rover:
    def __init__(self, ticks_per_rev: int, wheel_diameter_mm: float, obstacle_mm: float | None):
        self.lock = threading.Lock()
        self.mm_per_count = 3.141592653589793 * wheel_diameter_mm / ticks_per_rev
        self.x_mm = 0.0
        self.v_cps = 0.0           # wheel speed, counts per second
        self.counts = 0.0
        self.obstacle_mm = obstacle_mm
        self.estop = False
        self.power = True
        self.lidar = True
        self.plugged = True
        self.stall = False
        self.cmd_arm = False
        self.target_cps = 0
        self.cmd_ack = 0
        self.last_cmd = 0.0
        self.watchdog_latched = True
        self.motor_fault = False
        self.lidar_seq = 0
        self.front_mm = -1
        self.tx_seq = 0
        self.enc_seq = 0
        self.sim_ms = 0  # MCU clock advances with the simulated control loop, like millis() on the ESP32

    def may_drive(self) -> bool:
        return self.cmd_arm and not self.watchdog_latched and not self.motor_fault and self.power and not self.estop

    def on_command(self, cmd: mp.Command) -> None:
        with self.lock:
            self.last_cmd = time.monotonic()
            self.cmd_ack = cmd.seq
            self.cmd_arm = bool(cmd.flags & mp.C_ARM)
            self.target_cps = cmd.target_ticks_s if self.cmd_arm else 0
            if not self.cmd_arm:
                self.watchdog_latched = False
                self.motor_fault = False

    def step(self, dt: float) -> None:
        with self.lock:
            self.sim_ms += int(round(dt * 1000))
            if time.monotonic() - self.last_cmd > 0.1:
                self.watchdog_latched = True
            target = self.target_cps if self.may_drive() else 0
            if self.stall and target != 0:
                self.motor_fault = True
            tau = 0.12 if self.may_drive() else 0.05  # braking / coasting with driver off
            self.v_cps += (target - self.v_cps) * min(1.0, dt / tau)
            if abs(self.v_cps) < 1.0 and target == 0:
                self.v_cps = 0.0
            self.counts += self.v_cps * dt
            self.x_mm = self.counts * self.mm_per_count

    def lidar_sweep(self) -> None:
        with self.lock:
            if not self.lidar:
                return
            self.lidar_seq += 1
            if self.obstacle_mm is None:
                self.front_mm = -1
            else:
                d = int(self.obstacle_mm - self.x_mm)
                self.front_mm = d if 30 <= d <= 12000 else -1

    def telemetry(self) -> bytes | None:
        with self.lock:
            if not self.plugged:
                return None
            flags = 0
            if self.power and not self.estop:
                flags |= mp.F_MOTOR_POWER
            if self.estop:
                flags |= mp.F_ESTOP
            if self.watchdog_latched:
                flags |= mp.F_WATCHDOG
            if self.lidar:
                flags |= mp.F_LIDAR_OK
            flags |= mp.F_ENC_OK
            if self.motor_fault:
                flags |= mp.F_MOTOR_FAULT
            if self.may_drive():
                flags |= mp.F_ARMED
            self.tx_seq += 1
            self.enc_seq += 1
            c = int(self.counts)
            ms = self.sim_ms & 0xFFFFFFFF
            return mp.telemetry_line(mp.Telemetry(self.tx_seq, ms, flags, self.lidar_seq, self.front_mm, self.enc_seq,
                                                  c, c, self.cmd_ack))

    def status(self) -> dict:
        with self.lock:
            return {"x_mm": round(self.x_mm, 1), "v_mm_s": round(self.v_cps * self.mm_per_count, 1),
                    "estop": self.estop, "power": self.power, "lidar": self.lidar, "plugged": self.plugged,
                    "stall": self.stall, "armed": self.may_drive(), "watchdog_latched": self.watchdog_latched,
                    "motor_fault": self.motor_fault, "front_mm": self.front_mm, "obstacle_mm": self.obstacle_mm,
                    "cmd_ack": self.cmd_ack}

    def control(self, line: str) -> str:
        parts = line.split()
        if not parts:
            return "ERR empty"
        cmd, arg = parts[0], (parts[1] if len(parts) > 1 else "")
        with self.lock:
            if cmd in ("estop", "power", "lidar", "stall") and arg in ("on", "off"):
                setattr(self, cmd, arg == "on")
                return "OK"
            if cmd == "unplug":
                self.plugged = False
                return "OK"
            if cmd == "plug":
                self.plugged = True
                return "OK"
            if cmd == "obstacle":
                if arg == "none":
                    self.obstacle_mm = None
                    return "OK"
                try:
                    self.obstacle_mm = float(arg)
                    return "OK"
                except ValueError:
                    return "ERR bad distance"
        if cmd == "status":
            return json.dumps(self.status())
        return "ERR unknown command"


def serve_control(rover: Rover, port: int, stop: threading.Event) -> None:
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", port))
    srv.listen(4)
    srv.settimeout(0.2)
    while not stop.is_set():
        try:
            conn, _ = srv.accept()
        except socket.timeout:
            continue
        with conn:
            conn.settimeout(5)
            buf = b""
            try:
                while not stop.is_set():
                    data = conn.recv(256)
                    if not data:
                        break
                    buf += data
                    while b"\n" in buf:
                        line, buf = buf.split(b"\n", 1)
                        conn.sendall((rover.control(line.decode("ascii", "replace").strip()) + "\n").encode())
            except OSError:
                pass
    srv.close()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--path-file", type=Path, help="write the pty device path here")
    ap.add_argument("--control-port", type=int, default=7072)
    ap.add_argument("--ticks-per-rev", type=int, default=1320)
    ap.add_argument("--wheel-diameter-mm", type=float, default=65.0)
    ap.add_argument("--obstacle-mm", type=float, default=None, help="wall ahead at this distance from the start")
    args = ap.parse_args()

    master, slave = os.openpty()
    tty.setraw(slave)
    path = os.ttyname(slave)
    rover = Rover(args.ticks_per_rev, args.wheel_diameter_mm, args.obstacle_mm)
    stop = threading.Event()
    threading.Thread(target=serve_control, args=(rover, args.control_port, stop), daemon=True).start()
    if args.path_file:
        args.path_file.write_text(path)
    print(f"rover emulator: serial {path}, control 127.0.0.1:{args.control_port}", flush=True)

    os.write(master, mp.info_line(FIRMWARE, BOARD))
    buf = b""
    next_ctrl = next_tx = next_lidar = time.monotonic()
    try:
        while True:
            now = time.monotonic()
            timeout = max(0.0, min(next_ctrl, next_tx, next_lidar) - now)
            r, _, _ = select.select([master], [], [], timeout)
            if r:
                try:
                    data = os.read(master, 4096)
                except OSError:
                    data = b""
                buf += data
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    text = line.decode("ascii", "replace").strip()
                    if text.startswith("$Q*"):
                        if rover.plugged:
                            os.write(master, mp.info_line(FIRMWARE, BOARD))
                        continue
                    frame = mp.try_parse(text)
                    if isinstance(frame, mp.Command) and rover.plugged:
                        rover.on_command(frame)
                if len(buf) > 1024:
                    buf = b""
            now = time.monotonic()
            if now >= next_ctrl:
                rover.step(0.01)
                next_ctrl += 0.01
            if now >= next_lidar:
                rover.lidar_sweep()
                next_lidar += 0.1
            if now >= next_tx:
                line = rover.telemetry()
                if line:
                    try:
                        os.write(master, line)
                    except OSError:
                        pass
                next_tx += 0.02
    except KeyboardInterrupt:
        pass
    finally:
        stop.set()
    return 0


if __name__ == "__main__":
    sys.exit(main())
