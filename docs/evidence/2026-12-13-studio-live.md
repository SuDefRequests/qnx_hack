# Evidence: Studio live against the QNX guest (2026-12-13)

What ran, all on this Windows 11 machine:
- the QNX 8.0 VMware guest running `aion_supervisor` and `aion_bridge`, build `qnx800-x86_64-7695b03e67` (clean, from commit 7695b03);
- `npm run serve`, the host API;
- `npm run dev:live`, Studio on 127.0.0.1:5173.

Studio was driven in headless Chrome by a throwaway puppeteer-core script, which is not committed. The script performed these steps:
1. open Overview;
2. open Compiler;
3. on Digital Twin, start a real-time LiDAR-dropout run on QNX, inject a motor dropout mid-run, and let it finish;
4. on Time Debugger, select that run and click "Replay on QNX";
5. on Experiment Lab, click "Run experiment on QNX".

The script printed what each view showed. Screenshots are in `img/`.

Caveats:
- The plant is simulated on the host. Only policy decisions come from the QNX guest.
- Timings come from a VM on a desktop host and are not hard real-time results.

## Transcript (raw)

```
boot 323 ms; messages:
   Reading the QNX runtime status…
topbar chips: [ 'QNX policy · simulated plant', 'QNX online' ]
env: [ 'SimulationActive', 'QNX targetQNX 8.0.0' ]
hero metrics: [
  '1/3Active capabilities',
  '100 msDetection delay',
  '1.9 sControlled stop',
  '493 / 493Replay ticks matched on QNX'
]
overview chips: [
  'Policy on QNX guest · build qnx800-x86_64-7695b03e67 · MsgSend p50 17.741 µs, p99 89.478 µs (VM, not hard real-time)',
  'Guest online: QNX 8.0.0 x86pc',
  'Fork keeps the same build and specification'
]
compiler chips: [ 'generated 62c9be7f2f51', 'deployed 62c9be7f2f51' ]
pipeline: [
  'Parse, validate, resolveSchema, references and cycles checked in the browser.',
  'Emit artifactscapabilities.hpp, graph.json, manifest.json, generated_tests.cpp.',
  'Build with q++The guest reports build qnx800-x86_64-7695b03e67 compiled from this spec.q++ -Vgcc_ntox86_64 -std=c++17 -Igenerated -Iruntime/include runtime/supervisor.cpp -o build/aion_supervisor',
  'Deploy to guestRunning on QNX 8.0.0 x86pc at 192.168.91.128:7070. Redeploy with scripts/qnx_start.sh --deploy; the workbench never deploys from the UI.'
]
twin live bar: [
  'Nominal aisle runLiDAR dropoutIMU staleMotor unavailablePlanner deadline Run live on QNXReal time, 20 ms per tick · QNX 8.0.0 x86pc · build qnx800-x86_64-7695b03e67'
]
live tag @4.2s: [ 'Live run #160605-69f2 · tick 215 · QNX guest' ]
stage status: [
  'Warehouse A · Aisle C-4run #160605-69f2 · LiDAR dropout · 20 ms logical stepsNavigation revoked',
  'Navigation revoked',
  ''
]
readouts: [
  'Position3.10 m',
  'Velocity580 mm/s',
  'Guest target0 mm/s',
  'Available mask01011011',
  'Tick215'
]
robot state: [
  'OperatingOnline',
  'PolicyQNX guest · qnx800-x86_64-7695b03e67',
  'Guest timingeval 255 ns · MsgSend 12.7 µs',
  'NavigationRevoked',
  'MissionAisle transport · 3.10 m of 6.00 m',
  'Progress'
]
capabilities: [ 'localization', 'navigation' ]
after inject, live tag: [ 'Live run #160605-69f2 · tick 331 · QNX guest' ]
events: [
  '00:06.000Capability restorednavigation#16',
  '00:06.000Capability restoredlocalization#15',
  '00:06.000Component availablelidar#14',
  '00:06.000Fault clearedlidar#13',
  '00:05.820Capability restoredlocomotion#12',
  '00:05.820Component availablemotor#11'
]
after finish, run select: #160605-69f2 · LiDAR dropout + 1 live fault · QNX
badge: [ 'QNX guest policy · recorded run' ]
notices dot: true
notices: [
  '9:36:15 PMRun #160605-69f2 completed · QNX guest · 493 ticks',
  '9:36:10 PMFault injected into #160605-69f2: motor dropout 241–291'
]
debugger alert: []
debugger header: [
  'Failure · controlled stop',
  'Recorded run',
  'Replay 493/493 match · QNX'
]
debugger kpis: [
  'Run#160605-69f2QNX · qnx800-x86_64-7695b03e67 · seed 42',
  'Ticks493× 20 ms9.9 s recorded',
  'Revoked95ticksfirst at tick 205',
  'Stop window1900mscontrolled stop duration',
  'Goalreached0 mm remaining'
]
policy reply: Policy replyEvaluated byaion_supervisor (QNX guest)TransportOKGuest eval205 nsMsgSend round trip19.24 µsShadow checkguest = host model
exp button: [ 'Run experiment on QNX' ]
exp badge: [ 'EXP-001 · QNX guest' ]
exp summary: [
  'Baseline#160059-9af0Faulted#160619-40f6Mitigated#160619-a5f2Fork checkpoint150Spec hash62c9be7f2f51',
  'IDEXP-001Policywarehouse_bot / navigationEnvironmentWarehouse A · simulated plantPolicyQNX guest · qnx800-x86_64-7695b03e67Robots1Step20 ms logicalRuns14 recorded'
]
exp findings: [
  '1At tick 395, the mitigated fork is 1.28 m ahead of the faulted replay.',
  '2Shorter fault window cuts the controlled-stop time by 1400 ms (1900 → 500 ms).',
  '3Detection delay is 100 ms in the faulted run: the QNX guest revokes navigation 5 ticks (20 ms each) after the lidar dropout starts.',
  '495 ticks with navigation revoked in the faulted run vs 25 in the fork.',
  'No policy violations, shadow mismatches or link errors',
  'Simulated plant · not calibrated'
]
exp errors: []
page errors: none
```

## Local mode (no host API), same Studio build

```
chips: [ 'Simulated', 'QNX offline' ]
footnotes: [ 'All values are computed locally from the recorded runs', 'Fork keeps the same build and specification' ]
twin live bar present: false badge: [ 'Simulated plant · recorded run' ]
exp badge: [ 'EXP-001 · simulated' ] errors: []
debugger: [ 'Failure · controlled stop', 'Recorded run', 'Replay 493/493 match · host model' ]
page errors: none
```

## Screenshots

- `img/2026-12-13-studio-overview.png`: Overview built from runs recorded on QNX; replay 493/493 on QNX.
- `img/2026-12-13-studio-twin-live.png`: Digital Twin following a live run at tick 215. LiDAR is past its 5-tick age limit, and the guest returned mask `01011011` with target 0 mm/s.
- `img/2026-12-13-studio-debugger.png`: Time Debugger on a live run with an injected motor fault; "Replay 493/493 match · QNX".
- `img/2026-12-13-studio-experiments.png`: Experiment Lab with the fault run and its mitigation fork both run on QNX.
