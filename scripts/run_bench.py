#!/usr/bin/env python3
"""Start a hardware bench on this computer: rover emulator + aion_controller (host build).

Use it to try the robot workflow (connect, arm, run, e-stop, fault injection)
before the physical robot is wired. Runs recorded against it are labelled
HARDWARE_EMULATED and never presented as physical or QNX results.

    python3 scripts/run_bench.py                 # uses compiler/specifications/rover_hw.yaml
    python3 scripts/run_bench.py --obstacle-mm 2500

Then set AION_HW_HOST=127.0.0.1 (and AION_HW_PORT if you changed --port) in
qnx_hack/.env, restart the backend, load the rover spec in the Compiler, and
use the Robot menu in Studio. Emulator controls (e-stop, unplug, obstacle) are
on the --emu-port control socket, e.g.:

    printf 'estop on\\n' | nc 127.0.0.1 7072
"""

from __future__ import annotations

import argparse
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from app.compiler.pipeline import compile_spec  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--spec", type=Path, default=ROOT / "compiler" / "specifications" / "rover_hw.yaml")
    ap.add_argument("--port", type=int, default=7071, help="controller port (AION_HW_PORT)")
    ap.add_argument("--emu-port", type=int, default=7072, help="emulator control port")
    ap.add_argument("--obstacle-mm", type=float, default=None)
    args = ap.parse_args()

    def _terminate(_signum, _frame):  # kill -TERM behaves like Ctrl+C: children are stopped too
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, _terminate)

    outcome = compile_spec(args.spec.read_text(encoding="utf-8"), ROOT / "compiler" / "generated")
    if outcome.spec_hash is None:
        print("spec is invalid; fix it in the Machine Builder first", file=sys.stderr)
        return 1
    gen = ROOT / "compiler" / "generated" / outcome.spec_hash
    out = ROOT / "build" / "bench"
    out.mkdir(parents=True, exist_ok=True)
    exe = out / f"aion_controller_{outcome.spec_hash[:12]}"
    cxx = shutil.which("c++") or shutil.which("clang++") or shutil.which("g++")
    if cxx is None:
        print("a host C++ compiler is required", file=sys.stderr)
        return 1
    subprocess.run([cxx, "-std=c++17", "-O2", "-Wall", "-Wextra", "-DAION_HOST_BUILD", '-DAION_BUILD_ID="bench"',
                    "-I", str(gen), "-I", str(ROOT / "runtime" / "include"), str(ROOT / "runtime" / "controller.cpp"),
                    "-o", str(exe), "-lpthread"], check=True)

    pty_file = out / "emulator.pty"
    pty_file.unlink(missing_ok=True)
    emu_cmd = [sys.executable, str(ROOT / "tools" / "rover_emulator.py"), "--path-file", str(pty_file),
               "--control-port", str(args.emu_port)]
    if args.obstacle_mm is not None:
        emu_cmd += ["--obstacle-mm", str(args.obstacle_mm)]
    emu = subprocess.Popen(emu_cmd)
    ctl = None
    try:
        for _ in range(100):
            if pty_file.exists() and pty_file.read_text():
                break
            time.sleep(0.05)
        else:
            print("emulator did not start", file=sys.stderr)
            return 1
        ctl = subprocess.Popen([str(exe), "-d", pty_file.read_text(), "-p", str(args.port), "-b", "127.0.0.1"])
        print(f"\nbench ready: spec {outcome.spec_hash[:12]}  controller 127.0.0.1:{args.port}  "
              f"emulator control 127.0.0.1:{args.emu_port}\nCtrl+C to stop.\n", flush=True)
        while ctl.poll() is None and emu.poll() is None:
            time.sleep(0.5)
        print("bench process exited", file=sys.stderr)
    except KeyboardInterrupt:
        pass
    finally:
        for p in (ctl, emu):
            if p is not None and p.poll() is None:
                p.terminate()
                try:
                    p.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    p.kill()
    return 0


if __name__ == "__main__":
    sys.exit(main())
