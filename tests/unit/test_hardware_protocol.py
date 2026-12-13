"""MCU serial framing and controller record parsing (host side)."""

from __future__ import annotations

import pytest

from app.compiler.graph import MachineGraph
from app.hardware import mcu_protocol as mp
from app.hardware.controller_client import ControllerUnavailable, parse_tick
from app.services.hardware_service import hardware_profile
from conftest import ROVER, WAREHOUSE, graph_of


def test_crc_check_value():
    assert mp.crc16_ccitt(b"123456789") == 0x29B1  # CRC-16/CCITT-FALSE reference


def test_telemetry_roundtrip_and_flags():
    t = mp.Telemetry(7, 1000, mp.F_MOTOR_POWER | mp.F_LIDAR_OK, 3, 812, 9, -120, 130, 6)
    line = mp.telemetry_line(t)
    assert line.startswith(b"$T,7,1000,9,") and line.endswith(b"\n")
    assert mp.parse(line) == t
    assert mp.decode_flags(t.flags)["motor_power"] and not mp.decode_flags(t.flags)["estop"]


@pytest.mark.parametrize("bad", [
    b"$T,7,1000,9,3,812,9,-120,130,6*0000\n",          # wrong CRC
    mp.encode("T,07,1000,9,3,812,9,-120,130,6"),         # leading zero
    mp.encode("T,7,1000,9,3,812,9,-120,130"),            # missing field
    mp.encode("T,7,1000,256,3,812,9,-120,130,6"),        # flags out of range
    mp.encode("X,1"),                                    # unknown frame
    b"T,7*ABCD\n",                                      # no '$'
])
def test_rejects_malformed_frames(bad):
    assert mp.try_parse(bad) is None


def test_command_and_info_frames():
    assert mp.parse(mp.command_line(42, -15, mp.C_ARM)) == mp.Command(42, -15, mp.C_ARM)
    assert mp.parse(mp.info_line("aion-mcu-1.0.0", "esp32-devkitc")) == mp.Info("aion-mcu-1.0.0", 1, "esp32-devkitc")


def _tick_line(ncomp=5, **over):
    fields = dict(tick=10, req=11, valid=31, frozen=0, invalid=0, proposed=400, phase="cruise", status="OK", avail=511,
                  target=400, reason=0, eval=900, ipc=15000, x=812, v=398, front=-1, flags=89, jitter=120, link=1)
    fields.update(over)
    lasts = over.get("lasts", [10] * ncomp)
    return "T " + " ".join(str(fields[k]) for k in fields if k != "lasts") + " " + " ".join(map(str, lasts))


def test_parse_tick_record():
    rec = parse_tick(_tick_line(), 5)
    assert rec.tick == 10 and rec.request_id == 11 and rec.available_mask == 511 and rec.link is True
    assert rec.phase == "cruise" and rec.last_ticks == [10] * 5


@pytest.mark.parametrize("line", [
    _tick_line(lasts=[10] * 4),                 # wrong component count
    _tick_line(phase="warp"),                   # unknown planner phase
    _tick_line(lasts=[11, 10, 10, 10, 10]),     # sample from the future
    _tick_line(target=-5),                      # negative target
    _tick_line(x="12a"),                        # not a number
])
def test_parse_tick_rejects(line):
    with pytest.raises(ControllerUnavailable):
        parse_tick(line, 5)


def test_rover_profile_from_spec():
    bindings, cal, problems = hardware_profile(graph_of(ROVER))
    assert problems == []
    assert bindings["motor_power"] == "mcu.motor_power" and bindings["planner"] == "controller.planner"
    assert cal == {"ticks_per_rev": 1320, "wheel_diameter_mm": 65, "stop_distance_mm": 300, "decel_mm_s2": 400}


def test_simulation_spec_is_not_bindable():
    _b, _c, problems = hardware_profile(graph_of(WAREHOUSE))
    assert any("config.source" in p for p in problems)
