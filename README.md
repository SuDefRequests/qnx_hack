# AION

**Compile reality. Debug time.**

AION is a developer tool for QNX. You describe a machine as a knowledge graph in a small executable ontology: typed components, resources and capabilities, the relations between them, how fresh each component's data must be, and what the control law does when something is lost.

The **MORPHEUS** compiler turns that graph into a C++ safety policy. The policy runs natively on QNX 8.0 behind QNX message passing, and every control tick is recorded. **CHRONOS** rebuilds each run as a temporal knowledge graph, which lets you:

- explain any loss back to its root fault through the ontology relations;
- find the minimal repairs;
- run "what if" forks on QNX and compare the outcomes in a browser-based workbench.

How the layers fit together is described in [docs/ontology.md](docs/ontology.md).

It was built for the QNX Global Hackathon 2026 (Developer Tooling & Host Tools), during the submission period (first commit 13 December 2026, IST).

## Where QNX 8.0 is used

| What | Where | QNX features |
|---|---|---|
| Safety supervisor: evaluates the generated policy every 20 ms tick | [`runtime/supervisor.cpp`](runtime/supervisor.cpp) | `name_attach` channel (`_NTO_CHF_UNBLOCK`), `MsgReceive` / `MsgReply` / `MsgError`, `_PULSE_CODE_UNBLOCK` handling, `ClockCycles` timing, `SCHED_FIFO` via `pthread_setschedparam` |
| Bridge: TCP from the host, native IPC to the supervisor | [`runtime/bridge.cpp`](runtime/bridge.cpp) | `name_open`, `MsgSend` under a 20 ms `TimerTimeout`, STALL/RESUME fault injection (SIGUSR1/2 to the supervisor) |
| Wire structs shared by both processes | [`runtime/include/protocol.hpp`](runtime/include/protocol.hpp) | Fixed-size messages, `ClockCycles` stamps |
| IPC benchmark (E06) | [`runtime/bench/policy_bench.cpp`](runtime/bench/policy_bench.cpp) | `MsgSend` round trips, `SCHED_FIFO` client |
| Generated policy, command law and reply checks | [`generated/capabilities.hpp`](generated/capabilities.hpp), `generated/fleet/<machine>/` | Compiled with q++ into every target |
| Generated unit tests, run on the target | `generated/generated_tests.cpp` → `policy_tests` | 122/122, 431/431, 360/360 and 308/308 passed on QNX for the four machines |
| Cross-build: 15 targets | [`scripts/build_qnx.bat`](scripts/build_qnx.bat) | `q++ -Vgcc_ntox86_64` (QNX SDP 8.0) |
| Deploy and start a supervisor/bridge pair per machine | [`scripts/qnx_start.sh`](scripts/qnx_start.sh), [`scripts/qnx_ssh.sh`](scripts/qnx_ssh.sh) | SSH to the QNX target, `/tmp/aion` |
| Output recorded on QNX | [`docs/evidence/`](docs/evidence/), [`benchmarks/results/`](benchmarks/results/) | Test logs, experiment runs, IPC timings |

Every run records where its policy decisions came from. Runs answered by the QNX guest are `LIVE_QNX`; everything else is `SIMULATED`.

## Build and run environment

| | Used and tested |
|---|---|
| QNX version | QNX SDP 8.0 (QNX Everywhere), target OS QNX 8.0.0 |
| Target | x86_64 virtual machine image built with the SDP's `mkqnximage --type=vmware`, running in VMware Workstation (2 vCPUs, 2 GB). QEMU and physical boards were not tested |
| Toolchain | `q++` with GCC 12.2.0, `-Vgcc_ntox86_64 -std=c++17 -D_QNX_SOURCE -O2` (`build/toolchain.txt`) |
| Host | Windows 11, Node.js 22.18 or later (development used 26.13), Git Bash for the shell scripts |

## Four machines

[`specifications/fleet.yaml`](specifications/fleet.yaml) lists four machines. Each has its own knowledge graph, generated policy and QNX supervisor/bridge pair, and all four run at once on the same QNX guest:

| Machine | Spec | Bridge port | Policy tests on QNX |
|---|---|---|---|
| WarehouseBot AMR | [`warehouse_bot.yaml`](specifications/warehouse_bot.yaml) | 7070 | 122/122 |
| Six-axis arm cell | [`arm_cell.yaml`](specifications/arm_cell.yaml) | 7071 | 431/431 |
| Field rover (MCU drive) | [`field_rover.yaml`](specifications/field_rover.yaml) | 7072 | 360/360 |
| Inspection quadcopter | [`quadcopter.yaml`](specifications/quadcopter.yaml) | 7073 | 308/308 |

Studio switches between them from the sidebar. Each one has a three.js digital twin whose colours and motion come from the recorded QNX decisions.

## What works

Every row below runs end to end on a QNX 8.0 x86_64 guest (VMware) driven from a Windows 11 host. The evidence is linked.

| Area | State | Evidence |
|---|---|---|
| Ontology (`ontology/aion-core.yaml`): classes, relations with execution semantics, failure modes, actions, shapes and rules; JSON-LD (OWL/SHACL) export | Working | [docs/ontology.md](docs/ontology.md), `engine/test/ontology.test.ts` |
| Knowledge graph → validation → deterministic inference → MORPHEUS: generated C++ plan, command law, reply checks, 122 generated tests, spec hash | Working, tests pass on QNX | `npm run compile:spec`, `npm run check:generated` |
| CHRONOS: temporal knowledge graph, loss explanation, minimal repairs, counterfactual forks | Working (host API + Studio) | `GET /runs/:id/chronos`, Time Debugger |
| Native QNX runtime: `aion_supervisor` (`name_attach`/`MsgReceive`, generated policy, `ClockCycles` timing) and `aion_bridge` (TCP ↔ `MsgSend` under a 20 ms `TimerTimeout`) | Working on QNX 8.0 | [first run](docs/evidence/2026-12-13-first-qnx-run.md), [closed loop](docs/evidence/2026-12-13-qnx-closed-loop.md) |
| Closed loop: plant model on the host, every policy decision made on QNX, every reply validated, fail-safe on any error | Working | [closed loop](docs/evidence/2026-12-13-qnx-closed-loop.md) |
| Host API: runs on QNX, live fault injection, stop, replay, fork, WebSocket telemetry, JSONL run store | Working | [host API](docs/evidence/2026-12-13-host-api-live.md) |
| Studio: Overview, Machine Builder, Compiler, Digital Twin, Time Debugger and Experiment Lab, live against QNX | Working | [Studio live](docs/evidence/2026-12-13-studio-live.md) |
| Experiments E01–E09: fault detection, ontology resource propagation and degraded mode, replay, fork, IPC benchmark, robustness, reproducible build | All pass | [results](docs/evidence/2026-12-14-ontology-experiments.md) |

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
4. The supervisor evaluates the generated plan in topological order:
   - an observed component needs a valid sample no older than its `max_age_ticks`;
   - resources and capabilities follow their ontology relations (`requires_all`/`requires_any`, `consumes`, `provides`).

   It then applies the generated command law:
   - without the `control.requires` capability the target is 0 (reason 1);
   - without a `control.degraded` capability the speed is capped (reason 2);
   - otherwise the proposed speed is clamped to the maximum (reason 0).
5. The bridge passes on the reply only if the generated `reply_consistent()` accepts it. The host checks it again (ids, mask consistency, command law) and compares it with its own model (the shadow check). Only then does it apply the reply to the plant.
6. The tick is recorded and streamed to Studio.

Failures always end in a zero command:

- An `ERR` reply gives a zero command.
- A lost link freezes the plant and ends the run as `FAILED`.

The wire protocol is specified in [contracts/wire.md](contracts/wire.md).

The example machine is [specifications/warehouse_bot.yaml](specifications/warehouse_bot.yaml):

- **Components:**
  - LiDAR, IMU and bumper (`Sensor`);
  - motor (`Actuator`, consumes `drive_power`);
  - battery (`PowerSource`, provides `drive_power`);
  - planner (`Service`).
- **Resource:** `drive_power` (`ElectricalPower`).
- **Capabilities:**
  - `localization` (LiDAR + IMU);
  - `locomotion` (motor);
  - `navigation` (localization + locomotion + planner);
  - `collision_guard` (bumper).
- **Control:**
  - motion requires `navigation`, up to 800 mm/s;
  - losing `collision_guard` caps speed at 300 mm/s instead of stopping.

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
npm run compile:spec                         # knowledge graphs → generated/ and generated/fleet/<machine>/, ontology → JSON-LD (committed; regenerate after edits)
scripts\build_qnx.bat                        # q++: 15 targets, i.e. supervisor, bridge and policy_tests per machine, plus policy_bench
bash scripts/qnx_start.sh --deploy           # copy to the target and start one supervisor/bridge pair per machine (ports 7070–7073)
bash scripts/qnx_ssh.sh deploy build/policy_tests && bash scripts/qnx_ssh.sh run /tmp/aion/policy_tests
bash scripts/qnx_ssh.sh run /tmp/aion/fleet/arm_cell/policy_tests   # another machine's tests (deployed by qnx_start.sh --deploy)
npm run serve                                # host API on http://127.0.0.1:8000, one QNX link per machine
npm run dev:live                             # Studio against the host API
```

`npm run qnx:run` is the command-line vertical slice. It runs the nominal case and the four fault scenarios on the guest, replays and forks the LiDAR run, and compares every tick with the host model, all without Studio.

## Experiments

```bash
npm run experiments -- --out benchmarks/results/<date>         # E01–E07 and E09
npm run experiments:e08 -- benchmarks/results/<date>           # E08: fresh clone → build → deploy → reproduce E02
```

Pass criteria are computed before each run from the specification and the ontology inference (detection latency per failure mode, single-failure impact, the compiled command law), then compared with what the QNX guest returned.

Official results from 2026-12-14, build `qnx800-x86_64-a7e87172ed` ([full report](docs/evidence/2026-12-14-ontology-experiments.md), [method](benchmarks/README.md)). The rerun on the ontology 1.1.0 build `qnx800-x86_64-0cd230b53c` also passes 13/13, with the same functional results; it is recorded in [docs/evidence/2026-12-14-fleet.md](docs/evidence/2026-12-14-fleet.md), together with the four-machine fleet and the IPC-stall finding:

| Experiment | Result |
|---|---|
| Generated tests on QNX | 122/122 (masks, command law, reply consistency) |
| E01 nominal | All 11 nodes available on 396/396 ticks; goal reached |
| E02 LiDAR dropout / IMU stale | Detected at tick 205 / 203, exactly fault start + `max_age_ticks`; zero target; restored after the window |
| E03 motor unavailable / planner delay | Revoked at 200 / 202; zero target; plant decelerates |
| E09 battery unavailable | The guest loses exactly the inferred set (battery → drive_power → motor → locomotion → navigation) on the first faulted tick |
| E09 bumper invalid | Speed capped at 300 mm/s (reason 2) on all 100 faulted ticks, with no stop; nominal restored at the end |
| E04 replay | 0 mismatches in 493 ticks, on QNX and on the host model |
| E05 fork | Earlier repair: 6,000 vs 4,728 mm at tick 412; stop 1,900 → 500 ms |
| E06 IPC benchmark | 23,000 samples, 0 timeouts or errors; p50 1.67 µs back-to-back, 20.1 µs at a 20 ms pace |
| E07 robustness | Supervisor killed, bridge killed, or link cut: a zero command every time, and no stale command applied |
| E08 reproducibility | Fresh clone regenerates identical code and byte-identical q++ binaries; E02 reproduced tick for tick |

E09 goes beyond the handbook. The 2026-12-13 results for the earlier 8-node spec are in [docs/evidence/2026-12-13-experiments.md](docs/evidence/2026-12-13-experiments.md).

## Limits

- Timing comes from a 2-vCPU QNX VM on VMware on a Windows laptop. It is not a hard real-time result, and no comparison with another OS was made.
- The robot is a plant model. Nothing has been tested on real hardware, and nothing is safety-certified.
- The bridge serves one host at a time, and the newest connection wins.
- Studio's views have no automated UI tests; its API client and loader do.
- The ontology language is small by design (single inheritance, four relation kinds, `min_count` shapes). It maps to OWL/SHACL but does not implement them, and resources are binary (no battery charge levels).

## Repository layout

```
ontology/         aion-core ontology (YAML source, JSON-LD export)
specifications/   machine knowledge graphs (YAML)
engine/           @aion/engine: ontology, knowledge graph + inference, MORPHEUS compiler, policy model,
                  plant, scenarios, wire codec, replay, fork, CHRONOS
generated/        compiler output: capabilities.hpp, generated_tests.cpp, graph.json, inference.json,
                  knowledge_graph.jsonld, manifest.json
runtime/          QNX C++: supervisor.cpp, bridge.cpp, include/protocol.hpp, bench/, smoke/
host/             host API server, QNX link, orchestrator, run store, CLIs (serve, qnx-run, experiments)
studio/           React + Vite workbench
contracts/        wire protocol
scripts/          build_qnx.bat, qnx_ssh.sh, qnx_start.sh, e08_reproduce.sh
benchmarks/       experiment method and results
docs/             PROGRESS.md and dated evidence
```

Codelab: [Client timeouts that really time out on QNX 8.0](docs/codelab/unblock-pulses/README.md) (`_NTO_CHF_UNBLOCK`, `_PULSE_CODE_UNBLOCK`, `MsgError(ETIMEDOUT)`).

Design documents: [docs/ontology.md](docs/ontology.md) (ontology, knowledge graph, MORPHEUS, runtime, CHRONOS), [PRODUCT.md](PRODUCT.md), [DESIGN.md](DESIGN.md) (Studio design system), [DESIGN_new.md](DESIGN_new.md).

## License

Licensed under the Apache License, Version 2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE). This repository contains no QNX software. QNX is a trademark of BlackBerry Limited, and this project is not affiliated with or endorsed by BlackBerry or QNX.
