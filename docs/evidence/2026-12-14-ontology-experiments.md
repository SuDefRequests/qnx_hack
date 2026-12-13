# Ontology-first build on the QNX guest: 2026-12-14

**Result:** all experiments pass with the ontology-first engine, the MORPHEUS-generated policy and protocol version 2.

- **Generated tests:** 122/122 on QNX (`policy_tests`).
- **E01–E07 and E09:** 13/13 experiment entries pass. They ran on clean build `qnx800-x86_64-a7e87172ed` (commit `a7e8717`).
- **E08:** a fresh clone at `a7e8717` reproduced E02 with 0 mismatches over 493 ticks.

**Raw data:** [`benchmarks/results/2026-12-14/`](../../benchmarks/results/2026-12-14/), with the generated report in [`summary.md`](../../benchmarks/results/2026-12-14/summary.md).

**Architecture:** [docs/ontology.md](../ontology.md). **Method:** [`benchmarks/README.md`](../../benchmarks/README.md).

The machine changed from the 2026-12-13 run. `warehouse_bot` is now a schema 2 knowledge graph of 11 nodes, up from 8. It adds:

- a bumper and `collision_guard`;
- battery → `drive_power` → motor, through `provides`/`consumes`;
- a degraded-mode rule: losing `collision_guard` caps speed at 300 mm/s.

The masks and spec hash therefore differ from the 2026-12-13 results. Those results remain valid for their own build.

## Environment

| Item | Value |
|---|---|
| Guest | QNX 8.0.0 x86pc (`aion-qnx`), VMware Workstation 26.0.1, 2 vCPUs, 2048 MB, `vhv.enable=FALSE`, Hyper-V present on the host |
| Host | Windows 11 (10.0.26300), Intel Core i7-13700HX (24 logical CPUs), 16 GB, Node v26.13.0 |
| Load | No synthetic load on host or guest; normal desktop session |
| Spec | `warehouse_bot` schema 2, hash `9c466d44b5ec…`, ontology `aion-core@1` 1.0.0 |
| Toolchain | q++ gcc 12.2.0 `gcc_ntox86_64` (QNX SDP 8.0) |
| Binaries | sha256 in [`binaries.sha256`](../../benchmarks/results/2026-12-14/binaries.sha256) |

## Commands

```bash
scripts\build_qnx.bat                                   # build id qnx800-x86_64-a7e87172ed, 6/6 targets
bash scripts/qnx_start.sh --deploy                      # supervisor: 11 nodes, spec 9c466d44b5ec
bash scripts/qnx_ssh.sh deploy build/policy_tests build/policy_bench
bash scripts/qnx_ssh.sh run /tmp/aion/policy_tests      # 122/122 passed, ontology aion-core@1 1.0.0
npm run experiments -- --out benchmarks/results/2026-12-14
npm run experiments:e08 -- benchmarks/results/2026-12-14
```

The first build attempt of commit `811c64a` failed to compile `aion_bridge`: `aion::VERSION` should have been `aion::proto::VERSION`. q++ caught the error before anything was deployed, and commit `a7e8717` fixed it. Every result below comes from the fixed build.

## Results

Each pass criterion is computed before the run, from the specification and the ontology inference:

- detection ticks come from the failure-mode effects;
- lost nodes come from the single-failure impact;
- the command comes from the compiled law.

The results are then compared with what the QNX guest returned.

| Experiment | Result | Key numbers |
|---|---|---|
| E01 nominal | PASS | All 11 nodes (mask 2047) on 396/396 ticks. Target equals the proposal. Goal reached |
| E02 LiDAR dropout 200–300 | PASS | Revoked at 205 (`freeze_sample`, 200 + max age 5). Detection 100 ms. v 780 → 0 mm/s by tick 244. Restored at 300 |
| E02 IMU stale 200–260 | PASS | Revoked at 203 (200 + 3). Restored at 260 |
| E03 motor unavailable 200–240 | PASS | Revoked at 200 (`invalidate_sample`, immediate). Zero target. Restored at 240 |
| E03 planner delay 200–230 | PASS | Revoked at 202 (200 + 2). Zero target |
| **E09 battery unavailable 200–240** | PASS | On tick 200 the guest lost exactly the inferred set: battery, motor, drive_power, locomotion, navigation. Localization stayed available. Zero target. Restored at 240 |
| **E09 bumper invalid 150–250** | PASS | On all 100 faulted ticks the guest target was min(proposed, 300) with reason 2 (`speed_limit`), and navigation stayed available, so there was no stop. Max velocity 300 mm/s from tick 180. Nominal command (800, reason 0) restored at 250 |
| E04 replay of E02 LiDAR | PASS | QNX 0/493 mismatches. Host model 0/493 |
| E05 fork, earlier LiDAR repair | PASS | At tick 412: fork 6,000 mm vs parent 4,728 mm. Stop 1,900 → 500 ms. Fork replays on QNX 0/263 |
| E06 native IPC (`policy_bench`) | PASS | 23,000 samples. 0 timeouts, errors, wrong replies or deadline misses |
| E07 supervisor killed | PASS | 250 error ticks (161–410), all with a zero target. Resumed at 411 |
| E07 bridge killed | PASS | Run `FAILED`. Tick 163 `DISCONNECTED`, zero target, plant frozen |
| E07 host closes link | PASS | Run `FAILED`. Tick 151 `DISCONNECTED`, zero target, plant frozen |

Integrity checks on every closed-loop run: 0 transport errors, 0 policy violations, and 0 shadow mismatches. Every guest reply also passed the bridge's generated `reply_consistent()` check, so no `ERR 5` occurred.

E09 is not in the handbook. We added it to show that the ontology relations and the control-law actions change what the QNX guest decides.

### E06 round-trip times (µs, `MsgSend` → `MsgReply`, measured on the guest)

| Mode | p50 | p95 | p99 | max |
|---|---|---|---|---|
| back-to-back, default priority | 1.668 | 18.246 | 21.645 | 73.844 |
| back-to-back, client `SCHED_FIFO` 30 | 1.608 | 17.477 | 21.310 | 91.341 |
| paced 20 ms, default priority | 20.100 | 74.510 | 164.881 | 711.690 |

Policy evaluation inside the supervisor (`ClockCycles`) has a p50 of 0.016 µs back-to-back and 0.133 µs paced. These numbers come from a 2-vCPU VM on a desktop hypervisor; they are not hard real-time guarantees.

## E08 reproducibility

PASS ([`E08.json`](../../benchmarks/results/2026-12-14/E08.json), [`E08.log`](../../benchmarks/results/2026-12-14/E08.log)). `scripts/e08_reproduce.sh` did the following:

1. Cloned commit `a7e8717` into `.e08/` and ran `npm ci`.
2. Regenerated `generated/` from the knowledge graph. The result was byte-identical to the committed files.
3. Ran the engine and host tests in the clone.
4. Built the clone with q++. The build id was the same, `qnx800-x86_64-a7e87172ed`.
5. Deployed the build and ran the generated truth table on the guest.
6. Re-ran E02 from the clone.

**Results:**

- The clone's `aion_supervisor`, `aion_bridge` and `policy_tests` have the same sha256 as the binaries used for E01–E09 above.
- The E02 LiDAR run matched the reference on all 493 ticks (mask, target, reason, x, v): 0 mismatches, revocation at tick 205.
