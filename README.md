# AION

**Compile reality. Debug time.**

AION is a developer tool for QNX. You describe a machine in a small YAML spec: its components, how fresh each one's data must be, and which capabilities depend on which. AION compiles that spec into a C++ safety policy, runs the policy natively on QNX 8.0 behind QNX message passing, and records every control tick. You can then replay any run exactly on QNX, or fork it at any tick with a different fault and compare the outcomes in a browser-based workbench.

It was built for the QNX Global Hackathon 2026 (Developer Tooling & Host Tools).

## What works

Every row below runs end to end on a QNX 8.0 x86_64 guest (VMware) driven from a Windows 11 host. The evidence is linked.

| Area | State | Evidence |
|---|---|---|
| YAML machine spec → validated dependency graph → generated C++ policy, truth-table tests, graph and spec hash | Working | `npm run compile:spec`, `npm run check:generated` |
| Native QNX runtime: `aion_supervisor` (`name_attach`/`MsgReceive`, generated policy, `ClockCycles` timing) and `aion_bridge` (TCP ↔ `MsgSend` under a 20 ms `TimerTimeout`) | Working on QNX 8.0 | [first run](docs/evidence/2026-12-13-first-qnx-run.md), [closed loop](docs/evidence/2026-12-13-qnx-closed-loop.md) |
| Closed loop: plant model on the host, every policy decision made on QNX, every reply validated, fail-safe on any error | Working | [closed loop](docs/evidence/2026-12-13-qnx-closed-loop.md) |
| Host API: runs on QNX, live fault injection, stop, replay, fork, WebSocket telemetry, JSONL run store | Working | [host API](docs/evidence/2026-12-13-host-api-live.md) |
| Studio: Overview, Machine Builder, Compiler, Digital Twin, Time Debugger and Experiment Lab, live against QNX | Working | [Studio live](docs/evidence/2026-12-13-studio-live.md) |
| Experiments E01–E08: fault detection, replay, fork, IPC benchmark, robustness, reproducible build | All pass | [results](docs/evidence/2026-12-13-experiments.md) |

Without a QNX guest, Studio runs in local mode on the same engine, and every run is labelled `SIMULATED`. Only runs whose policy replies came from the QNX guest are labelled `LIVE_QNX`.

## How it works

```
 Windows host                                              QNX 8.0 guest (VM)
 ┌───────────────────────────────────────────┐            ┌──────────────────────────────┐
 │ Studio (React, :5173)                     │            │ aion_bridge (tcp/7070)       │
 │   ▲ REST + WebSocket                      │  STEP/OK   │   │ MsgSend, 20 ms timeout   │
 │ Host API (Node, :8000) ───────────────────┼───────────►│   ▼                          │
 │   uses @aion/engine: plant model, replay, │   lines    │ aion_supervisor              │
 │   fork, compiler, wire codec              │            │   generated evaluate()       │
 │                                           │            │   spec hash must match       │
 │ q++ (QNX SDP 8.0) build ─ deploy over SSH ┼───────────►│ /tmp/aion                    │
 └───────────────────────────────────────────┘            └──────────────────────────────┘
```

Each 20 ms tick goes through these steps:

1. The plant model reports when each component last delivered a valid sample, plus the planner's proposed speed.
2. The host sends `STEP <id> <tick> <valid_mask> <last sample ticks…> <proposed_mm_s>` to the bridge.
3. The bridge forwards a fixed-size request to the supervisor with `MsgSend`.
4. The supervisor evaluates the generated policy:
   - a component is available if its sample is valid and no older than its `max_age_ticks`;
   - capabilities follow their `all_of`/`any_of` rules;
   - motion requires the `control.requires` capability, and otherwise the target speed is 0.
5. The host validates the reply (id, tick, mask bits, range) and checks it against its own model (the shadow check). Only then does it apply the reply to the plant.
6. The tick is recorded and streamed to Studio.

Failures always end in a zero command:

- An `ERR` reply gives a zero command.
- A lost link freezes the plant and ends the run as `FAILED`.

The wire protocol is specified in [contracts/wire.md](contracts/wire.md).

The example machine is [specifications/warehouse_bot.yaml](specifications/warehouse_bot.yaml):

- **Components:** LiDAR, IMU, motor, battery, planner.
- **Capabilities:** `localization` (LiDAR + IMU), `locomotion` (motor + battery), and `navigation` (both of those + planner).
- **Control:** motion requires `navigation`, capped at 800 mm/s.

## Quick start: local mode (no QNX needed)

Requires Node.js 22.18 or later. Development used Node 26.

```bash
npm install
npm run dev          # Studio at http://127.0.0.1:5173, local engine, runs labelled SIMULATED
npm test             # engine, host and Studio tests
npm run typecheck
```

## Quick start: live on QNX

You need:

- **QNX SDP 8.0**, obtained separately under QNX's license; it is not part of this repository. `scripts\build_qnx.bat` looks for it in `QNX_SDP` (default `D:\QNXHACKS`).
- **A QNX 8.0 x86_64 target with root SSH by key.** We built a VMware image with the SDP's `mkqnximage`:
  ```bash
  mkqnximage --type=vmware --arch=x86_64 --cpu=2 --ram=2G --ip=dhcp --ssh-ident=<your public key> --noprompt --run
  ```
  Under Hyper-V, set `vhv.enable = "FALSE"` in the generated `.vmx`.
- **Git Bash** for the shell scripts. They read `AION_QNX_HOST` (default `192.168.91.128`) and `AION_QNX_KEY` (default `~/.ssh/aion_qnx_ed25519`).

Then run:

```bash
npm run compile:spec                         # spec → generated/ (already committed; regenerate after edits)
scripts\build_qnx.bat                        # q++: aion_supervisor, aion_bridge, policy_tests, policy_bench
bash scripts/qnx_start.sh --deploy           # copy to /tmp/aion on the target, start supervisor and bridge
bash scripts/qnx_ssh.sh deploy build/policy_tests && bash scripts/qnx_ssh.sh run /tmp/aion/policy_tests
npm run serve                                # host API on http://127.0.0.1:8000
npm run dev:live                             # Studio against the host API
```

`npm run qnx:run` is the command-line vertical slice. It runs the nominal case and the four fault scenarios on the guest, replays and forks the LiDAR run, and compares every tick with the host model, all without Studio.

## Experiments

```bash
npm run experiments -- --out benchmarks/results/<date>         # E01–E07
npm run experiments:e08 -- benchmarks/results/<date>           # E08: fresh clone → build → deploy → reproduce E02
```

Official results from 2026-12-13 ([full report](docs/evidence/2026-12-13-experiments.md), [method](benchmarks/README.md)):

| Experiment | Result |
|---|---|
| E01 nominal | All 8 nodes available on 396/396 ticks; goal reached |
| E02 LiDAR dropout / IMU stale | Detected at tick 205 / 203, exactly fault start + `max_age_ticks`; zero target; restored after the window |
| E03 motor unavailable / planner delay | Revoked at 200 / 202; zero target; plant decelerates |
| E04 replay | 0 mismatches in 493 ticks, on QNX and on the host model |
| E05 fork | Earlier repair: 6,000 vs 4,728 mm at tick 412; stop 1,900 → 500 ms |
| E06 IPC benchmark | 23,000 samples, 0 timeouts or errors; p50 2.66 µs back-to-back, 36.8 µs at a 20 ms pace |
| E07 robustness | Supervisor killed, bridge killed, or link cut: a zero command every time, and no stale command applied |
| E08 reproducibility | Fresh clone regenerates identical code; E02 reproduced tick for tick |

## Limits

- Timing comes from a 2-vCPU QNX VM on VMware on a Windows laptop. It is not a hard real-time result, and no comparison with another OS was made.
- The robot is a plant model. Nothing has been tested on real hardware, and nothing is safety-certified.
- The bridge serves one host at a time, and the newest connection wins.
- Studio's views have no automated UI tests; its API client and loader do.

## Repository layout

```
specifications/   machine specs (YAML)
engine/           @aion/engine: compiler, policy model, plant, scenarios, wire codec, replay, fork
generated/        compiler output: capabilities.hpp, generated_tests.cpp, graph.json, manifest.json
runtime/          QNX C++: supervisor.cpp, bridge.cpp, include/protocol.hpp, bench/, smoke/
host/             host API server, QNX link, orchestrator, run store, CLIs (serve, qnx-run, experiments)
studio/           React + Vite workbench
contracts/        wire protocol
scripts/          build_qnx.bat, qnx_ssh.sh, qnx_start.sh, e08_reproduce.sh
benchmarks/       experiment method and results
docs/             PROGRESS.md and dated evidence
```

Design documents: [PRODUCT.md](PRODUCT.md), [DESIGN.md](DESIGN.md) (Studio design system), [DESIGN_new.md](DESIGN_new.md).

## License

Licensed under the Apache License, Version 2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE). This repository contains no QNX software. QNX is a trademark of BlackBerry Limited, and this project is not affiliated with or endorsed by BlackBerry or QNX.
