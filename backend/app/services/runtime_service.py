"""QNX runtime lifecycle: toolchain, build, deploy, connect, status, logs.

The deployed (guest) spec hash and the current (host) spec hash are tracked
separately; a LIVE_QNX run is only allowed when they match.
"""

from __future__ import annotations

import logging
import threading
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Deque, Dict, Optional

from ..config import Settings
from ..errors import BadRequest, Conflict, GuestUnavailable, NotFound
from ..repositories import builds as build_repo
from ..runtime import toolchain
from ..runtime.qnx_client import QnxClient, TransportError
from ..runtime.wire import ProtocolError
from .machine_service import MachineService
from .telemetry import TelemetryHub

log = logging.getLogger("aion.runtime")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_build_id(spec_hash: str, kind: str) -> str:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S")
    prefix = "q" if kind == "qnx" else "h"
    return f"{prefix}-{spec_hash[:8]}-{stamp}-{uuid.uuid4().hex[:4]}"


class RuntimeService:
    def __init__(self, settings: Settings, machine: MachineService, telemetry: TelemetryHub):
        self.settings = settings
        self.machine = machine
        self.telemetry = telemetry
        self._lock = threading.Lock()
        self._build_lock = threading.Lock()
        self.logs: Deque[Dict[str, Any]] = deque(maxlen=500)
        self.connection: Dict[str, Any] = {
            "connected": False,
            "verified_at": None,
            "os": None,
            "spec_hash": None,
            "build_id": None,
            "last_error": None,
            "guest": None,
        }
        self._toolchain: Optional[Dict[str, Any]] = None
        self._toolchain_at = 0.0
        self.building = False

    # ------------------------------------------------------------------
    def log(self, level: str, message: str, **fields: Any) -> None:
        entry = {"ts": _now(), "level": level, "message": message, **fields}
        self.logs.append(entry)
        getattr(log, level if level in ("info", "warning", "error") else "info")(message)
        self.telemetry.publish("runtime_log", entry)

    def toolchain(self, refresh: bool = False) -> Dict[str, Any]:
        if refresh or self._toolchain is None or time.monotonic() - self._toolchain_at > 30:
            self._toolchain = toolchain.detect_toolchain(self.settings)
            self._toolchain_at = time.monotonic()
        return self._toolchain

    def _set_connection(self, **fields: Any) -> None:
        with self._lock:
            self.connection.update(fields)
            snapshot = dict(self.connection)
        self.telemetry.publish("runtime_status", snapshot)

    # ------------------------------------------------------------------
    def status(self) -> Dict[str, Any]:
        tc = self.toolchain()
        current = self.machine.current_spec_hash()
        conn = dict(self.connection)
        latest_qnx = build_repo.latest(kind="qnx")
        latest_host = build_repo.latest(kind="host_check")
        dep = build_repo.latest_deployment()
        guest_configured = bool(self.settings.qnx_guest_host)
        if not conn["connected"] and conn["last_error"] is None:
            conn["last_error"] = (
                "QNX guest not configured: set QNX_GUEST_HOST and deploy aion_supervisor + aion_bridge"
                if not guest_configured else "not connected: POST /runtime/connect after deploying"
            )
        return {
            **conn,
            "current_spec_hash": current,
            "deployed_spec_hash": conn["spec_hash"],
            "hash_match": bool(conn["connected"] and current and conn["spec_hash"] == current),
            "live_execution_available": bool(conn["connected"] and current and conn["spec_hash"] == current),
            "guest_configured": guest_configured,
            "guest_endpoint": f"{self.settings.qnx_guest_host}:{self.settings.qnx_guest_port}" if guest_configured else None,
            "toolchain": tc,
            "latest_build": self._build_dict(latest_qnx) if latest_qnx else None,
            "latest_host_check": self._build_dict(latest_host) if latest_host else None,
            "latest_deployment": {
                "id": dep.id, "build_id": dep.build_id, "spec_hash": dep.spec_hash, "target": dep.target,
                "status": dep.status, "verified_hello": dep.verified_hello, "created_at": dep.created_at.isoformat(),
            } if dep else None,
            "building": self.building,
            "pipeline": self.pipeline(current, latest_qnx, dep, conn),
        }

    def pipeline(self, current, latest_qnx, dep, conn) -> Dict[str, str]:
        """Generated != compiled != deployed != running, each from its own evidence."""
        generated = "done" if current else "missing"
        compiled = "missing"
        if latest_qnx and latest_qnx.spec_hash == current:
            compiled = {"SUCCEEDED": "done", "RUNNING": "running"}.get(latest_qnx.status, "failed")
        deployed = "done" if dep and dep.status == "SUCCEEDED" and dep.spec_hash == current else "missing"
        connected = "done" if conn["connected"] and conn["spec_hash"] == current else ("mismatch" if conn["connected"] else "missing")
        return {"generated": generated, "compiled": compiled, "deployed": deployed, "connected": connected}

    @staticmethod
    def _build_dict(b) -> Dict[str, Any]:
        return {
            "build_id": b.id, "kind": b.kind, "spec_hash": b.spec_hash, "status": b.status, "exit_code": b.exit_code,
            "variant": b.variant, "summary": b.summary, "created_at": b.created_at.isoformat(),
            "finished_at": b.finished_at.isoformat() if b.finished_at else None,
        }

    # ------------------------------------------------------------------
    def build(self, kind: str) -> Dict[str, Any]:
        if kind not in ("qnx", "host_check"):
            raise BadRequest("kind must be 'qnx' or 'host_check'")
        spec_hash = self.machine.current_spec_hash()
        if not spec_hash:
            raise BadRequest("compile the specification before building")
        gen_dir = self.machine.artifact_dir_for(spec_hash)
        if not self._build_lock.acquire(blocking=False):
            raise Conflict("a build is already in progress")
        try:
            self.building = True
            build_id = new_build_id(spec_hash, kind)
            out_dir = self.settings.build_dir / build_id
            tc = self.toolchain(refresh=True)
            variant = tc.get("variant") if kind == "qnx" else "host"
            build_repo.create(build_id, kind, spec_hash, self.machine.last_compile_id, variant, str(out_dir))
            self.log("info", f"{kind} build {build_id} started for spec {spec_hash[:12]}")
            if kind == "qnx" and not tc["qnx_available"]:
                result = toolchain.BuildResult(False, "UNAVAILABLE", None, (tc["reason"] or "") + "\n", tc["reason"] or "toolchain unavailable")
            elif kind == "qnx":
                result = toolchain.build_qnx(self.settings, gen_dir, out_dir, build_id, variant)
            else:
                result = toolchain.host_check(self.settings, gen_dir, out_dir)
            out_dir.mkdir(parents=True, exist_ok=True)
            log_path = out_dir / "build.log"
            log_path.write_text(result.log, encoding="utf-8")
            build_repo.finish(build_id, result.status, result.exit_code, str(log_path), result.summary, result.artifacts)
            self.log("info" if result.ok else "error", f"{kind} build {build_id}: {result.status} - {result.summary}")
            return {
                "build_id": build_id, "kind": kind, "spec_hash": spec_hash, "status": result.status, "ok": result.ok,
                "exit_code": result.exit_code, "summary": result.summary, "log": result.log, "artifacts": result.artifacts,
                "setup_instructions": tc.get("setup_instructions") if result.status == "UNAVAILABLE" else [],
                "note": "host_check compiles generated code with the host compiler; it is not a QNX binary."
                if kind == "host_check" else None,
            }
        finally:
            self.building = False
            self._build_lock.release()

    def build_info(self) -> Dict[str, Any]:
        items = [self._build_dict(b) for b in build_repo.history(30)]
        return {"builds": items, "toolchain": self.toolchain()}

    def build_log(self, build_id: Optional[str]) -> Optional[str]:
        b = build_repo.get(build_id) if build_id else build_repo.latest()
        if b is None or not b.log_path:
            return None
        p = Path(b.log_path)
        if not p.is_file() or self.settings.build_dir.resolve() not in p.resolve().parents:
            return None
        return p.read_text(encoding="utf-8")[-200_000:]

    # ------------------------------------------------------------------
    def deploy(self, action: str, build_id: Optional[str]) -> Dict[str, Any]:
        problem = toolchain.deploy_preconditions(self.settings)
        if problem:
            raise GuestUnavailable(problem, {"setup_instructions": toolchain.SETUP_INSTRUCTIONS})
        target = f"{self.settings.qnx_ssh_user}@{self.settings.qnx_guest_host}:{self.settings.qnx_deploy_dir}"
        if action == "stop":
            res = toolchain.stop_guest(self.settings)
            self._set_connection(connected=False, last_error="guest processes stopped")
            self.log("info", "guest processes stopped", exit_code=res.exit_code)
            return {"action": "stop", "ok": res.exit_code == 0, "log": res.to_log()}
        if action not in ("deploy", "start"):
            raise BadRequest("action must be deploy, start or stop")
        b = build_repo.get(build_id) if build_id else build_repo.latest(kind="qnx", succeeded=True)
        if b is None or b.kind != "qnx" or b.status != "SUCCEEDED":
            raise BadRequest("no successful QNX build to deploy; run POST /runtime/build first")
        out_dir = Path(b.output_dir or "")
        log_text = ""
        ok = True
        if action == "deploy":
            res = toolchain.deploy(self.settings, out_dir)
            log_text += res.to_log()
            ok = res.exit_code == 0
        if ok:
            res = toolchain.start_guest(self.settings)
            log_text += res.to_log()
            ok = res.exit_code == 0 and "started" in res.stdout
        verified = False
        if ok:
            conn = self.connect(expected_build=b.id)
            verified = conn["connected"]
            log_text += f"HELLO verification: {'ok' if verified else conn.get('last_error')}\n"
        status = "SUCCEEDED" if ok and verified else "FAILED"
        build_repo.add_deployment(str(uuid.uuid4()), b.id, b.spec_hash, target, status, log_text, verified)
        self.log("info" if status == "SUCCEEDED" else "error", f"deploy {b.id} -> {target}: {status}")
        return {"action": action, "ok": status == "SUCCEEDED", "status": status, "build_id": b.id,
                "spec_hash": b.spec_hash, "target": target, "verified_hello": verified, "log": log_text}

    # ------------------------------------------------------------------
    def connect(self, expected_build: Optional[str] = None) -> Dict[str, Any]:
        host = self.settings.qnx_guest_host
        if not host:
            self._set_connection(connected=False, last_error="QNX_GUEST_HOST is not configured")
            raise GuestUnavailable("QNX guest is not configured (QNX_GUEST_HOST)", {"setup_instructions": toolchain.SETUP_INSTRUCTIONS})
        client = QnxClient(host, self.settings.qnx_guest_port, self.settings.qnx_connect_timeout_s, self.settings.qnx_read_timeout_s)
        try:
            hello = client.connect()
        except (TransportError, ProtocolError) as exc:
            self._set_connection(connected=False, last_error=f"HELLO failed: {exc}", guest=f"{host}:{self.settings.qnx_guest_port}")
            self.log("error", f"connect to {host}:{self.settings.qnx_guest_port} failed: {exc}")
            return dict(self.connection)
        finally:
            client.close()
        error = None
        if expected_build and hello.build_id != expected_build:
            error = f"guest reports build {hello.build_id}, expected {expected_build}"
        os_name = toolchain.guest_os(self.settings) or "QNX (verified by HELLO; OS string unavailable without SSH)"
        self._set_connection(
            connected=error is None, verified_at=_now(), os=os_name, spec_hash=hello.spec_hash,
            build_id=hello.build_id, last_error=error, guest=f"{host}:{self.settings.qnx_guest_port}",
        )
        self.log("info" if error is None else "error",
                 f"HELLO from {host}: spec {hello.spec_hash[:12]} build {hello.build_id}" + (f" ({error})" if error else ""))
        return dict(self.connection)

    def disconnect(self) -> Dict[str, Any]:
        self._set_connection(connected=False, last_error="disconnected by operator")
        self.log("info", "runtime marked disconnected")
        return dict(self.connection)

    def mark_failure(self, message: str) -> None:
        self._set_connection(connected=False, last_error=message)

    def require_live(self, spec_hash: str, build_id: Optional[str] = None) -> Dict[str, Any]:
        conn = dict(self.connection)
        if not conn["connected"]:
            raise GuestUnavailable("live QNX execution is unavailable: " + (conn.get("last_error") or "not connected"))
        if conn["spec_hash"] != spec_hash:
            raise Conflict(f"deployed spec {str(conn['spec_hash'])[:12]} does not match {spec_hash[:12]}; rebuild and redeploy")
        if build_id and conn["build_id"] != build_id:
            raise GuestUnavailable(f"guest runs build {conn['build_id']}, run was recorded with {build_id}")
        if not self.settings.qnx_guest_host:
            raise NotFound("guest host not configured")
        return conn
