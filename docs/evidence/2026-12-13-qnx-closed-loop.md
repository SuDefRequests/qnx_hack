# Evidence: live closed loop through the QNX runtime (2026-12-13)

This is the first vertical slice. The Windows host simulates the warehouse robot, and **every tick's policy decision is made inside QNX 8.0**: the host sends it over TCP to `aion_bridge`, which forwards it with native `MsgSend` to `aion_supervisor`, which runs the compiler-generated `capabilities.hpp`. The output below is copied unedited from the terminal.

## Setup

Same target as [2026-12-13-first-qnx-run.md](2026-12-13-first-qnx-run.md): QNX 8.0 x86_64 in a VMware guest (2 vCPU, 2 GB) on Windows with Hyper-V, NAT `192.168.91.128`.

```
scripts\build_qnx.bat                 # q++ -Vgcc_ntox86_64: aion_supervisor, aion_bridge, policy_tests
scripts/qnx_start.sh --deploy         # guest: ./aion_supervisor & ./aion_bridge -P 7070
npm run qnx:run                       # host: node host/src/cli/qnx-run.ts
```

Guest startup log:

```
aion_supervisor: pid 1142808 attached aion_supervisor chid 1, machine warehouse_bot, spec 62c9be7f2f51, 8 nodes
aion_bridge: build qnx800-x86_64-1ee56cc3e1-dirty, spec 62c9be7f2f51, listening on tcp/7070, ipc timeout 20000000 ns
```

The `-dirty` suffix means the binaries were built from uncommitted `runtime/` sources, which were committed right after this run.

## Wire probe (raw lines, host → guest)

```
> HELLO
< HELLO 1 62c9be7f2f51f12f4c3e22790d85c17a14a43dfa2d9ce8ff28c270e1352fce6a qnx800-x86_64-1ee56cc3e1-dirty
> STEP 17 17 31 17 17 17 17 17 800
< OK 17 17 255 800 0 66 22625
> STEP 18 205 31 205 205 199 205 205 800
< OK 18 205 91 0 1 13 3784
> STEP 19 204 31 204 204 199 204 204 800
< OK 19 204 255 800 0 46 3915
> STEP 20 200 23 200 200 200 200 200 800
< OK 20 200 55 0 1 54 3843
> STEP 21 10 31 10 10 10 10 10 900
< ERR 21 1 0
> STEP 22 10 31 10 10 10 10 800
< ERR 22 1 0
> STEP 23  10 31 10 10 10 10 10 800
< ERR 0 1 0
> FROB 1
< ERR 0 6 0
> QUIT
```

Reading the masks (bit `i` is node `i`: battery, imu, lidar, motor, planner, localization, locomotion, navigation):

- `255`: all available.
- `91`: LiDAR is 6 ticks old against a limit of 5, so lidar, localization and navigation are cleared and the target is 0.
- LiDAR at exactly 5 ticks old is still available.
- `55`: the motor is invalid, so motor, locomotion and navigation are cleared.

## Closed-loop runs (`npm run qnx:run`)

```
spec      warehouse_bot 62c9be7f2f51f12f4c3e22790d85c17a14a43dfa2d9ce8ff28c270e1352fce6a
guest     192.168.91.128:7070 build qnx800-x86_64-1ee56cc3e1-dirty (spec hash verified)
│ (index) │ run       │ status      │ mode       │ ticks │ revoked_at │ detect_ms │ goal_tick │ eval_p50_us │ eval_p99_us │ ipc_p50_us │ ipc_p99_us │ ipc_max_us │ transport_errors │ shadow_mismatches │ model_agreement │
│ 0       │ 'nominal' │ 'COMPLETED' │ 'LIVE_QNX' │ 396   │ null       │ null      │ 395       │ 0.047       │ 0.089       │ 4.276      │ 31.498     │ 49.44      │ 0                │ 0                 │ '396/396'       │
│ 1       │ 'lidar'   │ 'COMPLETED' │ 'LIVE_QNX' │ 493   │ 205        │ 100       │ 492       │ 0.039       │ 0.085       │ 12.644     │ 33.789     │ 47.915     │ 0                │ 0                 │ '493/493'       │
│ 2       │ 'imu'     │ 'COMPLETED' │ 'LIVE_QNX' │ 455   │ 203        │ 60        │ 454       │ 0.036       │ 0.078       │ 4.585      │ 33.065     │ 47.556     │ 0                │ 0                 │ '455/455'       │
│ 3       │ 'motor'   │ 'COMPLETED' │ 'LIVE_QNX' │ 438   │ 200        │ 0         │ 437       │ 0.039       │ 0.078       │ 4.409      │ 31.527     │ 54.054     │ 0                │ 0                 │ '438/438'       │
│ 4       │ 'planner' │ 'COMPLETED' │ 'LIVE_QNX' │ 417   │ 202        │ 40        │ 416       │ 0.036       │ 0.075       │ 4.594      │ 30.994     │ 34.776     │ 0                │ 0                 │ '417/417'       │
replay    lidar inputs resent to QNX: 493 ticks, 0 mismatches (all compared ticks match the normalized tuple)
fork      from checkpoint 150, repair 230 vs 300: goal at tick 412 vs 492; revoked ticks 25 vs 95; fork replay mismatches 0
link      host TCP step round trip (host-measured, 3218 steps): p50 227.10 us, p99 463.20 us, max 2436.80 us
wrote     D:\QNX HACKATHON\runs\qnx-run.json
```

Guest bridge log after the run: `steps 3218 ok 3218 timeouts 0 ipc_errors 0 bad_requests 0 bad_replies 0`.

## What this shows

- **Generated policy executing natively.** The four handbook fault scenarios revoke navigation at exactly the expected ticks: LiDAR 205, IMU 203, motor 200, planner 202. Those decisions were made by `aion_supervisor` on QNX.
- **Agreement with the specification.** For every tick of every run (2,199/2,199), the guest's normalized tuple `(mask, target, reason, x, v)` equals the host model's, and the shadow evaluator found 0 mismatches.
- **Replay through QNX.** Resending the LiDAR run's 493 recorded STEP inputs to the guest gives 0 mismatches.
- **Counterfactual through QNX.** A fork from the tick-150 checkpoint, with the LiDAR repaired at tick 230 instead of 300, reaches the goal at tick 412 instead of 492 and has 25 revoked ticks instead of 95. Its own replay has 0 mismatches.

## Measurements and method

- `eval_*`: time to run the generated `aion::evaluate` inside the supervisor, measured with `ClockCycles()` and converted using `SYSPAGE_ENTRY(qtime)->cycles_per_sec`.
- `ipc_*`: `MsgSend` round trip from bridge to supervisor under `TimerTimeout` (20 ms), measured with `clock_gettime(CLOCK_MONOTONIC)` in the bridge.
- `link`: host-measured TCP request/response time per STEP from Node (`process.hrtime`). This includes Windows, VMware NAT and the guest network stack. It's diagnostic only and isn't on the native path.
- Percentiles are nearest-rank over the ticks of each run. All values are observed in a VM on Hyper-V; they are not worst-case bounds and don't represent physical hardware.
