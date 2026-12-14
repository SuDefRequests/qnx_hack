# AION progress

Branch `feat/studio-dev`. Updated 2026-12-14, 00:40 IST.

## Completed

**Step 1: shared engine and policy boundary**
- `engine/` (`@aion/engine`, npm workspace) now holds the compiler, policy model, wire codec, simulator, trace, checkpoints, replay and fork. Studio imports it as `@aion/engine`; the host orchestrator will import the same code, so replay cannot drift between two implementations.
- Policy evaluation is behind `PolicyBackend` (`engine/src/policy.ts`):
  - `LocalPolicy` is the host model, labelled `SIMULATED`.
  - The QNX bridge backend (Step 3) plugs into the same `simulateRunAsync` / `replayRunAsync` loop.
- Capability events are derived from the **returned mask** (`decodeMask`), not from a local re-evaluation. They are labelled `host_derived_from_guest` in live mode and `host` in simulation.
- Host-side reply acceptance (`checkReply`):
  - rejects a reply with the wrong id or tick, a mask with high bits set, or a target out of range;
  - zeroes and counts a command that its own mask forbids;
  - on link loss, freezes the plant and fails the run.
- Shadow evaluator: in live mode every guest mask is compared with the host model (`shadowMismatches`).
- Wire codec for `HELLO/STEP/OK/ERR/QUIT` (`engine/src/wire.ts`) with strict parsing and ERR codes 1–6.
- Fixed forks: they now resume from the true pre-step state (`preStepState`, `forkOptions`). Previously the checkpoint tick was simulated twice.
- Fixed replay of forks: it now uses the recorded initial speed and command (`meta.initialVMmS`, `meta.initialTargetMmS`).
- IPC/eval metrics are `null` when not measured. Nothing is reported as `0 µs`.
- Compiler CLI: `npm run compile:spec` writes `generated/`; `npm run check:generated` fails if `generated/` is stale.
- The generated header adds `MACHINE`, `STEP_MS`, `NCAP`, `NODE_NAMES`, `CONTROL_NODE`, `available_mask()` and a `static_assert`.
- `generated_tests.cpp` is now a 26-case truth table. Its expected masks are computed by the host model, so running it on QNX checks the compiled policy against the spec.
- `specifications/warehouse_bot.yaml` is the canonical spec. Root `.gitignore` excludes the SDK, VM images and runs; `.gitattributes` enforces LF line endings.

## Tests

| Check | Result |
|---|---|
| `npm test`: engine, 28 tests (compiler, 4 fault scenarios at exact ticks, goal stop, fork from pre-step state, fork replay, replay divergence, async/QNX-path equivalence, link loss, unsafe command, shadow mismatch, reply validation, wire codec, generated artifacts, spec sync) | **pass** |
| `npm run typecheck` (strict) | **pass** |
| `npm run build` (Studio `tsc -b` + Vite) | **pass** |
| `npm run check:generated` | **pass** |
| `generated_tests.cpp` built with host g++ 6.3 `-Wall -Wextra -Werror` | **26/26 pass**. Rule tampering detected (22/26). Host only, **not QNX evidence**. |
| Studio lint | 9 warnings that already existed in `TimeDebugger.tsx` (hook deps) |
| `npm test`: host, 5 tests (spec-mismatch refusal, live-equivalent run over TCP, ERR → zero command, garbage line → MALFORMED, silent guest → FAILED) | **pass** |
| `npm run qnx:run` against the QNX guest | **pass** (see Step 2) |
| `npm test`: host, 15 tests in total. `qnx.test.ts` (6) adds SYS identity and old-bridge tolerance. `server.test.ts` (9) covers: status/graph/scenarios; CORS; compile without deploy; run → events paging → states window → replay → fork → disk reload; 503 with no guest and SIMULATED labelling; 409 on a spec mismatch; input validation (bad ids, faults, body size); WS telemetry with a live fault and stop; guest vanishing mid-run → FAILED and reconnect. The fake bridge stands in for QNX in these tests. | **pass**, 4 repeated runs |
| Host API against the real QNX guest | **pass** (see Step 3) |
| `npm test`: host now asserts `scenarioId` and the "+ live fault" relabel | **pass** (43 total with engine) |
| Studio `tsc -b` + `vite build`, live and local modes driven in Chrome | **pass** (see Step 4). Lint: 11 warnings; 7 were already there; 3 new are set-state-in-effect in the Digital Twin's live follow, 1 is fast-refresh on the provider. |
| `npm test`: Studio, 6 tests (`client.test.ts`): run-id display, runtime mapping, host error → `ApiError` (incl. unreachable host), `waitForRun` waits for the stored run *and* the free slot, lost run → 409, local workspace labelled SIMULATED with the fault → fork flow. Root `npm test` / `npm run typecheck` now include Studio. | **pass** (49 total) |
| E01–E07 trial runs with `npm run experiments` against the QNX guest (build `qnx800-x86_64-c8d09acc6b-dirty`) | **all pass** (trials) |
| **Official E01–E07** on clean build `qnx800-x86_64-2198e59f48` | **11/11 pass**. See [evidence](evidence/2026-12-13-experiments.md) |
| **E08** from a fresh clone at `c35c748` | **pass**: regenerated identical, tests pass, 26/26 on QNX, E02 reproduced 0/493 mismatches. The first attempt at `2198e59` failed at deploy; this was fixed, see Step 5 |

**QNX target and first native execution** ([evidence](evidence/2026-12-13-first-qnx-run.md))
- QNX SDP 8.0 (Build 141) is installed at `D:\QNXHACKS`. The q++ / GCC 12.2.0 `gcc_ntox86_64` toolchain works.
- QNX 8.0 x86_64 VMware target built with `mkqnximage` in `D:\qnx-vm\aion`, at NAT IP `192.168.91.128`. SSH root login uses `~/.ssh/aion_qnx_ed25519`.
- `scripts/build_qnx.bat` cross-compiles everything; `scripts/qnx_ssh.sh deploy|run` copies files to and runs commands on the target.
- On QNX: `policy_tests` 26/26 pass. `ipc_smoke` gives `reply=42` between two processes. 10,000 `MsgSend` round trips under a 20 ms `TimerTimeout` had 0 errors: p50 1.58 µs, p95 16.92 µs, p99 18.77 µs, max 478 µs (observed in a VM).

**Step 2: QNX runtime and live closed loop** ([evidence](evidence/2026-12-13-qnx-closed-loop.md))
- `runtime/include/protocol.hpp` defines the fixed-size `StepRequest`/`StepReply`/`InfoRequest`/`InfoReply` ABI, with `static_assert` checks and request validation.
- `runtime/supervisor.cpp` (`aion_supervisor`):
  - `name_attach` and a `MsgReceive` loop that handles pulses, the connect handshake and system messages;
  - validates every request, runs the generated `aion::evaluate` timed with `ClockCycles`, gates speed on `CONTROL_NODE`;
  - answers `MSG_INFO` with its spec hash; optional `-p` SCHED_FIFO priority; prints stats on SIGTERM.
- `runtime/bridge.cpp` (`aion_bridge`):
  - TCP on 7070 with strict line parsing (4 KiB limit, single spaces, ranges);
  - `name_open` plus a spec-hash check against the supervisor;
  - `MsgSend` under a 20 ms `TimerTimeout`, reply validation, ERR codes 1–7, automatic reopen after the supervisor dies;
  - `TCP_NODELAY`, SIGPIPE ignored, build id taken from git.
- `host/` (`@aion/host`):
  - `BridgeClient` is strict, allows one outstanding request, and closes on timeout or stray lines;
  - `QnxPolicy` (a `PolicyBackend`) refuses a guest with a different spec hash and times the link;
  - `qnx-run` CLI runs the full slice.
- `contracts/wire.md` documents the TCP protocol, native ABI, ERR codes and mask order.
- `scripts/qnx_start.sh [--deploy]` restarts the runtime on the guest.
- **Live on QNX:**
  - the 4 fault scenarios revoke at 205/203/200/202;
  - every run matches the host model on 2,199/2,199 ticks, with 0 shadow mismatches;
  - replay through QNX: 0 mismatches over 493 ticks;
  - fork with an earlier repair: goal at tick 412 instead of 492;
  - guest eval p50 36–47 ns; MsgSend p50 4.3–12.6 µs, p99 31–34 µs.

**Step 3: host API server** ([evidence](evidence/2026-12-13-host-api-live.md))
- `npm run serve` starts `host/src/cli/serve.ts`. It compiles `specifications/warehouse_bot.yaml` and serves on `127.0.0.1:8000`. Overrides: `AION_PORT`, `AION_QNX_HOST`, `AION_QNX_PORT`, `AION_RUNS_DIR`, `AION_ORIGINS`.
- `host/src/server.ts` uses plain `node:http` plus `ws`.
  - It binds to loopback only, and CORS is limited to the Studio dev origins.
  - Request bodies are capped at 256 KiB. Run ids must match `^[A-Za-z0-9_-]{1,64}$` before they are used in a path.
  - It never runs shell commands; build and deploy remain explicit scripts.
- Routes:
  - `GET /health`, `/scenarios`, `/graph`, `/runtime/status`;
  - `POST /compile`: generation only; reports `matches_deployed`, which is `null` when the guest has not been asked yet;
  - `GET /runs`, `POST /runs`, `GET /runs/{id}` (partial while running);
  - `GET /runs/{id}/events?since_event_id&limit`, `GET /runs/{id}/states?from_tick&to_tick`;
  - `POST /runs/{id}/stop|faults|replay|fork`.
- `WS /telemetry` sends `{type, run_id, seq, payload}` with types `status`, `run`, `tick`, `fault`, `replay` and `error`. A status frame is sent on connect.
- `host/src/orchestrator.ts`:
  - one operation at a time (run, fork or replay); a second request gets 409;
  - QNX is the default backend. A missing guest gives 503 and a spec mismatch gives 409; the host model is never substituted silently.
  - `backend: "simulated"` is explicit and labelled `SIMULATED`;
  - `pace: realtime` (20 ms/tick) or `fast`;
  - live fault injection accepts future ticks only.
- `host/src/runtime.ts`: one guest connection. A `SYS` heartbeat runs only while idle. Status shows the guest OS from `uname`, the build id, the guest spec hash (also on a mismatch), `spec_match` and the last error.
- `host/src/store.ts`: writes `runs/<id>/` (`meta.json`, JSONL inputs/outputs/states/events written as the run streams, `checkpoints.json`, `metrics.json`, `replays.jsonl`). Files are written fully when the run finishes. On restart the run list is reloaded; a run left `RUNNING` is marked `FAILED`.
- Wire protocol: `SYS` was added to the bridge, the codec and `contracts/wire.md`. A bridge without `SYS` (it answers `ERR 0 6`) is still accepted.
- `engine/src/scenarios.ts` holds the shared scenario catalogue: nominal, lidar_dropout, imu_stale, motor_unavailable, planner_delay.
- **Live on QNX through the API:**
  - LiDAR dropout run in real time: 493 ticks in 9,958 ms; revoked at 205, restored at 300; 0 shadow mismatches;
  - replay: 0/493 mismatches; fork: 0/263;
  - live motor fault revoked on its start tick;
  - stop → `STOPPED`;
  - bridge killed mid-run → `FAILED` with a zero command, and the link recovered after restart.

**Step 4: Studio live** ([evidence](evidence/2026-12-13-studio-live.md))
- To run it: `npm run serve`, then `npm run dev:live`, then open http://127.0.0.1:5173. With `npm run dev` and no host API, Studio uses the in-browser engine and labels everything SIMULATED.
- `studio/src/api/client.ts` has two clients behind one interface (`AionClient`):
  - **live** (host API): run list, start/stop, live faults, replay with provenance, fork, `waitForRun`, and a telemetry socket that reconnects;
  - **local**: the in-browser engine.
- `studio/src/data/workspace.ts`, live mode:
  - compiles the host's spec in the browser and refuses to start on a hash mismatch;
  - picks the latest QNX run for each demo role (nominal, IMU stale, LiDAR dropout, its fork, its replay);
  - records any missing role on boot: through QNX when the guest is up, or with the host model, labelled SIMULATED, when it is down;
  - runs once per page and waits for the host's run slot, so StrictMode or a second tab cannot cause double recording.
- `WorkspaceProvider` holds the runs and runtime status as live state:
  - it streams `tick` frames into a live run, flushed at about 12 Hz;
  - it joins a run already in progress by backfilling from `GET /runs/{id}`;
  - it adds each finished run from the host's record;
  - it collects notifications for runs, faults, replays and link changes.
- Views (same layout and styling as before):
  - **Shell**: a run-in-progress chip; QNX online/offline/spec-mismatch/host-API-offline status, with OS, build and target on hover; the QNX target environment shows the guest OS; notifications are real.
  - **Digital Twin**: starts real-time runs on QNX, follows them tick by tick, injects a dropout into any component mid-run, and stops. It shows the policy source, the build, and per-tick guest eval and MsgSend time. Operating status reflects the transport status.
  - **Time Debugger**: "Replay on QNX" with the result chip (`Replay 493/493 match · QNX`). A new inspector group shows the policy reply: evaluator, transport, guest eval, MsgSend round trip and shadow check.
  - **Experiment Lab**: the fault run and its mitigation fork both run through the host (on QNX when online). Two hard-coded claims are now computed from the runs: "No safety events observed" is now a real violation / shadow-mismatch / link-error count, and the detection-delay text is derived from the measured delay.
  - **Overview**: replay shows matched/compared (it showed compared only). Footnotes give the policy source, build and measured MsgSend p50/p99, with a VM caveat.
  - **Compiler**: the build and deploy steps are marked done only when the guest reports the same spec hash.
- Host: `scenarioId` in run meta. A run with injected faults loses its scenario id and gets a "+ N live fault" label, so it never stands in for the catalogue scenario. Tick telemetry includes the input. `/graph` and `/compile` return the spec.
- Fixed a pre-existing bug: the Time Debugger's event-marker lane had no CSS and rendered as run-on text.
- Host run ids are shown in short form (`160321-5fca`); the full id is kept in data and URLs.
- **Checked live in Chrome against QNX:** boot from an empty store recorded the demo set on QNX. A real-time LiDAR run in the twin was revoked at 205 (mask `01011011`, target 0). A motor fault was injected mid-run. Replay on QNX gave 493/493. The experiment ran on QNX with 0 violations, shadow mismatches or link errors. No console errors. Local mode was also checked: everything labelled SIMULATED, no errors.

**Step 5: experiments E01–E08** ([evidence](evidence/2026-12-13-experiments.md), [method](../benchmarks/README.md), [raw results](../benchmarks/results/2026-12-13/))
- `runtime/bench/policy_bench.cpp` (`policy_bench`, E06): native QNX client of `aion_supervisor`.
  - Checks the spec hash, then sends fresh-input STEP requests under a 20 ms `TimerTimeout`, discarding warm-up.
  - Validates every reply (mask, target, status). Timeouts, errors and wrong replies are counted separately.
  - Reports nearest-rank percentiles and deadline misses (OK reply with RTT > budget), and writes a raw CSV.
  - Built by `scripts/build_qnx.bat`.
- `npm run experiments` (`host/src/cli/experiments.ts`): E01–E07 against the guest.
  - Expected revocation ticks are computed from the spec's max ages, not hard-coded.
  - Writes `summary.json`/`summary.md` with an environment block (guest uname, build, spec hash, host CPU, hypervisor, vCPUs, load), plus per-tick traces and raw E06 samples.
- `npm run experiments:e08` (`scripts/e08_reproduce.sh`): E08. Fresh `git clone --no-local` → `npm ci` → `compile:spec` and a check that `generated/` is unchanged → tests → QNX build → deploy → `policy_tests` → E02. Compares the (tick, mask, target, reason, x, v) tuples with the reference run. Records binary sha256s. Deletes nothing.
- **Bug found by E07 and fixed in `aion_bridge`:** a host that died without its FIN/RST reaching the guest (VMware NAT) left the single-client bridge blocked in `recv`, and every later connection hung.
  - The bridge now polls the listening socket too; a waiting newer client replaces the old one ("newest connection wins", `contracts/wire.md`).
  - `SO_KEEPALIVE` is set on client sockets.
  - Verified on the guest: client A was closed with "newer client waiting; closing this one" and client B was served.
- **Official run:** E01–E07 11/11 pass on `qnx800-x86_64-2198e59f48`. E08 passes at `c35c748`.
  - E06 back-to-back RTT: p50 2.66 µs, p99 40.1 µs, max 301 µs.
  - E06 paced (20 ms) RTT: p50 36.8 µs, p99 337 µs, max 3.58 ms.
  - All E06 configurations had 0 timeouts, errors or deadline misses.
- **Bug found by E08 and fixed (`c35c748`):** the first E08 deploy failed intermittently, with `scp: dest open … Failure`, because QNX would not overwrite a binary that had only just stopped. The deploy now uploads to `/tmp/aion/.incoming` and renames into place, and `qnx_start.sh` waits for the processes to exit. The first attempt's log is kept as `E08-attempt1.log`.
- Earlier trial results on the guest (build `c8d09acc6b-dirty`):
  - E01: mask 255 on 396/396 ticks.
  - E02: LiDAR revoked at 205 (= 200 + 5), IMU at 203.
  - E03: motor at 200, planner at 202.
  - E04: replay 0/493 on QNX and 0/493 on the host model.
  - E05: at tick 412 the fork is at 6000 mm vs the parent's 4728 mm; stop 1900 → 500 ms.
  - E06: 10,000 / 10,000 / 3,000 samples, with 0 timeouts, errors, wrong replies or deadline misses.
  - E07: supervisor kill → 251 error ticks, all with target 0, then recovery; bridge kill and host close → FAILED, with the plant frozen.

## Ontology-first architecture (2026-12-14)

The team's architectural requirement made the ontology the foundation. Before this change, AION had only a typed spec with `all_of`/`any_of` dependencies, and no ontology layer. It now has five layers, described in [docs/ontology.md](ontology.md):

- **Ontology:** `ontology/aion-core.yaml` (aion-core@1), exported as OWL/SHACL JSON-LD.
- **Knowledge graph:** `specifications/warehouse_bot.yaml` schema 2. It has 11 nodes and adds a bumper, `collision_guard`, and battery → `drive_power` → motor.
- **MORPHEUS:** generates the plan, the command law and the reply checks as C++.
- **Runtime:** the supervisor runs the generated `command()`, and the bridge checks `reply_consistent()`. Protocol version 2.
- **CHRONOS:** the temporal knowledge graph. It explains losses, finds minimal repairs, and plans counterfactual forks. It is served by the host at `/runs/:id/chronos` and shown in Studio's Time Debugger.

Commits:
- `811c64a`: implementation.
- `a7e8717`: fixes a bridge compile error (`aion::proto::VERSION`) that q++ caught on the first build, before anything was deployed.

Tests:
- Engine: 48, including a new `ontology.test.ts`.
- Host: 15.
- Studio: 6.
- Typecheck is clean.

While writing the tests we found and fixed a C++ precedence bug in the generated reply check. A rule with both `requires_all` and `requires_any` emitted `ok[X] == a && (b || c)`; it now emits `ok[X] == (a && (b || c))`. The bug was found before any such rule was deployed.

Official results on clean build `qnx800-x86_64-a7e87172ed` ([evidence](evidence/2026-12-14-ontology-experiments.md), [raw](../benchmarks/results/2026-12-14/)):

- **Generated tests:** `policy_tests` 122/122 on QNX.
- **E01–E07 and E09:** 13/13 PASS.
  - E09 is new and goes beyond the handbook.
  - Battery loss takes down exactly the inferred set on the first faulted tick.
  - Bumper loss caps speed at 300 mm/s (reason 2) for 100 ticks without stopping.
- **E08:** PASS. The fresh clone's regenerated code is identical, its binaries have the same sha256, and E02 matched 0/493.
- **E06 RTT:**
  - back-to-back: p50 1.67 µs, p99 21.6 µs;
  - paced: p50 20.1 µs, p99 165 µs, max 712 µs.
- Every pass criterion is computed before the run, from the ontology inference.

Not yet reviewed:
- `contracts/wire.md` says protocol changes need a team review. The version 2 bump has not had that review.
- The team briefing artifact still describes the 8-node, pre-ontology system.

## Fleet: four machines on QNX (2026-12-14, in progress)

Request: a Studio that matches the seven mockups, with three.js digital twins of different robots and hardware, all live on QNX. The team chose four machines: WarehouseBot AMR, a six-axis arm, a field rover with an MCU drive, and a quadcopter.

Done (host model and QNX):
- Ontology aion-core 1.1.0. It adds concrete device classes (RangeSensor, Camera, JointMotor, Rotor, Battery, Contactor, EmergencyStop, LightCurtain, ...), a DataLink resource, rdfs:label/comment annotations, three failure modes (`latency`: lagged samples with deterministic jitter; `depleted`; `triggered`) and three stopping actions (`hold_position`, `emergency_land`, `protective_stop`).
- Command-law precedence: an active stopping fallback (declaration order) comes first, then the gate's on-loss action, then caps (lowest cap wins). This is the same in the TS evaluator and the generated C++.
- Specs `arm_cell.yaml`, `field_rover.yaml` and `quadcopter.yaml`, plus `specifications/fleet.yaml` (ports, paths, mission geometry, scenarios).
  - warehouse_bot is unchanged; its spec hash changes only because the ontology changed.
- Embedded copies are written by `scripts/embed.mjs`. `npm run compile:spec` compiles every machine.
  - The reference machine keeps `generated/` and `build/`; the others use `generated/fleet/<id>/` and `build/fleet/<id>/`.
- Runtime:
  - `-n <channel>` on the supervisor and the bridge.
  - The bridge's `-F` enables STALL/RESUME (contracts/wire.md).
  - `build_qnx.bat` builds 15 targets.
  - `qnx_start.sh` starts four supervisor/bridge pairs on ports 7070–7073.
- Policy tests on QNX (build `qnx800-x86_64-2b1c40b49d-dirty`): warehouse_bot 122/122, arm_cell 431/431, field_rover 360/360, quadcopter 308/308.
- Host:
  - `/machines` and `/machines/<id>/...`, with each machine's own link, run store (`runs/fleet/<id>`), orchestrator, mission and scenarios. The old routes serve warehouse_bot.
  - `ipc_stall` runtime fault, QNX backend only.
- Live QNX runs (`runs/`, `runs/fleet/`): nominal on arm_cell, field_rover and quadcopter; light curtain → protective_stop (reason 5, 50 ticks); rotor_3 → emergency_land (reason 4); MCU link loss → zero (60 ticks); warehouse lidar_dropout. All had 0 policy violations and 0 shadow mismatches.
- IPC stall on field_rover, ticks 100–129: 30 real `IPC_TIMEOUT` replies of 20.6–22.6 ms, then OK again, and the goal was reached.
- Finding: SIGSTOPping the supervisor left the bridge REPLY-blocked past its TimerTimeout, because of `_NTO_CHF_UNBLOCK` (see contracts/wire.md). The host failed safe: zero command, run FAILED.

Studio (2026-12-14):
- Fleet switcher in the sidebar's Workspaces section. It uses `?machine=` or localStorage, keeps one cached workspace per machine, and shows a state dot from the host's `/machines` (online, spec mismatch, offline, or local).
- three.js twins (react-three-fiber, in a lazy chunk), drawn procedurally rather than from imported assets:
  - AMR in a racked warehouse.
  - Six-axis arm with closed-form IK in a fenced cell with a light curtain.
  - Rover on a heightfield with rocks.
  - Quadcopter over a substation.
- What the twins show comes from the run being viewed. Each component's colour is its availability bit at the shown tick; the pose is the recorded 1-D plant state mapped along the mission waypoints.
  - Stopped rotors, a tripped light curtain and a person in the cell appear only when the policy mask says so.
  - The RGB, depth and LiDAR panels are rendered from the twin scene. They are not sensor data.
- Overview, Machine Builder, Compiler, Experiment Lab and Time Debugger are machine-aware. The gate name, mission, workspace and build paths come from the specification and `fleet.yaml`.
- `AisleView` and `RobotRender` are removed. A 2D mission map shows the recorded trajectory, coloured by the law's decision at each tick.
- Experiment Lab fault families: component failure, delayed messages (delay/jitter ticks), battery low (`depleted`), obstacle/safety trip (`triggered`), and IPC timeout (`ipc_stall`, live QNX only).
  - A family is disabled, with the reason, when the machine has no component of the required class or QNX is not usable.
- Browser-driven checks against the live QNX fleet (throwaway puppeteer script, not in the repo):
  - field_rover battery depleted, ticks 200–300: 100 revoked ticks, 2000 ms stop; the fork stopped for 600 ms.
  - warehouse_bot ipc_stall, ticks 200–300: 100 ticks without a valid reply; the fork recovered and reached the goal.
  - quadcopter GPS latency 3±2 ticks: no revocation, because the lag stays within the GPS max age.
  - No console errors on any of the six views for any of the four machines.

Rerun and evidence (2026-12-14, clean build `qnx800-x86_64-0cd230b53c`):
- Policy tests on QNX: 122/122, 431/431, 360/360 and 308/308.
- Official experiments: 13/13 PASS (`benchmarks/results/2026-12-14-v1.1/`).
- Fleet evidence and the IPC-stall finding: [docs/evidence/2026-12-14-fleet.md](evidence/2026-12-14-fleet.md).
- Codelab `docs/codelab/unblock-pulses/`. `stall_demo` was run on the guest: the naive server held its clients for about 501 ms; the fixed server released them with ETIMEDOUT after 20.8–21.4 ms.

Submission package: `docs/submission/` (checklist mapped to the official rules, Devpost draft, video script).

Not done: team review of the STALL/RESUME protocol addition, the video, and the Devpost form.

## Not done yet

**Step 6: release (in progress)**
- LICENSE: Apache-2.0, approved by the team on 2026-12-14. Added the canonical text from apache.org, plus a `NOTICE` stating that no QNX software is included. `"license": "Apache-2.0"` is set in every package.
- README rewritten for the integrated system: what works (with evidence links), how it works, local and live quick starts, experiments, limits, layout.
- `PRODUCT.md`'s FastAPI note is corrected (the route set is implemented in Node). `handover.md` is marked historical.
- **Pushed.** `feat/studio-dev` is on `SuDefRequests/qnx_hack` (`origin`) and on `knightspan/aion-qnx` (`aion`). The first push to `origin` was refused (HTTP 403); write access was granted later on 2026-12-14.
- The live browser checks in Step 4 used a throwaway script that is not in the repo. The Studio unit tests cover the client and loader, but not the views.

## Blockers

- None for QNX. Note: C: has only about 3.5 GB free.

## Target notes

- Start the VM: `D:\vm\virtualvox\vmrun.exe -T ws start D:\qnx-vm\aion\local\vmware_files\vmware.vmx gui`. Allow about 1 minute for boot and DHCP.
- If `mkqnximage` regenerates the image, set `vhv.enable = "FALSE"` in `vmware.vmx` again. Hyper-V blocks nested VT-x.
- Windows' built-in `ssh.exe` fails with "Corrupted MAC on input" unless the cipher and MAC are pinned. Use Git's `/usr/bin/ssh` (the scripts do).

## Unverified assumptions

- Verified: port 7070 on the guest is reachable from the host over VMware NAT.
- Verified: `name_attach` is permitted in this image (`--secpol` is off by default).
- Not verified: why MsgSend latency is higher on paced runs than on back-to-back runs. The difference itself is measured by E06. On 2026-12-13 the p50 was 36.8 µs paced vs 2.66 µs back-to-back; on 2026-12-14 it was 20.1 µs vs 1.67 µs. The cause is still unknown: guest idle states and VM vCPU descheduling between 20 ms steps are guesses, and no claim is made.
- E06 numbers come from a 2-vCPU VM on VMware with Hyper-V present on the host. They are not hard real-time results and are not compared with any other OS.

## Next task

Finish Step 6:

- Demo video.
- Devpost entry.
- Pull request `feat/studio-dev` → `main`.

The team will name who records the video and who submits on Devpost.
