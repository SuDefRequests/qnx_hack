# AION Studio

**Compile reality. Debug time.**

Front-end of AION, a robotics engineering workbench for the QNX Global Hackathon 2026 (Developer Tooling & Host Tools). AION turns a declarative machine description into runnable capability policies, executes them on QNX, and lets engineers investigate recorded failures through a timeline, a causal chain, replay and counterfactual forks.

This repository is the **Studio** slice: a production-shaped React application wired to a deterministic in-browser implementation of the machine compiler, the policy evaluator, the plant model, the trace recorder, replay and fork. It is built so the mock data source can be replaced by the FastAPI + QNX runtime without changing the views.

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
| QNX supervisor/bridge, native IPC, q++ build, deployment | **Not in this slice** - needs a QNX 8.0 host and guest |
| Live telemetry | **Not in this slice** - no target attached |

The UI labels all of this: simulated data is marked, the QNX runtime shows as offline, generated artifacts are never presented as a built binary.

## Quick start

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

## Next integration steps

1. Replace `src/data/workspace.ts` with a typed client for the FastAPI endpoints (`/compile`, `/graph`, `/runtime/status`, `/runs`, `/runs/{id}/events`, `/runs/{id}/states`, `/runs/{id}/replay`, `/runs/{id}/fork`, `WS /telemetry`).
2. Point the Compiler's build/deploy panel at the real QNX host workflow (q++ build, explicit deploy, hash verification on reconnect).
3. Feed live guest replies into the same `MachineRun` shape so the Twin and Debugger switch from `SIMULATED` to `LIVE_QNX` without view changes.
4. Record E01–E08 experiments and replace host-measured policy timings with guest benchmark evidence.

## Design system

The Studio uses one light design system: Source Serif 4 for display, Inter for UI, JetBrains Mono for code and masks, with every colour, type size, radius and spacing step defined in `studio/src/styles/tokens.css`. The shared components (`Shell`, `PageHeader`, `Panel`, `DataTable`, `Chip`, `Button`, plus the form and timeline primitives) live in `studio/src/components/`. Status colour is always paired with an icon or a word: blue = action/active, green = OK, amber = warning, red = fault/revoked, grey = neutral/offline.

## Documentation

- `PRODUCT.md` - users, purpose, constraints, principles.
- `DESIGN.md` - the implemented Studio design system and tokens.
- `DESIGN_new.md` - the team lead's per-screen design brief this restyle follows.
- `docs/token-audit.md` - hardcoded-value audit and migration status.
- The distilled engineering brief lives outside this repo at `AION_engineering_summary.md` (from the team handbook).

