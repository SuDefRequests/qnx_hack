# AION wire contracts

These contracts are frozen. Changing any of them needs a version bump and a review by the whole team.

## 1. Host ↔ guest TCP line protocol (port 7070)

- ASCII, one message per line, terminated by `\n`. Lines are at most 4096 bytes.
- Tokens are separated by single spaces. Values are decimal integers with no leading zeros.
- There is one connection and one outstanding request at a time.
- Newest connection wins: when another host connects, the bridge closes the current connection and serves the new one. A host that died without closing its socket (its FIN or RST lost, for example behind NAT) therefore cannot block reconnects. The replaced host sees its link close and fails safe (zero command, run `FAILED`). Client sockets also use TCP keepalive.

| Direction | Line | Notes |
|---|---|---|
| host → guest | `HELLO` | First line on every connection |
| guest → host | `HELLO 1 <spec_hash> <build_id>` | `spec_hash` is 64 lowercase hex characters. `build_id` matches `[A-Za-z0-9._-]{1,64}`. The host refuses a mismatched hash. |
| host → guest | `STEP <id> <tick> <valid_mask> <last_0> … <last_{n-1}> <proposed_mm_s>` | `last_i` follows component order (alphabetical) and is `-1` if the component was never sampled. `tick` is 0..1,000,000. |
| guest → host | `OK <id> <tick> <available_mask> <target_mm_s> <reason> <eval_ns> <ipc_ns>` | `eval_ns` is measured inside the supervisor with `ClockCycles`. `ipc_ns` is the bridge's `MsgSend` round trip. |
| guest → host | `ERR <id> <code> <ipc_ns>` | The command is implicitly zero. `id` is `0` if it couldn't be parsed. |
| host → guest | `SYS` | Asks for the guest's identity |
| guest → host | `SYS <sysname> <release> <machine> <nodename>` | Fields come from the guest's `uname()` and are reduced to `[A-Za-z0-9._-]`. |
| host → guest | `QUIT` | The guest closes the connection. |

ERR codes (`runtime/include/protocol.hpp`, `engine/src/wire.ts`):

| Code | Name | Cause |
|---|---|---|
| 1 | BAD_REQUEST | Malformed line, wrong token count, value out of range |
| 2 | IPC_TIMEOUT | `MsgSend` exceeded `IPC_TIMEOUT_NS` (`TimerTimeout`) |
| 3 | IPC_ERROR | Any other `MsgSend` failure |
| 4 | SUPERVISOR_UNAVAILABLE | `name_open` failed or the supervisor died. The bridge reopens on the next request. |
| 5 | BAD_SUPERVISOR_REPLY | The reply's id, tick, mask, target or reason is inconsistent |
| 6 | UNKNOWN_COMMAND | Verb other than HELLO / STEP / SYS / QUIT |
| 7 | SPEC_MISMATCH | The bridge and supervisor were built from different specs |

How the host handles replies (`engine/src/policy.ts` `checkReply`, `host/src/qnx.ts`):

- A reply whose id or tick doesn't match, whose mask has high bits set, or whose target is out of range becomes `MALFORMED` with a zero command.
- An `OK` line that commands motion its own mask forbids is zeroed and counted as a policy violation.
- A read timeout (500 ms), a socket error or an unsolicited line closes the link. The run is then recorded as `DISCONNECTED`/`FAILED` and the plant is frozen. The host never switches silently to host-side evaluation.

## 2. Native ABI between QNX processes (`runtime/include/protocol.hpp`)

- `aion_supervisor` registers the name `aion_supervisor` with `name_attach`. `aion_bridge` connects with `name_open`.
- `MSG_STEP` (`_IO_MAX+1`): `StepRequest` → `StepReply`. Fixed-size structs, with standard layout and trivial copyability checked by `static_assert`.
- `MSG_INFO` (`_IO_MAX+2`): `InfoRequest` → `InfoReply`, carrying the spec hash, machine and node count. The bridge checks it before forwarding any step.
- The supervisor rejects a message with the wrong length, version, reserved fields or ranges using `MsgError(EINVAL)`.
- Every bridge `MsgSend` is bounded by `TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY)` with `IPC_TIMEOUT_NS` from the generated header.

## 3. Node order and masks

- Components are ordered alphabetically, then capabilities in deterministic topological order with a lexicographic tie-break. The order is recorded in `generated/graph.json` and the `enum Node` in `generated/capabilities.hpp`.
- Bit `i` of `available_mask` refers to node index `i`. Bit `i` of `valid_mask` refers to component index `i`.
- All values are integers: logical ticks of 20 ms, and speeds in mm/s.
