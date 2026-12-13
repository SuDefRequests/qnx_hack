"""Operator link to the robot controller (aion_controller on the QNX target).

Connect -> verify the controller runs the compiled spec -> push component
bindings and calibration from the spec -> arm -> run. Stop and disarm are
always accepted, even with no run active. Nothing here sends a speed to the
robot: motion is decided on the robot by the supervisor policy.
"""

from __future__ import annotations

import logging
import threading
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from ..compiler.graph import MachineGraph
from ..config import Settings
from ..errors import Conflict, GuestUnavailable
from ..hardware import mcu_protocol as mp
from ..hardware.controller_client import ControllerClient, ControllerError, ControllerUnavailable, Hello
from ..simulator.hardware_engine import HardwareRun
from .machine_service import MachineService
from .telemetry import TelemetryHub

log = logging.getLogger("aion.hardware")

SOURCES = ("mcu.lidar", "mcu.encoders", "mcu.motor", "mcu.motor_power", "controller.planner")
CALIBRATION_KEYS = ("ticks_per_rev", "wheel_diameter_mm", "stop_distance_mm", "decel_mm_s2")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def hardware_profile(graph: MachineGraph) -> Tuple[Dict[str, str], Dict[str, int], List[str]]:
    """Bindings (component -> source), calibration and problems, from the spec's component config."""
    bindings: Dict[str, str] = {}
    calibration: Dict[str, int] = {}
    problems: List[str] = []
    used: Dict[str, str] = {}
    for comp in graph.component_order:
        cfg = dict(graph.spec.component(comp).config)
        src = cfg.get("source")
        if not isinstance(src, str):
            problems.append(f"component {comp} has no config.source (one of {', '.join(SOURCES)})")
            continue
        if src not in SOURCES:
            problems.append(f"component {comp}: unknown source {src!r}")
            continue
        if src in used:
            problems.append(f"source {src} is bound to both {used[src]} and {comp}")
            continue
        used[src] = comp
        bindings[comp] = src
        for key in CALIBRATION_KEYS:
            if key in cfg:
                v = cfg[key]
                if isinstance(v, bool) or not isinstance(v, int) or v < 0:
                    problems.append(f"component {comp}: {key} must be a non-negative integer")
                elif key in calibration and calibration[key] != v:
                    problems.append(f"calibration {key} defined twice with different values")
                else:
                    calibration[key] = v
    for key in ("ticks_per_rev", "wheel_diameter_mm"):
        if key not in calibration:
            problems.append(f"calibration {key} missing (set it in the encoders component config)")
    return bindings, calibration, problems


class HardwareService:
    def __init__(self, settings: Settings, machine: MachineService, telemetry: TelemetryHub):
        self.settings = settings
        self.machine = machine
        self.telemetry = telemetry
        self._lock = threading.RLock()
        self.client: Optional[ControllerClient] = None
        self.hello: Optional[Hello] = None
        self.configured_hash: Optional[str] = None
        self.connected_at: Optional[str] = None
        self.last_error: Optional[str] = None
        self.run_active = False

    # ------------------------------------------------------------------
    def _connected(self) -> bool:
        return self.client is not None and self.client.connected

    def _drop(self, reason: str) -> None:
        if self.client is not None:
            self.client.close(reason)
        self.client = None
        self.hello = None
        self.configured_hash = None
        self.last_error = reason

    def _publish(self) -> None:
        try:
            self.telemetry.publish("hardware_status", self.status(live=False))
        except Exception:  # pragma: no cover - telemetry must never break control paths
            log.exception("hardware status publish failed")

    def connect(self) -> Dict[str, Any]:
        if not self.settings.hw_host:
            raise GuestUnavailable("robot controller address not configured (set AION_HW_HOST or QNX_GUEST_HOST)")
        graph = self.machine.current_graph()
        bindings, calibration, problems = hardware_profile(graph)
        with self._lock:
            if self.run_active:
                raise Conflict("a hardware run is active")
            if self.client is not None:
                self._drop("reconnecting")
            client = ControllerClient(self.settings.hw_host, self.settings.hw_port, self.settings.hw_connect_timeout_s,
                                      self.settings.hw_command_timeout_s)
            try:
                hello = client.connect()
            except ControllerUnavailable as exc:
                self.last_error = str(exc)
                raise GuestUnavailable(str(exc)) from exc
            self.client, self.hello, self.connected_at, self.last_error = client, hello, _now(), None
            if hello.spec_hash != graph.spec_hash:
                self.last_error = (f"controller runs spec {hello.spec_hash[:12]}, the compiled spec is {graph.spec_hash[:12]}: "
                                   "build and deploy the controller for this spec")
            elif hello.ncomp != graph.ncomp:
                self.last_error = "controller component count differs from the spec"
            elif problems:
                self.last_error = "; ".join(problems)
            else:
                try:
                    for comp, src in bindings.items():
                        client.bind(graph.index[comp], src)
                    for key, value in calibration.items():
                        client.calibrate(key, value)
                    self.configured_hash = graph.spec_hash
                except (ControllerError, ControllerUnavailable) as exc:
                    self.last_error = f"configuration failed: {exc}"
        self._publish()
        return self.status()

    def disconnect(self) -> Dict[str, Any]:
        with self._lock:
            if self.run_active:
                raise Conflict("a hardware run is active; stop it first")
            if self.client is not None:
                try:
                    self.client.disarm()
                except (ControllerError, ControllerUnavailable):
                    pass
            self._drop("disconnected by operator")
            self.last_error = None
        self._publish()
        return self.status()

    # ------------------------------------------------------------------
    def _client_or_503(self) -> ControllerClient:
        if not self._connected():
            raise GuestUnavailable("robot controller not connected")
        return self.client  # type: ignore[return-value]

    def arm(self) -> Dict[str, Any]:
        with self._lock:
            client = self._client_or_503()
            if self.configured_hash != self.machine.current_spec_hash():
                raise Conflict(self.last_error or "controller not configured for the compiled spec; reconnect")
            try:
                client.arm()
            except ControllerError as exc:
                raise Conflict(f"robot refused to arm: {exc.reason}") from exc
            except ControllerUnavailable as exc:
                self._drop(str(exc))
                raise GuestUnavailable(str(exc)) from exc
        self._publish()
        return self.status()

    def disarm(self) -> Dict[str, Any]:
        with self._lock:
            client = self._client_or_503()
            try:
                client.disarm()
            except ControllerUnavailable as exc:
                self._drop(str(exc))
                raise GuestUnavailable(str(exc)) from exc
        self._publish()
        return self.status()

    def emergency_stop(self) -> Dict[str, Any]:
        """Software stop: end any run and disarm. The hardware e-stop is independent of this."""
        result = {"stop_sent": False, "disarm_sent": False, "error": None}
        client = self.client
        if client is None or not client.connected:
            result["error"] = "controller not connected; use the hardware e-stop"
            return result
        for name, fn in (("stop_sent", client.stop), ("disarm_sent", client.disarm)):
            try:
                fn()
                result[name] = True
            except (ControllerError, ControllerUnavailable) as exc:
                result["error"] = str(exc)
        self._publish()
        return result

    # ------------------------------------------------------------------
    def session(self, graph: MachineGraph) -> HardwareRun:
        """Validated controller session for a run; raises if the robot is not ready."""
        with self._lock:
            client = self._client_or_503()
            if self.configured_hash != graph.spec_hash:
                raise Conflict(self.last_error or "controller not configured for the compiled spec; reconnect")
            try:
                st = client.status()
            except ControllerUnavailable as exc:
                self._drop(str(exc))
                raise GuestUnavailable(str(exc)) from exc
            if st.get("phase") != "idle":
                raise Conflict(f"robot is busy ({st.get('phase')})")
            if st.get("armed") != 1:
                raise Conflict("robot is not armed: arm it from the operator panel first")
            bindings, _cal, _p = hardware_profile(graph)
            return HardwareRun(client, self.hello, graph, bindings)  # type: ignore[arg-type]

    def status(self, live: bool = True) -> Dict[str, Any]:
        graph = self.machine.current_graph()
        bindings, calibration, problems = hardware_profile(graph)
        robot: Optional[Dict[str, Any]] = None
        if live and self._connected():
            try:
                robot = self.client.status()  # type: ignore[union-attr]
            except ControllerUnavailable as exc:
                with self._lock:
                    self._drop(str(exc))
            except ControllerError:
                robot = None
        if robot is not None and "flags" in robot:
            robot["flag_names"] = mp.decode_flags(int(robot["flags"]))
        hello = self.hello
        connected = self._connected()
        configured = connected and self.configured_hash == graph.spec_hash
        armed = bool(robot and robot.get("armed") == 1)
        ready = configured and armed and bool(robot and robot.get("phase") == "idle" and robot.get("link") == 1)
        return {
            "configured_endpoint": f"{self.settings.hw_host}:{self.settings.hw_port}" if self.settings.hw_host else None,
            "connected": connected,
            "connected_at": self.connected_at if connected else None,
            "controller": None if hello is None else {
                "spec_hash": hello.spec_hash, "build_id": hello.build_id, "platform": hello.platform,
                "board": hello.board, "firmware": hello.firmware, "emulated": hello.emulated,
            },
            "mode": None if hello is None else ("HARDWARE_EMULATED" if hello.emulated else "HARDWARE"),
            "spec_hash": graph.spec_hash,
            "hash_match": bool(hello and hello.spec_hash == graph.spec_hash),
            "configured": configured,
            "armed": armed,
            "ready_to_run": ready,
            "run_active": self.run_active,
            "robot": robot,
            "bindings": bindings,
            "calibration": calibration,
            "profile_problems": problems,
            "last_error": self.last_error,
        }
