// aion_bridge - host <-> QNX gateway.
//
// Accepts one TCP connection at a time from the AION host and speaks the
// ASCII line protocol (contracts/wire.md). Each STEP is validated, converted
// to a fixed-size StepRequest and sent to aion_supervisor with MsgSend under
// a TimerTimeout bound (IPC_TIMEOUT_NS from the generated header). The reply
// is validated before it is forwarded; a timeout, IPC error or malformed
// reply becomes an ERR line, which the host treats as a zero command.
//
//   aion_bridge [-P port] [-n supervisor_name] [-F] [-p priority] [-v]
//   -n  channel name of the supervisor to serve (default aion_supervisor; one per fleet machine)
//   -F  accept STALL / RESUME: the supervisor withholds replies, so MsgSend times out for real
#include <sys/dispatch.h>
#include <sys/neutrino.h>
#include <sys/socket.h>
#include <sys/utsname.h>

#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <sched.h>
#include <unistd.h>

#include <cerrno>
#include <csignal>
#include <signal.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

#include "protocol.hpp"

#if __has_include("build_id.h")
#include "build_id.h"  // written by scripts/build_qnx.bat: git revision of this build
#endif
#ifndef AION_BUILD_ID
#define AION_BUILD_ID "dev"
#endif

namespace {

using namespace aion::proto;

constexpr size_t MAX_LINE = 4096;
constexpr size_t MAX_TOKENS = 3 + aion::NCOMP + 2;

volatile sig_atomic_t g_stop = 0;
bool g_verbose = false;
void on_signal(int) { g_stop = 1; }

struct Stats {
    uint64_t steps = 0, ok = 0, timeouts = 0, ipc_errors = 0, bad_requests = 0, bad_replies = 0;
};

// ---- strict decimal parsing ------------------------------------------------

bool parse_i64(const char* s, int64_t min, int64_t max, int64_t& out) {
    const char* p = s;
    bool neg = false;
    if (*p == '-') {
        neg = true;
        ++p;
    }
    if (*p == '\0' || std::strlen(p) > 18) return false;
    if (p[0] == '0' && (p[1] != '\0' || neg)) return false;  // no leading zeros, no "-0"
    int64_t v = 0;
    for (; *p; ++p) {
        if (*p < '0' || *p > '9') return false;
        v = v * 10 + (*p - '0');
    }
    v = neg ? -v : v;
    if (v < min || v > max) return false;
    out = v;
    return true;
}

bool parse_u64(const char* s, uint64_t& out) {
    if (*s == '\0' || std::strlen(s) > 20) return false;
    if (s[0] == '0' && s[1] != '\0') return false;
    uint64_t v = 0;
    for (const char* p = s; *p; ++p) {
        if (*p < '0' || *p > '9') return false;
        const uint64_t d = uint64_t(*p - '0');
        if (v > (UINT64_MAX - d) / 10) return false;
        v = v * 10 + d;
    }
    out = v;
    return true;
}

// Splits on single spaces; rejects empty tokens (double/leading/trailing spaces).
size_t tokenize(char* line, char** tokens, size_t max_tokens) {
    size_t n = 0;
    char* p = line;
    while (true) {
        if (*p == ' ' || *p == '\0') return 0;
        if (n == max_tokens) return 0;
        tokens[n++] = p;
        char* sp = std::strchr(p, ' ');
        if (!sp) return n;
        *sp = '\0';
        p = sp + 1;
    }
}

// ---- socket helpers ---------------------------------------------------------

bool send_all(int fd, const std::string& s) {
    size_t off = 0;
    while (off < s.size()) {
        const ssize_t n = send(fd, s.data() + off, s.size() - off, 0);
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        off += size_t(n);
    }
    return true;
}

std::string err_line(uint64_t id, int code, uint64_t ipc_ns) {
    char buf[96];
    std::snprintf(buf, sizeof(buf), "ERR %llu %d %llu\n", static_cast<unsigned long long>(id), code,
                  static_cast<unsigned long long>(ipc_ns));
    return buf;
}

// ---- supervisor connection --------------------------------------------------

class Supervisor {
public:
    explicit Supervisor(const char* name) : name_(name) {}
    ~Supervisor() {
        resume();
        close();
    }

    // Opens the named channel if needed and checks the supervisor runs the same spec.
    int ensure() {
        if (coid_ >= 0) return 0;
        coid_ = name_open(name_, 0);
        if (coid_ < 0) return ERR_SUPERVISOR_UNAVAILABLE;
        InfoRequest req{MSG_INFO, VERSION, 0};
        InfoReply rep{};
        uint64_t timeout = aion::IPC_TIMEOUT_NS;
        int rc = TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY, nullptr, &timeout, nullptr);
        if (rc != -1) rc = MsgSend(coid_, &req, sizeof(req), &rep, sizeof(rep));
        if (rc == -1) {
            close();
            return ERR_SUPERVISOR_UNAVAILABLE;
        }
        rep.spec_hash[sizeof(rep.spec_hash) - 1] = '\0';
        if (std::strcmp(rep.spec_hash, aion::SPEC_HASH) != 0 || rep.nnode != aion::NNODE) {
            std::fprintf(stderr, "aion_bridge: supervisor spec %.12s != bridge spec %.12s\n", rep.spec_hash,
                         aion::SPEC_HASH);
            close();
            return ERR_SPEC_MISMATCH;
        }
        pid_ = rep.pid;
        std::printf("aion_bridge: connected to supervisor %s pid %d (spec %.12s)\n", name_, rep.pid, rep.spec_hash);
        std::fflush(stdout);
        return 0;
    }

    void close() {
        if (coid_ >= 0) name_close(coid_);
        coid_ = -1;
    }

    // Returns 0 and fills `out`, or a WireError code. `ipc_ns` is always set.
    int step(const StepRequest& req, StepReply& out, uint64_t& ipc_ns) {
        uint64_t timeout = aion::IPC_TIMEOUT_NS;
        const uint64_t t0 = monotonic_ns();
        int rc = TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY, nullptr, &timeout, nullptr);
        if (rc != -1) rc = MsgSend(coid_, &req, sizeof(req), &out, sizeof(out));
        const int err = rc == -1 ? errno : 0;
        ipc_ns = monotonic_ns() - t0;
        if (rc == -1) {
            if (err == ETIMEDOUT) return ERR_IPC_TIMEOUT;
            if (err == EINVAL) return ERR_BAD_SUPERVISOR_REPLY;
            if (err == ESRCH || err == EBADF || err == ECONNREFUSED || err == ENOENT) {
                close();  // supervisor gone; reopen on the next request
                return ERR_SUPERVISOR_UNAVAILABLE;
            }
            return ERR_IPC_ERROR;
        }
        // Never forward a reply that does not belong to this request, or that is not
        // exactly what the compiled policy gives for its own mask.
        if (out.request_id != req.request_id || out.tick != req.tick ||
            !aion::reply_consistent(out.available_mask, req.proposed_mm_s, out.target_mm_s, out.reason)) {
            return ERR_BAD_SUPERVISOR_REPLY;
        }
        return 0;
    }

    // Fault injection (-F only): SIGUSR1 makes the supervisor withhold its STEP replies, so
    // every MsgSend runs into the TimerTimeout bound and ends with ETIMEDOUT through the
    // unblock-pulse handshake (a real IPC timeout); SIGUSR2 ends it. Returns the pid, or -1.
    int stall() {
        if (ensure() != 0 || pid_ <= 0 || kill(pid_, SIGUSR1) != 0) return -1;
        stalled_ = true;
        return pid_;
    }
    int resume() {
        if (!stalled_) return pid_ > 0 ? pid_ : -1;
        stalled_ = false;
        return pid_ > 0 && kill(pid_, SIGUSR2) == 0 ? pid_ : -1;
    }

private:
    const char* name_;
    int coid_ = -1;
    pid_t pid_ = -1;
    bool stalled_ = false;
};

bool g_faults = false;  // -F: accept STALL / RESUME

// ---- protocol ---------------------------------------------------------------

// Handles one line; returns the response, or an empty string to close the connection.
std::string handle_line(char* line, Supervisor& sup, Stats& stats) {
    char* tok[MAX_TOKENS + 1];
    const size_t n = tokenize(line, tok, MAX_TOKENS + 1);
    if (n == 0) {
        ++stats.bad_requests;
        return err_line(0, ERR_BAD_REQUEST, 0);
    }

    if (!std::strcmp(tok[0], "HELLO") && n == 1) {
        const int rc = sup.ensure();
        if (rc == ERR_SPEC_MISMATCH) return err_line(0, ERR_SPEC_MISMATCH, 0);
        return std::string("HELLO ") + std::to_string(aion::proto::VERSION) + " " + aion::SPEC_HASH + " " + AION_BUILD_ID + "\n";
    }
    if (!std::strcmp(tok[0], "QUIT") && n == 1) return std::string();
    if (g_faults && n == 1 && (!std::strcmp(tok[0], "STALL") || !std::strcmp(tok[0], "RESUME"))) {
        const bool stall = tok[0][0] == 'S';
        const int pid = stall ? sup.stall() : sup.resume();
        if (pid < 0) return err_line(0, ERR_SUPERVISOR_UNAVAILABLE, 0);
        std::printf("aion_bridge: %s supervisor pid %d\n", stall ? "stalled" : "resumed", pid);
        std::fflush(stdout);
        return std::string(stall ? "STALLED " : "RESUMED ") + std::to_string(pid) + "\n";
    }
    if (!std::strcmp(tok[0], "SYS") && n == 1) {
        // Guest identity from uname(); every field reduced to safe wire tokens.
        struct utsname u {};
        uname(&u);
        auto token = [](const char* s) {
            std::string t;
            for (; *s && t.size() < 64; ++s) {
                const char c = *s;
                const bool safe = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                                  c == '.' || c == '_' || c == '-';
                t += safe ? c : '_';
            }
            return t.empty() ? std::string("unknown") : t;
        };
        return "SYS " + token(u.sysname) + " " + token(u.release) + " " + token(u.machine) + " " + token(u.nodename) + "\n";
    }

    if (std::strcmp(tok[0], "STEP") != 0) {
        ++stats.bad_requests;
        return err_line(0, ERR_UNKNOWN_COMMAND, 0);
    }

    // STEP <id> <tick> <valid_mask> <last_0..last_n-1> <proposed>
    uint64_t id = 0;
    const bool id_ok = n >= 2 && parse_u64(tok[1], id) && id <= (1ULL << 53);
    StepRequest req{};
    req.type = MSG_STEP;
    req.version = VERSION;
    req.request_id = id;
    int64_t tick = 0, speed = 0;
    uint64_t mask = 0;
    bool ok = id_ok && n == 3 + aion::NCOMP + 2 && parse_i64(tok[2], 0, TICK_LIMIT, tick) && parse_u64(tok[3], mask) &&
              (mask >> aion::NCOMP) == 0;
    for (unsigned i = 0; ok && i < aion::NCOMP; ++i) ok = parse_i64(tok[4 + i], -1, TICK_LIMIT, req.last_tick[i]);
    ok = ok && parse_i64(tok[4 + aion::NCOMP], 0, aion::MAX_SPEED_MM_S, speed);
    if (!ok) {
        ++stats.bad_requests;
        return err_line(id_ok ? id : 0, ERR_BAD_REQUEST, 0);
    }
    req.tick = tick;
    req.valid_mask = mask;
    req.proposed_mm_s = int32_t(speed);

    ++stats.steps;
    const int open_rc = sup.ensure();
    if (open_rc != 0) {
        ++stats.ipc_errors;
        return err_line(id, open_rc, 0);
    }
    StepReply rep{};
    uint64_t ipc_ns = 0;
    const int rc = sup.step(req, rep, ipc_ns);
    if (rc != 0) {
        if (rc == ERR_IPC_TIMEOUT) ++stats.timeouts;
        else if (rc == ERR_BAD_SUPERVISOR_REPLY) ++stats.bad_replies;
        else ++stats.ipc_errors;
        return err_line(id, rc, ipc_ns);
    }
    ++stats.ok;
    char buf[192];
    std::snprintf(buf, sizeof(buf), "OK %llu %lld %llu %d %u %llu %llu\n", static_cast<unsigned long long>(rep.request_id),
                  static_cast<long long>(rep.tick), static_cast<unsigned long long>(rep.available_mask), rep.target_mm_s,
                  rep.reason, static_cast<unsigned long long>(rep.eval_ns), static_cast<unsigned long long>(ipc_ns));
    if (g_verbose) std::fprintf(stderr, "%s", buf);
    return buf;
}

// Serves one host until it disconnects or a newer host connects on `lfd`. Newest client wins:
// a host that died without closing its socket (its FIN/RST lost, e.g. behind NAT) would
// otherwise block every reconnect. The replaced host sees its link close and fails safe.
void serve_client(int fd, int lfd, Supervisor& sup) {
    Stats stats;
    char buf[MAX_LINE + 1];
    size_t len = 0;
    bool open = true;
    while (open && !g_stop) {
        pollfd pfd[2] = {{fd, POLLIN, 0}, {lfd, POLLIN, 0}};
        if (poll(pfd, 2, -1) < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if ((pfd[1].revents & POLLIN) && !(pfd[0].revents & (POLLIN | POLLHUP | POLLERR))) {
            std::printf("aion_bridge: newer client waiting; closing this one\n");
            break;
        }
        const ssize_t n = recv(fd, buf + len, MAX_LINE - len, 0);
        if (n < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (n == 0) break;  // host closed
        len += size_t(n);
        size_t start = 0;
        for (size_t i = 0; i < len; ++i) {
            if (buf[i] != '\n') continue;
            buf[i] = '\0';
            bool printable = true;
            for (size_t k = start; k < i; ++k)
                if (buf[k] < 0x20 || buf[k] > 0x7e) printable = false;
            const std::string response =
                printable ? handle_line(buf + start, sup, stats) : err_line(0, ERR_BAD_REQUEST, 0);
            start = i + 1;
            if (response.empty() || !send_all(fd, response)) {
                open = false;
                break;
            }
        }
        if (!open) break;
        std::memmove(buf, buf + start, len - start);
        len -= start;
        if (len == MAX_LINE) {  // a line longer than the protocol allows
            send_all(fd, err_line(0, ERR_BAD_REQUEST, 0));
            break;
        }
    }
    std::printf("aion_bridge: client closed; steps %llu ok %llu timeouts %llu ipc_errors %llu bad_requests %llu "
                "bad_replies %llu\n",
                static_cast<unsigned long long>(stats.steps), static_cast<unsigned long long>(stats.ok),
                static_cast<unsigned long long>(stats.timeouts), static_cast<unsigned long long>(stats.ipc_errors),
                static_cast<unsigned long long>(stats.bad_requests), static_cast<unsigned long long>(stats.bad_replies));
    std::fflush(stdout);
}

}  // namespace

int main(int argc, char** argv) {
    int port = 7070, priority = -1;
    const char* name = SUPERVISOR_NAME;
    for (int opt; (opt = getopt(argc, argv, "FP:n:p:v")) != -1;) {
        if (opt == 'P') port = std::atoi(optarg);
        else if (opt == 'n') name = optarg;
        else if (opt == 'F') g_faults = true;
        else if (opt == 'p') priority = std::atoi(optarg);
        else if (opt == 'v') g_verbose = true;
        else {
            std::fprintf(stderr, "usage: %s [-P port] [-n supervisor_name] [-F] [-p priority] [-v]\n", argv[0]);
            return 2;
        }
    }
    if (port < 1 || port > 65535) return 2;

    std::signal(SIGPIPE, SIG_IGN);
    struct sigaction sa {};
    sa.sa_handler = on_signal;
    sigaction(SIGINT, &sa, nullptr);
    sigaction(SIGTERM, &sa, nullptr);

    if (priority > 0) {
        sched_param param{};
        param.sched_priority = priority;
        const int rc = pthread_setschedparam(pthread_self(), SCHED_FIFO, &param);
        if (rc != EOK) std::fprintf(stderr, "aion_bridge: SCHED_FIFO %d not applied: %s\n", priority, strerror(rc));
    }

    const int lfd = socket(AF_INET, SOCK_STREAM, 0);
    if (lfd < 0) {
        std::perror("aion_bridge: socket");
        return 1;
    }
    const int one = 1;
    setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(uint16_t(port));
    addr.sin_addr.s_addr = htonl(INADDR_ANY);
    if (bind(lfd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) < 0 || listen(lfd, 1) < 0) {
        std::perror("aion_bridge: bind/listen");
        return 1;
    }
    std::printf("aion_bridge: build %s, machine %s, spec %.12s, listening on tcp/%d, supervisor %s, ipc timeout %llu ns%s\n",
                AION_BUILD_ID, aion::MACHINE, aion::SPEC_HASH, port, name, static_cast<unsigned long long>(aion::IPC_TIMEOUT_NS),
                g_faults ? ", fault injection on" : "");
    std::fflush(stdout);

    Supervisor sup(name);
    while (!g_stop) {
        sockaddr_in peer{};
        socklen_t plen = sizeof(peer);
        const int fd = accept(lfd, reinterpret_cast<sockaddr*>(&peer), &plen);
        if (fd < 0) {
            if (errno == EINTR) continue;
            std::perror("aion_bridge: accept");
            break;
        }
        setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
        setsockopt(fd, SOL_SOCKET, SO_KEEPALIVE, &one, sizeof(one));
        char ip[INET_ADDRSTRLEN] = "?";
        inet_ntop(AF_INET, &peer.sin_addr, ip, sizeof(ip));
        std::printf("aion_bridge: client %s connected\n", ip);
        std::fflush(stdout);
        serve_client(fd, lfd, sup);
        sup.resume();  // a stall never outlives the connection that asked for it
        ::close(fd);
    }
    ::close(lfd);
    return 0;
}
