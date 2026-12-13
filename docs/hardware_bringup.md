# Physical robot bring-up

This guide is for engineers wiring and commissioning the AION rover: a Raspberry Pi 4 running QNX 8.0, an ESP32 I/O board, a 2D LiDAR, two DC motors with encoders, and a hardware e-stop.

AION is an engineering and debugging tool. It is **not** a certified safety system. The hardware e-stop is the safety function. Software stops are an additional layer on top of it.

## 1. Architecture

```
                 private network (TCP 7071)                 UART 115200            UART 230400
 AION host  ───────────────────────────────▶  Raspberry Pi 4 (QNX 8.0)  ────────▶  ESP32  ◀──────── LD06 LiDAR
 (FastAPI +                                    aion_controller  ──MsgSend──▶        │  ──PWM──▶ TB6612 ──▶ motors
  Studio)                                      aion_supervisor (policy)             │  ◀─────── encoders
                                                                                    │  ◀─────── motor-supply sense
 E-stop button ──NC main contacts──▶ contactor coil ──▶ motor supply                └─ ◀─────── e-stop aux contact
```

| Layer | Runs | Decides | Stops the motors when |
|---|---|---|---|
| E-stop contactor | hardware | nothing | the button is pressed (always, independent of software) |
| ESP32 firmware | wheel speed loop, I/O | nothing | there is no valid command for 100 ms, a stall is detected, or the e-stop or motor power is lost |
| aion_controller (QNX) | 20 ms loop, planner, odometry | nothing | the supervisor revokes, the host goes quiet for 1 s, or the run ends |
| aion_supervisor (QNX) | generated policy | **whether motion is authorized** | any required component is stale, invalid or missing |
| AION host | operator UI, recorder | nothing (never sends a speed) | operator presses Stop or Disarm |

## 2. Parts

| Qty | Part | Notes |
|---|---|---|
| 1 | Raspberry Pi 4 (2 GB+) + QNX 8.0 image | QNX Software Center, Raspberry Pi 4 target |
| 1 | ESP32-DevKitC (ESP32-WROOM-32) | Arduino-ESP32 core 3.x |
| 1 | LD06 or LD19 2D LiDAR | UART 230400; 5 V |
| 1 | TB6612FNG dual motor driver | up to 1.2 A per channel; use a larger driver for bigger motors |
| 2 | DC gear motors with quadrature encoders | `ticks_per_rev` = counts per wheel revolution |
| 1 | E-stop mushroom button, 1 NC main + 1 NC auxiliary contact | latching, twist-to-release |
| 1 | Contactor or relay rated for the motor supply | coil supplied through the e-stop NC contact |
| 1 | Voltage divider for supply sense | e.g. 12 V → 10 kΩ / 3.3 kΩ ≈ 2.98 V |
| 1 | Separate supply for the Pi and logic | do not run logic through the e-stop |

## 3. Wiring

| From | To | Notes |
|---|---|---|
| ESP32 GPIO17 (TX2) | Pi GPIO15 / RXD (pin 10) | 3.3 V on both sides; common GND |
| ESP32 GPIO16 (RX2) | Pi GPIO14 / TXD (pin 8) | |
| LD06 TX | ESP32 GPIO4 | LiDAR on 5 V; tie its PWM pin to GND for default speed |
| Left encoder A / B | GPIO34 / GPIO35 | input-only pins: needs encoder pull-ups to 3.3 V |
| Right encoder A / B | GPIO36 / GPIO39 | |
| TB6612 PWMA, AIN1, AIN2 | GPIO25, 26, 27 | |
| TB6612 PWMB, BIN1, BIN2 | GPIO32, 33, 18 | |
| TB6612 STBY | GPIO19 | low = outputs off (firmware default) |
| Motor supply after contactor → divider | GPIO21 | HIGH = motor power present |
| E-stop auxiliary NC contact | GPIO22 ↔ GND | open (pressed or cut) reads as e-stop |

Pins, motor and encoder direction, the LiDAR front-sector angle and speed-loop gains are all set at the top of `firmware/aion_mcu/aion_mcu.ino`.

## 4. Machine specification

`compiler/specifications/rover_hw.yaml` describes the robot and holds its bindings and calibration:

- `config.source` binds each component to a hardware channel. See `contracts/mcu_protocol.md`.
- `encoders.config.ticks_per_rev` and `wheel_diameter_mm` set odometry and the speed conversion. Measure them: push the robot exactly 1 m and compare.
- `lidar.config.stop_distance_mm` and `decel_mm_s2` set the planner's obstacle and goal envelope.
- `max_age_ticks` is each device's freshness budget. The LiDAR's front sector updates at about 10 Hz, so its budget is 8 ticks (160 ms).
- `control.max_speed_mm_s` is the policy speed limit.

Open the file in the Machine Builder or the Compiler and compile it. That produces the spec hash the robot must run.

## 5. Bench first (no hardware needed)

```bash
python3 scripts/run_bench.py          # emulator + aion_controller host build on 127.0.0.1:7071
# in qnx_hack/.env:  AION_HW_HOST=127.0.0.1   then restart the backend
```

In Studio:
1. Compile `rover_hw.yaml`.
2. Open the Robot menu (top bar), then Connect, then Arm.
3. Run an experiment.

Bench runs are labelled **HARDWARE_EMULATED**. To exercise the safety paths, send commands to the emulator's control socket:

```bash
printf 'estop on\n'  | nc 127.0.0.1 7072    # e-stop pressed
printf 'unplug\n'    | nc 127.0.0.1 7072    # ESP32 link lost
printf 'obstacle 900\n' | nc 127.0.0.1 7072 # wall 900 mm from the start
```

`tests/hardware/test_bench.py` runs these scenarios automatically.

## 6. Flash the ESP32

1. Arduino IDE 2.x, then Boards Manager, then install esp32 by Espressif (core 3.x).
2. Open `firmware/aion_mcu/aion_mcu.ino` and select board ESP32 Dev Module. Upload.
3. With the wheels off the ground and motor power off, connect a USB-serial adapter to GPIO17/16. You should see `$T,…` frames at 50 Hz and one `$I,aion-mcu-1.0.0,1,esp32-devkitc` at boot.

## 7. QNX target (Raspberry Pi 4)

1. Flash the QNX 8.0 Raspberry Pi 4 image. Give the Pi a static address on a private network.
2. Enable SSH key login for the deploy user. Add the Pi's host key to `~/.ssh/known_hosts` on the AION host.
3. Find the UART: `ls /dev/ser*`. The PL011 on GPIO14/15 is usually `/dev/ser1`. Verify it with a loopback (TX to RX, then `echo hi > /dev/ser1` while reading it).
4. In `qnx_hack/.env` on the host:
   ```
   QNX_SDP_ENV=/path/to/qnxsdp-env.sh
   QNX_VARIANT=gcc_ntoaarch64le
   QNX_GUEST_HOST=<pi address>
   QNX_SERIAL_DEVICE=/dev/ser1
   ```
5. In Studio's Compiler, click Build (q++), then Deploy & start. This builds and starts `aion_supervisor`, `aion_bridge` and `aion_controller`. It also runs the policy and controller unit tests on the target.

## 8. First motion checklist

Do this with the **wheels off the ground** and the e-stop within reach.

1. Robot menu: Connect. Check the following:
   - the build shows `qnx` and your build id;
   - the I/O board shows the ESP32 firmware;
   - MCU link is up;
   - e-stop reads released;
   - motor power reads present.
2. Press the e-stop. The menu must show it engaged, and Arm must be refused. Release it.
3. Unplug the ESP32 UART. MCU link must go down within 60 ms, and Arm must be refused. Reconnect.
4. Arm, then run with a short goal (e.g. `goal_mm: 300`). Both wheels must turn forward. If not, fix `INVERT_*` in the firmware.
5. During a run, press the e-stop. The run must end `STOPPED (estop_engaged)`. The causal chain in the Time Debugger must show `estop_engaged → motor_power unavailable → locomotion revoked → navigation revoked → controlled stop`.
6. During a run, stop the backend. The robot must stop within about 1 s (`host_link_lost`).
7. Only then put the robot on the floor. Start with low `max_speed_mm_s` (e.g. 150) and a clear area.

## 9. What is and isn't verified

| Verified on a development host | Not verified here (needs the hardware) |
|---|---|
| Controller logic, framing, faults, planner, odometry (`runtime/tests/controller_core_test.cpp`) | q++ build for aarch64, QNX MsgSend timing, SCHED_FIFO loop jitter on the Pi |
| Full chain against the emulator: e-stop, link loss, host loss, fault injection, causal chains, replay | ESP32 firmware compile and behaviour, LD06 packet decoding on a real unit |
| Recorded traces, metrics, policy-conformance replay of hardware runs | Motor tuning (`KFF`, `KP`, `KI`), encoder direction, LiDAR mounting angle |
