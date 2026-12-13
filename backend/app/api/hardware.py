"""Robot operator endpoints: connect, arm, disarm, stop.

Nothing here accepts a speed, a command string or a path: motion is decided on
the robot by the supervisor policy, and these endpoints only change the
operator state (connected / armed) or ask the robot to stop.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends

from ..dependencies import Container, get_container

router = APIRouter(tags=["hardware"])


@router.get("/hardware/status", summary="Controller link, MCU health, e-stop and motor power, bindings, arm state")
def status(c: Container = Depends(get_container)):
    return c.hardware.status()


@router.post("/hardware/connect", summary="Connect to aion_controller, verify its spec hash, push bindings and calibration")
def connect(c: Container = Depends(get_container)):
    return c.hardware.connect()


@router.post("/hardware/disconnect", summary="Disarm and close the controller connection")
def disconnect(c: Container = Depends(get_container)):
    return c.hardware.disconnect()


@router.post("/hardware/arm", summary="Enable motor output (requires MCU link, motor power, e-stop released)")
def arm(c: Container = Depends(get_container)):
    return c.hardware.arm()


@router.post("/hardware/disarm", summary="Disable motor output; ends an active run")
def disarm(c: Container = Depends(get_container)):
    return c.hardware.disarm()


@router.post("/hardware/stop", summary="Software stop: end the active run and disarm (the hardware e-stop is independent)")
def stop(c: Container = Depends(get_container)):
    active = c.runs.active
    result = c.hardware.emergency_stop()
    if active is not None and not active.done.is_set():
        active.stop_event.set()
        result["run_id"] = active.run_id
    return result
