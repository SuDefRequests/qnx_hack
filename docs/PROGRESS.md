# AION progress

Branch `feat/studio-dev`. Updated 2026-12-13, 21:15 IST.

## Completed

**Step 1: shared engine and policy boundary**
- `engine/` (`@aion/engine`, npm workspace) now holds the compiler, policy model, wire codec, simulator, trace, checkpoints, replay and fork. Studio imports it as `@aion/engine`; the host orchestrator will import the same code, so replay cannot drift between two implementations.
- Policy evaluation is behind `PolicyBackend` (`engine/src/policy.ts`):
  - `LocalPolicy` is the host model, labelled `SIMULATED`.
  - The QNX bridge backend (Step 3) plugs into the same `simulateRunAsync` / `replayRunAsync` loop.
- Capability events are derived from the **returned mask** (`decodeMask`), not from a local re-evaluation. They are labelled `host_derived_from_guest` in live mode and `host` in simulation.
- Host-side reply acceptance (`checkReply`):
  - rejects a reply with the wrong id or tick, a mask with high bits set, or a target out of range;
  - zeroes and counts a command that its own mask forbids;
  - on link loss, freezes the plant and fails the run.
- Shadow evaluator: in live mode every guest mask is compared with the host model (`shadowMismatches`).
- Wire codec for `HELLO/STEP/OK/ERR/QUIT` (`engine/src/wire.ts`) with strict parsing and ERR codes 1–6.
- Fixed forks: they now resume from the true pre-step state (`preStepState`, `forkOptions`). Previously the checkpoint tick was simulated twice.
- Fixed replay of forks: it now uses the recorded initial speed and command (`meta.initialVMmS`, `meta.initialTargetMmS`).
- IPC/eval metrics are `null` when not measured. Nothing is reported as `0 µs`.
- Compiler CLI: `npm run compile:spec` writes `generated/`; `npm run check:generated` fails if `generated/` is stale.
- The generated header adds `MACHINE`, `STEP_MS`, `NCAP`, `NODE_NAMES`, `CONTROL_NODE`, `available_mask()` and a `static_assert`.
- `generated_tests.cpp` is now a 26-case truth table. Its expected masks are computed by the host model, so running it on QNX checks the compiled policy against the spec.
- `specifications/warehouse_bot.yaml` is the canonical spec. Root `.gitignore` excludes the SDK, VM images and runs; `.gitattributes` enforces LF line endings.

## Tests

| Check | Result |
|---|---|
| `npm test`: engine, 28 tests (compiler, 4 fault scenarios at exact ticks, goal stop, fork from pre-step state, fork replay, replay divergence, async/QNX-path equivalence, link loss, unsafe command, shadow mismatch, reply validation, wire codec, generated artifacts, spec sync) | **pass** |
| `npm run typecheck` (strict) | **pass** |
| `npm run build` (Studio `tsc -b` + Vite) | **pass** |
| `npm run check:generated` | **pass** |
| `generated_tests.cpp` built with host g++ 6.3 `-Wall -Wextra -Werror` | **26/26 pass**. Rule tampering detected (22/26). Host only, **not QNX evidence**. |
| Studio lint | 9 warnings that already existed in `TimeDebugger.tsx` (hook deps) |

**QNX target and first native execution** ([evidence](evidence/2026-12-13-first-qnx-run.md))
- QNX SDP 8.0 (Build 141) is installed at `D:\QNXHACKS`. The q++ / GCC 12.2.0 `gcc_ntox86_64` toolchain works.
- QNX 8.0 x86_64 VMware target built with `mkqnximage` in `D:\qnx-vm\aion`, at NAT IP `192.168.91.128`. SSH root login uses `~/.ssh/aion_qnx_ed25519`.
- `scripts/build_qnx.bat` cross-compiles everything; `scripts/qnx_ssh.sh deploy|run` copies files to and runs commands on the target.
- On QNX: `policy_tests` 26/26 pass. `ipc_smoke` gives `reply=42` between two processes. 10,000 `MsgSend` round trips under a 20 ms `TimerTimeout` had 0 errors: p50 1.58 µs, p95 16.92 µs, p99 18.77 µs, max 478 µs (observed in a VM).

## Not done yet

- **Step 2, QNX runtime:** `runtime/include/protocol.hpp`, `supervisor.cpp`, `bridge.cpp`. The toolchain, target and deploy scripts are ready.
- **Step 3, host orchestrator:** HTTP + WebSocket API, the QNX TCP backend, JSONL run storage.
- **Step 4, Studio live:** views read runs through the client; telemetry; disconnected and hash-mismatch states.
- **Steps 5–6:** experiments E01–E08, benchmarks, LICENSE (team to confirm Apache-2.0), README, video, Devpost.

## Blockers

- None for QNX. Note: C: has only about 3.5 GB free.

## Target notes

- Start the VM: `D:\vm\virtualvox\vmrun.exe -T ws start D:\qnx-vm\aion\local\vmware_files\vmware.vmx gui`. Allow about 1 minute for boot and DHCP.
- If `mkqnximage` regenerates the image, set `vhv.enable = "FALSE"` in `vmware.vmx` again. Hyper-V blocks nested VT-x.
- Windows' built-in `ssh.exe` fails with "Corrupted MAC on input" unless the cipher and MAC are pinned. Use Git's `/usr/bin/ssh` (the scripts do).

## Unverified assumptions

- Port 7070 on the guest is reachable from the host. SSH over the same VMware NAT network already works, but 7070 hasn't been tested yet.
- Verified: `name_attach` is permitted in this image (`--secpol` is off by default).

## Next task

Write `runtime/include/protocol.hpp`, `runtime/supervisor.cpp` and `runtime/bridge.cpp` against `generated/capabilities.hpp` and `engine/src/wire.ts`. Build them with `scripts/build_qnx.bat` and test STEP round trips from the host to `192.168.91.128:7070`.
