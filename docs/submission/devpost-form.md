# Devpost form: paste-ready answers

This file gives one block per field, in the order the form asks for them. Copy the contents of each code block, not the fence lines. Every number comes from the repo (README, `docs/evidence/`) or the recorded demo.

---

## Step 2 · Project overview (done)

- **Project name:** `AION`
- **Elevator pitch:** `Compile reality. Debug time. A developer tool that compiles a robot's knowledge graph into a native QNX safety policy, then lets you replay and fork every run.`
- **Thumbnail:** `demo/devpost-gallery/01-cold-open-lidar-stale.jpg` (already set)

---

## Step 3 · Project details

### About the project (Markdown)

````markdown
## Inspiration

When a robot stops in the field, the questions are always the same: *which component failed, why did that stop the machine, and would an earlier repair have mattered?* Usually the answer is spread across a datasheet, a hand-written state machine and a log file, and none of them agree.

QNX already runs in industrial robot controllers, medical devices and vehicles. In those markets, a lost sensor, a dead link or a hung process must become a **bounded, explainable reaction**: stop, slow down, hold or land. It must never become an undefined command. Today that reaction logic is usually hand-written and scattered across components, hard to test before it ships and hard to explain after an incident.

We wanted one source of truth: a description of the machine precise enough to **compile**, to **run on QNX**, and to **debug against** afterwards.

## What it does

AION is a developer tool for QNX 8.0 that turns a robot's safety logic into compiled, tested, replayable code, in five steps:

1. **Describe:** you model the machine as a knowledge graph in a small executable ontology (`aion-core`). Components (sensors, actuators, batteries, safety devices, each with how fresh its data must be), the resources they provide, the capabilities they enable, and a control law for what happens when something is lost: stop, cap speed, hold position, land or protective stop. It is one YAML file, reviewable in git.
2. **Compile (MORPHEUS):** the graph is validated against the ontology and compiled into a C++ policy plan, a command law, reply checks and generated unit tests, all stamped with a spec hash so code, tests and rules cannot drift apart.
3. **Run on QNX:** `aion_supervisor` evaluates the generated policy behind QNX native message passing; `aion_bridge` forwards every 20 ms control tick with `MsgSend` under a `TimerTimeout`. The host simulates the plant, but **every policy decision is made on the QNX guest**, checked against a host shadow evaluation, and recorded.
4. **Debug time (CHRONOS):** each run becomes a temporal knowledge graph. Rewind any run tick by tick, follow the causal chain from the root fault to the stop, find the minimal repair, and fork the run on QNX to see what an earlier repair would have changed.
5. **Prove it (Experiment Lab):** inject faults drawn from the ontology (component failure, delayed messages with jitter, low battery, safety trip) and an **IPC timeout** that freezes the QNX supervisor itself. Each fault is compared with an automatic mitigation, and every experiment computes its pass criteria from the ontology before it runs.

Everything is driven from **AION Studio**, a browser workbench with six views (Overview, Machine Builder, Compiler, Digital Twin, Time Debugger, Experiment Lab) and three.js digital twins whose every status colour comes from the recorded QNX decisions.

One toolchain, four very different machines, each with its own supervisor/bridge pair, all live on one QNX 8.0 guest:

| Machine | Hardware modelled | What the law does on loss |
|---|---|---|
| Warehouse AMR | LiDAR, IMU, bumper, motor, battery, planner | Stop without navigation; 300 mm/s cap without the bumper |
| Six-axis arm cell | 6 joints, encoders, servo drive, gripper, F/T sensor, wrist camera, light curtain | Protective stop when the light curtain trips; 150 mm/s cap without force sensing |
| Field rover | MCU motor controller on a serial link, battery, contactor, GNSS, LiDAR, e-stop | Stop when the MCU link or safety circuit is lost; 200 mm/s cap without obstacle detection |
| Inspection quadcopter | 4 rotors, battery, IMU, barometer, GPS, camera | Emergency land when a rotor is lost; hold position without GPS |

## How we built it

- **Ontology and engine (TypeScript):** ontology parser with JSON-LD (OWL/SHACL) export, knowledge-graph validation, deterministic inference, the MORPHEUS compiler, a plant model, replay and fork. Studio and the host share one engine package, so replay cannot drift between two implementations.
- **QNX runtime (C++, QNX SDP 8.0):** `runtime/supervisor.cpp` and `runtime/bridge.cpp` use native message passing (`name_attach`, `MsgReceive`, `MsgReply`, `MsgError`, `MsgSend` with `TimerTimeout`), `ClockCycles` timing and `SCHED_FIFO`. `scripts/build_qnx.bat` cross-compiles 15 targets with `q++ -Vgcc_ntox86_64`; `scripts/qnx_start.sh` deploys over SSH and starts one supervisor/bridge pair per machine.
- **Host API (Node.js):** run orchestration, live fault injection, replay and fork, WebSocket telemetry, a JSONL run store and one QNX link per machine.
- **Studio (React, Vite, three.js / react-three-fiber, React Flow, Recharts):** procedural twins of an AMR in a racked warehouse, an arm with closed-form inverse kinematics in a fenced cell, a rover on terrain and a quadcopter over a substation.
- **Target:** QNX 8.0.0 x86_64 image built with the SDP's `mkqnximage`, running in VMware Workstation on a Windows 11 host.

Built during the submission period (first commit 13 Dec 2026). Open-source dependencies are used under their licenses; the QNX SDP is not redistributed.

### Where QNX 8.0 is used (for reviewers)

| What | File | QNX features |
|---|---|---|
| Safety supervisor | `runtime/supervisor.cpp` | `name_attach` (`_NTO_CHF_UNBLOCK`), `MsgReceive`, `MsgReply`, `MsgError`, `_PULSE_CODE_UNBLOCK`, `ClockCycles`, `SCHED_FIFO` |
| Bridge, host ↔ QNX | `runtime/bridge.cpp` | `name_open`, `MsgSend` under a 20 ms `TimerTimeout`, STALL/RESUME fault injection |
| IPC benchmark | `runtime/bench/policy_bench.cpp` | `MsgSend` round trips, `SCHED_FIFO` client |
| Generated policy and tests | `generated/`, `generated/fleet/<machine>/` | Compiled with `q++ -Vgcc_ntox86_64` |
| Deploy and run | `scripts/qnx_start.sh`, `scripts/qnx_ssh.sh` | One supervisor/bridge pair per machine on QNX 8.0.0 |
| Recorded QNX output | `docs/evidence/`, `benchmarks/results/` | Test logs, experiment runs, IPC timings |

## Challenges we ran into

- **Stalling a QNX server is not the same as killing it.** We first simulated a hung supervisor with SIGSTOP, and the bridge stayed REPLY-blocked past its 20 ms `TimerTimeout`. Channels created by `name_attach` carry `_NTO_CHF_UNBLOCK`, so the kernel notifies the server with an unblock pulse instead of unblocking the client. The host still failed safe (zero command, run marked FAILED), but the experiment was wrong. We reworked it: the stalled supervisor withholds replies and answers the unblock pulse with `MsgError(ETIMEDOUT)`. On the guest this produced real IPC timeouts of about 21 ms, then recovery. We turned this into a codelab: *Client timeouts that really time out on QNX 8.0*.
- **Keeping the C++ and TypeScript laws identical.** The command law has a precedence (an active stopping fallback, then the gate's on-loss action, then the lowest speed cap). Both evaluators are generated from the same ontology rules, and every QNX reply is compared with the host's shadow evaluation.
- **Honest labelling.** Runs whose policy replies did not come from QNX are labelled `SIMULATED` everywhere in the UI; only replies from the guest count as `LIVE_QNX`.

## Accomplishments that we're proud of

- **Generated policy tests pass on QNX for all four machines:** 122/122, 431/431, 360/360 and 308/308, which is 1,221 of 1,221 checks.
- **13/13 fault experiments pass on QNX** (E01–E09): fault detection exactly at fault start plus max sample age, ontology resource propagation, degraded mode, replay with 0/493 mismatches, a fork with an earlier repair, and a fresh-clone reproducible build.
- **Native IPC round trip on the guest:** `MsgSend` p50 1.67 µs back-to-back on a 2-vCPU VMware guest. This is a measurement, not a hard real-time claim.
- **Live fleet runs on QNX** with 0 policy violations and 0 shadow mismatches across the recorded runs.

## What we learned

- QNX message passing makes a supervisor easy to isolate and to measure, and its unblock semantics matter when you design fault injection.
- An ontology is only worth having if it drives execution. In AION it decides detection latency, propagation and the command, and experiments compute their pass criteria from it before each run.

## What's next

- Run the policy on physical QNX hardware, not just a VM, and measure it under load.
- Import machine descriptions from existing robot descriptions (URDF, device trees).
- Multi-machine interactions, such as an arm and an AMR sharing a cell.
````

### Built with (type each tag, press Enter)

```
qnx
qnx-sdp-8.0
qnx-neutrino
q++
c++
typescript
node.js
react
vite
three.js
react-three-fiber
react-flow
recharts
websockets
json-ld
yaml
vmware
```

### "Try it out" links

1. `https://github.com/knightspan/aion-qnx`
2. `https://github.com/knightspan/aion-qnx/blob/main/docs/codelab/unblock-pulses/README.md`
3. `https://github.com/knightspan/aion-qnx/blob/main/docs/evidence/2026-12-14-fleet.md`

### Image gallery (up to 15; these are 3:2 JPGs, all under 0.4 MB)

Upload from `D:\QNX HACKATHON\demo\devpost-gallery\` in this order:

1. `01-cold-open-lidar-stale.jpg`: LiDAR stale, robot stopped, decided on QNX
2. `02-what-is-aion.jpg`: the problem and the five steps
3. `03-describe-graph.jpg`: Machine Builder knowledge graph
4. `04-describe-yaml.jpg`: the one YAML file
5. `05-compile-artifacts.jpg`: MORPHEUS output
6. `06-qnx-terminal.jpg`: `pidin` and `policy_tests` on QNX 8.0
7. `07-fleet-arm.jpg`
8. `08-fleet-rover.jpg`
9. `09-fleet-drone.jpg`
10. `10-debug-causal-chain.jpg`
11. `11-chronos-fork.jpg`
12. `12-experiment-lab.jpg`
13. `13-results.jpg`

Devpost lets you add a caption to each image; the descriptions above work as captions.

### Demo video URL

The public YouTube link, after upload and HD processing. The upload text is in [youtube.md](youtube.md).

---

## Step 4 · Additional info

| Field | Answer |
|---|---|
| Submitter Type | Team |
| Submitter Country of Residence | India |
| Organization name | Leave empty, unless you are submitting for a company or university |
| Is your project new, or did it exist before November 2, 2026? | **New**, created during the submission period (first commit 13 Dec 2026) |
| If it existed before… | `N/A` |
| Category | **Developer Tooling & Host Tools** |
| Public code repository | `https://github.com/knightspan/aion-qnx` |
| Upstream project URL | Leave empty (only for Open-Source Contribution & Ports) |
| Pull request URL | Leave empty |
| Link to your codelab | `https://github.com/knightspan/aion-qnx/blob/main/docs/codelab/unblock-pulses/README.md` |
| How likely are you to use QNX again? | Your own honest answer |
| How much did this hackathon help you develop new skills? | Your own honest answer |
| Three checkboxes (age of majority, eligible jurisdiction, not employees or agents of the sponsor) | Tick only after every team member has confirmed each one; these are legal declarations |

### Build and run instructions: QNX version, target, toolchain

```
QNX version: QNX SDP 8.0 (QNX Everywhere); target OS QNX 8.0.0.
Target: x86_64 virtual machine image built with the SDP's mkqnximage --type=vmware, running in VMware Workstation (2 vCPUs, 2 GB RAM). QEMU and physical boards were not tested.
Toolchain: q++ (GCC 12.2.0) with -Vgcc_ntox86_64 -std=c++17 -D_QNX_SOURCE -O2. Host: Windows 11, Node.js 22.18 or later, Git Bash.

Build and run on QNX (full steps in the README, "Quick start: live on QNX"):
1. Build the target: mkqnximage --type=vmware --arch=x86_64 --cpu=2 --ram=2G --ip=dhcp --ssh-ident=<public key> --noprompt --run
2. npm install && npm run compile:spec   (knowledge graphs -> generated C++ policy and tests)
3. scripts\build_qnx.bat                 (q++ cross-build: 15 targets; QNX_SDP points at the SDP)
4. bash scripts/qnx_start.sh --deploy    (copy to the target, start one supervisor/bridge pair per machine on ports 7070-7073)
5. bash scripts/qnx_ssh.sh run /tmp/aion/policy_tests   (generated tests on QNX: 122/122 passed)
6. npm run serve, then npm run dev:live  (host API + Studio at http://127.0.0.1:5173, runs labelled LIVE_QNX)

Without QNX: npm install && npm run dev runs Studio in local mode; those runs are labelled SIMULATED.
The QNX SDP is not included in the repository and must be obtained under QNX's license.
```

### Explain how your project meets the main technology requirement

```
AION runs on QNX 8.0 (its safety supervisor, bridge and generated tests are native QNX processes) and is a host-based developer tool for QNX 8.0 development (Studio, compiler and host API drive and debug the QNX target).

QNX products and features used, and where to find them:
- QNX SDP 8.0 + q++ (GCC 12.2.0, -Vgcc_ntox86_64): cross-compiles 15 targets (supervisor, bridge and policy_tests for four machines, plus a benchmark). scripts/build_qnx.bat.
- mkqnximage: built the QNX 8.0.0 x86_64 VMware target image (README, "Quick start: live on QNX").
- Neutrino message passing: runtime/supervisor.cpp uses name_attach (_NTO_CHF_UNBLOCK), MsgReceive, MsgReply and MsgError, and answers _PULSE_CODE_UNBLOCK pulses with MsgError(ETIMEDOUT). runtime/bridge.cpp uses name_open and MsgSend bounded by a 20 ms TimerTimeout, so a late or missing policy answer becomes a detected fault and a zero command.
- ClockCycles for per-tick evaluation and IPC timing; SCHED_FIFO via pthread_setschedparam (supervisor and runtime/bench/policy_bench.cpp).
- QNX process isolation: supervisor and bridge are separate processes; killing or stalling the supervisor still yields a safe zero command (experiments E07 and the IPC-timeout fault).
- pidin and the target shell over SSH: scripts/qnx_start.sh and scripts/qnx_ssh.sh deploy and start one supervisor/bridge pair per machine.

Evidence: README section "Where QNX 8.0 is used"; generated tests pass on QNX for all four machines (122/122, 431/431, 360/360, 308/308); 13/13 fault experiments pass on QNX (docs/evidence/2026-12-14-fleet.md, benchmarks/results/).

In the demo video:
- 0:00 to 0:17: a live run; every 20 ms decision comes from the QNX guest (Robot state panel: "Policy: QNX guest" build id and per-tick eval / MsgSend timing).
- 1:13: terminal on the QNX 8.0 guest: uname, pidin with four aion_supervisor / aion_bridge pairs, and the generated policy_tests passing on QNX.
- 2:14: the IPC-timeout fault freezes the QNX supervisor; every MsgSend times out after 20 ms and the command fails safe to zero.

Codelab (QNX-specific): "Client timeouts that really time out on QNX 8.0" (docs/codelab/unblock-pulses/), with real QNX output.
```

### Which AI tools have you leveraged while working on this project?

Add any other tool your team used.

```
- Claude Code (Anthropic, Claude Opus models): our main AI pair-programmer. It helped write and refactor the TypeScript engine, the C++ QNX runtime, the React/three.js Studio and the host API; it drafted tests and documentation (README, evidence write-ups, the codelab and this submission); and it scripted the automated demo recording. Every QNX result was produced by building with q++ and running on our QNX 8.0 target; the logs in docs/evidence and benchmarks/results are real output, not generated text.
- ElevenLabs: AI voice for the demo video narration.
- faster-whisper (open source, run locally): to align the narration with the video chapters.
```
