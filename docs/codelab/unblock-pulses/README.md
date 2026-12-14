# Codelab: client timeouts that really time out on QNX 8.0

**What you'll learn.** Why a `TimerTimeout` on `MsgSend` can fail to unblock the client when the server is stuck, and the few lines a server needs so that a client's deadline holds: `_NTO_CHF_UNBLOCK`, `_PULSE_CODE_UNBLOCK` and `MsgError(ETIMEDOUT)`.

**Time:** about 20 minutes. **You need:** QNX SDP 8.0 (free through QNX Everywhere), and a QNX 8.0 target you can reach over SSH: QEMU, a VM, or a board. We used an x86_64 VMware image made with `mkqnximage`.

**Why this matters.** A supervisor, a sensor server or any resource manager is a QNX message-passing server. Clients often protect themselves with a deadline: "if the server doesn't answer in 20 ms, treat it as failed and go safe." We built such a client for a robot safety supervisor ([AION](../../../README.md)). When we tested a stuck server, the client sat blocked for as long as the server was stuck, 20 ms deadline or not. This codelab reproduces that in one small program and fixes it.

## 1. The rule you might not know

When a client calls `MsgSend()`, it goes through two blocked states:

1. **SEND-blocked:** the server hasn't received the message yet.
2. **REPLY-blocked:** the server has received it and hasn't replied yet.

A `TimerTimeout(..., _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY, ...)` before `MsgSend()` bounds both states. However, if the server's channel was created with **`_NTO_CHF_UNBLOCK`**, the kernel doesn't release a REPLY-blocked client on its own. It sends the server a **`_PULSE_CODE_UNBLOCK`** pulse, whose `value.sival_int` is the client's `rcvid`, and the client stays blocked until the server replies or calls `MsgError()`.

Why would a server want that? Because it may have started work for that client (for example, written to hardware) and must clean up before the client walks away.

`name_attach()`, the usual way to publish a server, creates its channel with `_NTO_CHF_UNBLOCK` set. So **any `name_attach` server that gets stuck, or simply ignores pulses, can hold its clients past their deadlines.**

## 2. The demo program

[`stall_demo.cpp`](stall_demo.cpp) is about 160 lines with no dependencies beyond the SDP:

- A **server thread** publishes `codelab_stall` with `name_attach()`. It plays a stuck server: it holds every request for 500 ms. While holding a request it keeps calling `MsgReceive()`, so it notices the unblock pulse.
- The **main thread** is the client. It sends three requests, each bounded by a 20 ms `TimerTimeout` on SEND and REPLY.
- One switch changes how the server treats the unblock pulse:

```cpp
if (msg.pulse.code == _PULSE_CODE_UNBLOCK && msg.pulse.value.sival_int == pending) {
    if (g_handle_unblock) {
        MsgError(pending, ETIMEDOUT);   // let the client go, with the error it asked for
        return;
    }
    // naive mode: ignore it; the client stays REPLY-blocked
}
```

Build it on the host and copy it to the target:

```bash
q++ -Vgcc_ntox86_64 -std=c++17 -D_QNX_SOURCE -Wall -O2 stall_demo.cpp -o stall_demo
scp stall_demo root@<target>:/tmp/
```

Use `-Vgcc_ntoaarch64le` for a Raspberry Pi 5 or another ARM64 target. `-D_QNX_SOURCE` exposes `CLOCK_MONOTONIC` under strict `-std=c++17`.

## 3. Run it naive: the deadline doesn't hold

Output on our QNX 8.0.0 x86_64 VM (14 Dec 2026):

```
# /tmp/stall_demo naive
mode naive: client timeout 20 ms, server stuck 500 ms per request
  server: unblock pulse for request 1 ignored
  server: replied to request 1 after 500 ms
client: request 1 -> reply after 501.37 ms
  server: unblock pulse for request 2 ignored
  server: replied to request 2 after 500 ms
client: request 2 -> reply after 500.81 ms
  server: unblock pulse for request 3 ignored
  server: replied to request 3 after 500 ms
client: request 3 -> reply after 501.23 ms
```

Every request should have failed at 20 ms. Each one came back only when the server finished, about 500 ms later, as a normal reply. The kernel did its part: the server was told, by the unblock pulse, as soon as the 20 ms were up. Then it ignored the pulse.

## 4. Run it with the fix: the deadline holds

```
# /tmp/stall_demo unblock
mode unblock: client timeout 20 ms, server stuck 500 ms per request
  server: unblock pulse for request 1 -> MsgError(ETIMEDOUT)
client: request 1 -> Connection timed out after 21.27 ms
  server: unblock pulse for request 2 -> MsgError(ETIMEDOUT)
client: request 2 -> Connection timed out after 20.84 ms
  server: unblock pulse for request 3 -> MsgError(ETIMEDOUT)
client: request 3 -> Connection timed out after 21.39 ms
```

"Connection timed out" is `strerror(ETIMEDOUT)`.

The client now gets `ETIMEDOUT` shortly after its 20 ms deadline. The server learns that the client has gone, at the moment it goes, and can release whatever it held for that request.

## 5. Making it production-grade

What we did in AION's supervisor ([`runtime/supervisor.cpp`](../../../runtime/supervisor.cpp)):

- **Never block the receive loop on one request.** A server that sleeps or spins inside a handler can't see the pulse. Keep pending `rcvid`s in a small table and return to `MsgReceive()`. The supervisor's `Withheld` table holds 16 slots.
- **Match the pulse to the request:** `pulse.value.sival_int` is the blocked client's `rcvid`. Only `MsgError()` requests that you still hold.
- **Release everything when the stall ends.** Requests still pending when the server recovers get `MsgError(ETIMEDOUT)`. They must never get a stale reply.
- **Know what your client sees.** In AION the client is a bridge with a 20 ms `TimerTimeout`. It turns `ETIMEDOUT` into a zero-speed command, so a hung supervisor costs one tick's deadline, not an unbounded wait. On our QNX 8.0 VM, a 30-tick stall produced 30 timeouts of 20.6 to 22.6 ms each, then normal replies again ([contracts/wire.md](../../../contracts/wire.md), "IPC stall").
- **Killing a server is different from stalling it.** If the server process dies, the kernel unblocks its clients with an error straight away. A *stopped* server (SIGSTOP), on the other hand, never sees the pulse, so its clients stay blocked. Test both cases.

## 6. Check your understanding

1. A client is SEND-blocked when its timeout expires. Does the server get an unblock pulse? *(No: the server never received the message, so the kernel unblocks the client directly.)*
2. You create a channel with `ChannelCreate(0)`, without `_NTO_CHF_UNBLOCK`. What happens to a REPLY-blocked client whose timeout expires? *(The kernel unblocks it straight away; a later `MsgReply` to that `rcvid` fails.)*
3. Why might you *want* `_NTO_CHF_UNBLOCK`? *(So the server can undo work it started for the client before the client gives up.)*

## References

- QNX 8.0 documentation: `MsgSend()`, `TimerTimeout()`, `ChannelCreate()` (`_NTO_CHF_UNBLOCK`), `name_attach()`, `MsgError()`.
- The program here is original to this codelab and is licensed Apache-2.0 with the rest of the repository.
