// stall_demo.cpp - codelab: what a client-side TimerTimeout really does on a name_attach channel.
//
//   ./stall_demo naive     the server ignores _PULSE_CODE_UNBLOCK: the client stays blocked
//                          until the server replies, long after its 20 ms timeout
//   ./stall_demo unblock   the server answers the unblock pulse with MsgError(ETIMEDOUT):
//                          the client gets ETIMEDOUT about 20 ms after sending
//
// One process, two threads: a server thread registers a name with name_attach() and plays a
// stuck server (it holds each request for 500 ms); the main thread is the client and sends
// three requests, each bounded by TimerTimeout(_NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY).
//
// Build: q++ -Vgcc_ntox86_64 -std=c++17 -D_QNX_SOURCE -Wall -O2 stall_demo.cpp -o stall_demo
#include <sys/dispatch.h>
#include <sys/iomsg.h>
#include <sys/neutrino.h>

#include <pthread.h>

#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <ctime>

namespace {

constexpr uint16_t REQ_TYPE = _IO_MAX + 1;
constexpr uint64_t CLIENT_TIMEOUT_NS = 20'000'000ULL;  // the client waits at most 20 ms...
constexpr uint64_t SERVER_STUCK_NS = 500'000'000ULL;   // ...for a server that is stuck for 500 ms
constexpr const char* NAME = "codelab_stall";

struct Request {
    uint16_t type;
    uint16_t reserved;
    int32_t seq;
};
struct Reply {
    int32_t seq;
};
union Inbox {
    struct _pulse pulse;
    Request req;
    uint16_t type;
};

bool g_handle_unblock = false;
name_attach_t* g_attach = nullptr;

uint64_t now_ns() {
    timespec ts{};
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return uint64_t(ts.tv_sec) * 1'000'000'000ULL + uint64_t(ts.tv_nsec);
}

// Holds one request for SERVER_STUCK_NS. Meanwhile it keeps receiving, so it sees the
// kernel's _PULSE_CODE_UNBLOCK pulse when the client's timeout expires.
void hold(int pending, int32_t seq) {
    const uint64_t deadline = now_ns() + SERVER_STUCK_NS;
    for (;;) {
        const uint64_t now = now_ns();
        if (now >= deadline) break;
        uint64_t left = deadline - now;
        TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_RECEIVE, nullptr, &left, nullptr);
        Inbox msg{};
        const int rcvid = MsgReceive(g_attach->chid, &msg, sizeof(msg), nullptr);
        if (rcvid == -1) {
            if (errno == ETIMEDOUT) break;  // the 500 ms are over
            std::perror("server: MsgReceive");
            break;
        }
        if (rcvid == 0) {
            if (msg.pulse.code == _PULSE_CODE_UNBLOCK && msg.pulse.value.sival_int == pending) {
                if (g_handle_unblock) {
                    MsgError(pending, ETIMEDOUT);
                    std::printf("  server: unblock pulse for request %d -> MsgError(ETIMEDOUT)\n", seq);
                    return;
                }
                std::printf("  server: unblock pulse for request %d ignored\n", seq);
            }
            continue;
        }
        MsgError(rcvid, EBUSY);  // one request at a time in this demo
    }
    const Reply rep{seq};
    MsgReply(pending, EOK, &rep, sizeof(rep));
    std::printf("  server: replied to request %d after %llu ms\n", seq,
                static_cast<unsigned long long>(SERVER_STUCK_NS / 1'000'000ULL));
}

void* server(void*) {
    for (;;) {
        Inbox msg{};
        const int rcvid = MsgReceive(g_attach->chid, &msg, sizeof(msg), nullptr);
        if (rcvid == -1) {
            std::perror("server: MsgReceive");
            return nullptr;
        }
        if (rcvid == 0) continue;  // pulses outside a request (disconnects, late unblocks)
        if (msg.type == _IO_CONNECT) {  // name_open() handshake
            MsgReply(rcvid, EOK, nullptr, 0);
            continue;
        }
        if (msg.type != REQ_TYPE) {
            MsgError(rcvid, ENOSYS);
            continue;
        }
        hold(rcvid, msg.req.seq);
    }
}

}  // namespace

int main(int argc, char** argv) {
    if (argc != 2 || (std::strcmp(argv[1], "naive") != 0 && std::strcmp(argv[1], "unblock") != 0)) {
        std::fprintf(stderr, "usage: %s naive|unblock\n", argv[0]);
        return 2;
    }
    g_handle_unblock = std::strcmp(argv[1], "unblock") == 0;

    // name_attach() creates the channel with _NTO_CHF_UNBLOCK (among other flags): this is
    // what makes the kernel ask the server before a REPLY-blocked client may leave.
    g_attach = name_attach(nullptr, NAME, 0);
    if (!g_attach) {
        std::perror("name_attach");
        return 1;
    }
    pthread_t tid;
    pthread_create(&tid, nullptr, server, nullptr);

    const int coid = name_open(NAME, 0);
    if (coid == -1) {
        std::perror("name_open");
        return 1;
    }
    std::printf("mode %s: client timeout %llu ms, server stuck %llu ms per request\n", argv[1],
                static_cast<unsigned long long>(CLIENT_TIMEOUT_NS / 1'000'000ULL),
                static_cast<unsigned long long>(SERVER_STUCK_NS / 1'000'000ULL));
    for (int32_t seq = 1; seq <= 3; ++seq) {
        const Request req{REQ_TYPE, 0, seq};
        Reply rep{};
        uint64_t timeout = CLIENT_TIMEOUT_NS;
        const uint64_t t0 = now_ns();
        TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY, nullptr, &timeout, nullptr);
        const int rc = MsgSend(coid, &req, sizeof(req), &rep, sizeof(rep));
        const int err = errno;
        const double ms = double(now_ns() - t0) / 1e6;
        if (rc == -1)
            std::printf("client: request %d -> %s after %.2f ms\n", seq, std::strerror(err), ms);
        else
            std::printf("client: request %d -> reply after %.2f ms\n", seq, ms);
    }
    name_close(coid);
    return 0;
}
