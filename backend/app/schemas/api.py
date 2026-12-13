"""Request contracts (strict: unknown fields are rejected with 422)."""

from __future__ import annotations

from typing import Dict, List, Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field

MAX_SPEC_CHARS = 70_000  # byte limit (64 KiB) is enforced by the compiler


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SpecText(Strict):
    yaml: str = Field(..., max_length=MAX_SPEC_CHARS, description="Machine DSL as YAML (JSON text is also accepted).")


class CreateWorkspaceRequest(Strict):
    name: str = Field(..., min_length=1, max_length=80)
    template: Optional[str] = Field(None, pattern=r"^[a-z][a-z0-9_]{0,39}$", description="Built-in starter id, if any.")
    yaml: str = Field(..., max_length=MAX_SPEC_CHARS, description="Initial Machine DSL (validated and compiled).")
    run_baseline: bool = Field(True, description="Record one SIMULATED no-fault run so every view has data.")


class CompileRequest(Strict):
    yaml: Optional[str] = Field(None, max_length=MAX_SPEC_CHARS, description="Omit to compile the current specification.")


class FaultIn(Strict):
    node: str = Field(..., pattern=r"^[a-z][a-z0-9_]{0,31}$")
    kind: Literal["dropout", "stale", "delay", "unavailable", "invalid"]
    start_tick: int = Field(..., ge=1, le=1_000_000)
    end_tick: Optional[int] = Field(None, ge=2, le=1_000_000, description="Exclusive; omit for until the run ends.")
    duration_ticks: Optional[int] = Field(None, ge=1, le=1_000_000)
    params: Dict[str, Union[int, str, bool]] = Field(default_factory=dict)


class StartRunRequest(Strict):
    scenario: str = Field("E01", pattern=r"^(E0[1-5]|CUSTOM)$", description="E01..E05 preset or CUSTOM.")
    mode: Literal["SIMULATED", "LIVE_QNX", "HARDWARE"] = Field(
        "SIMULATED", description="HARDWARE runs on the connected, armed robot (reported as HARDWARE_EMULATED on a bench setup).")
    faults: List[FaultIn] = Field(default_factory=list, max_length=16)
    label: Optional[str] = Field(None, max_length=200)
    max_ticks: int = Field(500, ge=1, le=5000)
    seed: int = Field(42, ge=0, le=2**31 - 1)
    goal_mm: int = Field(6000, ge=100, le=1_000_000)
    realtime: bool = Field(False, description="Pace ticks at step_ms (lets faults be injected while running).")
    wait: bool = Field(False, description="Block until the run finishes.")


class PatchIn(Strict):
    op: Literal["modify", "remove", "add"]
    fault_id: Optional[str] = Field(None, pattern=r"^f-[0-9a-f]{10}$")
    start_tick: Optional[int] = Field(None, ge=1)
    end_tick: Optional[int] = Field(None, ge=2)
    duration_ticks: Optional[int] = Field(None, ge=1)
    kind: Optional[Literal["dropout", "stale", "delay", "unavailable", "invalid"]] = None
    fault: Optional[FaultIn] = None


class ForkRequest(Strict):
    fork_tick: Optional[int] = Field(None, ge=0, description="Latest checkpoint at or before this tick is restored.")
    patch: PatchIn
    label: Optional[str] = Field(None, max_length=200)
    realtime: bool = False
    wait: bool = False


class ReplayRequest(Strict):
    wait: bool = True


class BuildRequest(Strict):
    kind: Literal["qnx", "host_check"] = "qnx"


class DeployRequest(Strict):
    action: Literal["deploy", "start", "stop"] = "deploy"
    build_id: Optional[str] = Field(None, pattern=r"^[A-Za-z0-9._-]{1,47}$")
