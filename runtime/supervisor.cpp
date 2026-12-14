// aion_supervisor - QNX policy supervisor.
//
// Registers the "aion_supervisor" name, receives fixed-size StepRequest
// messages with MsgReceive, evaluates the compiler-generated capability
// policy (generated/capabilities.hpp) and replies with the available-node
// mask and the gated speed target. It is stateless per request, so
// recorded inputs can be replayed against it.
//
//   aion_supervisor [-n channel_name] [-p <priority>] [-v]
//     -p  run the receive thread SCHED_FIFO at <priority>. Client priority
//         is still inherited per message by QNX message-driven priority
//         inheritance.
//     -v  log every request to stderr (debugging only)
#include <sys/dispatch.h>
#include <sys/neutrino.h>

#include <pthread.h>
#include <sched.h>
#include <unistd.h>

#include <cerrno>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "protocol.hpp"

namespace {

using namespace aion::proto;

volatile sig_atomic_t g_stop = 0;
void on_signal(int) { g_stop = 1; }

// Fault injection (aion_bridge -F sends SIGUSR1 / SIGUSR2): while stalled the supervisor
// withholds its STEP replies. The bridge's TimerTimeout then expires; because name_attach
// channels have _NTO_CHF_UNBLOCK, the kernel does not unblock the bridge itself but sends
// this process an _PULSE_CODE_UNBLOCK pulse, which is answered with MsgError(ETIMEDOUT).
// That is the bounded-timeout handshake a slow QNX server owes its clients. (A SIGSTOPped
// server cannot answer the pulse, and its client stays REPLY-blocked: see contracts/wire.md.)
volatile sig_atomic_t g_stall = 0;
void on_stall(int sig) { g_stall = sig == SIGUSR1 ? 1 : 0; }

union Inbox {
    struct _pulse pulse;
    uint16_t type;
    StepRequest step;
    InfoRequest info;
};

struct Stats {
    uint64_t steps = 0, rejected = 0, reply_failures = 0, fallback = 0, withheld = 0;
};

// Receive ids whose STEP reply is being withheld while stalled.
struct Withheld {
    int ids[16];
    unsigned n = 0;
    bool take(int rcvid) {
        for (unsigned i = 0; i < n; ++i)
            if (ids[i] == rcvid) {
                ids[i] = ids[--n];
                return true;
            }
        return false;
    }
};

StepReply evaluate_step(const StepRequest& req) {
    aion::Samples samples{};
    for (unsigned i = 0; i < aion::NCOMP; ++i) {
        samples[i].valid = ((req.valid_mask >> i) & 1U) != 0;
        samples[i].last_tick = req.last_tick[i];
    }
    const uint64_t c0 = ClockCycles();
    const aion::State ok = aion::evaluate(samples, req.tick);
    const uint64_t c1 = ClockCycles();

    StepReply out{};
    out.request_id = req.request_id;
    out.tick = req.tick;
    out.available_mask = aion::available_mask(ok);
    // The command law is generated too: gate, on-loss action and degraded fallbacks.
    const aion::Command cmd = aion::command(ok, req.proposed_mm_s);
    out.target_mm_s = cmd.target_mm_s;
    out.reason = cmd.reason;
    out.eval_ns = cycles_to_ns(c1 - c0);
    return out;
}

void set_priority(int priority) {
    sched_param param{};
    param.sched_priority = priority;
    const int rc = pthread_setschedparam(pthread_self(), SCHED_FIFO, &param);
    if (rc != EOK) std::fprintf(stderr, "aion_supervisor: SCHED_FIFO %d not applied: %s\n", priority, strerror(rc));
}

}  // namespace

int main(int argc, char** argv) {
    int priority = -1;
    bool verbose = false;
    const char* name = SUPERVISOR_NAME;
    for (int opt; (opt = getopt(argc, argv, "n:p:v")) != -1;) {
        if (opt == 'p') priority = std::atoi(optarg);
        else if (opt == 'n') name = optarg;
        else if (opt == 'v') verbose = true;
        else {
            std::fprintf(stderr, "usage: %s [-n channel_name] [-p priority] [-v]\n", argv[0]);
            return 2;
        }
    }

    struct sigaction sa {};
    sa.sa_handler = on_signal;
    sigaction(SIGINT, &sa, nullptr);
    sigaction(SIGTERM, &sa, nullptr);
    struct sigaction st {};
    st.sa_handler = on_stall;
    sigaction(SIGUSR1, &st, nullptr);
    sigaction(SIGUSR2, &st, nullptr);

    if (priority > 0) set_priority(priority);

    name_attach_t* attach = name_attach(nullptr, name, 0);
    if (!attach) {
        std::perror("aion_supervisor: name_attach");
        return 1;
    }
    std::printf("aion_supervisor: pid %d attached %s chid %d, machine %s, spec %.12s, %u nodes\n", getpid(),
                name, attach->chid, aion::MACHINE, aion::SPEC_HASH, aion::NNODE);
    std::fflush(stdout);

    Stats stats;
    Withheld withheld;
    while (!g_stop) {
        if (!g_stall) {  // stall ended: release anything still withheld
            while (withheld.n > 0) MsgError(withheld.ids[--withheld.n], ETIMEDOUT);
        }
        Inbox msg{};
        _msg_info info{};
        const int rcvid = MsgReceive(attach->chid, &msg, sizeof(msg), &info);
        if (rcvid < 0) {
            if (errno == EINTR) continue;
            std::perror("aion_supervisor: MsgReceive");
            break;
        }
        if (rcvid == 0) {  // pulse
            if (msg.pulse.code == _PULSE_CODE_DISCONNECT) ConnectDetach(msg.pulse.scoid);
            // A client's timeout expired while its reply was withheld: release it now.
            if (msg.pulse.code == _PULSE_CODE_UNBLOCK && withheld.take(msg.pulse.value.sival_int))
                MsgError(msg.pulse.value.sival_int, ETIMEDOUT);
            continue;
        }
        if (msg.type == _IO_CONNECT) {  // name_open() handshake
            MsgReply(rcvid, EOK, nullptr, 0);
            continue;
        }
        if (msg.type > _IO_BASE && msg.type <= _IO_MAX) {  // other system messages
            MsgError(rcvid, ENOSYS);
            continue;
        }

        if (msg.type == MSG_INFO) {
            if (info.srcmsglen != sizeof(InfoRequest) || msg.info.version != VERSION) {
                MsgError(rcvid, EINVAL);
                continue;
            }
            InfoReply out{};
            std::snprintf(out.spec_hash, sizeof(out.spec_hash), "%s", aion::SPEC_HASH);
            std::snprintf(out.machine, sizeof(out.machine), "%s", aion::MACHINE);
            out.ncomp = aion::NCOMP;
            out.nnode = aion::NNODE;
            out.pid = getpid();
            MsgReply(rcvid, EOK, &out, sizeof(out));
            continue;
        }

        if (msg.type != MSG_STEP || info.srcmsglen != sizeof(StepRequest) || !valid_step(msg.step)) {
            ++stats.rejected;
            MsgError(rcvid, EINVAL);
            continue;
        }

        if (g_stall) {
            if (withheld.n == sizeof(withheld.ids) / sizeof(withheld.ids[0])) MsgError(withheld.ids[--withheld.n], ETIMEDOUT);
            withheld.ids[withheld.n++] = rcvid;
            ++stats.withheld;
            continue;
        }

        const StepReply out = evaluate_step(msg.step);
        ++stats.steps;
        if (out.reason != aion::REASON_NOMINAL) ++stats.fallback;  // zero or capped command
        if (verbose) {
            std::fprintf(stderr, "step id=%llu tick=%lld mask=0x%llx target=%d eval_ns=%llu\n",
                         static_cast<unsigned long long>(out.request_id), static_cast<long long>(out.tick),
                         static_cast<unsigned long long>(out.available_mask), out.target_mm_s,
                         static_cast<unsigned long long>(out.eval_ns));
        }
        // The client may already have timed out; a failed reply must never be
        // retried or applied anywhere.
        if (MsgReply(rcvid, EOK, &out, sizeof(out)) == -1) ++stats.reply_failures;
    }

    name_detach(attach, 0);
    std::printf("aion_supervisor: stopped; steps %llu fallback %llu rejected %llu reply_failures %llu withheld %llu\n",
                static_cast<unsigned long long>(stats.steps), static_cast<unsigned long long>(stats.fallback),
                static_cast<unsigned long long>(stats.rejected), static_cast<unsigned long long>(stats.reply_failures),
                static_cast<unsigned long long>(stats.withheld));
    return 0;
}
