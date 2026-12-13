# Evidence: first native execution on QNX 8.0 (2026-12-13)

Raw transcript of the first AION binaries built with q++ and executed on a QNX 8.0 target. Values are copied from terminal output, not edited.

## Environment

| Item | Value |
|---|---|
| Host | Windows 11 Home (10.0.26300), Intel i7-13700HX, 16 GB RAM, Hyper-V active |
| SDK | QNX SDP 8.0, Build 141 (`com.qnx.qnx800/8.0.0.00141T202311271501L`) |
| Compiler | `q++ -Vgcc_ntox86_64` (GCC 12.2.0), flags `-std=c++17 -D_QNX_SOURCE -Wall -Wextra -O2` |
| Target image | Built with SDP `mkqnximage --type=vmware --arch=x86_64 --cpu=2 --ram=2G --ip=dhcp` |
| Hypervisor | VMware Workstation 26.0.1 (build 25688693) on the Windows hypervisor. `vhv.enable` set to `FALSE` because nested VT-x is unavailable under Hyper-V. |
| Target | `QNX aion-qnx 8.0.0 2026/10/30-09:10:05EDT x86pc x86_64`, 2 vCPU, 2047 MB, NAT `192.168.91.128` |

## Commands

```
scripts\build_qnx.bat                       # host: cross-compile
scripts/qnx_ssh.sh deploy build/hello build/ipc_smoke build/policy_tests
```

## Transcript (target, via ssh)

```
== uname
QNX aion-qnx 8.0.0 2026/10/30-09:10:05EDT x86pc x86_64
== policy_tests (generated from warehouse_bot spec)
aion policy tests: 26/26 passed, machine warehouse_bot, spec 62c9be7f2f51
exit=0
== ipc_smoke
server: attached aion_smoke chid=1 pid=868378
reply=42
samples=1 errors=0 mismatches=0 timeout_ns=20000000
rtt_us p50=5.32 p95=5.32 p99=5.32 max=5.32
exit=0
== ipc_smoke 10000 round trips
samples=10000 errors=0 mismatches=0 timeout_ns=20000000
rtt_us p50=1.58 p95=16.92 p99=18.77 max=478.00
exit=0
server stopped
```

The first program also ran: `/tmp/hello` printed `AION QNX: QNX 8.0.0 x86pc`.

## What this shows

- `generated/generated_tests.cpp` and `capabilities.hpp`, produced by `aionc` from `specifications/warehouse_bot.yaml` (spec `62c9be7f…`), compile with q++. On QNX the policy matches all 26 expected masks computed by the host model.
- Two separate QNX processes communicate through native message passing: `name_attach`, `name_open`, `MsgSend`, `MsgReceive` and `MsgReply`. Every send is bounded by `TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY)` at 20 ms.

## Measurement notes

- RTT is measured in the client with `clock_gettime(CLOCK_MONOTONIC)`, from before `TimerTimeout` until `MsgSend` returns. Percentiles are nearest-rank over 10,000 consecutive requests, with no warm-up discarded and an unloaded guest.
- These are **observed** values in a VMware guest running on Hyper-V. They are not a worst-case bound and say nothing about physical hardware. The 478 µs maximum is a single outlier, consistent with host scheduling of the virtual CPU.
