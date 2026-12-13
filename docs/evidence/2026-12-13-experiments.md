# Experiments E01–E08 on the QNX guest: 2026-12-13

**Result:** all pass.

- **E01–E07:** 11/11 experiment entries pass. They ran on clean build `qnx800-x86_64-2198e59f48` (commit `2198e59`).
- **E08:** a fresh clone at `c35c748` reproduced E02 with 0 mismatches over 493 ticks.

**Raw data:** [`benchmarks/results/2026-12-13/`](../../benchmarks/results/2026-12-13/), with the generated report in [`summary.md`](../../benchmarks/results/2026-12-13/summary.md).

**Method and metric definitions:** [`benchmarks/README.md`](../../benchmarks/README.md).

## Environment

| Item | Value |
|---|---|
| Guest | QNX 8.0.0 x86pc (`aion-qnx`), VMware Workstation 26.0.1, 2 vCPUs, 2048 MB, `vhv.enable=FALSE`, Hyper-V present on the host |
| Host | Windows 11 (10.0.26300), Intel Core i7-13700HX (24 logical CPUs), 16 GB, Node v26.13.0 |
| Load | No synthetic load on host or guest; normal desktop session |
| Spec | `warehouse_bot`, hash `62c9be7f2f51…` |

## Commands

```bash
scripts\build_qnx.bat                                   # build id qnx800-x86_64-2198e59f48
bash scripts/qnx_ssh.sh deploy build/policy_bench build/policy_tests
bash scripts/qnx_start.sh --deploy                      # then: policy_tests 26/26 on the guest
npm run experiments -- --out benchmarks/results/2026-12-13
npm run experiments:e08 -- benchmarks/results/2026-12-13
```

## Results

| Experiment | Result | Key numbers |
|---|---|---|
| E01 nominal | PASS | Mask 255 on 396/396 ticks. Target equals the proposal on every tick. Goal reached |
| E02 LiDAR dropout 200–300 | PASS | Revoked at 205 (= 200 + max age 5). Detection 100 ms. v 780 → 0 mm/s by tick 244. Restored at 300 |
| E02 IMU stale 200–260 | PASS | Revoked at 203 (= 200 + 3). Detection 60 ms. Restored at 260 |
| E03 motor unavailable 200–240 | PASS | Revoked at 200, the same tick. Zero target. Plant decelerates |
| E03 planner delay 200–230 | PASS | Revoked at 202 (= 200 + 2). Zero target |
| E04 replay of E02 LiDAR | PASS | QNX 0/493 mismatches. Host model 0/493 |
| E05 fork at 150, LiDAR repaired at 230 | PASS | At tick 412: fork 6,000 mm vs parent 4,728 mm. Stop 1,900 → 500 ms. Goal tick 492 → 412. Fork replay 0/263 |
| E06 native IPC benchmark | PASS | 23,000 samples. 0 timeouts, errors, wrong replies or deadline misses (table below) |
| E07 supervisor killed and restarted | PASS | 252 `GUEST_ERROR/SUPERVISOR_UNAVAILABLE` ticks (164–415), all with target 0. v 780 → 0. Resumed at 416. COMPLETED |
| E07 bridge killed | PASS | FAILED at tick 166, DISCONNECTED, target 0. Plant frozen at x 2,328 mm |
| E07 host closes the link | PASS | FAILED at tick 151, closed by host. Plant frozen at x 2,088 mm |
| E08 reproducibility | PASS | Regenerated `generated/` identical. Engine, host and Studio tests pass in the clone. `policy_tests` 26/26 on QNX. E02 reproduced with 0 mismatches over 493 ticks |

### E06 round trip

RTT is `MsgSend` to `aion_supervisor` under a 20 ms `TimerTimeout`. It is measured with ClockCycles on the guest, uses nearest-rank percentiles, and is given in µs.

| Config | Samples | p50 | p95 | p99 | max |
|---|---|---|---|---|---|
| Back-to-back (`-n 10000 -w 1000`) | 10,000 | 2.657 | 28.285 | 40.126 | 301.346 |
| Back-to-back, client SCHED_FIFO 30 (`-p 30`) | 10,000 | 3.434 | 35.836 | 71.190 | 515.457 |
| Paced 20 ms (`-n 3000 -w 100 -d 20000`) | 3,000 | 36.757 | 158.191 | 336.958 | 3582.236 |

Policy evaluation inside the supervisor had p50 between 0.019 µs (back-to-back) and 0.277 µs (paced).

All numbers come from a desktop-hypervisor VM. They are not hard real-time results, and no comparison with another OS was made.

The paced configuration has much higher latency than the back-to-back one. That difference is measured, but its cause has not been established.

## E08 reproducibility

Two binaries are byte-identical between the official build (`2198e59`) and the E08 clone build (`c35c748`):

- `aion_supervisor`: sha256 `bac4c11b6eabfd1e15385174f93f198f15daba6ee599609d899055633a65a257`
- `policy_tests`: sha256 `3a1856792d04a9cf7f0fb474640ae7d9f4ce14fb16c1f4d6dcb4e5e173feaeb0`

Both hashes appear in `E08-attempt1.log` (the `2198e59` build) and in `E08.log` (the `c35c748` build).

`aion_bridge` differs because it embeds the build id, which contains the commit.

## Bugs found by the experiments

- **E07, bridge.** A host that died behind VMware NAT left the single-client bridge blocked forever. Fixed in `2198e59`: the newest connection wins, and SO_KEEPALIVE is set on client sockets.
- **E08, deploy.** The first E08 attempt at `2198e59` stopped at the deploy step with `scp: dest open "/tmp/aion/aion_supervisor": Failure`. Its log is kept as `E08-attempt1.log`.
  - QNX would not let the binary be overwritten in place, even after the process was no longer listed by `pidin`.
  - The failure was intermittent: it reproduced once in nine deploys.
  - Fixed in `c35c748`: deploy uploads to `/tmp/aion/.incoming` and renames into place, and `qnx_start.sh` waits for the processes to exit.
  - After the fix, 5/5 back-to-back deploys succeeded, and the E08 rerun passed.

After E08, the guest runs build `qnx800-x86_64-c35c748d55`, which was built from the E08 clone.
