# AION experiments and benchmarks

This folder holds the handbook experiments E01–E08, plus E09 (beyond the handbook), run against the real QNX 8.0 guest, along with their raw results. Each dated folder under `results/` is a single run of the harness. It contains the raw per-tick traces, the raw IPC samples, a machine-readable summary and the reproducibility log. Every number in a summary can be recomputed from the CSV files beside it.

> **Scope.** All measurements come from a QNX 8.0 x86_64 VM on a desktop hypervisor (VMware Workstation, nested virtualization off, Hyper-V present on the host). They show that the closed loop works and fails safe. They give an order-of-magnitude view of IPC latency on this machine. They are **not** hard real-time results and are not a comparison with any other OS.

## Running

Prerequisites: the guest is up and reachable over SSH (guest image and SSH setup: `docs/evidence/2026-12-13-first-qnx-run.md`; start/deploy: `scripts/qnx_start.sh`), and the current build is deployed to `/tmp/aion`, including `policy_bench`. The bridge serves one client at a time, and the newest connection wins. Stop `npm run serve` first so that it does not compete for the link.

```bash
scripts\build_qnx.bat                       # Windows cmd: builds aion_supervisor, aion_bridge, policy_tests, policy_bench
bash scripts/qnx_start.sh --deploy          # copies binaries to the guest and starts supervisor + bridge
npm run experiments -- --out benchmarks/results/<date>          # E01–E07 and E09
npm run experiments -- --only E02,E06       # subset
npm run experiments:e08 -- benchmarks/results/<date> [commit]   # E08, reproduces E02 from a fresh clone
```

`--host` and `--port` override the bridge address (default `192.168.91.128:7070`). The harness exits non-zero if any check fails.

## Outputs

| File | Content |
|---|---|
| `summary.md` / `summary.json` | Environment block, the result of each check, and metrics per experiment |
| `E0x-*.csv` | One row per tick: `tick,transport,error_code,mask,target_mm_s,proposed_mm_s,reason,eval_ns,ipc_ns,link_ns,shadow_match,x_mm,v_mm_s,fault` |
| `E06-*.csv` | Raw `policy_bench` samples: `i,rtt_ns,eval_ns,status` (warm-up already excluded) |
| `E06-*.log` | The exact `policy_bench` command line and its full stdout, including the `env`, `config` and `supervisor` lines |
| `E08.log` / `E08.json` | Fresh-clone reproduction log, binary hashes, and the tuple comparison against `E02-lidar.csv` |

Trace columns:

- `mask` is the availability bitmask returned by the guest, in spec node order: battery, imu, lidar, motor, planner, localization, locomotion, navigation (all available = 255).
- `eval_ns` is the time `aion_supervisor` spent evaluating the policy (ClockCycles on the guest).
- `ipc_ns` is the bridge→supervisor MsgSend round trip measured on the guest.
- `link_ns` is the host-side TCP round trip, which includes the VM network path.

## Experiments

| ID | What it does | Pass criteria |
|---|---|---|
| E01 | Nominal run, every input fresh | Mask is all nodes on every tick; guest target equals the planner proposal; goal reached |
| E02 | LiDAR dropout 200–300 and IMU stale 200–260 | Revocation exactly at `start + max_age` (LiDAR 5, IMU 3 ticks); target 0 while revoked; restored after the window |
| E03 | Motor unavailable 200–240 and planner delay 200–230 | Motor revoked on its start tick; planner at `start + 2`; zero target; plant decelerates |
| E04 | Replay of E02 LiDAR | 0 mismatches on (mask, target, reason, x, v), both through QNX and through the host model |
| E05 | Fork of E02 LiDAR at tick 150 with a shorter fault | Fork starts at tick 150; ahead of the parent at their common final tick; shorter stop; both reach the goal; fork replay matches |
| E06 | Native IPC benchmark (`runtime/bench/policy_bench.cpp`) | 0 timeouts, error replies and wrong replies; deadline misses and percentiles reported |
| E07 | Robustness: supervisor killed then restarted, bridge killed, host link closed | Errors reported as such; zero command on every error tick; no stale command applied; run ends FAILED or recovers |
| E08 | Fresh clone → `compile:spec` → tests → build → deploy → `policy_tests` → E02 | Generated code identical to the committed copy; E02 tuples identical to the reference run |
| E09 (beyond the handbook) | Ontology execution: battery `unavailable` 200–240, and bumper `invalid` 150–250 | Battery: the guest loses exactly the set the ontology inference predicts (battery → drive_power → motor → locomotion → navigation) on the first faulted tick. Bumper: target = min(proposed, 300) with reason 2 (`speed_limit`) on every faulted tick, navigation stays available, and nominal returns after the window |

From 2026-12-14 on, the expected detection tick for E02, E03 and E09 comes from the ontology inference (`max_age_ticks` for `freeze_sample` failure modes, 0 for `invalidate_sample`), computed before the run. The `.log` files are ignored by `.gitignore`, so the official ones are added with `git add -f`.

Runs E01–E05 run the policy on QNX at full speed. The plant model advances one 20 ms tick per guest reply, so a run takes less than its simulated time. Run E07 is paced at 20 ms per tick, so that the kill or close lands mid-run in wall-clock time.

## Metric definitions

- **Percentiles:** nearest rank, `sorted[ceil(p/100 · n) − 1]`. Reported in µs as p50, p95, p99 and max, together with the sample count.
- **Detection delay:** `(first revocation tick − fault start tick) × 20 ms`. For dropout, stale and delay faults, the last fresh sample is at `start − 1`, so the expected revocation tick is `start + max_age`.
- **Stop time:** first tick inside the fault window with `v = 0`, minus the revocation tick. `velocity_at_window_end_mm_s` is also reported for windows too short to reach a full stop.
- **Deadline miss (E06):** a successful reply with RTT greater than the budget (the IPC timeout, 20 ms). Timeouts, error replies and wrong replies are counted separately and are never included in the percentiles.
- **E06 RTT:** ClockCycles on the guest around `TimerTimeout` + `MsgSend` to `aion_supervisor`, with fresh inputs on every request. Each reply is checked against the expected mask, target and status. The first `-w` requests are warm-up and are discarded.

E06 configurations:

| Key | `policy_bench` arguments | Meaning |
|---|---|---|
| `b2b` | `-n 10000 -w 1000` | Back-to-back requests, default priority |
| `b2b-fifo` | `-n 10000 -w 1000 -p 30` | Back-to-back, client at SCHED_FIFO 30 |
| `paced` | `-n 3000 -w 100 -d 20000` | One request every 20 ms, the closed-loop cadence |

## Environment recorded with each run

The `env` block in `summary.json` and the first lines of each `E06-*.log` record the following:

- the guest `uname`;
- the build id;
- the spec hash;
- the host OS, CPU, memory and Node version;
- the hypervisor version and settings;
- the VM's vCPU count and memory;
- the load conditions.

No synthetic load is applied. Results from another machine or hypervisor will differ.
