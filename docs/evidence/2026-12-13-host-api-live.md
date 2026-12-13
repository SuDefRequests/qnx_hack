# Evidence: host API against the QNX guest (2026-12-13)

What ran: `npm run serve` (`host/src/cli/serve.ts`) on Windows 11, connected to `aion_supervisor` + `aion_bridge` on the QNX 8.0 x86_64 VMware guest (192.168.91.128:7070). The bridge was rebuilt with the new `SYS` command by `scripts\build_qnx.bat` (build id `qnx800-x86_64-8fd88f1e44-dirty`: built from commit 8fd88f1 plus uncommitted `runtime/bridge.cpp` changes) and redeployed with `scripts/qnx_start.sh --deploy`.

The client was a throwaway Node script that called the HTTP routes and subscribed to `WS /telemetry` (not committed; the same flows are covered by `host/test/server.test.ts` against a fake bridge). Runs were written to a scratch directory, not `runs/`.

Environment caveat: the guest is a VM on a desktop host with Hyper-V present. The timings below come from that setup. They are not hard real-time results.

## Deploy

```
qnx_ssh: deployed 2 file(s) to 192.168.91.128:/tmp/aion
aion_supervisor: pid 1949720 attached aion_supervisor chid 1, machine warehouse_bot, spec 62c9be7f2f51, 8 nodes
aion_bridge: build qnx800-x86_64-8fd88f1e44-dirty, spec 62c9be7f2f51, listening on tcp/7070, ipc timeout 20000000 ns
```

## Server start

```
aion-host: http://127.0.0.1:8000  (spec warehouse_bot 62c9be7f2f51)
aion-host: runs in D:\Temp\claude\s\948968984490\scratchpad\live-runs (0 recorded)
aion-host: QNX guest 192.168.91.128:7070 connected: QNX 8.0.0 x86pc, build qnx800-x86_64-8fd88f1e44-dirty
```

## Run, replay, fork, live fault, stop, simulated run (raw output)

```
GET /runtime/status 200 {"connected":true,"os":"QNX 8.0.0 x86pc","spec_hash":"62c9be7f2f51f12f4c3e22790d85c17a14a43dfa2d9ce8ff28c270e1352fce6a","spec_match":true,"build_id":"qnx800-x86_64-8fd88f1e44-dirty","last_error":null,"host":"192.168.91.128","port":7070,"host_spec_hash":"62c9be7f2f51f12f4c3e22790d85c17a14a43dfa2d9ce8ff28c270e1352fce6a","checked_at":"2026-12-13T15:49:57.710Z","busy":false,"active_run_id":null}
POST /runs lidar_dropout realtime 202 {"run_id":"r20261213-155001-2a99","status":"RUNNING"}
POST /runs while busy 409 busy: run r20261213-155001-2a99 is in progress
run r20261213-155001-2a99: status=COMPLETED mode=LIVE_QNX build=qnx800-x86_64-8fd88f1e44-dirty ticks=493 goal=true revoked=95 firstRevocation=205 transportErr=0 shadowMismatch=0 violations=0 eval(guest) p50/p99=0.127/0.367us ipc p50/p99=14.838/106.844us
  wall 9958 ms for 493 ticks (expected ~9860 ms at 20 ms/tick); ws tick frames 493
  event t=205 component_unavailable lidar source=host_derived_from_guest
  event t=205 capability_revoked localization source=host_derived_from_guest
  event t=205 capability_revoked navigation source=host_derived_from_guest
  event t=205 controlled_stop navigation source=host_derived_from_guest
  event t=300 component_available lidar source=host_derived_from_guest
  event t=300 capability_restored localization source=host_derived_from_guest
  event t=300 capability_restored navigation source=host_derived_from_guest
  event t=492 goal_reached run source=host
GET events page 200 5 next 5
GET states 203..207 [[203,2936,800],[204,2952,800],[205,2967,780],[206,2982,760],[207,2996,740]]
POST replay 200 {"run_id":"r20261213-155001-2a99","compared_ticks":493,"mismatches":0,"first_mismatch_tick":null,"mismatch_ticks":[],"mode":"LIVE_QNX","build_id":"qnx800-x86_64-8fd88f1e44-dirty","transport_errors":0,"note":"all compared ticks match the normalized tuple","replayed_at":"2026-12-13T15:50:11.403Z"}
POST fork 202 {"run_id":"r20261213-155011-b6d1","status":"RUNNING","fork_tick":150,"parent_run_id":"r20261213-155001-2a99"}
fork r20261213-155011-b6d1: status=COMPLETED mode=LIVE_QNX build=qnx800-x86_64-8fd88f1e44-dirty ticks=263 goal=true revoked=25 firstRevocation=205 transportErr=0 shadowMismatch=0 violations=0 eval(guest) p50/p99=0.041/0.098us ipc p50/p99=3.787/25.013us
POST replay(fork) 200 mismatches=0 compared=263
POST faults at tick 42 202 {"node":"motor","kind":"unavailable","startTick":67,"endTick":92}
POST stop 202 {"run_id":"r20261213-155011-0436","status":"STOPPING"}
run r20261213-155011-0436: status=STOPPED mode=LIVE_QNX build=qnx800-x86_64-8fd88f1e44-dirty ticks=126 goal=false revoked=25 firstRevocation=67 transportErr=0 shadowMismatch=0 violations=0 eval(guest) p50/p99=0.144/0.328us ipc p50/p99=19.24/129.985us
  event t=67 fault_injected motor source=host
  event t=67 component_unavailable motor source=host_derived_from_guest
  event t=67 controlled_stop navigation source=host_derived_from_guest
  event t=92 fault_cleared motor source=host
  event t=92 component_available motor source=host_derived_from_guest
sim r20261213-155014-063d: status=COMPLETED mode=SIMULATED build=host-model ticks=455 goal=true revoked=57 firstRevocation=203 transportErr=0 shadowMismatch=0 violations=0 eval(host) p50/p99=2.1/11.8us ipc p50/p99=null/nullus
GET /runs 200 r20261213-155014-063d:SIMULATED:COMPLETED r20261213-155011-0436:LIVE_QNX:STOPPED r20261213-155011-b6d1:LIVE_QNX:COMPLETED r20261213-155001-2a99:LIVE_QNX:COMPLETED
ws frames by type {"status":5,"run":8,"tick":1337,"replay":2,"fault":1}
```

## Bridge killed mid-run (`slay -f aion_bridge` on the guest after ~2.5 s), then restarted

```
started r20261213-155029-fc04
slayed bridge
run r20261213-155029-fc04: status=FAILED ticks=142 transportErr=1 last={"tick":141,"transportStatus":"DISCONNECTED","targetMmS":0,"errorCode":"connection closed by guest"}
  transport_error events: t=141 {"status":"DISCONNECTED","code":"connection closed by guest","ipc_ns":null}
  plant at last 3 ticks: [[139,1912,800],[140,1928,800],[141,1928,800]]
status after kill: {"connected":false,"last_error":"connect to 192.168.91.128:7070 timed out after 1000 ms","busy":false}
--- restart runtime on guest
aion_bridge: build qnx800-x86_64-8fd88f1e44-dirty, spec 62c9be7f2f51, listening on tcp/7070, ipc timeout 20000000 ns
--- immediately:
status: {"connected":true,"os":"QNX 8.0.0 x86pc","build_id":"qnx800-x86_64-8fd88f1e44-dirty","last_error":null}
```

## Observations

- Real-time pacing: 493 ticks took 9,958 ms of wall time, against 9,860 ms nominal at 20 ms/tick. One WebSocket `tick` frame arrived per tick.
- Every live run had 0 shadow mismatches, 0 policy violations and 0 transport errors (the killed run excepted). Replay through QNX gave 0 mismatches for both the run and its fork.
- Fork from tick 150 with a 30-tick dropout in place of 100 ticks: 25 revoked ticks instead of 95. Goal reached at tick 412 (150 + 263 − 1), which matches the Step 2 `qnx:run` result.
- An injected motor fault at tick 67 was revoked by the guest on the same tick. It cleared at 92.
- MsgSend latency was higher on real-time-paced runs (p50 14.8–19.2 µs) than on the back-to-back fork run (p50 3.8 µs). One likely reason is that the guest idles for about 20 ms between steps. This has not been investigated; it is a candidate for experiment E05.
- On link loss the run ends `FAILED` at the tick where the link dropped, with a zero command and a frozen plant (x stays at 1928 mm). The host reports the link down. The next status check reconnects once the bridge is back.
