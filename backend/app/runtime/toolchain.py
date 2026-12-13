"""QNX toolchain detection, native builds, host verification and deployment.

Only fixed command templates are executed, with arguments taken from server
configuration and server-generated ids. Nothing from an HTTP request is ever
interpreted as a command, path or flag.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..config import Settings

BUILD_TIMEOUT_S = 300
SSH_TIMEOUT_S = 30
SSH_OPTS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "-o", "StrictHostKeyChecking=yes"]

SETUP_INSTRUCTIONS = [
    "Install QNX SDP 8.0 (QNX Software Center) on this host.",
    "Source the SDP environment before starting the backend: source ~/qnx800/qnxsdp-env.sh, "
    "or set QNX_SDP_ENV=/path/to/qnxsdp-env.sh in qnx_hack/.env.",
    "Optionally set QNX_VARIANT (gcc_ntox86_64 for an x86_64 QEMU/VM target, gcc_ntoaarch64le for ARM).",
    "Start a QNX 8.0 target (e.g. mkqnximage --type=qemu --arch=x86_64 --ssh-ident=... --run) on a host-only network.",
    "Set QNX_GUEST_HOST (target IP), QNX_SSH_USER (default root) and QNX_DEPLOY_DIR (default /tmp/aion).",
    "Install your SSH public key on the target and add its host key to ~/.ssh/known_hosts.",
]


def _which_with_env(binary: str, sdp_env: Optional[Path]) -> Optional[str]:
    found = shutil.which(binary)
    if found:
        return found
    qnx_host = os.environ.get("QNX_HOST")
    if qnx_host:
        candidate = Path(qnx_host) / "usr" / "bin" / binary
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    if sdp_env is not None and sdp_env.is_file():
        try:
            out = subprocess.run(
                ["bash", "-c", 'source "$1" >/dev/null 2>&1 && command -v "$2"', "aion", str(sdp_env), binary],
                capture_output=True, text=True, timeout=15,
            )
            path = out.stdout.strip()
            return path or None
        except (OSError, subprocess.SubprocessError):
            return None
    return None


def detect_toolchain(settings: Settings) -> Dict[str, Any]:
    qpp = _which_with_env("q++", settings.qnx_sdp_env)
    qnx_target = os.environ.get("QNX_TARGET")
    variants: List[str] = []
    if qnx_target:
        for arch, variant in (("x86_64", "gcc_ntox86_64"), ("aarch64le", "gcc_ntoaarch64le")):
            if (Path(qnx_target) / arch).is_dir():
                variants.append(variant)
    variant = settings.qnx_variant or (variants[0] if len(variants) == 1 else None)
    reason = None
    if qpp is None:
        reason = "QNX SDP 8.0 compiler (q++) not found on this host"
    elif variant is None:
        reason = "cannot determine the q++ target variant; set QNX_VARIANT" + (f" (found {', '.join(variants)})" if variants else "")
    return {
        "qnx_available": qpp is not None and variant is not None,
        "qpp_path": qpp,
        "qnx_host": os.environ.get("QNX_HOST"),
        "qnx_target": qnx_target,
        "sdp_env": str(settings.qnx_sdp_env) if settings.qnx_sdp_env else None,
        "variant": variant,
        "variants_available": variants,
        "host_cxx": shutil.which("c++") or shutil.which("clang++") or shutil.which("g++"),
        "ssh_available": shutil.which("ssh") is not None and shutil.which("scp") is not None,
        "guest_configured": bool(settings.qnx_guest_host and settings.qnx_ssh_user and settings.qnx_deploy_dir),
        "guest_host": settings.qnx_guest_host,
        "guest_port": settings.qnx_guest_port,
        "reason": reason,
        "setup_instructions": SETUP_INSTRUCTIONS if reason else [],
    }


@dataclass
class CommandResult:
    argv: List[str]
    exit_code: Optional[int]
    stdout: str
    stderr: str
    timed_out: bool = False

    def to_log(self) -> str:
        head = "$ " + " ".join(self.argv)
        status = "TIMEOUT" if self.timed_out else f"exit {self.exit_code}"
        return f"{head}\n{self.stdout}{self.stderr}[{status}]\n"


def run_fixed(argv: List[str], timeout: float, cwd: Optional[Path] = None, env: Optional[Dict[str, str]] = None) -> CommandResult:
    try:
        p = subprocess.run(argv, capture_output=True, text=True, timeout=timeout, cwd=str(cwd) if cwd else None,
                           env=env, stdin=subprocess.DEVNULL)
        return CommandResult(argv, p.returncode, p.stdout, p.stderr)
    except subprocess.TimeoutExpired as exc:
        return CommandResult(argv, None, (exc.stdout or b"").decode() if isinstance(exc.stdout, bytes) else (exc.stdout or ""),
                             (exc.stderr or b"").decode() if isinstance(exc.stderr, bytes) else (exc.stderr or ""), True)
    except OSError as exc:
        return CommandResult(argv, None, "", f"cannot execute {argv[0]}: {exc}\n")


@dataclass
class BuildResult:
    ok: bool
    status: str
    exit_code: Optional[int]
    log: str
    summary: str
    artifacts: Dict[str, Any] = field(default_factory=dict)


def build_qnx(settings: Settings, generated_dir: Path, out_dir: Path, build_id: str, variant: str) -> BuildResult:
    env = dict(os.environ)
    if settings.qnx_sdp_env:
        env["QNX_SDP_ENV"] = str(settings.qnx_sdp_env)
    script = settings.scripts_dir / "build_qnx.sh"
    res = run_fixed(["bash", str(script), str(generated_dir), str(out_dir), build_id, variant], BUILD_TIMEOUT_S,
                    cwd=settings.root_dir, env=env)
    log = res.to_log()
    if res.exit_code == 0 and (out_dir / "build_info.json").exists():
        info = json.loads((out_dir / "build_info.json").read_text())
        return BuildResult(True, "SUCCEEDED", 0, log, f"q++ built aion_supervisor, aion_bridge, aion_controller and tests ({variant})", info)
    status = "UNAVAILABLE" if res.exit_code == 3 else "FAILED"
    summary = {2: "invalid build arguments", 3: "QNX toolchain unavailable", 4: "generated artifacts invalid",
               5: "q++ compilation failed"}.get(res.exit_code or -1, "build timed out" if res.timed_out else "build failed")
    return BuildResult(False, status, res.exit_code, log, summary)


def host_check(settings: Settings, generated_dir: Path, out_dir: Path) -> BuildResult:
    """Compile and run the generated policy tests and the portable runtime tests
    with the host C++ compiler. This verifies generated code; it is NOT a QNX build."""
    cxx = shutil.which("c++") or shutil.which("clang++") or shutil.which("g++")
    if cxx is None:
        return BuildResult(False, "UNAVAILABLE", None, "no host C++ compiler found\n", "host C++ compiler unavailable")
    out_dir.mkdir(parents=True, exist_ok=True)
    inc = ["-I", str(generated_dir), "-I", str(settings.runtime_src_dir / "include")]
    flags = ["-std=c++17", "-O2", "-Wall", "-Wextra", "-Werror"]
    steps = [
        [cxx, *flags, *inc, str(generated_dir / "generated_tests.cpp"), "-o", str(out_dir / "policy_tests")],
        [str(out_dir / "policy_tests")],
        [cxx, *flags, *inc, str(settings.runtime_src_dir / "tests" / "host_runtime_test.cpp"), "-o", str(out_dir / "runtime_tests")],
        [str(out_dir / "runtime_tests")],
        [cxx, *flags, *inc, str(settings.runtime_src_dir / "tests" / "controller_core_test.cpp"), "-o", str(out_dir / "controller_tests")],
        [str(out_dir / "controller_tests")],
        # the robot controller itself must compile cleanly (host build: in-process policy, no MsgSend)
        [cxx, *flags, *inc, "-DAION_HOST_BUILD", str(settings.runtime_src_dir / "controller.cpp"), "-o", str(out_dir / "aion_controller_host"), "-lpthread"],
    ]
    log = ""
    results: Dict[str, Any] = {}
    for argv in steps:
        res = run_fixed(argv, 120)
        log += res.to_log()
        if not argv[0].endswith(("policy_tests", "runtime_tests", "controller_tests")):
            continue
        results[Path(argv[0]).name] = (res.stdout.strip().splitlines() or [""])[-1]
    exit_codes = [line for line in log.splitlines() if line.startswith("[exit") or line.startswith("[TIMEOUT")]
    ok = all(line == "[exit 0]" for line in exit_codes) and len(exit_codes) == len(steps)
    summary = "; ".join(f"{k}: {v}" for k, v in results.items()) or "host check failed to compile"
    return BuildResult(ok, "SUCCEEDED" if ok else "FAILED", 0 if ok else 1, log, summary, results)


# --------------------------------------------------------------------------
# Deployment (scp/ssh with fixed templates; values validated in config.py)
# --------------------------------------------------------------------------


def _guest(settings: Settings) -> str:
    return f"{settings.qnx_ssh_user}@{settings.qnx_guest_host}"


def deploy_preconditions(settings: Settings) -> Optional[str]:
    if not settings.qnx_guest_host:
        return "QNX_GUEST_HOST is not configured"
    if not settings.qnx_ssh_user or not settings.qnx_deploy_dir:
        return "QNX_SSH_USER / QNX_DEPLOY_DIR are not configured or invalid"
    if shutil.which("ssh") is None or shutil.which("scp") is None:
        return "ssh/scp are not installed on this host"
    return None


def guest_os(settings: Settings) -> Optional[str]:
    if deploy_preconditions(settings):
        return None
    res = run_fixed(["ssh", *SSH_OPTS, _guest(settings), "uname -a"], SSH_TIMEOUT_S)
    return res.stdout.strip() if res.exit_code == 0 and res.stdout.strip() else None


def deploy(settings: Settings, build_dir: Path) -> CommandResult:
    d = settings.qnx_deploy_dir
    files = [str(build_dir / n) for n in ("aion_supervisor", "aion_bridge", "aion_controller", "aion_policy_tests",
                                          "aion_controller_tests", "build_info.json")]
    mk = run_fixed(["ssh", *SSH_OPTS, _guest(settings), f"mkdir -p {d}"], SSH_TIMEOUT_S)
    if mk.exit_code != 0:
        return mk
    cp = run_fixed(["scp", *SSH_OPTS, *files, f"{_guest(settings)}:{d}/"], 120)
    cp.stdout = mk.to_log() + cp.stdout
    return cp


def start_guest(settings: Settings) -> CommandResult:
    d = settings.qnx_deploy_dir
    port = int(settings.qnx_guest_port)
    hw_port = int(settings.hw_port)
    serial = settings.hw_serial_device  # validated: absolute path of safe characters
    controller = (f"if [ -c {serial} ]; then nohup ./aion_controller -d {serial} -p {hw_port} > controller.log 2>&1 & sleep 1; "
                  f"else echo 'serial device {serial} not present: aion_controller not started'; fi; ") if serial else ""
    remote = (
        f"cd {d} && chmod 755 aion_supervisor aion_bridge aion_controller aion_policy_tests aion_controller_tests && "
        f"./aion_policy_tests > policy_tests.log 2>&1; echo policy_tests_exit=$?; tail -n 1 policy_tests.log; "
        f"./aion_controller_tests > controller_tests.log 2>&1; echo controller_tests_exit=$?; tail -n 1 controller_tests.log; "
        f"slay -f -Q aion_controller aion_bridge aion_supervisor >/dev/null 2>&1; "
        f"nohup ./aion_supervisor > supervisor.log 2>&1 & sleep 1; "
        f"nohup ./aion_bridge -p {port} > bridge.log 2>&1 & sleep 1; "
        f"{controller}"
        f"pidin -p aion_supervisor -p aion_bridge -p aion_controller -f na 2>/dev/null; echo started"
    )
    return run_fixed(["ssh", "-n", *SSH_OPTS, _guest(settings), remote], SSH_TIMEOUT_S)


def stop_guest(settings: Settings) -> CommandResult:
    return run_fixed(["ssh", "-n", *SSH_OPTS, _guest(settings), "slay -f -Q aion_controller aion_bridge aion_supervisor; echo stopped"],
                     SSH_TIMEOUT_S)
