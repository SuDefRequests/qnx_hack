# Host ↔ aion_controller protocol (v1)

The protocol runs over TCP port 7071 as newline-delimited ASCII. Bind it only to a private network. The protocol has no authentication, and it can arm the robot.

The host is an operator and a recorder. It never sends a speed. Motion is authorized on the robot, and only by the supervisor policy.

Sources of truth:
- `runtime/controller.cpp`
- `backend/app/hardware/controller_client.py`

## Commands (host → controller; one reply line each)

| Command | Reply | Notes |
|---|---|---|
| `HELLO` | `HELLO 1 <spec_hash> <build_id> <ncomp> <qnx\|host> <board> <firmware>` | `board`/`firmware` are `-` until the MCU identifies itself |
| `STATUS` | `STATUS key=value …` | phase, armed, link, flags, front_mm, x_mm, v_mm_s, tick, frames, bad_frames, jitter_max_us, overruns, bound, cal, faults, dropped |
| `BIND <i> <source>` | `OK BIND` | component index → `mcu.lidar`, `mcu.encoders`, `mcu.motor`, `mcu.motor_power`, `controller.planner`; idle only |
| `CAL <key> <int>` | `OK CAL` | `ticks_per_rev`, `wheel_diameter_mm`, `stop_distance_mm`, `decel_mm_s2`; idle only |
| `ARM` | `OK ARM` | refused unless MCU link up, motor power present, e-stop released, no motor fault |
| `DISARM` | `OK DISARM` | always accepted; ends a run |
| `FAULT <id> <i> <freeze\|invalid> <start> <end>` | `OK FAULT <id>` | `[start,end)`; must start ≥ 2 ticks in the future of a running loop |
| `CANCEL <id>` | `OK CANCEL <id>` | only before the fault starts |
| `RUN <max_ticks> <goal_mm> <max_speed_mm_s>` | `OK RUN` | requires armed, all components bound, calibration complete, and a supervisor whose HELLO matches this build |
| `STOP` | `OK STOP` | ends the run |
| `PING` | `PONG` | heartbeat |
| `QUIT` | (closes) | |

Errors are `ERR <command> <reason>`.

## Stream (controller → host, asynchronous)

| Line | Meaning |
|---|---|
| `START <first_request_id> <build_id>` | Run tick 0 starts at the first loop tick where every bound sensor is fresh in the same tick. If that doesn't happen within 1 s, the run ends with `END FAILED -1 sensors_not_fresh`. |
| `HW <tick> <type> k=v …` | Hardware event, emitted before that tick's `T` record. Types: `estop_engaged`, `estop_released`, `motor_power_lost`, `motor_power_restored`, `mcu_link_lost`, `mcu_link_restored`, `mcu_watchdog`, `motor_fault`. |
| `T …` | One record per 20 ms tick (below). |
| `END <COMPLETED\|STOPPED\|FAILED> <last_tick> <reason>` | Reasons: `goal_reached`, `max_ticks`, `host_stop`, `disarmed`, `estop_engaged`, `mcu_watchdog`, `host_link_lost`, `supervisor_error`, `sensors_not_fresh`. Every run ends disarmed. |

`T` record fields, space-separated in this order:

```
T tick request_id valid_mask frozen_mask invalid_mask proposed_mm_s phase status
  available_mask target_mm_s reason eval_ns ipc_ns x_mm v_mm_s front_mm mcu_flags late_us link
  last_0 … last_{N-1}
```

- `phase` is one of `cruise`, `approach`, `obstacle`, `arrived`.
- `status` is `OK` or a supervisor error name.
- `eval_ns` is measured on the supervisor's `CLOCK_MONOTONIC`. `ipc_ns` is the controller's MsgSend round trip; a host build reports a function call, and the host discards that value.
- `late_us` is how late the loop woke for this tick.

## Safety behaviour

- After an e-stop or MCU watchdog, the controller keeps recording until the measured speed is no more than 5 mm/s (or 3 s pass), then ends the run, so the stop is in the trace.
- If no host line arrives for 1 s during a run, or the TCP connection drops, the controller ends the run (`host_link_lost`) and disarms. The host sends `PING` every 250 ms.
- When the operator connection closes, the controller disarms.
- The MCU zeroes the motors on its own 100 ms after commands stop. The hardware e-stop removes motor power independently of all software.
