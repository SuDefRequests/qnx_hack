// policy_bench.cpp - E06: native IPC benchmark against the running aion_supervisor.
//
// Sends N fresh-input STEP requests (after W discarded warm-up requests) over
// QNX MsgSend, exactly as aion_bridge does, and measures per request:
//   rtt  = ClockCycles after MsgSend returns - ClockCycles before TimerTimeout
//   eval = eval_ns reported by the supervisor (ClockCycles around evaluate)
// Percentiles use the nearest-rank method on the measured samples. Timeouts and
// other errors are counted separately and are not part of the percentiles.
// A deadline miss is a successful reply whose rtt exceeds the budget (-b).
//
// Usage: policy_bench [-n count] [-w warmup] [-d delay_us] [-p fifo_prio]
//                     [-b budget_ns] [-o samples.csv]
#include <sys/dispatch.h>
#include <sys/neutrino.h>
#include <sys/syspage.h>
#include <sys/utsname.h>

#include <pthread.h>
#include <sched.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

#include "protocol.hpp"

using namespace aion::proto;

namespace {

double nearest_rank_us(const std::vector<uint64_t>& sorted, double p) {
    if (sorted.empty()) return -1.0;
    size_t rank = static_cast<size_t>(std::ceil(p / 100.0 * double(sorted.size())));
    if (rank < 1) rank = 1;
    return double(sorted[rank - 1]) / 1000.0;
}

void summary(const char* name, std::vector<uint64_t> v) {
    std::sort(v.begin(), v.end());
    if (v.empty()) {
        std::printf("%s_us n=0\n", name);
        return;
    }
    double sum = 0;
    for (uint64_t x : v) sum += double(x);
    std::printf("%s_us n=%zu min=%.3f p50=%.3f p95=%.3f p99=%.3f max=%.3f mean=%.3f\n", name, v.size(),
                double(v.front()) / 1000.0, nearest_rank_us(v, 50), nearest_rank_us(v, 95), nearest_rank_us(v, 99),
                double(v.back()) / 1000.0, sum / double(v.size()) / 1000.0);
}

long arg_long(int argc, char** argv, const char* flag, long def) {
    for (int i = 1; i + 1 < argc; ++i)
        if (!std::strcmp(argv[i], flag)) return std::strtol(argv[i + 1], nullptr, 10);
    return def;
}

const char* arg_str(int argc, char** argv, const char* flag) {
    for (int i = 1; i + 1 < argc; ++i)
        if (!std::strcmp(argv[i], flag)) return argv[i + 1];
    return nullptr;
}

}  // namespace

int main(int argc, char** argv) {
    const long count = arg_long(argc, argv, "-n", 10000);
    const long warmup = arg_long(argc, argv, "-w", 1000);
    const long delay_us = arg_long(argc, argv, "-d", 0);
    const long prio = arg_long(argc, argv, "-p", 0);
    const uint64_t budget_ns = static_cast<uint64_t>(arg_long(argc, argv, "-b", long(aion::IPC_TIMEOUT_NS)));
    const char* csv_path = arg_str(argc, argv, "-o");
    if (count < 1 || count > 10'000'000 || warmup < 0 || delay_us < 0) {
        std::fprintf(stderr, "usage: policy_bench [-n count] [-w warmup] [-d delay_us] [-p fifo_prio] [-b budget_ns] [-o csv]\n");
        return 2;
    }

    if (prio > 0) {
        sched_param sp{};
        sp.sched_priority = int(prio);
        if (pthread_setschedparam(pthread_self(), SCHED_FIFO, &sp) != 0) {
            std::fprintf(stderr, "policy_bench: cannot set SCHED_FIFO %ld\n", prio);
            return 1;
        }
    }

    utsname u{};
    uname(&u);
    const uint64_t cps = SYSPAGE_ENTRY(qtime)->cycles_per_sec;
    std::printf("env sysname=%s release=%s machine=%s nodename=%s cpus=%u cycles_per_sec=%llu\n", u.sysname, u.release,
                u.machine, u.nodename, unsigned(_syspage_ptr->num_cpu), static_cast<unsigned long long>(cps));
    std::printf("config count=%ld warmup=%ld delay_us=%ld sched=%s prio=%ld budget_ns=%llu timeout_ns=%llu\n", count,
                warmup, delay_us, prio > 0 ? "SCHED_FIFO" : "default", prio,
                static_cast<unsigned long long>(budget_ns), static_cast<unsigned long long>(aion::IPC_TIMEOUT_NS));

    const int coid = name_open(SUPERVISOR_NAME, 0);
    if (coid < 0) {
        std::fprintf(stderr, "policy_bench: name_open(%s): %s\n", SUPERVISOR_NAME, std::strerror(errno));
        return 1;
    }
    InfoRequest ireq{MSG_INFO, VERSION, 0};
    InfoReply irep{};
    if (MsgSend(coid, &ireq, sizeof(ireq), &irep, sizeof(irep)) == -1) {
        std::fprintf(stderr, "policy_bench: MSG_INFO: %s\n", std::strerror(errno));
        return 1;
    }
    irep.spec_hash[sizeof(irep.spec_hash) - 1] = '\0';
    if (std::strcmp(irep.spec_hash, aion::SPEC_HASH) != 0) {
        std::fprintf(stderr, "policy_bench: supervisor spec %.12s != compiled %.12s\n", irep.spec_hash, aion::SPEC_HASH);
        return 1;
    }
    std::printf("supervisor pid=%d spec=%.12s\n", irep.pid, irep.spec_hash);

    const uint64_t all_valid = (uint64_t(1) << aion::NCOMP) - 1;
    const uint64_t all_nodes = aion::NNODE == 64 ? ~uint64_t(0) : (uint64_t(1) << aion::NNODE) - 1;
    const int32_t proposed = aion::MAX_SPEED_MM_S;

    std::vector<uint64_t> rtt, eval;
    rtt.reserve(size_t(count));
    eval.reserve(size_t(count));
    long timeouts = 0, errors = 0, wrong = 0, misses = 0;
    FILE* csv = csv_path ? std::fopen(csv_path, "w") : nullptr;
    if (csv_path && !csv) {
        std::fprintf(stderr, "policy_bench: cannot open %s\n", csv_path);
        return 1;
    }
    if (csv) std::fprintf(csv, "i,rtt_ns,eval_ns,status\n");

    for (long i = 0; i < warmup + count; ++i) {
        StepRequest req{};
        req.type = MSG_STEP;
        req.version = VERSION;
        req.request_id = uint64_t(i + 1);
        req.tick = (i % 100000) + 10;
        req.valid_mask = all_valid;
        for (unsigned c = 0; c < aion::NCOMP; ++c) req.last_tick[c] = req.tick;
        req.proposed_mm_s = proposed;
        StepReply rep{};

        uint64_t timeout = aion::IPC_TIMEOUT_NS;
        const uint64_t c0 = ClockCycles();
        int rc = TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY, nullptr, &timeout, nullptr);
        if (rc != -1) rc = MsgSend(coid, &req, sizeof(req), &rep, sizeof(rep));
        const uint64_t c1 = ClockCycles();
        const int err = rc == -1 ? errno : 0;
        const uint64_t ns = cycles_to_ns(c1 - c0);

        const bool measured = i >= warmup;
        const char* status = "ok";
        if (rc == -1) {
            status = err == ETIMEDOUT ? "timeout" : "error";
            if (measured) (err == ETIMEDOUT ? timeouts : errors) += 1;
        } else if (rep.request_id != req.request_id || rep.tick != req.tick || rep.available_mask != all_nodes ||
                   rep.target_mm_s != proposed || rep.reason != aion::REASON_NOMINAL) {
            status = "wrong_reply";
            if (measured) ++wrong;
        } else if (measured) {
            rtt.push_back(ns);
            eval.push_back(rep.eval_ns);
            if (ns > budget_ns) ++misses;
        }
        if (csv && measured) std::fprintf(csv, "%ld,%llu,%llu,%s\n", i - warmup, static_cast<unsigned long long>(ns),
                                          static_cast<unsigned long long>(rc == -1 ? 0 : rep.eval_ns), status);
        if (delay_us > 0) usleep(useconds_t(delay_us));
    }
    if (csv) std::fclose(csv);
    name_close(coid);

    std::printf("result samples=%zu timeouts=%ld errors=%ld wrong_replies=%ld deadline_misses=%ld\n", rtt.size(),
                timeouts, errors, wrong, misses);
    summary("rtt", rtt);
    summary("eval", eval);
    return (timeouts + errors + wrong) == 0 ? 0 : 3;
}
