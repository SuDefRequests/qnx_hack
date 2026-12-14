# Devpost entry draft: AION

This is a draft for the team to review. Every number in it comes from a file in this repository, cited in brackets; delete the brackets before pasting. It was checked against the official rules on 2026-12-14 (see [checklist.md](checklist.md)). Open the Devpost form early to see its exact questions, then map these sections onto them.

---

## Project name

AION

## Tagline (one line)

Compile reality. Debug time. A developer tool that compiles a robot's knowledge graph into a native QNX safety policy, then lets you replay and fork every run.

## Category

Developer Tooling & Host Tools

## Problem and impact (why QNX)

QNX already runs in industrial robot controllers, medical devices and vehicles. In those markets, a lost sensor, a dead link or a hung process must become a **bounded, explainable reaction**: stop, slow down, hold or land. It must never become an undefined command.

Today that reaction logic is hand-written and scattered across components. It is hard to test, and after an incident even harder to explain. Teams find out what their machine does when a joint encoder drops out by running the machine.

AION makes that logic a compiled artifact:
- **Declared once.** You describe it once, as a knowledge graph.
- **Executed on QNX.** It runs natively as an isolated supervisor process.
- **Tested before it ships.** Generated tests run on the target, and experiments get pass criteria computed before each run.
- **Explained afterwards.** Every tick is recorded and can be replayed and forked.

Why a real-time microkernel is the right base:
- **Isolation.** The supervisor is its own process. If it dies, the bridge's bounded `MsgSend` timeout turns the failure into a zero command (experiment E07). Nothing else in the system has to cooperate.
- **Bounded waiting.** Every policy request carries a 20 ms `TimerTimeout`. A late or missing answer is a detected fault, not a stall.
- **Synchronous message passing.** Each control decision is a single request and reply, which can be measured on the target (MsgSend p50 1.67 µs back-to-back in our VM). That makes the policy easy to audit and to replay deterministically.

## Inspiration

When a robot stops in the field, the question is always the same: *which component failed, why did that stop the machine, and would an earlier repair have mattered?* Usually the answer is spread across a datasheet, a hand-written state machine and a log file, and none of them agree.

We wanted one source of truth: a description of the machine that is precise enough to compile, to run on QNX, and to debug against afterwards.

## What it does

You describe a machine as a knowledge graph in a small executable ontology (`aion-core`):

- **Components:** sensors, actuators, batteries and safety devices, each with how fresh its data must be.
- **Resources and capabilities:** what each component provides, consumes or requires.
- **Control law:** what the machine does when something is lost. It can stop, cap its speed, hold position, land, or make a protective stop.

AION then:

1. **Compiles it (MORPHEUS).** The graph is validated against the ontology and compiled into a C++ policy plan, a command law and reply checks, plus generated unit tests. Everything is stamped with a spec hash.
2. **Runs it on QNX.** `aion_supervisor` evaluates the generated policy behind QNX native message passing (`name_attach` / `MsgReceive`). `aion_bridge` forwards every 20 ms control tick with `MsgSend` under a `TimerTimeout`. The host simulates the plant; **every policy decision is made on the QNX guest**, checked twice, and recorded.
3. **Debugs time (CHRONOS).** Each run is rebuilt as a temporal knowledge graph. You can explain any loss back to its root fault, find the minimal repairs, replay a run tick for tick against QNX, and fork it from a checkpoint with a different fault to see the counterfactual.
4. **Shows it in Studio.** Studio is a browser workbench with six views: Overview, Machine Builder, Compiler, Digital Twin, Time Debugger and Experiment Lab. Its three.js digital twins are driven by the recorded QNX decisions.

It covers four different machines, each with its own supervisor and bridge pair, all running at once on one QNX 8.0 guest:

| Machine | Hardware modelled | What the law does on loss |
|---|---|---|
| WarehouseBot AMR | LiDAR, IMU, bumper, motor, battery, planner | Stop without navigation; 300 mm/s cap without the bumper |
| Six-axis arm cell | 6 joints, encoders, servo drive, gripper, F/T sensor, wrist camera, light curtain | Protective stop when the light curtain trips; 150 mm/s cap without force sensing |
| Field rover | MCU motor controller on a serial link, battery, contactor, GNSS, LiDAR, e-stop | Stop when the MCU link or the safety circuit is lost; 200 mm/s cap without obstacle detection |
| Inspection quadcopter | 4 rotors, battery, IMU, barometer, GPS, camera | Emergency land when a rotor is lost; hold position without GPS |

Experiment Lab can inject faults into these machines: component failure, delayed messages (delay ± jitter), a low battery, a safety trip, and an **IPC timeout**, in which the QNX supervisor itself stops replying.

## Where QNX is used (for reviewers)

| What | File | QNX APIs and output |
|---|---|---|
| Safety supervisor | `runtime/supervisor.cpp` | `name_attach` (`_NTO_CHF_UNBLOCK`), `MsgReceive`, `MsgReply`, `MsgError`, `_PULSE_CODE_UNBLOCK`, `ClockCycles`, `SCHED_FIFO` |
| Bridge, host ↔ QNX | `runtime/bridge.cpp` | `name_open`, `MsgSend` under `TimerTimeout` (20 ms), STALL/RESUME (SIGUSR1/2) |
| IPC benchmark | `runtime/bench/policy_bench.cpp` | `MsgSend` round trips, `SCHED_FIFO` client |
| Generated policy and tests | `generated/`, `generated/fleet/<machine>/` | Compiled by `q++ -Vgcc_ntox86_64` in `scripts/build_qnx.bat` |
| Deploy and run on the target | `scripts/qnx_start.sh`, `scripts/qnx_ssh.sh` | One supervisor/bridge pair per machine on QNX 8.0.0 |
| Recorded QNX output | `docs/evidence/`, `benchmarks/results/` | Policy test logs, experiment runs, IPC timings |

The video shows the QNX guest (`pidin`, `policy_tests`) and Studio running against it. Studio labels every run by where its decisions came from: `LIVE_QNX` or `SIMULATED`.

**Environment:** QNX SDP 8.0. Target QNX 8.0.0 x86_64, a VMware image built with `mkqnximage`. Toolchain `q++` (GCC 12.2.0, `gcc_ntox86_64`).

## How we built it

- **Ontology and engine (TypeScript):** ontology parser with JSON-LD (OWL/SHACL) export, knowledge-graph validation, deterministic inference, compiler, plant model, replay and fork. Studio and the host share one engine package, so replay cannot drift between two implementations.
- **QNX runtime (C++, QNX SDP 8.0, q++ `gcc_ntox86_64`):**
  - supervisor and bridge use native message passing; timing uses `ClockCycles`;
  - generated `policy_tests` run on the target;
  - `scripts\build_qnx.bat` builds 15 targets for the four machines;
  - `scripts/qnx_start.sh` deploys over SSH and starts a supervisor/bridge pair per machine.
- **Host API (Node.js):** run orchestration, live fault injection, replay and fork, WebSocket telemetry, a JSONL run store, and `/machines/<id>` routes for the fleet.
- **Studio (React, Vite, three.js / react-three-fiber):**
  - procedural twins of an AMR in a racked warehouse;
  - an arm with closed-form inverse kinematics in a fenced cell;
  - a rover on terrain;
  - a quadcopter over a substation.

  Each part's colour comes from the policy's availability bit at that tick.
- **Target:** QNX 8.0.0 x86_64 image built with `mkqnximage`, running in VMware Workstation on a Windows 11 host.

Built during the submission period: the first commit is dated 13 Dec 2026 (IST). Open-source dependencies are used under their licenses: React, Vite, three.js, react-three-fiber/drei, React Flow, Recharts, lucide-react, ws, yaml and the Inter, JetBrains Mono and Source Serif 4 fonts (SIL OFL). The QNX SDP is not redistributed.

## Challenges we ran into

- **Stalling a QNX server is not the same as killing it.** We first simulated a hung supervisor with SIGSTOP. The bridge stayed REPLY-blocked past its 20 ms `TimerTimeout`, because channels created by `name_attach` carry `_NTO_CHF_UNBLOCK`, which makes the kernel notify the server instead of unblocking the client. The host failed safe (zero command, run marked FAILED), but the experiment was wrong. We reworked it: the stalled supervisor now withholds replies and answers the kernel's unblock pulse with `MsgError(ETIMEDOUT)`. On the guest that produced 30 real IPC timeouts of 20.6–22.6 ms, then recovery. [contracts/wire.md, "IPC stall"]
- **Keeping the C++ and TypeScript laws identical.** The command law has a precedence: an active stopping fallback first, then the gate's on-loss action, then the lowest cap. Both evaluators are generated from the same ontology rules, and every QNX reply is compared with the host's shadow evaluation.
- **Honest labelling.** Runs whose policy replies did not come from QNX are labelled `SIMULATED` everywhere in the UI; only replies from the guest count as `LIVE_QNX`.

## Accomplishments that we're proud of

- **Generated policy tests pass on QNX for all four machines:** 122/122 (warehouse_bot), 431/431 (arm_cell), 360/360 (field_rover), 308/308 (quadcopter). [docs/PROGRESS.md, Fleet]
- **Experiments E01–E09 pass on QNX:** fault detection exactly at fault start + max sample age, ontology resource propagation, degraded mode, replay with 0/493 mismatches, a fork with an earlier repair that was at 6,000 mm by tick 412 against the parent's 4,728 mm, and a fresh-clone reproducible build. [docs/evidence/2026-12-14-ontology-experiments.md]
- **Native IPC round trip on the guest:** p50 1.67 µs back-to-back, measured on a 2-vCPU VM. This is not a hard real-time claim. [same file, E06]
- **Live fleet runs on QNX:** 0 policy violations and 0 shadow mismatches across the recorded runs. [docs/PROGRESS.md]

## What we learned

- QNX message passing makes a supervisor easy to isolate and to measure. Its unblock semantics also matter when you design fault injection.
- An ontology is only worth having if it drives execution. Here it decides detection latency, propagation and the command, and the experiments compute their pass criteria from it before each run.

## What's next

- Run the policy on physical QNX hardware, not just a VM, and measure it under load.
- Import machine descriptions from existing robot descriptions (URDF, device trees).
- Multi-machine interactions, such as an arm and an AMR sharing a cell.

## Built with

`qnx` `qnx-sdp-8.0` `c++` `typescript` `node.js` `react` `vite` `three.js` `react-three-fiber` `json-ld` `vmware`

## Try it out

- Repository: https://github.com/knightspan/aion-qnx
- Codelab: https://github.com/knightspan/aion-qnx/blob/main/docs/codelab/unblock-pulses/README.md
- Local mode (no QNX needed): `npm install && npm run dev`, then open http://127.0.0.1:5173. Runs are labelled SIMULATED.
- Live on QNX: see "Quick start: live on QNX" in the README. QNX SDP 8.0 must be obtained separately under QNX's license; it is not in the repository.

## Media

- Video: the YouTube link (upload `demo/AION-demo-with-voiceover.mp4` as Public; title, description and chapters in [youtube.md](youtube.md)).
- Screenshots (to be taken from the live session, one per view): Overview, Digital Twin (each of the four machines), Time Debugger, Experiment Lab with an IPC-timeout run.
