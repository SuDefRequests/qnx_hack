# Handover

> **Historical (Studio-only phase).** This note describes the Studio slice before the QNX runtime, host API and live integration existed. For the current system see [README.md](README.md) and [docs/PROGRESS.md](docs/PROGRESS.md).

**AION Studio** - the web front-end of AION, a robotics engineering workbench built for the QNX Global Hackathon 2026 (Developer Tooling & Host Tools). Branch: `feat/studio`. Nothing is committed yet.

Tagline: *Compile reality. Debug time.*

## Run it

```bash
cd studio
npm install
npm run dev          # http://127.0.0.1:5173
npm run build        # type-check + production bundle
npm test             # 8 engine tests
```

Node 22+ (developed on Node 24).

## What exists

```
qnx_hack/
  README.md  PRODUCT.md  DESIGN.md  DESIGN_new.md  handover.md
  docs/token-audit.md
  studio/
    src/
      engine/     spec, compiler, evaluator, plant, simulation, replay (+ tests)
      data/       workspace.ts - boots the demo by running the engine
      api/        client.ts - typed AionClient, mock + live implementations
      app/        WorkspaceProvider
      components/ Shell, CapabilityGraph, CapabilityPreview, AisleView, RobotRender, YamlEditor, ui
      views/      Overview, MachineBuilder, Compiler, DigitalTwin, TimeDebugger, ExperimentLab
      lib/        run.ts (trace lookups), theme.ts (token reader for charts)
      styles/     tokens, shell, components, views, studio, pages
```

## Real vs simulated

- **Real:** YAML parsing and validation, graph build and topological order, spec hash, C++/JSON/manifest/test generation, policy evaluation, deterministic plant, fault injection, event recording, checkpoints, replay comparison, forks, metrics.
- **Simulated:** there is no QNX guest attached. Runs are produced by the local engine and labelled `SIMULATED`; the runtime panel shows QNX offline with the commands to start the supervisor and bridge.
- **Never invented:** the UI does not display health scores, battery levels, latency guarantees or benchmark deltas that the engine has not measured.

## Data flow

`data/workspace.ts` runs the compiler and simulator once at boot, producing four runs (nominal, IMU stale, LiDAR dropout, mitigated fork) plus a replay report. `WorkspaceProvider` exposes that workspace, the editable YAML, the current compile result and the `AionClient` to every view.

## Switching to the real host API

Set the base URL (build-time):

```bash
VITE_AION_API=http://127.0.0.1:8000 npm run dev
```

`createAionClient()` in `api/client.ts` returns the live client when the variable is set, otherwise the mock. The live client calls the handbook endpoints:

| Method | Endpoint |
|---|---|
| compile | `POST /compile` |
| getGraph | `GET /graph` |
| getRuntimeStatus | `GET /runtime/status` |
| startRun | `POST /runs` |
| stopRun | `POST /runs/{id}/stop` |
| injectFault | `POST /runs/{id}/faults` |
| getRun | `GET /runs/{id}` |
| getEvents | `GET /runs/{id}/events` |
| getStates | `GET /runs/{id}/states` |
| replay | `POST /runs/{id}/replay` |
| fork | `POST /runs/{id}/fork` |
| subscribeTelemetry | `WS /telemetry` |

Still to do on the live path: assembling a complete `MachineRun` from the host trace (inputs, outputs, checkpoints are not exposed by the documented endpoints yet), consuming telemetry in the views, and surfacing API errors in the UI states.

## Contracts that must not drift

Wire lines `HELLO / STEP / OK / ERR / QUIT`; the fixed `Request`/`Reply` ABI; 20 ms logical steps; integer ticks and mm/s; the node ordering (components alphabetical, then capabilities in topological order); `uint64` masks; the YAML field names. See `PRODUCT.md` and `DESIGN.md`.

## Design system

Light console: Source Serif 4 (display), Inter (UI), JetBrains Mono (code/masks). Tokens in `styles/tokens.css`; shared components in `components/ui.tsx`. Status colour is always paired with an icon or word: blue = action/active, green = OK, amber = warning, red = fault/revoked, grey = neutral/offline. The team lead's brief is `DESIGN_new.md`; `docs/token-audit.md` records the hardcoded-value audit.

## Verification in place

- `npm run build` and `npm test` (8 engine tests).
- Browser sweeps at 1440, 1280, 1024 and 390 px across all six routes: no horizontal overflow, no text below 12 px, no dark surfaces, no console errors.
- Interaction checks: YAML validation errors, artifact generation, twin playback, jump-to-revoke, keyboard stepping, event seek, experiment run, chart series, findings, global search.

## Known gaps / next steps

1. QNX supervisor + bridge on the guest, and a real trace feeding the Studio through the live client.
2. Run persistence (JSONL on the host, backend-generated run IDs) and telemetry consumption in the UI.
3. Replay/fork against host runs (the engine already does both locally).
4. Experiment persistence and the multi-robot policy surface (out of MVP scope).
5. Some superseded selectors from the dark-era page CSS still sit in `views.css`; no dark colours remain, but a cleanup pass is worthwhile.
6. Commit the work (PRODUCT.md, DESIGN.md, DESIGN_new.md, README, handover, docs, studio) once the team confirms.

## Gotchas

- The dev server in this environment occasionally served stale modules after batch edits; restart it after large changes if something looks out of date.
- Do not copy figures, names or dates from the generated mockup. Every value comes from the engine.
- The UI never deploys: build/deploy steps are shown as requiring a QNX host.
