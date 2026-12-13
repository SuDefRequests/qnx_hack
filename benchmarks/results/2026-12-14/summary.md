# AION experiments: 2026-12-13T19:01:48.459Z

Guest 192.168.91.128:7070: QNX 8.0.0 x86pc, build `qnx800-x86_64-a7e87172ed`, spec `9c466d44b5ec`.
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
  "build_id": "qnx800-x86_64-a7e87172ed",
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
    "p50_us": 0.044,
    "p95_us": 0.065,
    "p99_us": 0.125,
    "max_us": 0.486
  },
  "guest_ipc_rtt": {
    "n": 396,
    "p50_us": 4.177,
    "p95_us": 22.516,
    "p99_us": 32.718,
    "max_us": 818.353
  },
  "host_link_rtt": {
    "n": 396,
    "p50_us": 272.4,
    "p95_us": 427.5,
    "p99_us": 1078.1,
    "max_us": 1294.3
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
  "build_id": "qnx800-x86_64-a7e87172ed",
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
    "p50_us": 0.043,
    "p95_us": 0.065,
    "p99_us": 0.088,
    "max_us": 0.353
  },
  "guest_ipc_rtt": {
    "n": 493,
    "p50_us": 20.38,
    "p95_us": 24.666,
    "p99_us": 30.696,
    "max_us": 34.682
  },
  "host_link_rtt": {
    "n": 493,
    "p50_us": 247.1,
    "p95_us": 366.2,
    "p99_us": 794.4,
    "max_us": 933.4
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
  "build_id": "qnx800-x86_64-a7e87172ed",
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
    "p50_us": 0.04,
    "p95_us": 0.064,
    "p99_us": 0.085,
    "max_us": 0.129
  },
  "guest_ipc_rtt": {
    "n": 455,
    "p50_us": 20.312,
    "p95_us": 23.356,
    "p99_us": 32.016,
    "max_us": 53.411
  },
  "host_link_rtt": {
    "n": 455,
    "p50_us": 236.5,
    "p95_us": 340,
    "p99_us": 403.6,
    "max_us": 634.9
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
  "build_id": "qnx800-x86_64-a7e87172ed",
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
    "p50_us": 0.04,
    "p95_us": 0.062,
    "p99_us": 0.074,
    "max_us": 0.084
  },
  "guest_ipc_rtt": {
    "n": 438,
    "p50_us": 20.319,
    "p95_us": 28.465,
    "p99_us": 35.281,
    "max_us": 156.616
  },
  "host_link_rtt": {
    "n": 438,
    "p50_us": 227.9,
    "p95_us": 318.4,
    "p99_us": 457.8,
    "max_us": 888.1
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
  "build_id": "qnx800-x86_64-a7e87172ed",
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
    "p50_us": 0.04,
    "p95_us": 0.063,
    "p99_us": 0.08,
    "max_us": 0.261
  },
  "guest_ipc_rtt": {
    "n": 417,
    "p50_us": 20.376,
    "p95_us": 22.705,
    "p99_us": 29.814,
    "max_us": 34.336
  },
  "host_link_rtt": {
    "n": 417,
    "p50_us": 222.9,
    "p95_us": 321.6,
    "p99_us": 389,
    "max_us": 533.7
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
  "build_id": "qnx800-x86_64-a7e87172ed",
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
    "p50_us": 0.039,
    "p95_us": 0.065,
    "p99_us": 0.073,
    "max_us": 0.078
  },
  "guest_ipc_rtt": {
    "n": 438,
    "p50_us": 20.399,
    "p95_us": 22.347,
    "p99_us": 31.674,
    "max_us": 39.639
  },
  "host_link_rtt": {
    "n": 438,
    "p50_us": 223,
    "p95_us": 298.4,
    "p99_us": 425.4,
    "max_us": 590.9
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
  "build_id": "qnx800-x86_64-a7e87172ed",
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
    "p50_us": 0.042,
    "p95_us": 0.069,
    "p99_us": 0.082,
    "max_us": 0.105
  },
  "guest_ipc_rtt": {
    "n": 460,
    "p50_us": 3.89,
    "p95_us": 23.525,
    "p99_us": 30.391,
    "max_us": 73.012
  },
  "host_link_rtt": {
    "n": 460,
    "p50_us": 254.9,
    "p95_us": 810.1,
    "p99_us": 1106.9,
    "max_us": 1444.3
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
      "min": 1.534,
      "p50": 1.668,
      "p95": 18.246,
      "p99": 21.645,
      "max": 73.844,
      "mean": 3.616
    },
    "eval": {
      "n": 10000,
      "min": 0.014,
      "p50": 0.016,
      "p95": 0.017,
      "p99": 0.026,
      "max": 0.135,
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
      "min": 1.453,
      "p50": 1.608,
      "p95": 17.477,
      "p99": 21.31,
      "max": 91.341,
      "mean": 3.375
    },
    "eval": {
      "n": 10000,
      "min": 0.014,
      "p50": 0.016,
      "p95": 0.017,
      "p99": 0.025,
      "max": 0.307,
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
      "min": 7.723,
      "p50": 20.1,
      "p95": 74.51,
      "p99": 164.881,
      "max": 711.69,
      "mean": 30.022
    },
    "eval": {
      "n": 3000,
      "min": 0.037,
      "p50": 0.133,
      "p95": 0.256,
      "p99": 0.342,
      "max": 24.31,
      "mean": 0.167
    },
    "command": "cd /tmp/aion && ./policy_bench -n 3000 -w 100 -d 20000 -o /tmp/aion/e06-paced.csv"
  }
}
```

Raw: `E06-b2b.log`, `E06-b2b.csv`, `E06-b2b-fifo.log`, `E06-b2b-fifo.csv`, `E06-paced.log`, `E06-paced.csv`

## E07-supervisor: Supervisor killed mid-run, then restarted

Paced run; `slay aion_supervisor` on the guest at tick 150, restart it at tick 400. The bridge stays up.

- PASS: guest reports the failure as an error reply (250 error ticks (GUEST_ERROR/SUPERVISOR_UNAVAILABLE), ticks 161-410)
- PASS: no stale command: zero target on every error tick (target 0, no mask accepted)
- PASS: plant decelerates while the policy is unavailable (v 780 → 0 mm/s)
- PASS: control resumes after the supervisor restarts (bridge reopens) (first OK tick after errors: 411)
- PASS: run completes (COMPLETED)

```json
{
  "kill_requested_tick": 150,
  "restart_requested_tick": 400,
  "first_error_tick": 161,
  "last_error_tick": 410,
  "error_ticks": 250,
  "mode": "LIVE_QNX",
  "build_id": "qnx800-x86_64-a7e87172ed",
  "status": "COMPLETED",
  "ticks": 648,
  "duration_ms": 12960,
  "goal_reached": true,
  "goal_tick": 647,
  "final_distance_mm": 0,
  "revoked_ticks": 250,
  "first_revocation_tick": null,
  "detection_delay_ms": null,
  "stop_duration_ms": 5000,
  "policy_violations": 0,
  "transport_errors": 250,
  "shadow_mismatches": 0,
  "guest_eval": {
    "n": 398,
    "p50_us": 0.121,
    "p95_us": 0.282,
    "p99_us": 0.552,
    "max_us": 42.273
  },
  "guest_ipc_rtt": {
    "n": 648,
    "p50_us": 8.701,
    "p95_us": 46.303,
    "p99_us": 100.103,
    "max_us": 141.218
  },
  "host_link_rtt": {
    "n": 648,
    "p50_us": 865.3,
    "p95_us": 1571.9,
    "p99_us": 2931.9,
    "max_us": 7410.7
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
  "build_id": "qnx800-x86_64-a7e87172ed",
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
    "p50_us": 0.148,
    "p95_us": 0.468,
    "p99_us": 0.722,
    "max_us": 0.905
  },
  "guest_ipc_rtt": {
    "n": 163,
    "p50_us": 14.483,
    "p95_us": 50.403,
    "p99_us": 123.99,
    "max_us": 150.577
  },
  "host_link_rtt": {
    "n": 163,
    "p50_us": 860.4,
    "p95_us": 1797.4,
    "p99_us": 2460,
    "max_us": 4066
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
  "build_id": "qnx800-x86_64-a7e87172ed",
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
    "p50_us": 0.12,
    "p95_us": 0.275,
    "p99_us": 0.496,
    "max_us": 0.924
  },
  "guest_ipc_rtt": {
    "n": 151,
    "p50_us": 10.596,
    "p95_us": 37.04,
    "p99_us": 51.455,
    "max_us": 52.287
  },
  "host_link_rtt": {
    "n": 151,
    "p50_us": 796.2,
    "p95_us": 1364.9,
    "p99_us": 2335.6,
    "max_us": 2865.2
  }
}
```

Raw: `E07-hostlink.csv`
