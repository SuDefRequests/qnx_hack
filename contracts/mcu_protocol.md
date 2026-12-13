# ESP32 ↔ aion_controller serial protocol (v1)

Link: UART, 115200 8N1, 3.3 V logic. The ESP32 uses UART2 (GPIO17 TX, GPIO16 RX) and the Raspberry Pi uses its PL011 UART (GPIO14/15, `/dev/ser1` on QNX).

Sources of truth:
- `firmware/aion_mcu/aion_mcu.ino` (ESP32)
- `runtime/include/mcu_link.hpp` (QNX)
- `backend/app/hardware/mcu_protocol.py` (host tests and emulator)

## Framing

```
$<body>*<CRC>\n
```

- `<body>` is ASCII: comma-separated, at most 128 bytes per frame.
- `<CRC>` is CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) over `<body>`, written as 4 upper-case hex digits. The check value for `123456789` is `29B1`.
- Integers are decimal without leading zeros.
- Frames that fail any check are dropped and counted (`bad_frames` in controller STATUS). A `$` in the middle of a line resynchronises the parser.

## Frames

| Direction | Frame | Rate |
|---|---|---|
| MCU → QNX | `$T,<seq>,<mcu_ms>,<flags>,<lidar_seq>,<front_mm>,<enc_seq>,<left>,<right>,<cmd_ack>` | 50 Hz |
| MCU → QNX | `$I,<firmware>,<proto>,<board>` | at boot and in reply to `$Q` |
| QNX → MCU | `$C,<seq>,<target_counts_s>,<cmd_flags>` | every 20 ms tick, also while idle |
| QNX → MCU | `$Q` | until `$I` is received |

`$T` fields:
- `seq`: increments per frame.
- `mcu_ms`: MCU uptime in ms.
- `lidar_seq`: increments once per complete sweep of the front sector, about 10 Hz.
- `front_mm`: minimum valid range in that sector. `-1` means nothing was seen within range.
- `enc_seq`: increments per encoder sample.
- `left`, `right`: cumulative signed int32 quadrature counts. They may wrap.
- `cmd_ack`: the `seq` of the last valid `$C` the MCU accepted.

`$C` fields:
- `target_counts_s`: wheel speed target in encoder counts per second. The controller converts mm/s using the spec's calibration, so the MCU firmware needs no robot dimensions.
- `cmd_flags`: bit 0 is ARM, which enables motor output.

`$T` flags:

| Bit | Name | Meaning |
|---|---|---|
| 0 | MOTOR_POWER | Motor supply present on the load side of the e-stop contactor. |
| 1 | ESTOP | E-stop auxiliary NC contact is open: button pressed or cable cut. |
| 2 | WATCHDOG | No valid `$C` for 100 ms. Motors are off and latched until a `$C` with ARM=0 arrives. |
| 3 | LIDAR_OK | A LiDAR packet with a good CRC arrived within 200 ms. |
| 4 | ENC_OK | Encoder deltas are plausible (no jump larger than 400 counts per 10 ms). |
| 5 | MOTOR_FAULT | Stall: output saturated for 500 ms with no wheel motion. Latched until disarm. |
| 6 | ARMED | Motor output is actually enabled. |

The MCU drives the motors only when all of these hold:
- ARM is set;
- no watchdog latch;
- no motor fault;
- motor power is present;
- the e-stop is released.

## Component freshness (controller side)

The controller turns these frames into the inputs of the generated policy. Each component is bound to a hardware channel by `config.source` in the machine spec.

| `source` | Fresh this tick when | Valid when |
|---|---|---|
| `mcu.lidar` | `lidar_seq` changed and LIDAR_OK | LIDAR_OK |
| `mcu.encoders` | `enc_seq` changed and ENC_OK | ENC_OK |
| `mcu.motor` | `cmd_ack` is within 3 of the last `$C`, with no MOTOR_FAULT and no WATCHDOG | no MOTOR_FAULT and no WATCHDOG |
| `mcu.motor_power` | a `$T` arrived with MOTOR_POWER set and ESTOP clear | MOTOR_POWER and not ESTOP |
| `controller.planner` | every tick (in-process) | always |

If no `$T` arrives for 60 ms (three missed frames):
- the link is reported down (`mcu_link_lost`);
- every `mcu.*` component stops being fresh, so the policy revokes motion once each component's `max_age_ticks` is exceeded.
