// aion_bridge - QNX 8.0 TCP <-> native IPC bridge.
//
// Accepts one host connection at a time on TCP port 7070 (bind it to the
// host-only VM network; never expose it publicly), parses the strict ASCII
// protocol (wire.hpp), forwards each STEP to aion_supervisor with MsgSend()
// under a TimerTimeout() bound, validates the reply and answers OK/ERR.
//
// Usage: aion_bridge [-p port] [-b bind_address]

#include "capabilities.hpp"
#include "protocol.hpp"
#include "wire.hpp"

#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/dispatch.h>
#include <sys/neutrino.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

namespace {

namespace proto = aion::proto;
namespace wire = aion::wire;

volatile sig_atomic_t g_stop = 0;
void on_signal(int) { g_stop = 1; }

std::uint64_t now_ns() {
    timespec ts{};
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return static_cast<std::uint64_t>(ts.tv_sec) * 1000000000ull + static_cast<std::uint64_t>(ts.tv_nsec);
}

bool send_all(int fd, const char* data, std::size_t len) {
    std::size_t sent = 0;
    while (sent < len) {
        const ssize_t n = send(fd, data + sent, len - sent, 0);
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        if (n == 0) return false;
        sent += static_cast<std::size_t>(n);
    }
    return true;
}

class SupervisorLink {
public:
    ~SupervisorLink() { close(); }

    bool ensure_open() {
        if (coid_ != -1) return true;
        coid_ = name_open(proto::SUPERVISOR_NAME, 0);
        if (coid_ == -1) {
            fprintf(stderr, "aion_bridge: name_open(%s) failed: %s\n", proto::SUPERVISOR_NAME, strerror(errno));
            return false;
        }
        return true;
    }

    void close() {
        if (coid_ != -1) {
            name_close(coid_);
            coid_ = -1;
        }
    }

    // Returns E_OK or an error code; ipc_ns is the measured round trip.
    std::uint32_t step(const proto::Request& req, proto::Reply& rep, std::uint64_t& ipc_ns) {
        ipc_ns = 0;
        if (!ensure_open()) return proto::E_SUPERVISOR_UNAVAILABLE;
        std::uint64_t timeout = aion::gen::IPC_TIMEOUT_NS;
        const std::uint64_t t0 = now_ns();
        if (TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY, nullptr, &timeout, nullptr) == -1) {
            return proto::E_IPC_ERROR;
        }
        const long rc = MsgSend(coid_, &req, sizeof(req), &rep, sizeof(rep));
        const int saved = errno;
        ipc_ns = now_ns() - t0;
        if (rc == -1) {
            if (saved == ETIMEDOUT) return proto::E_IPC_TIMEOUT;
            close();  // supervisor gone or channel broken: reopen on the next request
            return saved == EBADF || saved == ESRCH || saved == ENOTCONN ? proto::E_SUPERVISOR_UNAVAILABLE
                                                                       : proto::E_IPC_ERROR;
        }
        return proto::E_OK;
    }

    std::uint32_t hello(proto::HelloReply& rep) {
        if (!ensure_open()) return proto::E_SUPERVISOR_UNAVAILABLE;
        proto::HelloRequest req{proto::MSG_HELLO, proto::PROTOCOL_VERSION, 0};
        std::uint64_t timeout = aion::gen::IPC_TIMEOUT_NS * 5;
        TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY, nullptr, &timeout, nullptr);
        if (MsgSend(coid_, &req, sizeof(req), &rep, sizeof(rep)) == -1) {
            const int saved = errno;
            if (saved != ETIMEDOUT) close();
            return saved == ETIMEDOUT ? proto::E_IPC_TIMEOUT : proto::E_SUPERVISOR_UNAVAILABLE;
        }
        return proto::E_OK;
    }

private:
    int coid_ = -1;
};

void serve_client(int fd, SupervisorLink& link) {
    char buf[proto::MAX_LINE_BYTES];
    char out[proto::MAX_LINE_BYTES];
    std::size_t used = 0;
    std::uint64_t last_request_id = 0;

    while (!g_stop) {
        const ssize_t n = recv(fd, buf + used, sizeof(buf) - used, 0);
        if (n < 0) {
            if (errno == EINTR) continue;
            fprintf(stderr, "aion_bridge: recv failed: %s\n", strerror(errno));
            return;
        }
        if (n == 0) return;  // EOF
        used += static_cast<std::size_t>(n);

        std::size_t start = 0;
        for (;;) {
            char* nl = static_cast<char*>(memchr(buf + start, '\n', used - start));
            if (nl == nullptr) break;
            const std::size_t len = static_cast<std::size_t>(nl - (buf + start));
            const wire::Parsed parsed = wire::parse_line(buf + start, len);
            start += len + 1;

            std::size_t out_len = 0;
            if (parsed.command == wire::Command::Quit && parsed.error == proto::E_OK) {
                return;
            } else if (parsed.command == wire::Command::Hello && parsed.error == proto::E_OK) {
                proto::HelloReply hello{};
                std::uint32_t err = link.hello(hello);
                if (err == proto::E_OK) {
                    hello.spec_hash[sizeof(hello.spec_hash) - 1] = '\0';
                    hello.build_id[sizeof(hello.build_id) - 1] = '\0';
                    if (hello.status != proto::E_OK || hello.ncomp != aion::gen::NCOMP ||
                        strcmp(hello.spec_hash, aion::gen::SPEC_HASH) != 0 || strcmp(hello.build_id, aion::gen::BUILD_ID) != 0) {
                        err = proto::E_BUILD_MISMATCH;  // bridge and supervisor were built from different specs
                    }
                }
                out_len = err == proto::E_OK ? wire::format_hello(out, sizeof(out), aion::gen::SPEC_HASH, aion::gen::BUILD_ID)
                                             : wire::format_err(out, sizeof(out), 0, err, 0);
            } else if (parsed.command == wire::Command::Step && parsed.error == proto::E_OK) {
                if (parsed.request.request_id <= last_request_id) {
                    out_len = wire::format_err(out, sizeof(out), parsed.request.request_id, proto::E_OUT_OF_ORDER, 0);
                } else {
                    last_request_id = parsed.request.request_id;
                    proto::Reply rep{};
                    std::uint64_t ipc_ns = 0;
                    std::uint32_t err = link.step(parsed.request, rep, ipc_ns);
                    if (err == proto::E_OK) err = wire::validate_reply(parsed.request, rep);
                    out_len = err == proto::E_OK ? wire::format_ok(out, sizeof(out), rep, ipc_ns)
                                                 : wire::format_err(out, sizeof(out), parsed.request.request_id, err, ipc_ns);
                }
            } else {
                out_len = wire::format_err(out, sizeof(out), parsed.request_id, parsed.error, 0);
            }
            if (out_len == 0 || !send_all(fd, out, out_len)) return;
        }

        // keep the unterminated tail
        if (start > 0) {
            memmove(buf, buf + start, used - start);
            used -= start;
        }
        if (used == sizeof(buf)) {  // no newline within MAX_LINE_BYTES
            const std::size_t len = wire::format_err(out, sizeof(out), 0, proto::E_OVERSIZE, 0);
            send_all(fd, out, len);
            return;
        }
    }
}

}  // namespace

int main(int argc, char** argv) {
    int port = proto::TCP_PORT_DEFAULT;
    const char* bind_addr = "0.0.0.0";
    int opt;
    while ((opt = getopt(argc, argv, "p:b:")) != -1) {
        if (opt == 'p') {
            port = atoi(optarg);
        } else if (opt == 'b') {
            bind_addr = optarg;
        } else {
            fprintf(stderr, "usage: %s [-p port] [-b bind_address]\n", argv[0]);
            return 2;
        }
    }
    if (port <= 0 || port > 65535) {
        fprintf(stderr, "aion_bridge: invalid port\n");
        return 2;
    }

    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = on_signal;
    sigaction(SIGTERM, &sa, nullptr);
    sigaction(SIGINT, &sa, nullptr);
    signal(SIGPIPE, SIG_IGN);

    const int lfd = socket(AF_INET, SOCK_STREAM, 0);
    if (lfd < 0) {
        perror("aion_bridge: socket");
        return 1;
    }
    const int one = 1;
    setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<std::uint16_t>(port));
    if (inet_pton(AF_INET, bind_addr, &addr.sin_addr) != 1) {
        fprintf(stderr, "aion_bridge: invalid bind address %s\n", bind_addr);
        return 2;
    }
    if (bind(lfd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 || listen(lfd, 1) != 0) {
        perror("aion_bridge: bind/listen");
        close(lfd);
        return 1;
    }
    fprintf(stderr, "aion_bridge: listening on %s:%d spec=%s build=%s\n", bind_addr, port, aion::gen::SPEC_HASH,
            aion::gen::BUILD_ID);

    SupervisorLink link;
    while (!g_stop) {
        const int cfd = accept(lfd, nullptr, nullptr);
        if (cfd < 0) {
            if (errno == EINTR) continue;
            perror("aion_bridge: accept");
            break;
        }
        setsockopt(cfd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
        timeval idle{120, 0};  // drop silent clients so the single slot frees up
        setsockopt(cfd, SOL_SOCKET, SO_RCVTIMEO, &idle, sizeof(idle));
        serve_client(cfd, link);
        close(cfd);
    }
    close(lfd);
    fprintf(stderr, "aion_bridge: stopped\n");
    return 0;
}
