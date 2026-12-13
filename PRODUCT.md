# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

React + TypeScript + Vite (confirmed by the user). Planned libraries: React Flow for the machine graph, SVG/Canvas for the warehouse twin, Recharts for run comparisons. Backend contract is FastAPI per the AION handbook. During the UI-first phase the app ran against a typed mock API that mirrors those endpoints. The team then implemented that route set in Node (`host/src/server.ts`), sharing `@aion/engine` with Studio, and Studio now runs live against it.

## Users

Robotics platform engineers, embedded developers, simulation/test engineers and hackathon judges evaluating the AION demo. Their job: describe a robot's hardware/software dependencies, compile them into capability policies, run a simulated warehouse robot against a real QNX guest, understand a failure causally, and test a fix without touching the robot.

## Product Purpose

AION is a robotics engineering workbench: "Compile reality. Debug time." It turns a declarative machine description into runnable dependency policies, executes them on QNX, and lets engineers investigate recorded failures through an interactive timeline and counterfactual simulation. AION Studio is the browser front-end for that workflow. Success means an engineer can go from a YAML machine spec to a causal explanation of a failure, a replay, and a verified fork, with every displayed value traceable to a real source.

## Positioning

The same machine model powers generation, evaluation and explanation: the graph that compiles the policy is the graph that explains why a capability was revoked, and every explanation is linked to execution evidence (event IDs, ticks, masks) rather than guessed. The runtime is genuinely QNX-native, not a browser simulation pretending to be an RTOS.

## Operating Context

Built for the QNX Global Hackathon 2026 (Developer Tooling & Host Tools category; official cutoff 16 Dec 2026, 00:30 IST). Demo runs on a laptop with a QNX 8.0 guest. The robot is simulated; no physical robot, no cloud accounts, no ROS installation. Four engineers split compiler, QNX runtime, simulation/debugger and Studio. Contracts (YAML schema, native ABI, TCP protocol, FastAPI endpoints) are frozen and shared.

## Capabilities and Constraints

- Six Studio views: Overview, Machine Builder, Compiler, Digital Twin, Time Debugger, Experiment Lab.
- Machine DSL: YAML, lower-case snake_case, max 32 components + 32 capabilities, one required navigation capability, 20 ms logical steps, integer ticks and mm/s.
- Captured contracts: `capabilities.hpp`, `graph.json`, `manifest.json`, `generated_tests.cpp`; native `Request`/`Reply` ABI; TCP wire lines `HELLO / STEP / OK / ERR / QUIT`; FastAPI endpoints `POST /compile`, `GET /graph`, `GET /runtime/status`, `POST /runs`, `POST /runs/{id}/stop`, `POST /runs/{id}/faults`, `GET /runs/{id}`, `GET /runs/{id}/events`, `GET /runs/{id}/states`, `POST /runs/{id}/replay`, `POST /runs/{id}/fork`, `WS /telemetry`.
- The UI never invents state or benchmark values. Disconnected is shown as disconnected; historical mode never updates from live WebSocket messages; mock data is explicitly labelled during development.
- Fault semantics: LiDAR dropout (frozen at tick 199, revoked at 205), IMU stale (203), motor unavailable (200), planner delay (202).
- Replay compares the normalized tuple `(tick, available_mask, target_mm_s, reason, x_mm, v_mm_s)`; a fork changes exactly one fault parameter from a checkpoint.
- Out of scope: generic robot kernel, motion-planning research, production security, certification, OWL/Neo4j, arbitrary process rewind, ROS 2, live physical robots, multiple robot classes.

## Brand Commitments

Name: AION. Tagline: "Compile reality. Debug time." Engineering aesthetic: dark navy with teal accents, instrument-panel density, precise monospace numerics. The six supplied mockups (ChatGPT Image Dec 13, 2026 PNGs) are the visual reference for layout and hierarchy, not a source of data.

## Evidence on Hand

- `/home/suraj_null/Downloads/AION_Engineering_Handbook (1).docx` and its distilled brief `/home/suraj_null/Downloads/AION_engineering_summary.md` (full product/engineering truth).
- Six UI mockups in `/home/suraj_null/Downloads/` with OCR notes in `/home/suraj_null/Downloads/AION_ui_mockup_notes.md`.
- No real benchmark numbers, customers, testimonials or production deployment exist; future work must not fabricate them.

## Product Principles

1. Evidence over decoration: every number, status and failure chain must trace to a recorded input, guest reply or computed state.
2. Honest states: live vs historical, connected vs disconnected, simulated vs measured, generated vs built are always distinguished.
3. One vertical slice: graph, compiler, twin, trace and debugger describe the same robot and the same event stream.
4. Causality from the compiler graph, never invented: unknown evidence is displayed as unknown.
5. Preserve native execution, a real compiler, actual trace and reproducible replay above cosmetic features.

## Accessibility & Inclusion

Keyboard-friendly controls, visible focus, non-color indicators (icons/text) alongside the red=fault / amber=degraded / teal=healthy palette, clear units on every numeric value.
