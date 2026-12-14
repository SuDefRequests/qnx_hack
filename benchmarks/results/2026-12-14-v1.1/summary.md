# AION experiments: 2026-12-14T13:57:28.932Z

Guest 192.168.91.128:7070: QNX 8.0.0 x86pc, build `qnx800-x86_64-0cd230b53c`, spec `d51a22689b7f`.
Host: Windows_NT 10.0.26300 x64, 13th Gen Intel(R) Core(TM) i7-13700HX (24 logical CPUs, 16 GB), Node v26.13.0.
Hypervisor: VMware Workstation 26.0.1 (vhv.enable=FALSE; Hyper-V present on the host); VM 2 vCPUs, 2048 MB. Load: no synthetic load on host or guest; normal desktop session on the host.

Numbers come from a QNX VM on a desktop hypervisor and are not hard real-time results.

| Experiment | Result | Checks |
|---|---|---|
| E01 Nominal run | PASS | 6/6 |
| E02-lidar lidar dropout 200-300 | PASS | 9/9 |
| E02-imu imu stale 200-260 | PASS | 9/9 |
| E03-motor motor unavailable 200-240 | PASS | 9/9 |
| E03-planner planner delay 200-230 | PASS | 9/9 |
| E09-battery battery unavailable 200-240 (resource propagation) | PASS | 10/10 |
| E09-bumper bumper invalid 150-250 (degraded speed_limit) | PASS | 8/8 |
| E04 Replay of the E02 LiDAR run | PASS | 2/2 |
| E05 Fork with an earlier LiDAR repair | PASS | 8/8 |
| E06 Native IPC benchmark (policy_bench → aion_supervisor) | PASS | 3/3 |
| E07-supervisor Supervisor killed mid-run, then restarted | PASS | 5/5 |
| E07-bridge Bridge killed mid-run | PASS | 4/4 |
| E07-hostlink Host closes the link mid-run | PASS | 4/4 |

## E01: Nominal run

All inputs fresh; every policy step evaluated by aion_supervisor on QNX through aion_bridge.

- PASS: all nodes available every tick (mask 2047 on 396/396 ticks)
- PASS: guest target follows the planner proposal (target == proposed on every tick)
- PASS: robot progresses to the goal (x non-decreasing; goal reached: true)
- PASS: no transport errors (0)
- PASS: no policy violations (0)
- PASS: guest mask equals host shadow model every tick (0 mismatches)

```json
{
  "mode": "LIVE_QNX",
  "build_id": "qnx800-x86_64-0cd230b53c",
  "status": "COMPLETED",
  "ticks": 396,
  "duration_ms": 7920,
  "goal_reached": true,
  "goal_tick": 395,
  "final_distance_mm": 0,
  "revoked_ticks": 0,
  "first_revocation_tick": null,
  "detection_delay_ms": null,
  "stop_duration_ms": 0,
  "policy_violations": 0,
  "transport_errors": 0,
  "shadow_mismatches": 0,
  "guest_eval": {
    "n": 396,
    "p50_us": 0.047,
    "p95_us": 0.077,
    "p99_us": 0.098,
    "max_us": 0.25
  },
  "guest_ipc_rtt": {
    "n": 396,
    "p50_us": 19.464,
    "p95_us": 25.796,
    "p99_us": 32.515,
    "max_us": 39.374
  },
  "host_link_rtt": {
    "n": 396,
    "p50_us": 212.6,
    "p95_us": 327.5,
    "p99_us": 618.4,
    "max_us": 778
  }
}
```

Raw: `E01-nominal.csv`

## E02-lidar: lidar dropout 200-300

Stop fresh samples per schedule; check the exact age threshold from the spec and the revocation returned by the guest.

- PASS: lidar available at tick 204 (mask 2047)
- PASS: lidar revoked exactly at tick 205 (max_age 5 ticks, last fresh sample 199; guest revoked at 205)
- PASS: localization revoked with it (mask 759)
- PASS: zero guest target while navigation is unavailable (95 ticks without navigation, all with target 0)
- PASS: restored when fresh samples return (tick 300) (restored at 300)
- PASS: plant decelerates under the zero command (v 780 mm/s at 205 → 0 mm/s at tick 244)
- PASS: no transport errors (0)
- PASS: no policy violations (0)
- PASS: guest mask equals host shadow model every tick (0 mismatches)

```json
{
  "injection_tick": 200,
  "expected_revocation_tick": 205,
  "guest_revocation_tick": 205,
  "detection_delay_ms": 100,
  "plant_stop_tick": 244,
  "velocity_at_window_end_mm_s": 0,
  "plant_stop_time_ms": 780,
  "restored_tick": 300,
  "mode": "LIVE_QNX",
  "build_id": "qnx800-x86_64-0cd230b53c",
  "status": "COMPLETED",
  "ticks": 493,
  "duration_ms": 9860,
  "goal_reached": true,
  "goal_tick": 492,
  "final_distance_mm": 0,
  "revoked_ticks": 95,
  "first_revocation_tick": 205,
  "stop_duration_ms": 1900,
  "policy_violations": 0,
  "transport_errors": 0,
  "shadow_mismatches": 0,
  "guest_eval": {
    "n": 493,
    "p50_us": 0.05,
    "p95_us": 0.076,
    "p99_us": 0.087,
    "max_us": 0.093
  },
  "guest_ipc_rtt": {
    "n": 493,
    "p50_us": 20.385,
    "p95_us": 25.967,
    "p99_us": 31.335,
    "max_us": 33.763
  },
  "host_link_rtt": {
    "n": 493,
    "p50_us": 195.8,
    "p95_us": 343.8,
    "p99_us": 505.7,
    "max_us": 775.6
  }
}
```

Raw: `E02-lidar.csv`

## E02-imu: imu stale 200-260

Stop fresh samples per schedule; check the exact age threshold from the spec and the revocation returned by the guest.

- PASS: imu available at tick 202 (mask 2047)
- PASS: imu revoked exactly at tick 203 (max_age 3 ticks, last fresh sample 199; guest revoked at 203)
- PASS: localization revoked with it (mask 763)
- PASS: zero guest target while navigation is unavailable (57 ticks without navigation, all with target 0)
- PASS: restored when fresh samples return (tick 260) (restored at 260)
- PASS: plant decelerates under the zero command (v 780 mm/s at 203 → 0 mm/s at tick 242)
- PASS: no transport errors (0)
- PASS: no policy violations (0)
- PASS: guest mask equals host shadow model every tick (0 mismatches)

```json
{
  "injection_tick": 200,
  "expected_revocation_tick": 203,
  "guest_revocation_tick": 203,
  "detection_delay_ms": 60,
  "plant_stop_tick": 242,
  "velocity_at_window_end_mm_s": 0,
  "plant_stop_time_ms": 780,
  "restored_tick": 260,
  "mode": "LIVE_QNX",
  "build_id": "qnx800-x86_64-0cd230b53c",
  "status": "COMPLETED",
  "ticks": 455,
  "duration_ms": 9100,
  "goal_reached": true,
  "goal_tick": 454,
  "final_distance_mm": 0,
  "revoked_ticks": 57,
  "first_revocation_tick": 203,
  "stop_duration_ms": 1140,
  "policy_violations": 0,
  "transport_errors": 0,
  "shadow_mismatches": 0,
  "guest_eval": {
    "n": 455,
    "p50_us": 0.051,
    "p95_us": 0.079,
    "p99_us": 0.092,
    "max_us": 0.317
  },
  "guest_ipc_rtt": {
    "n": 455,
    "p50_us": 20.997,
    "p95_us": 23.068,
    "p99_us": 32.048,
    "max_us": 72.883
  },
  "host_link_rtt": {
    "n": 455,
    "p50_us": 188.1,
    "p95_us": 335.5,
    "p99_us": 504.3,
    "max_us": 578.1
  }
}
```

Raw: `E02-imu.csv`

## E03-motor: motor unavailable 200-240

Invalid motor sample or stale planner; check zero guest target and plant deceleration.

- PASS: motor available at tick 199 (mask 2047)
- PASS: motor revoked exactly at tick 200 (invalid sample; guest revoked at 200)
- PASS: locomotion revoked with it (mask 495)
- PASS: zero guest target while navigation is unavailable (40 ticks without navigation, all with target 0)
- PASS: restored when fresh samples return (tick 240) (restored at 240)
- PASS: plant decelerates under the zero command (v 780 mm/s at 200 → 0 mm/s at tick 239)
- PASS: no transport errors (0)
- PASS: no policy violations (0)
- PASS: guest mask equals host shadow model every tick (0 mismatches)

```json
{
  "injection_tick": 200,
  "expected_revocation_tick": 200,
  "guest_revocation_tick": 200,
  "detection_delay_ms": 0,
  "plant_stop_tick": 239,
  "velocity_at_window_end_mm_s": 0,
  "plant_stop_time_ms": 780,
  "restored_tick": 240,
  "mode": "LIVE_QNX",
  "build_id": "qnx800-x86_64-0cd230b53c",
  "status": "COMPLETED",
  "ticks": 438,
  "duration_ms": 8760,
  "goal_reached": true,
  "goal_tick": 437,
  "final_distance_mm": 0,
  "revoked_ticks": 40,
  "first_revocation_tick": 200,
  "stop_duration_ms": 800,
  "policy_violations": 0,
  "transport_errors": 0,
  "shadow_mismatches": 0,
  "guest_eval": {
    "n": 438,
    "p50_us": 0.052,
    "p95_us": 0.079,
    "p99_us": 0.09,
    "max_us": 0.144
  },
  "guest_ipc_rtt": {
    "n": 438,
    "p50_us": 4.989,
    "p95_us": 23.166,
    "p99_us": 30.925,
    "max_us": 78.037
  },
  "host_link_rtt": {
    "n": 438,
    "p50_us": 181.2,
    "p95_us": 266.6,
    "p99_us": 340,
    "max_us": 367.6
  }
}
```

Raw: `E03-motor.csv`

## E03-planner: planner delay 200-230

Invalid motor sample or stale planner; check zero guest target and plant deceleration.

- PASS: planner available at tick 201 (mask 2047)
- PASS: planner revoked exactly at tick 202 (max_age 2 ticks, last fresh sample 199; guest revoked at 202)
- PASS: navigation revoked with it (mask 991)
- PASS: zero guest target while navigation is unavailable (28 ticks without navigation, all with target 0)
- PASS: restored when fresh samples return (tick 230) (restored at 230)
- PASS: plant decelerates under the zero command (v 780 mm/s at 202 → 240 mm/s at 229 (window too short to stop))
- PASS: no transport errors (0)
- PASS: no policy violations (0)
- PASS: guest mask equals host shadow model every tick (0 mismatches)

```json
{
  "injection_tick": 200,
  "expected_revocation_tick": 202,
  "guest_revocation_tick": 202,
  "detection_delay_ms": 40,
  "plant_stop_tick": null,
  "velocity_at_window_end_mm_s": 240,
  "plant_stop_time_ms": null,
  "restored_tick": 230,
  "mode": "LIVE_QNX",
  "build_id": "qnx800-x86_64-0cd230b53c",
  "status": "COMPLETED",
  "ticks": 417,
  "duration_ms": 8340,
  "goal_reached": true,
  "goal_tick": 416,
  "final_distance_mm": 0,
  "revoked_ticks": 28,
  "first_revocation_tick": 202,
  "stop_duration_ms": 560,
  "policy_violations": 0,
  "transport_errors": 0,
  "shadow_mismatches": 0,
  "guest_eval": {
    "n": 417,
    "p50_us": 0.052,
    "p95_us": 0.078,
    "p99_us": 0.091,
    "max_us": 0.104
  },
  "guest_ipc_rtt": {
    "n": 417,
    "p50_us": 20.622,
    "p95_us": 25.733,
    "p99_us": 32.634,
    "max_us": 74.002
  },
  "host_link_rtt": {
    "n": 417,
    "p50_us": 178.4,
    "p95_us": 260.2,
    "p99_us": 377.6,
    "max_us": 476.8
  }
}
```

Raw: `E03-planner.csv`

## E09-battery: battery unavailable 200-240 (resource propagation)

Invalid battery sample. Expected losses come from the ontology inference (provides/consumes/requires_all closure), computed before the run.

- PASS: guest loses exactly the inferred nodes on the first faulted tick (inferred [battery, motor, drive_power, locomotion, navigation]; guest [battery, motor, drive_power, locomotion, navigation] at tick 200)
- PASS: battery available at tick 199 (mask 2047)
- PASS: battery revoked exactly at tick 200 (invalid sample; guest revoked at 200)
- PASS: locomotion revoked with it (mask 430)
- PASS: zero guest target while navigation is unavailable (40 ticks without navigation, all with target 0)
- PASS: restored when fresh samples return (tick 240) (restored at 240)
- PASS: plant decelerates under the zero command (v 780 mm/s at 200 → 0 mm/s at tick 239)
- PASS: no transport errors (0)
- PASS: no policy violations (0)
- PASS: guest mask equals host shadow model every tick (0 mismatches)

```json
{
  "injection_tick": 200,
  "expected_revocation_tick": 200,
  "guest_revocation_tick": 200,
  "detection_delay_ms": 0,
  "plant_stop_tick": 239,
  "velocity_at_window_end_mm_s": 0,
  "plant_stop_time_ms": 780,
  "restored_tick": 240,
  "inferred_lost": [
    "battery",
    "motor",
    "drive_power",
    "locomotion",
    "navigation"
  ],
  "guest_lost": [
    "battery",
    "motor",
    "drive_power",
    "locomotion",
    "navigation"
  ],
  "mode": "LIVE_QNX",
  "build_id": "qnx800-x86_64-0cd230b53c",
  "status": "COMPLETED",
  "ticks": 438,
  "duration_ms": 8760,
  "goal_reached": true,
  "goal_tick": 437,
  "final_distance_mm": 0,
  "revoked_ticks": 40,
  "first_revocation_tick": 200,
  "stop_duration_ms": 800,
  "policy_violations": 0,
  "transport_errors": 0,
  "shadow_mismatches": 0,
  "guest_eval": {
    "n": 438,
    "p50_us": 0.05,
    "p95_us": 0.078,
    "p99_us": 0.086,
    "max_us": 0.091
  },
  "guest_ipc_rtt": {
    "n": 438,
    "p50_us": 20.449,
    "p95_us": 23.541,
    "p99_us": 31.421,
    "max_us": 61.687
  },
  "host_link_rtt": {
    "n": 438,
    "p50_us": 178.8,
    "p95_us": 264.4,
    "p99_us": 335.9,
    "max_us": 843.2
  }
}
```

Raw: `E09-battery.csv`

## E09-bumper: bumper invalid 150-250 (degraded speed_limit)

Invalid bumper sample. The compiled law (ontology action speed_limit, reason 2) must cap the guest target at 300 mm/s while navigation stays available.

- PASS: inference predicts a slow-down, not a stop (speed_limit @ 300 mm/s)
- PASS: guest target = min(proposed, 300) with reason 2 on every faulted tick (100 ticks)
- PASS: navigation stays available (no controlled stop) (100/100 ticks)
- PASS: plant settles at or below 300 mm/s (max v 300 mm/s from tick 180)
- PASS: nominal command restored when the bumper returns (tick 250: target 800, reason 0)
- PASS: no transport errors (0)
- PASS: no policy violations (0)
- PASS: guest mask equals host shadow model every tick (0 mismatches)

```json
{
  "limit_mm_s": 300,
  "reason": 2,
  "max_v_in_window_mm_s": 300,
  "mode": "LIVE_QNX",
  "build_id": "qnx800-x86_64-0cd230b53c",
  "status": "COMPLETED",
  "ticks": 460,
  "duration_ms": 9200,
  "goal_reached": true,
  "goal_tick": 459,
  "final_distance_mm": 0,
  "revoked_ticks": 0,
  "first_revocation_tick": null,
  "detection_delay_ms": null,
  "stop_duration_ms": 0,
  "policy_violations": 0,
  "transport_errors": 0,
  "shadow_mismatches": 0,
  "guest_eval": {
    "n": 460,
    "p50_us": 0.051,
    "p95_us": 0.075,
    "p99_us": 0.092,
    "max_us": 0.124
  },
  "guest_ipc_rtt": {
    "n": 460,
    "p50_us": 20.965,
    "p95_us": 23.828,
    "p99_us": 32.266,
    "max_us": 38.495
  },
  "host_link_rtt": {
    "n": 460,
    "p50_us": 188.1,
    "p95_us": 320,
    "p99_us": 444.9,
    "max_us": 565.6
  }
}
```

Raw: `E09-bumper.csv`

## E04: Replay of the E02 LiDAR run

Resend the recorded E02 inputs and compare the normalized tuple (mask, target, reason, x, v) on every tick.

- PASS: replay through QNX matches (0 mismatches over 493 ticks)
- PASS: replay through the host model matches (cross-implementation) (0 mismatches over 493 ticks)

```json
{
  "source_run": "E02-lidar",
  "qnx": {
    "compared_ticks": 493,
    "mismatches": 0,
    "first_mismatch_tick": null,
    "transport_errors": 0
  },
  "host_model": {
    "compared_ticks": 493,
    "mismatches": 0,
    "first_mismatch_tick": null
  }
}
```

## E05: Fork with an earlier LiDAR repair

Resume the E02 LiDAR run from its tick-150 checkpoint with the dropout ending at 230 instead of 300; compare at the same final tick.

- PASS: fork starts at the checkpoint (first tick 150)
- PASS: fork is ahead at the common final tick (tick 412: fork 6000 mm vs parent 4728 mm)
- PASS: shorter stop (1900 ms → 500 ms)
- PASS: both reach the goal (goal tick 492 → 412)
- PASS: fork replays through QNX without mismatches (0 over 263 ticks)
- PASS: no transport errors (0)
- PASS: no policy violations (0)
- PASS: guest mask equals host shadow model every tick (0 mismatches)

```json
{
  "common_final_tick": 412,
  "parent": {
    "distance_at_common_mm": 4728,
    "stop_duration_ms": 1900,
    "revoked_ticks": 95,
    "goal_tick": 492
  },
  "fork": {
    "distance_at_common_mm": 6000,
    "stop_duration_ms": 500,
    "revoked_ticks": 25,
    "goal_tick": 412
  },
  "fork_replay_mismatches": 0
}
```

Raw: `E05-fork.csv`

## E06: Native IPC benchmark (policy_bench → aion_supervisor)

Separate no-fault loop on the guest: fresh-input STEP requests over MsgSend under a 20 ms TimerTimeout, warm-up discarded; rtt from ClockCycles around TimerTimeout+MsgSend; guest eval from the supervisor; nearest-rank percentiles; deadline miss = successful reply with rtt > 20 ms (timeouts counted separately).

- PASS: back-to-back, default priority: no timeouts, errors or wrong replies (10000 samples, 0 timeouts, 0 errors, 0 wrong, 0 deadline misses)
- PASS: back-to-back, client SCHED_FIFO 30: no timeouts, errors or wrong replies (10000 samples, 0 timeouts, 0 errors, 0 wrong, 0 deadline misses)
- PASS: paced 20 ms (closed-loop cadence), default priority: no timeouts, errors or wrong replies (3000 samples, 0 timeouts, 0 errors, 0 wrong, 0 deadline misses)

```json
{
  "b2b": {
    "label": "back-to-back, default priority",
    "env": {
      "sysname": "QNX",
      "release": "8.0.0",
      "machine": "x86pc",
      "nodename": "aion-qnx",
      "cpus": 2,
      "cycles_per_sec": 2304002000
    },
    "config": {
      "count": 10000,
      "warmup": 1000,
      "delay_us": 0,
      "sched": "default",
      "prio": 0,
      "budget_ns": 20000000,
      "timeout_ns": 20000000
    },
    "result": {
      "samples": 10000,
      "timeouts": 0,
      "errors": 0,
      "wrong_replies": 0,
      "deadline_misses": 0
    },
    "rtt": {
      "n": 10000,
      "min": 1.539,
      "p50": 1.671,
      "p95": 18.158,
      "p99": 20.381,
      "max": 90.24,
      "mean": 3.553
    },
    "eval": {
      "n": 10000,
      "min": 0.014,
      "p50": 0.016,
      "p95": 0.018,
      "p99": 0.03,
      "max": 0.164,
      "mean": 0.016
    },
    "command": "cd /tmp/aion && ./policy_bench -n 10000 -w 1000 -o /tmp/aion/e06-b2b.csv"
  },
  "b2b-fifo": {
    "label": "back-to-back, client SCHED_FIFO 30",
    "env": {
      "sysname": "QNX",
      "release": "8.0.0",
      "machine": "x86pc",
      "nodename": "aion-qnx",
      "cpus": 2,
      "cycles_per_sec": 2304002000
    },
    "config": {
      "count": 10000,
      "warmup": 1000,
      "delay_us": 0,
      "sched": "SCHED_FIFO",
      "prio": 30,
      "budget_ns": 20000000,
      "timeout_ns": 20000000
    },
    "result": {
      "samples": 10000,
      "timeouts": 0,
      "errors": 0,
      "wrong_replies": 0,
      "deadline_misses": 0
    },
    "rtt": {
      "n": 10000,
      "min": 1.522,
      "p50": 1.656,
      "p95": 18.358,
      "p99": 22.247,
      "max": 203.883,
      "mean": 3.681
    },
    "eval": {
      "n": 10000,
      "min": 0.014,
      "p50": 0.016,
      "p95": 0.018,
      "p99": 0.029,
      "max": 0.296,
      "mean": 0.016
    },
    "command": "cd /tmp/aion && ./policy_bench -n 10000 -w 1000 -p 30 -o /tmp/aion/e06-b2b-fifo.csv"
  },
  "paced": {
    "label": "paced 20 ms (closed-loop cadence), default priority",
    "env": {
      "sysname": "QNX",
      "release": "8.0.0",
      "machine": "x86pc",
      "nodename": "aion-qnx",
      "cpus": 2,
      "cycles_per_sec": 2304002000
    },
    "config": {
      "count": 3000,
      "warmup": 100,
      "delay_us": 20000,
      "sched": "default",
      "prio": 0,
      "budget_ns": 20000000,
      "timeout_ns": 20000000
    },
    "result": {
      "samples": 3000,
      "timeouts": 0,
      "errors": 0,
      "wrong_replies": 0,
      "deadline_misses": 0
    },
    "rtt": {
      "n": 3000,
      "min": 5.186,
      "p50": 21.646,
      "p95": 58.506,
      "p99": 107.308,
      "max": 479.555,
      "mean": 26.932
    },
    "eval": {
      "n": 3000,
      "min": 0.037,
      "p50": 0.152,
      "p95": 0.316,
      "p99": 0.489,
      "max": 42.656,
      "mean": 0.201
    },
    "command": "cd /tmp/aion && ./policy_bench -n 3000 -w 100 -d 20000 -o /tmp/aion/e06-paced.csv"
  }
}
```

Raw: `E06-b2b.log`, `E06-b2b.csv`, `E06-b2b-fifo.log`, `E06-b2b-fifo.csv`, `E06-paced.log`, `E06-paced.csv`

## E07-supervisor: Supervisor killed mid-run, then restarted

Paced run; `slay aion_supervisor` on the guest at tick 150, restart it at tick 400. The bridge stays up.

- PASS: guest reports the failure as an error reply (251 error ticks (GUEST_ERROR/SUPERVISOR_UNAVAILABLE), ticks 162-412)
- PASS: no stale command: zero target on every error tick (target 0, no mask accepted)
- PASS: plant decelerates while the policy is unavailable (v 780 → 0 mm/s)
- PASS: control resumes after the supervisor restarts (bridge reopens) (first OK tick after errors: 413)
- PASS: run completes (COMPLETED)

```json
{
  "kill_requested_tick": 150,
  "restart_requested_tick": 400,
  "first_error_tick": 162,
  "last_error_tick": 412,
  "error_ticks": 251,
  "mode": "LIVE_QNX",
  "build_id": "qnx800-x86_64-0cd230b53c",
  "status": "COMPLETED",
  "ticks": 649,
  "duration_ms": 12980,
  "goal_reached": true,
  "goal_tick": 648,
  "final_distance_mm": 0,
  "revoked_ticks": 251,
  "first_revocation_tick": null,
  "detection_delay_ms": null,
  "stop_duration_ms": 5020,
  "policy_violations": 0,
  "transport_errors": 251,
  "shadow_mismatches": 0,
  "guest_eval": {
    "n": 398,
    "p50_us": 0.132,
    "p95_us": 0.302,
    "p99_us": 0.539,
    "max_us": 0.866
  },
  "guest_ipc_rtt": {
    "n": 649,
    "p50_us": 8.562,
    "p95_us": 43.817,
    "p99_us": 75.487,
    "max_us": 184.76
  },
  "host_link_rtt": {
    "n": 649,
    "p50_us": 895,
    "p95_us": 1784.4,
    "p99_us": 2417.9,
    "max_us": 6456.6
  }
}
```

Raw: `E07-supervisor.csv`

## E07-bridge: Bridge killed mid-run

Paced run; `slay aion_bridge` on the guest at tick 150.

- PASS: run ends FAILED (never silently continues) (FAILED)
- PASS: last tick is DISCONNECTED with a zero command (tick 163: DISCONNECTED, target 0, connection closed by guest)
- PASS: plant frozen on the failed tick (no stale command applied) (x 2280 → 2280 mm)
- PASS: every earlier tick was a valid guest reply (163 OK ticks before the failure)

```json
{
  "action_tick": 150,
  "failed_tick": 163,
  "error_code": "connection closed by guest",
  "mode": "LIVE_QNX",
  "build_id": "qnx800-x86_64-0cd230b53c",
  "status": "FAILED",
  "ticks": 164,
  "duration_ms": 3280,
  "goal_reached": false,
  "goal_tick": null,
  "final_distance_mm": 3720,
  "revoked_ticks": 1,
  "first_revocation_tick": null,
  "detection_delay_ms": null,
  "stop_duration_ms": 0,
  "policy_violations": 0,
  "transport_errors": 1,
  "shadow_mismatches": 0,
  "guest_eval": {
    "n": 163,
    "p50_us": 0.151,
    "p95_us": 0.279,
    "p99_us": 0.473,
    "max_us": 0.491
  },
  "guest_ipc_rtt": {
    "n": 163,
    "p50_us": 11.767,
    "p95_us": 34.001,
    "p99_us": 50.626,
    "max_us": 91.353
  },
  "host_link_rtt": {
    "n": 163,
    "p50_us": 890.6,
    "p95_us": 1670,
    "p99_us": 2254.8,
    "max_us": 3225.6
  }
}
```

Raw: `E07-bridge.csv`

## E07-hostlink: Host closes the link mid-run

Paced run; the host closes the TCP link at tick 150 (simulated cable pull).

- PASS: run ends FAILED (never silently continues) (FAILED)
- PASS: last tick is DISCONNECTED with a zero command (tick 151: DISCONNECTED, target 0, closed by host)
- PASS: plant frozen on the failed tick (no stale command applied) (x 2088 → 2088 mm)
- PASS: every earlier tick was a valid guest reply (151 OK ticks before the failure)

```json
{
  "action_tick": 150,
  "failed_tick": 151,
  "error_code": "closed by host",
  "mode": "LIVE_QNX",
  "build_id": "qnx800-x86_64-0cd230b53c",
  "status": "FAILED",
  "ticks": 152,
  "duration_ms": 3040,
  "goal_reached": false,
  "goal_tick": null,
  "final_distance_mm": 3912,
  "revoked_ticks": 1,
  "first_revocation_tick": null,
  "detection_delay_ms": null,
  "stop_duration_ms": 0,
  "policy_violations": 0,
  "transport_errors": 1,
  "shadow_mismatches": 0,
  "guest_eval": {
    "n": 151,
    "p50_us": 0.143,
    "p95_us": 0.299,
    "p99_us": 0.459,
    "max_us": 0.469
  },
  "guest_ipc_rtt": {
    "n": 151,
    "p50_us": 14.421,
    "p95_us": 73.396,
    "p99_us": 289.981,
    "max_us": 692.012
  },
  "host_link_rtt": {
    "n": 151,
    "p50_us": 921.5,
    "p95_us": 1959.5,
    "p99_us": 3062.2,
    "max_us": 15135.9
  }
}
```

Raw: `E07-hostlink.csv`
