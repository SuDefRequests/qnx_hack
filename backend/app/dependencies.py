"""Service container shared by the API routers."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

from fastapi import Request

from .config import Settings
from .services.auth_service import AuthService
from .services.hardware_service import HardwareService
from .services.machine_service import MachineService
from .services.run_service import RunService
from .services.runtime_service import RuntimeService
from .services.telemetry import TelemetryHub
from .services.workspace_service import WorkspaceService


@dataclass
class Container:
    settings: Settings
    telemetry: TelemetryHub
    machine: MachineService
    runtime: RuntimeService
    runs: RunService
    hardware: HardwareService
    workspaces: WorkspaceService
    auth: AuthService


def build_container(settings: Settings) -> Container:
    telemetry = TelemetryHub()
    machine = MachineService(settings)
    runtime = RuntimeService(settings, machine, telemetry)
    hardware = HardwareService(settings, machine, telemetry)
    runs = RunService(settings, machine, runtime, telemetry, hardware)
    workspaces = WorkspaceService(machine, runs, hardware)
    return Container(settings, telemetry, machine, runtime, runs, hardware, workspaces, AuthService(settings))


def get_container(request: Request) -> Container:
    container: Optional[Container] = getattr(request.app.state, "container", None)
    if container is None:
        raise RuntimeError("backend not initialised")
    return container
