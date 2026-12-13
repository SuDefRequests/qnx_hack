# Host API contracts

FastAPI, bound to `127.0.0.1:8000` by default. OpenAPI: `GET /docs` and `GET /openapi.json`.
Request bodies are strict Pydantic v2 models (`backend/app/schemas/api.py`), and unknown fields return `422`.
CORS allows only the origins listed in `AION_CORS_ORIGINS`.

## Errors

Every error uses this body:

```json
{ "error": { "code": "NOT_FOUND", "message": "run … not found", "details": {} } }
```

| HTTP | Meaning |
|---|---|
| 400 | Bad request (e.g. replaying a replay) |
| 404 | Unknown spec, run, experiment, compile or build |
| 409 | Conflict: another run is active, the trace is incomplete, the run is still running, or the tick is already past |
| 422 | Validation failed (body schema or machine diagnostics) |
| 503 | QNX guest or toolchain unavailable. LIVE_QNX never falls back to the simulator. |

## Endpoints

### System
| Method | Path | Notes |
|---|---|---|
| GET | `/health` | Liveness, DB check, whether a spec is compiled |
| GET | `/system/info` | Versions and configuration (no secrets) |

### Machine
| Method | Path | Body / query |
|---|---|---|
| POST | `/machine/validate` | `{yaml}`. Returns diagnostics only and stores nothing. |
| POST / PUT | `/machine/specification` | `{yaml}`. Validates, compiles and stores a new version when it changed. |
| GET | `/machine/specification` | Current YAML, hash, version history |
| GET | `/graph` | Nodes (with `enum Node` index), edges, rules |
| GET | `/machine/components`, `/machine/capabilities` | Per-node detail |

### Compiler
| Method | Path | Notes |
|---|---|---|
| POST | `/compile` | `{yaml?}`. Generates `capabilities.hpp`, `graph.json`, `manifest.json`, `generated_tests.cpp` under `compiler/generated/<spec_hash>/`. Published artifacts are immutable. |
| GET | `/compile/status` | Pipeline: `generated` / `compiled` / `deployed` / `connected` |
| GET | `/compile/artifacts?spec_hash=` | Artifact text and sha256 |
| GET | `/compile/diagnostics` | Latest attempt |
| GET | `/compile/history`, `/compile/{id}` | Compilation records |

### Runtime (fixed command templates; the client never supplies paths or commands)
| Method | Path | Body |
|---|---|---|
| GET | `/runtime/status` | `connected`, `hash_match`, `live_execution_available`, `toolchain`, `pipeline`, latest build, host check, deployment |
| GET / POST | `/runtime/build` | `{kind: "qnx" \| "host_check"}`. `qnx` runs `scripts/build_qnx.sh` with q++ and returns 503 if the SDP is missing. `host_check` compiles the generated tests with the host C++ compiler and is labelled **not a QNX build**. |
| POST | `/runtime/deploy` | `{action: "deploy" \| "start" \| "stop", build_id?}`. Uses scp/ssh to the configured guest with key authentication only. |
| POST | `/runtime/connect` | `HELLO` handshake. Verifies spec hash and build id. |
| POST | `/runtime/disconnect` | |
| GET | `/runtime/logs` | Runtime log ring buffer and build log |

### Robot (operator link to aion_controller; see `controller_protocol.md`)
| Method | Path | Notes |
|---|---|---|
| GET | `/hardware/status` | Controller build and platform, MCU board and firmware, link, e-stop, motor power, odometry, loop lateness, bindings, calibration, `ready_to_run` |
| POST | `/hardware/connect` | HELLO, then verify the controller runs the compiled spec hash, then push `config.source` bindings and calibration from the spec |
| POST | `/hardware/arm` / `/hardware/disarm` | Arming is refused without MCU link or motor power, or while the e-stop is engaged |
| POST | `/hardware/stop` | Software stop: ends the active run and disarms. The hardware e-stop is independent. |
| POST | `/hardware/disconnect` | Disarms first |

Runs with `mode: "HARDWARE"` need a connected, configured and armed robot (otherwise 409 or 503). They are recorded as:
- `HARDWARE` for a QNX controller with a real I/O board;
- `HARDWARE_EMULATED` for a host build or the bench emulator.

For hardware runs:
- Faults are applied on the robot by the controller, with the same `[start, end)` semantics.
- Replay is a **policy-conformance** check: the recorded robot inputs are re-evaluated by the reference policy, and x/v are taken from the recording.
- A fork is a **simulated** counterfactual started from the hardware checkpoint (`counterfactual_model`).

### Runs and faults
| Method | Path | Body / query |
|---|---|---|
| POST | `/runs` | `{scenario: E01..E05 \| CUSTOM, mode: SIMULATED \| LIVE_QNX, faults[], label?, max_ticks≤5000, seed, goal_mm, realtime, wait}`. One active run at a time. |
| GET | `/runs` | List |
| GET | `/runs/{id}?full=true` | Metadata and metrics. `full` adds the whole trace in the Studio `MachineRun` shape. |
| POST | `/runs/{id}/stop` | |
| GET | `/runs/{id}/status`, `/runs/{id}/summary` | |
| POST | `/runs/{id}/faults` | `{node, kind, start_tick, end_tick?, duration_ticks?, params}`. Future ticks of the active run only. |
| GET | `/runs/{id}/faults` | Schedule and history |
| DELETE | `/runs/{id}/faults/{fault_id}` | Only before the fault starts |

Fault kinds: `dropout`, `stale` and `delay` freeze the last sample tick. `unavailable` and `invalid` clear the valid bit. Windows are half-open `[start, end)`, and omitting `end` means until the run ends.

Presets: E01 nominal, E02 LiDAR dropout @200, E03 IMU stale @200, E04 motor unavailable @200, E05 planner delay @200.

### Time debugger
| Method | Path | Query |
|---|---|---|
| GET | `/runs/{id}/events` | `since_event_id`, `limit`, `type`, `node`, `from_tick`, `to_tick` |
| GET | `/runs/{id}/states`, `/inputs`, `/outputs` | `from_tick`, `to_tick`, `limit` |
| GET | `/runs/{id}/inspect?tick=` | State, component and capability evidence, guest vs reference, nearest checkpoint |
| GET | `/runs/{id}/causal-graph?event_id=` | Causal DAG and chain. Defaults to the first `controlled_stop`. |
| GET | `/runs/{id}/checkpoints?full=` | Every 50 ticks and at fault starts |
| GET | `/runs/{id}/metrics` | Computed from the stored trace |
| GET | `/runs/{id}/export` | Zip of the trace, metrics, artifacts and experiments |
| POST | `/runs/{id}/replay` | `{wait}`. Re-sends recorded inputs and compares `(tick, mask, target, reason, x, v)`. The result is stored as a new run. |
| GET | `/runs/{id}/replay-status` | |

### Experiments
| Method | Path | Body |
|---|---|---|
| POST | `/runs/{id}/fork` | `{fork_tick?, patch: {op: modify \| remove \| add, fault_id?, start_tick?, end_tick?, duration_ticks?, kind?, fault?}, label?, wait}`. Restores the latest checkpoint at or before the first affected tick. |
| GET | `/experiments`, `/experiments/{id}` | |
| GET | `/experiments/{id}/compare` | Metric deltas, divergence tick, progress at the common end tick, findings, metric definitions |

## Trace storage (`data/runs/<uuid>/`)

These files are append-only during a run and made read-only on finalize. No endpoint modifies them.

`meta.json`, `inputs.jsonl`, `outputs.jsonl`, `states.jsonl`, `events.jsonl`, `checkpoints.jsonl`, `metrics.json`

Event types:
- `fault_injected`, `fault_cleared`
- `estop_engaged`, `estop_released`, `motor_power_lost`, `motor_power_restored`, `mcu_link_lost`, `mcu_link_restored`, `mcu_watchdog`, `motor_fault` (source `hardware`; parents of the resulting `component_unavailable`)
- `component_unavailable`, `component_restored`
- `capability_revoked`, `capability_restored`
- `controlled_stop`, `command_restored`, `command_limited`
- `goal_reached`, `replay_mismatch`, `transport_error`

Each event carries `parent_event_ids`, which form the causal chain. `source` is `host` for SIMULATED, `host_derived_from_guest` for LIVE_QNX and hardware runs, and `hardware` for events reported by the robot.

## WebSocket `/telemetry`

Observation only: commands sent by the client are ignored. Connections whose origin is not allowed are closed with code 1008.

- `?since_seq=N` resends buffered messages after `N` (ring buffer of 5000). If `N` is too old, the server sends `resync_required`.
- Message shape: `{type, seq, live, run_id, payload}`.
- `type` is one of: `hello`, `tick`, `hardware_status`, `event`, `run_status`, `fault_scheduled`, `fault_cancelled`, `replay_completed`, `experiment_completed`, `runtime_status`, `runtime_log`, `error`, `resync_required`, `pong` (the reply to `ping`).
