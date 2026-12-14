# AION wire contracts

These contracts are frozen. Changing any of them needs a version bump and a review by the whole team.

**Current version: 2** (2026-12-14). Version 2 came with the ontology-first knowledge graph (`ontology/aion-core.yaml`). What changed from version 1:

- `HELLO` and the native `StepRequest`/`InfoRequest` carry version `2`. A version 1 peer is refused.
- Node order now includes resources (section 3).
- `reason` is no longer a fixed enum in `protocol.hpp`. Each value is an ontology action, and the generated `enum Reason` in `capabilities.hpp` numbers them (section 4).
- The bridge and the host also check that a reply is *consistent* with the compiled rules, not just in range (`reply_consistent`, `checkReply`).

> The version bump was made during the ontology work and still needs the team review this file asks for.

## 1. Host ↔ guest TCP line protocol (port 7070)

- ASCII, one message per line, terminated by `\n`. Lines are at most 4096 bytes.
- Tokens are separated by single spaces. Values are decimal integers with no leading zeros.
- There is one connection and one outstanding request at a time.
- Newest connection wins: when another host connects, the bridge closes the current connection and serves the new one. A host that died without closing its socket (its FIN or RST lost, for example behind NAT) therefore cannot block reconnects. The replaced host sees its link close and fails safe (zero command, run `FAILED`). Client sockets also use TCP keepalive.

| Direction | Line | Notes |
|---|---|---|
| host → guest | `HELLO` | First line on every connection |
| guest → host | `HELLO 2 <spec_hash> <build_id>` | `spec_hash` is 64 lowercase hex characters. `build_id` matches `[A-Za-z0-9._-]{1,64}`. The host refuses a mismatched hash. |
| host → guest | `STEP <id> <tick> <valid_mask> <last_0> … <last_{n-1}> <proposed_mm_s>` | `last_i` follows component order (alphabetical) and is `-1` if the component was never sampled. `tick` is 0..1,000,000. |
| guest → host | `OK <id> <tick> <available_mask> <target_mm_s> <reason> <eval_ns> <ipc_ns>` | `reason` is 0..15 on the wire (see section 4). `eval_ns` is measured inside the supervisor with `ClockCycles`. `ipc_ns` is the bridge's `MsgSend` round trip. |
| guest → host | `ERR <id> <code> <ipc_ns>` | The command is implicitly zero. `id` is `0` if it couldn't be parsed. |
| host → guest | `SYS` | Asks for the guest's identity |
| guest → host | `SYS <sysname> <release> <machine> <nodename>` | Fields come from the guest's `uname()` and are reduced to `[A-Za-z0-9._-]`. |
| host → guest | `QUIT` | The guest closes the connection. |
| host → guest | `STALL` / `RESUME` | Fault injection, accepted only by a bridge started with `-F` (otherwise `ERR 0 6 0`). |
| guest → host | `STALLED <pid>` / `RESUMED <pid>` | The supervisor (pid) now withholds / again sends its STEP replies. `ERR 0 4 0` if no supervisor is reachable. |

ERR codes (`runtime/include/protocol.hpp`, `engine/src/wire.ts`):

| Code | Name | Cause |
|---|---|---|
| 1 | BAD_REQUEST | Malformed line, wrong token count, value out of range |
| 2 | IPC_TIMEOUT | `MsgSend` exceeded `IPC_TIMEOUT_NS` (`TimerTimeout`) |
| 3 | IPC_ERROR | Any other `MsgSend` failure |
| 4 | SUPERVISOR_UNAVAILABLE | `name_open` failed or the supervisor died. The bridge reopens on the next request. |
| 5 | BAD_SUPERVISOR_REPLY | The reply's id or tick doesn't match, or `aion::reply_consistent` rejects its mask, target or reason |
| 6 | UNKNOWN_COMMAND | Verb other than HELLO / STEP / SYS / QUIT (or STALL / RESUME without `-F`) |
| 7 | SPEC_MISMATCH | The bridge and supervisor were built from different specs |

### Fleet: one bridge port per machine

Every machine of `specifications/fleet.yaml` runs its own `aion_supervisor -n <channel>` and `aion_bridge -P <port> -n <channel>` on the target (`scripts/qnx_start.sh`): warehouse_bot on 7070 with the default channel `aion_supervisor`, arm_cell 7071, field_rover 7072, quadcopter 7073. Each bridge checks at HELLO that its supervisor runs the same spec hash, so two machines can never be crossed.

### IPC stall (`STALL` / `RESUME`)

`STALL` makes the bridge send `SIGUSR1` to the supervisor, which then withholds its STEP replies. The bridge's `MsgSend` runs into its `TimerTimeout` bound (`IPC_TIMEOUT_NS`). Because `name_attach` channels are created with `_NTO_CHF_UNBLOCK`, the kernel then sends the supervisor an `_PULSE_CODE_UNBLOCK` pulse instead of unblocking the bridge on its own. The supervisor answers the pulse with `MsgError(rcvid, ETIMEDOUT)`, and the bridge returns `ERR <id> 2 <ipc_ns>`. `RESUME` (`SIGUSR2`) ends the stall and releases anything still withheld. A stall never outlives the host connection that asked for it: the bridge resumes the supervisor when that client disconnects.

Observed on QNX 8.0 (2026-12-14): the first implementation `SIGSTOP`ped the supervisor. A stopped server cannot answer the unblock pulse, so the bridge stayed REPLY-blocked past its 20 ms bound. The host then hit its 500 ms read timeout, applied zero, and recorded the run `FAILED`/`DISCONNECTED`. A `TimerTimeout` on a `_NTO_CHF_UNBLOCK` channel is therefore only as bounded as the server's unblock handling. With the handshake above, measured timeouts were 20.6–22.6 ms.

How the host handles replies (`engine/src/policy.ts` `checkReply`, `host/src/qnx.ts`):

- A reply whose id or tick doesn't match, whose mask has high bits set, or whose target is out of range becomes `MALFORMED` with a zero command.
- A reply with an unknown reason (`bad_reason`), or a mask that contradicts the compiled rules (`mask_inconsistent`), also becomes `MALFORMED`. An example of a contradiction is `navigation` set while `planner` is clear.
- The host recomputes the command from the reply's own mask with the compiled command law (`commandFor`).
  - A reply that commands more than the law allows is zeroed, given the on-loss reason, and counted as a policy violation.
  - A lower target, or a different reason, is also counted as a violation, but the lower target is kept.
- A read timeout (500 ms), a socket error or an unsolicited line closes the link. The run is then recorded as `DISCONNECTED`/`FAILED` and the plant is frozen. The host never switches silently to host-side evaluation.

## 2. Native ABI between QNX processes (`runtime/include/protocol.hpp`)

- `aion_supervisor` registers the name `aion_supervisor` with `name_attach`. `aion_bridge` connects with `name_open`.
- `MSG_STEP` (`_IO_MAX+1`): `StepRequest` → `StepReply`. Fixed-size structs, with standard layout and trivial copyability checked by `static_assert`.
- `MSG_INFO` (`_IO_MAX+2`): `InfoRequest` → `InfoReply`, carrying the spec hash, machine and node count. The bridge checks it before forwarding any step.
- The supervisor rejects a message with the wrong length, version, reserved fields or ranges using `MsgError(EINVAL)`.
- Every bridge `MsgSend` is bounded by `TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY)` with `IPC_TIMEOUT_NS` from the generated header.

## 3. Node order and masks

- The order is:
  1. components, alphabetically;
  2. resources, alphabetically;
  3. capabilities, in deterministic topological order with a lexicographic tie-break.

  The order is recorded in `generated/graph.json` and the `enum Node` in `generated/capabilities.hpp`. For `warehouse_bot` it is: battery, bumper, imu, lidar, motor, planner, drive_power, collision_guard, localization, locomotion, navigation (11 bits).
- Bit `i` of `available_mask` refers to node index `i`. Bit `i` of `valid_mask` refers to component index `i`.
- All values are integers: logical ticks of 20 ms, and speeds in mm/s.

## 4. Reason codes

Reasons are the `actions` of the ontology (`ontology/aion-core.yaml`). MORPHEUS emits them as `enum Reason` and `REASON_MAX` in `capabilities.hpp`.

| Code | Action | Command |
|---|---|---|
| 0 | `nominal` | target = min(proposed, max_speed_mm_s) |
| 1 | `zero_velocity_target` | target = 0 (the control gate `control.requires` is lost) |
| 2 | `speed_limit` | target = min(proposed, `speed_limit_mm_s`) while a `control.degraded` capability is lost |

When the gate is lost, the `on_loss` action wins. Otherwise every active degraded rule caps the target, and the lowest cap names the reason.
