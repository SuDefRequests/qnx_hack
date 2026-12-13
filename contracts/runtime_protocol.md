# Runtime protocol (v1)

Two hops. The host never talks to the supervisor directly.

```
FastAPI host ──TCP/ASCII :7070──▶ aion_bridge (QNX) ──MsgSend──▶ aion_supervisor (QNX, name "aion_supervisor")
```

Sources of truth: `runtime/include/wire.hpp` (guest), `backend/app/runtime/wire.py` (host),
`runtime/include/protocol.hpp` (native ABI).

## 1. Host ↔ bridge: newline-delimited ASCII over TCP

| Direction | Line |
|---|---|
| host → guest | `HELLO` |
| guest → host | `HELLO 1 <spec_hash:64 hex> <build_id>` |
| host → guest | `STEP <id> <tick> <valid_mask> <last_0> … <last_{N-1}> <proposed_mm_s>` |
| guest → host | `OK <id> <tick> <available_mask> <target_mm_s> <reason> <eval_ns> <ipc_ns>` |
| guest → host | `ERR <id> <code> <ipc_ns>` |
| host → guest | `QUIT` |

Rules:

- One request, one reply, in order. Lines are at most 4096 bytes including `\n`. Longer lines get `ERR … OVERSIZE`, then the bridge closes the connection.
- Integers are decimal with no leading zeros (except `0`). `<id>` is greater than 0 and strictly increasing per connection. `<tick>` is in 0 to 2^40. `last_i` is -1 if component `i` has never been sampled. `proposed_mm_s` is at least 0.
- There are exactly `NCOMP` `last_i` fields, in generated `enum Node` order: components alphabetically, then capabilities in topological order.
- `HELLO` is required after connecting. The host refuses LIVE_QNX execution unless `spec_hash` equals the current compiled hash and `build_id` equals the recorded build.
- The host validates every reply strictly: matching id and tick, `available_mask` within the node count, `0 ≤ target_mm_s ≤ max_speed`, and a known reason. Any deviation, a timeout (1 s connect, 0.5 s read), or a closed socket is a **transport error**:
  - The command for that tick is not authorized (target 0).
  - The connection is poisoned.
  - The run ends `FAILED` with a `transport_error` event.
- LIVE_QNX never falls back to the Python evaluator.
- `eval_ns` is the guest's policy evaluation time (`CLOCK_MONOTONIC`). `ipc_ns` is the bridge's MsgSend round-trip. Both are guest-measured and appear in metrics only for LIVE_QNX runs. SIMULATED runs report them as `null`.

`reason`: `0` = authorized, `1` = required capability unavailable.

Error codes (`ERR <code>`):

| Code | Name | Code | Name |
|---|---|---|---|
| 1 | MALFORMED | 9 | SUPERVISOR_UNAVAILABLE |
| 2 | BAD_VERSION | 10 | OVERSIZE |
| 3 | BAD_REQUEST_ID | 11 | OUT_OF_ORDER |
| 4 | BAD_TICK | 12 | REPLY_MISMATCH |
| 5 | BAD_MASK | 13 | BAD_COMPONENT_COUNT |
| 6 | BAD_SPEED | 14 | RESERVED_NONZERO |
| 7 | IPC_TIMEOUT | 15 | BUILD_MISMATCH |
| 8 | IPC_ERROR | | |

## 2. Bridge ↔ supervisor: QNX native messages

The supervisor calls `name_attach("aion_supervisor")` and loops on `MsgReceive`. It ignores pulses, answers `_IO_CONNECT` with `EOK`, and rejects messages whose `srcmsglen` is not the exact struct size. The bridge calls `name_open` and arms `TimerTimeout` with the spec's `ipc_timeout_ms` before every `MsgSend`.

| Message | Type | Size (bytes) |
|---|---|---|
| `Request` (STEP) | `0x4A01` | 304 (`last_tick` at offset 32) |
| `Reply` | `0x4A81` | 64 |
| `HelloRequest` | `0x4A02` | 8 |
| `HelloReply` | `0x4A82` | 136 |

All structs are standard-layout and trivially copyable, and `static_assert`s pin their sizes. Reserved fields must be zero.

## 3. Policy semantics (shared by generated C++ and the Python reference)

- Component `i` is available when `valid_i && 0 ≤ last_i ≤ tick && tick − last_i ≤ max_age_ticks_i`.
- A capability is available when every `all_of` dependency is available and, if `any_of` is present, at least one `any_of` dependency is available.
- `target_mm_s = min(proposed_mm_s, max_speed_mm_s)` when `control.requires` is available, otherwise `0` (`zero_velocity_target`).

The generated `generated_tests.cpp` checks the C++ against expected values computed by the Python oracle.

## Security

The bridge binds the address passed with `-b`. Keep it on a private host-only or NAT network and never forward 7070 publicly. The protocol has no authentication: it carries no secrets and only returns policy decisions.
