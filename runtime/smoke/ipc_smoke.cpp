// ipc_smoke.cpp - first native QNX IPC proof (handbook p.10).
//
//   ./ipc_smoke server            register "aion_smoke" and echo requests
//   ./ipc_smoke client [count]    send `count` requests (default 1), each
//                                 bounded by a 20 ms TimerTimeout, and print
//                                 the round-trip distribution (nearest rank)
//
// Learning scaffold for the real supervisor/bridge: same named-channel
// pattern, fixed-size messages, length/type validation, pulse handling.
#include <sys/dispatch.h>
#include <sys/iomsg.h>
#include <sys/neutrino.h>

#include <algorithm>
#include <cerrno>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <vector>

#include <unistd.h>

namespace {

constexpr uint16_t SMOKE_TYPE = _IO_MAX + 1;
constexpr uint64_t TIMEOUT_NS = 20'000'000ULL;

struct Request {
    uint16_t type;
    uint16_t reserved;
    int32_t value;
};

union Inbox {
    struct _pulse pulse;
    Request req;
    uint16_t type;
};

uint64_t monotonic_ns() {
    timespec ts{};
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return uint64_t(ts.tv_sec) * 1'000'000'000ULL + uint64_t(ts.tv_nsec);
}

int run_server() {
    name_attach_t* attach = name_attach(nullptr, "aion_smoke", 0);
    if (!attach) {
        perror("name_attach");
        return 1;
    }
    std::printf("server: attached aion_smoke chid=%d pid=%d\n", attach->chid, getpid());
    std::fflush(stdout);
    for (;;) {
        Inbox msg{};
        _msg_info info{};
        const int rcvid = MsgReceive(attach->chid, &msg, sizeof(msg), &info);
        if (rcvid < 0) {
            if (errno == EINTR) continue;
            perror("MsgReceive");
            break;
        }
        if (rcvid == 0) {  // pulse
            if (msg.pulse.code == _PULSE_CODE_DISCONNECT) ConnectDetach(msg.pulse.scoid);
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
        if (info.srcmsglen != sizeof(Request) || msg.type != SMOKE_TYPE) {
            MsgError(rcvid, EINVAL);
            continue;
        }
        const int32_t reply = msg.req.value;
        MsgReply(rcvid, EOK, &reply, sizeof(reply));
    }
    name_detach(attach, 0);
    return 0;
}

int run_client(long count) {
    const int coid = name_open("aion_smoke", 0);
    if (coid < 0) {
        perror("name_open");
        return 1;
    }
    std::vector<uint64_t> rtt;
    rtt.reserve(size_t(count));
    long errors = 0, mismatches = 0;
    int32_t last_reply = -1;
    for (long i = 0; i < count; ++i) {
        Request req{SMOKE_TYPE, 0, count == 1 ? 42 : int32_t(i & 0x7fffffff)};
        int32_t reply = -1;
        uint64_t timeout = TIMEOUT_NS;
        const uint64_t t0 = monotonic_ns();
        int rc = TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY, nullptr, &timeout, nullptr);
        if (rc != -1) rc = MsgSend(coid, &req, sizeof(req), &reply, sizeof(reply));
        const uint64_t dt = monotonic_ns() - t0;
        if (rc == -1) {
            ++errors;
            if (count == 1) perror("MsgSend");
            continue;
        }
        if (reply != req.value) ++mismatches;
        last_reply = reply;
        rtt.push_back(dt);
    }
    name_close(coid);

    if (count == 1 && !rtt.empty()) std::printf("reply=%d\n", last_reply);
    if (!rtt.empty()) {
        std::vector<uint64_t> s = rtt;
        std::sort(s.begin(), s.end());
        auto pct = [&](double p) {
            size_t rank = size_t(std::max(1.0, std::ceil(p / 100.0 * double(s.size()))));
            return double(s[std::min(s.size() - 1, rank - 1)]) / 1000.0;
        };
        std::printf("samples=%zu errors=%ld mismatches=%ld timeout_ns=%llu\n", s.size(), errors, mismatches,
                    static_cast<unsigned long long>(TIMEOUT_NS));
        std::printf("rtt_us p50=%.2f p95=%.2f p99=%.2f max=%.2f\n", pct(50), pct(95), pct(99),
                    double(s.back()) / 1000.0);
    }
    return (errors == 0 && mismatches == 0) ? 0 : 1;
}

}  // namespace

int main(int argc, char** argv) {
    if (argc >= 2 && !std::strcmp(argv[1], "server")) return run_server();
    if (argc >= 2 && !std::strcmp(argv[1], "client")) {
        const long count = argc >= 3 ? std::strtol(argv[2], nullptr, 10) : 1;
        if (count < 1 || count > 10'000'000) return 2;
        return run_client(count);
    }
    std::fprintf(stderr, "usage: %s server | client [count]\n", argv[0]);
    return 2;
}
