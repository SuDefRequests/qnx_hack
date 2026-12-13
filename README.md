# AION Studio

**Compile reality. Debug time.**

Front-end of AION, a robotics engineering workbench for the QNX Global Hackathon 2026 (Developer Tooling & Host Tools). AION turns a declarative machine description into runnable capability policies, executes them on QNX, and lets engineers investigate recorded failures through a timeline, a causal chain, replay and counterfactual forks.

The repository contains:

- **Studio** (`studio/`): the React application. It still runs on its own against the deterministic in-browser engine.
- **Host backend** (`backend/`): FastAPI + SQLite + JSONL traces. It provides the compiler, simulator, recorder, causal debugger, replay, fork, experiments and telemetry for Overview, Machine Builder, Compiler, Time Debugger and Experiment Lab. The Digital Twin view has no backend work of its own and only reads recorded runs.
- **QNX runtime** (`runtime/`): the C++17 supervisor (`name_attach`/`MsgReceive`), a bridge (TCP :7070 ↔ `MsgSend`), and the build script `scripts/build_qnx.sh`.

Set `VITE_AION_API` and the Studio loads everything from the backend instead of the in-browser engine.

## Status

| Area | State |
|---|---|
| Machine DSL (YAML) + strict validation | Real, in the browser (`src/engine/compile.ts`) |
| Stable node ordering, topological sort, cycle detection | Real |
| C++ `capabilities.hpp` / `graph.json` / `manifest.json` / `generated_tests.cpp` generation | Real (generated, **not compiled**) |
| SHA-256 canonical spec hash | Real |
| Policy evaluation (`all_of` / `any_of`, freshness) | Real, shared by every view |
| Deterministic plant, fault injection, trace, events, checkpoints | Real (`src/engine/sim.ts`) |
| Recorded-input replay | Real (normalized tuple comparison) |
| Counterfactual fork from a checkpoint | Real |
| Causal failure chain from parent evidence | Real |
| Host API: compile, runs, faults, trace, causal graph, replay, fork, compare | Real (`backend/`), tested |
| Generated C++ compiled and run with the host compiler | Real (`POST /runtime/build {kind: host_check}`). **Not a QNX build.** |
| QNX supervisor/bridge source, `build_qnx.sh`, deploy/connect/HELLO | Written. **Unverified without a QNX 8.0 SDP and guest.** |
| LIVE_QNX runs | Refused with 503 unless a matching build is deployed and connected. Never falls back to Python. |
| Live telemetry (`WS /telemetry`) | Real. Streams SIMULATED or LIVE_QNX runs, labelled. |

The UI labels all of this: simulated data is marked, the QNX runtime shows as offline, generated artifacts are never presented as a built binary.

## Quick start

Backend (Python 3.9+):

```bash
cd backend
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000   # docs at /docs
```

On first start it seeds E01, E03 and E02 runs plus a fork and a replay, all SIMULATED. Configuration lives in `.env` (see `.env.example`).

```bash
python3 scripts/run_demo.py         # compile → run → fault → causal chain → replay → fork → compare
cd backend && .venv/bin/python -m pytest ../tests -q -p no:cacheprovider
```

### Accounts

Studio asks for a sign-in. With a backend configured, accounts live in the backend database (`users`, `auth_sessions`): passwords are salted PBKDF2-SHA256 hashes, session tokens are random and stored only as hashes, failed sign-ins are throttled. Without `VITE_AION_API` the in-browser engine keeps accounts in that browser's localStorage only.

Sign-in does not change what scripts and tests can call. To make the API itself refuse requests without a session, set `AION_REQUIRE_AUTH=1` (`AION_ALLOW_SIGNUP=0` closes registration, `AION_SESSION_DAYS` sets the session length). `/health` and `/auth/*` stay public. The run-export download links do not carry a session yet, so with `AION_REQUIRE_AUTH=1` fetch exports with an `Authorization: Bearer` header instead.

Studio against the backend: set `VITE_AION_API=http://127.0.0.1:8000` in `studio/.env.local`. Leave it empty to use the in-browser engine.

```bash
cd studio
npm install
npm run dev          # http://127.0.0.1:5173
```

Requires Node.js 22+ (developed on Node 24).

```bash
npm run build        # type-check + production bundle
npm test             # engine tests (compiler, fault semantics, replay, fork)
npm run lint         # oxlint
```

## Repository layout

```
qnx_hack/
  backend/app/           FastAPI host: compiler, policy, simulator, recorder, replay, debugger, experiments, api
  compiler/specifications/  machine YAML (warehouse_bot, warehouse_bot_redundant)
  compiler/generated/    published artifacts per spec hash (generated, immutable)
  runtime/               QNX supervisor + bridge (C++17), protocol headers, host runtime test
  scripts/               build_qnx.sh, run_demo.py
  contracts/             machine_schema.json, api_contracts.md, runtime_protocol.md
  tests/                 unit, integration, runtime, end_to_end (pytest)
  data/runs/<uuid>/      recorded traces (read-only after finalize)
  DESIGN.md              design system and tokens for Studio
  PRODUCT.md             durable product truth
  studio/                React + TypeScript + Vite application
    src/
      engine/            machine spec, compiler, evaluator, plant, simulation, replay
      data/workspace.ts  demo workspace: compiled spec + recorded runs
      app/               workspace provider
      components/        shell, capability graph, twin, YAML editor, UI primitives
      views/             Overview, MachineBuilder, Compiler, DigitalTwin, TimeDebugger, ExperimentLab
      styles/            tokens, shell, components, views
      lib/run.ts         trace lookups and formatting
```

## The six views

- **Overview** - robot health, capability graph, twin preview, recent runs, revoked windows, runtime link.
- **Machine Builder** - component/capability model, dependency graph, node properties, editable YAML definition with diagnostics.
- **Compiler** - YAML source, validation summary, generated artifacts (view/copy/download), and the honest build/deploy pipeline state.
- **Digital Twin** - play/scrub a recorded run through the aisle plant, with component ages, capability chips, event feed and transitions.
- **Time Debugger** - multi-track timeline, causal failure chain with parent event IDs, state inspector, event log, replay and fork comparison.
- **Experiment Lab** - inject a fault, run it, fork a mitigation, and compare progress and outcomes in a chart and computed findings.

## Architecture notes

- **Frozen contracts** follow the AION handbook: 20 ms logical steps, integer ticks and mm/s, `enum Node` ordering (components alphabetical, then capabilities in topological order), `uint64` masks, request/reply ABI, `HELLO/STEP/OK/ERR/QUIT` wire protocol and the FastAPI route set.
- The evaluator mirrors the generated C++ rule-for-rule, so a change in the graph changes behaviour in every view at once.
- All demo numbers are produced by running the engine at boot: plant positions, ages, masks, revocations, stop windows, detection delay and percentiles. Nothing is a hand-written dashboard value.
- Host-measured policy evaluation timings are labelled as such; guest IPC timing is absent, not faked, because there is no guest.
- Recorded runs are immutable: editing the specification in the Compiler does not rewrite them, and the UI says so when the hashes diverge.

## Physical robot (HARDWARE)

AION can drive and record a real robot: a Raspberry Pi 4 running QNX 8.0 with an ESP32 I/O board, an LD06 LiDAR, DC motors with encoders, and a hardware e-stop.

- **On the robot:** the 20 ms loop runs as `runtime/controller.cpp`. Every decision comes from the generated supervisor policy.
- **On the host:** the host arms, stops and records the robot. It never sends a speed.
- **Studio:** the Robot menu in the top bar connects, arms and disarms. A red **Stop robot** button is always visible while a robot is connected. Hardware runs appear in the Time Debugger and Experiment Lab with e-stop, motor-power and link events in the causal chain.

| Piece | Path |
|---|---|
| Robot spec (bindings + calibration in `config`) | `compiler/specifications/rover_hw.yaml` |
| ESP32 firmware | `firmware/aion_mcu/aion_mcu.ino` |
| QNX controller | `runtime/controller.cpp`, `runtime/include/controller_core.hpp`, `runtime/include/mcu_link.hpp` |
| Host side | `backend/app/hardware/`, `backend/app/services/hardware_service.py`, `backend/app/simulator/hardware_engine.py` |
| Bench (no hardware) | `scripts/run_bench.py`, `tools/rover_emulator.py`, `tests/hardware/test_bench.py` |
| Wiring, parts, flashing, first-motion checklist | `docs/hardware_bringup.md` |
| Protocols | `contracts/mcu_protocol.md`, `contracts/controller_protocol.md` |

Try it without hardware:

```bash
python3 scripts/run_bench.py                 # emulated ESP32 + rover, real controller code (host build)
# set AION_HW_HOST=127.0.0.1 in .env, restart the backend, compile rover_hw.yaml, then Robot → Connect → Arm
```

## QNX setup (LIVE_QNX)

1. Install the QNX SDP 8.0 on the host. Set `QNX_SDP_ENV` (path to `qnxsdp-env.sh`) and `QNX_VARIANT` (e.g. `gcc_ntox86_64`) in `.env`.
2. Run a QNX 8.0 guest on a private host-only/NAT network with SSH key authentication. Set `QNX_GUEST_HOST`, `QNX_SSH_USER` and `QNX_DEPLOY_DIR`. Never expose port 7070 publicly.
3. In Studio's Compiler view, or through the API: `POST /runtime/build {kind:"qnx"}`, then `POST /runtime/deploy {action:"deploy"}` and `{action:"start"}`, then `POST /runtime/connect`. The HELLO handshake must report the current spec hash and build id.
4. Start runs with `mode: LIVE_QNX`. Guest `eval_ns` and `ipc_ns` timings appear only for these runs.

Optional live tests: `AION_QNX_LIVE_TESTS=1 QNX_GUEST_HOST=… pytest ../tests/runtime/test_qnx_live.py`.

## Limitations

- The QNX build, deploy and live paths have not been run on real hardware here: no SDP or guest was available. They are written to the QNX APIs and the protocol is unit-tested on the host.
- The robot path was verified end to end against the emulator with the real controller code (host build). The ESP32 firmware, the aarch64 q++ build, and motor and LiDAR behaviour on real parts still need commissioning (`docs/hardware_bringup.md`, section 8).
- SIMULATED timings come from the host Python reference and are labelled `host_python_reference`. They are not real-time or QNX measurements.
- AION is an engineering and debugging tool. It makes no safety-certification or hard-real-time claims.
- One active run at a time. The backend binds to localhost and has no authentication.

## Design system

The Studio uses one light design system: Source Serif 4 for display, Inter for UI, JetBrains Mono for code and masks, with every colour, type size, radius and spacing step defined in `studio/src/styles/tokens.css`. The shared components (`Shell`, `PageHeader`, `Panel`, `DataTable`, `Chip`, `Button`, plus the form and timeline primitives) live in `studio/src/components/`. Status colour is always paired with an icon or a word: blue = action/active, green = OK, amber = warning, red = fault/revoked, grey = neutral/offline.

## Documentation

- `contracts/` - machine schema, host API contracts, runtime wire/IPC protocol.
- `PRODUCT.md` - users, purpose, constraints, principles.
- `DESIGN.md` - the implemented Studio design system and tokens.
- `DESIGN_new.md` - the team lead's per-screen design brief this restyle follows.
- `docs/token-audit.md` - hardcoded-value audit and migration status.
- The distilled engineering brief lives outside this repo at `AION_engineering_summary.md` (from the team handbook).

