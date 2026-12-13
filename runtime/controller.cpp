// aion_controller - on-robot 20 ms control loop (QNX 8.0, Raspberry Pi 4).
//
//   ESP32 I/O board --UART--> aion_controller --MsgSend--> aion_supervisor
//                                   |
//                                   +--TCP 7071 (private network)--> AION host (operator + recorder)
//
// Every tick: read the MCU telemetry, derive component freshness, apply
// scheduled faults, plan a speed, ask the supervisor for the policy decision,
// send the authorized target to the MCU, and stream one trace record to the
// host. The loop never waits on the network: host I/O runs on its own threads,
// and losing the host during a run stops the robot.
//
// The supervisor (separate process, own address space) is the only component
// that authorizes motion. The MCU independently zeroes the motors if commands
// stop for 100 ms, and the hardware e-stop removes motor power regardless of
// any software.
//
// Usage: aion_controller -d /dev/ser1 [-s 115200] [-p 7071] [-b bind_addr] [-r priority]
//
// Host build (-DAION_HOST_BUILD): evaluates the policy in-process instead of
// MsgSend and reports platform=host, for bench tests with the emulator. It is
// never presented as a QNX run.

#include "capabilities.hpp"
#include "protocol.hpp"
#include "policy_service.hpp"
#include "mcu_link.hpp"
#include "controller_core.hpp"

#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <sys/socket.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <cstdarg>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <mutex>
#include <string>
#include <thread>

#ifndef AION_HOST_BUILD
#include <sys/dispatch.h>
#include <sys/neutrino.h>
#endif

namespace {

namespace proto = aion::proto;
namespace mcu = aion::mcu;
namespace ctrl = aion::ctrl;
namespace gen = aion::gen;

#ifdef AION_HOST_BUILD
constexpr const char* PLATFORM = "host";
#else
constexpr const char* PLATFORM = "qnx";
#endif

std::atomic<bool> g_stop{false};
void on_signal(int) { g_stop = true; }

std::uint64_t now_ns() {
    timespec ts{};
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return static_cast<std::uint64_t>(ts.tv_sec) * 1000000000ull + static_cast<std::uint64_t>(ts.tv_nsec);
}

void sleep_until_ns(std::uint64_t deadline) {
#if defined(__APPLE__)
    for (;;) {
        const std::uint64_t now = now_ns();
        if (now >= deadline) return;
        const std::uint64_t d = deadline - now;
        timespec ts{static_cast<time_t>(d / 1000000000ull), static_cast<long>(d % 1000000000ull)};
        if (nanosleep(&ts, nullptr) == 0) return;
    }
#else
    timespec ts{static_cast<time_t>(deadline / 1000000000ull), static_cast<long>(deadline % 1000000000ull)};
    while (clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &ts, nullptr) == EINTR) {
    }
#endif
}

// ---------------------------------------------------------------------------
// supervisor link
// ---------------------------------------------------------------------------
class PolicyLink {
public:
    ~PolicyLink() { close(); }

    std::uint32_t step(const proto::Request& req, proto::Reply& rep, std::uint64_t& ipc_ns) {
        const std::uint64_t t0 = now_ns();
#ifdef AION_HOST_BUILD
        rep = aion::service::handle_step(req);
        ipc_ns = now_ns() - t0;
        return rep.status;
#else
        ipc_ns = 0;
        if (!ensure_open()) return proto::E_SUPERVISOR_UNAVAILABLE;
        std::uint64_t timeout = gen::IPC_TIMEOUT_NS;
        if (TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY, nullptr, &timeout, nullptr) == -1) {
            return proto::E_IPC_ERROR;
        }
        const long rc = MsgSend(coid_, &req, sizeof(req), &rep, sizeof(rep));
        const int saved = errno;
        ipc_ns = now_ns() - t0;
        if (rc == -1) {
            if (saved == ETIMEDOUT) return proto::E_IPC_TIMEOUT;
            close();
            return proto::E_SUPERVISOR_UNAVAILABLE;
        }
        if (rep.status != proto::E_OK) return rep.status;
        if (rep.type != proto::MSG_STEP_REPLY || rep.request_id != req.request_id || rep.tick != req.tick ||
            (rep.available_mask & ~gen::ALL_NODES_MASK) != 0 || rep.target_mm_s < 0 ||
            rep.target_mm_s > gen::MAX_SPEED_MM_S) {
            return proto::E_REPLY_MISMATCH;
        }
        return proto::E_OK;
#endif
    }

    // Verifies that the supervisor was built from the same spec and build.
    bool verify(char* why, std::size_t n) {
#ifdef AION_HOST_BUILD
        (void)why;
        (void)n;
        return true;
#else
        if (!ensure_open()) {
            std::snprintf(why, n, "supervisor_unavailable");
            return false;
        }
        proto::HelloRequest req{proto::MSG_HELLO, proto::PROTOCOL_VERSION, 0};
        proto::HelloReply rep{};
        std::uint64_t timeout = gen::IPC_TIMEOUT_NS * 5;
        TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY, nullptr, &timeout, nullptr);
        if (MsgSend(coid_, &req, sizeof(req), &rep, sizeof(rep)) == -1) {
            close();
            std::snprintf(why, n, "supervisor_unavailable");
            return false;
        }
        rep.spec_hash[sizeof(rep.spec_hash) - 1] = '\0';
        rep.build_id[sizeof(rep.build_id) - 1] = '\0';
        if (rep.status != proto::E_OK || rep.ncomp != gen::NCOMP || std::strcmp(rep.spec_hash, gen::SPEC_HASH) != 0 ||
            std::strcmp(rep.build_id, gen::BUILD_ID) != 0) {
            std::snprintf(why, n, "supervisor_build_mismatch");
            return false;
        }
        return true;
#endif
    }

private:
#ifndef AION_HOST_BUILD
    bool ensure_open() {
        if (coid_ != -1) return true;
        coid_ = name_open(proto::SUPERVISOR_NAME, 0);
        return coid_ != -1;
    }
    void close() {
        if (coid_ != -1) {
            name_close(coid_);
            coid_ = -1;
        }
    }
    int coid_ = -1;
#else
    void close() {}
#endif
};

// ---------------------------------------------------------------------------
// serial port
// ---------------------------------------------------------------------------
speed_t baud_constant(int baud) {
    switch (baud) {
        case 57600: return B57600;
        case 115200: return B115200;
        case 230400: return B230400;
        default: return 0;
    }
}

int open_serial(const char* dev, int baud) {
    const int fd = open(dev, O_RDWR | O_NOCTTY | O_NONBLOCK);
    if (fd < 0) return -1;
    termios t{};
    if (tcgetattr(fd, &t) == 0) {
        t.c_iflag &= ~static_cast<tcflag_t>(IGNBRK | BRKINT | PARMRK | ISTRIP | INLCR | IGNCR | ICRNL | IXON | IXOFF);
        t.c_oflag &= ~static_cast<tcflag_t>(OPOST);
        t.c_lflag &= ~static_cast<tcflag_t>(ECHO | ECHONL | ICANON | ISIG | IEXTEN);
        t.c_cflag &= ~static_cast<tcflag_t>(CSIZE | PARENB | CSTOPB);
        t.c_cflag |= CS8 | CLOCAL | CREAD;
        t.c_cc[VMIN] = 0;
        t.c_cc[VTIME] = 0;
        const speed_t sp = baud_constant(baud);
        cfsetispeed(&t, sp);
        cfsetospeed(&t, sp);
        tcsetattr(fd, TCSANOW, &t);  // a pty used by the emulator may ignore the speed
    }
    return fd;
}

// ---------------------------------------------------------------------------
// shared state between the control loop and the host threads
// ---------------------------------------------------------------------------
enum class Phase { Idle, Aligning, Running };

const char* phase_name(Phase p) {
    return p == Phase::Idle ? "idle" : p == Phase::Aligning ? "aligning" : "running";
}

struct Snapshot {
    Phase phase = Phase::Idle;
    bool link = false;
    std::uint32_t flags = 0;
    std::int32_t front_mm = -1;
    std::int64_t x_mm = 0;
    std::int32_t v_mm_s = 0;
    std::int64_t tick = -1;
    std::uint64_t frames = 0;
    std::uint64_t bad_frames = 0;
    std::uint64_t jitter_max_us = 0;
    std::uint64_t overruns = 0;
};

struct Shared {
    std::mutex m;
    bool armed = false;
    bool run_requested = false;
    bool stop_requested = false;
    std::int64_t max_ticks = 0;
    std::int64_t goal_mm = 0;
    std::int32_t max_speed = 0;
    ctrl::FaultTable faults;
    ctrl::Calibration cal;
    ctrl::Source bind[gen::NCOMP] = {};
    bool host_connected = false;
    std::uint64_t host_last_ns = 0;
    Snapshot snap;
    mcu::Info info;
    bool have_info = false;
};

class Outbox {
public:
    explicit Outbox(std::size_t cap) : cap_(cap) {}
    void push(std::string line) {
        {
            std::lock_guard<std::mutex> g(m_);
            if (q_.size() >= cap_) {
                ++dropped_;
                return;
            }
            q_.push_back(std::move(line));
        }
        cv_.notify_one();
    }
    bool pop(std::string& out, int timeout_ms) {
        std::unique_lock<std::mutex> g(m_);
        if (!cv_.wait_for(g, std::chrono::milliseconds(timeout_ms), [&] { return !q_.empty(); })) return false;
        out = std::move(q_.front());
        q_.pop_front();
        return true;
    }
    void clear() {
        std::lock_guard<std::mutex> g(m_);
        q_.clear();
    }
    std::uint64_t dropped() {
        std::lock_guard<std::mutex> g(m_);
        return dropped_;
    }

private:
    std::mutex m_;
    std::condition_variable cv_;
    std::deque<std::string> q_;
    std::size_t cap_;
    std::uint64_t dropped_ = 0;
};

Shared g_shared;
Outbox g_out(20000);
std::atomic<int> g_client{-1};
PolicyLink g_policy;

bool send_all(int fd, const char* data, std::size_t len) {
    std::size_t sent = 0;
    while (sent < len) {
#ifdef MSG_NOSIGNAL
        const ssize_t n = send(fd, data + sent, len - sent, MSG_NOSIGNAL);
#else
        const ssize_t n = send(fd, data + sent, len - sent, 0);
#endif
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        if (n == 0) return false;
        sent += static_cast<std::size_t>(n);
    }
    return true;
}

std::string fmt(const char* f, ...) __attribute__((format(printf, 1, 2)));
std::string fmt(const char* f, ...) {
    char buf[1024];
    va_list ap;
    va_start(ap, f);
    const int n = std::vsnprintf(buf, sizeof(buf), f, ap);
    va_end(ap);
    return std::string(buf, n > 0 ? std::min<std::size_t>(static_cast<std::size_t>(n), sizeof(buf) - 1) : 0);
}

// ---------------------------------------------------------------------------
// host command handling (network thread; holds the shared lock briefly)
// ---------------------------------------------------------------------------
std::string handle_command(char* line) {
    char* tok[8];
    const int n = ctrl::split(line, tok, 8);
    if (n == 0) return "ERR EMPTY";
    std::lock_guard<std::mutex> g(g_shared.m);
    Shared& s = g_shared;
    s.host_last_ns = now_ns();
    const char* cmd = tok[0];
    const bool busy = s.snap.phase != Phase::Idle;

    if (std::strcmp(cmd, "PING") == 0 && n == 1) return "PONG";
    if (std::strcmp(cmd, "HELLO") == 0 && n == 1) {
        return fmt("HELLO 1 %s %s %u %s %s %s", gen::SPEC_HASH, gen::BUILD_ID, gen::NCOMP, PLATFORM,
                   s.have_info ? s.info.board : "-", s.have_info ? s.info.firmware : "-");
    }
    if (std::strcmp(cmd, "STATUS") == 0 && n == 1) {
        bool bound = true;
        for (std::uint32_t i = 0; i < gen::NCOMP; ++i) bound = bound && s.bind[i] != ctrl::Source::None;
        const Snapshot& p = s.snap;
        return fmt("STATUS phase=%s armed=%d link=%d flags=%u front_mm=%d x_mm=%lld v_mm_s=%d tick=%lld frames=%llu "
                   "bad_frames=%llu jitter_max_us=%llu overruns=%llu bound=%d cal=%d faults=%d dropped=%llu",
                   phase_name(p.phase), s.armed ? 1 : 0, p.link ? 1 : 0, p.flags, p.front_mm,
                   static_cast<long long>(p.x_mm), p.v_mm_s, static_cast<long long>(p.tick),
                   static_cast<unsigned long long>(p.frames), static_cast<unsigned long long>(p.bad_frames),
                   static_cast<unsigned long long>(p.jitter_max_us), static_cast<unsigned long long>(p.overruns),
                   bound ? 1 : 0, s.cal.complete() ? 1 : 0, s.faults.size(),
                   static_cast<unsigned long long>(g_out.dropped()));
    }
    if (std::strcmp(cmd, "BIND") == 0 && n == 3) {
        long long i;
        if (busy) return "ERR BIND busy";
        if (!ctrl::parse_ll(tok[1], 0, gen::NCOMP - 1, i)) return "ERR BIND bad_component";
        const ctrl::Source src = ctrl::parse_source(tok[2]);
        if (src == ctrl::Source::None) return "ERR BIND unknown_source";
        for (std::uint32_t k = 0; k < gen::NCOMP; ++k) {
            if (k != static_cast<std::uint32_t>(i) && s.bind[k] == src) return "ERR BIND source_in_use";
        }
        s.bind[i] = src;
        return "OK BIND";
    }
    if (std::strcmp(cmd, "CAL") == 0 && n == 3) {
        long long v;
        if (busy) return "ERR CAL busy";
        if (!ctrl::ident_ok(tok[1], 32) || !ctrl::parse_ll(tok[2], 0, 1000000, v) || !s.cal.set(tok[1], v)) {
            return "ERR CAL bad_value";
        }
        return "OK CAL";
    }
    if (std::strcmp(cmd, "ARM") == 0 && n == 1) {
        if (!s.snap.link) return "ERR ARM mcu_link_down";
        if (s.snap.flags & mcu::F_ESTOP) return "ERR ARM estop_engaged";
        if (!(s.snap.flags & mcu::F_MOTOR_POWER)) return "ERR ARM no_motor_power";
        if (s.snap.flags & mcu::F_MOTOR_FAULT) return "ERR ARM motor_fault";
        s.armed = true;
        return "OK ARM";
    }
    if (std::strcmp(cmd, "DISARM") == 0 && n == 1) {
        s.armed = false;
        s.run_requested = false;
        return "OK DISARM";
    }
    if (std::strcmp(cmd, "FAULT") == 0 && n == 6) {
        long long comp, start, end;
        if (!ctrl::ident_ok(tok[1], 15)) return "ERR FAULT bad_id";
        if (!ctrl::parse_ll(tok[2], 0, gen::NCOMP - 1, comp) || !ctrl::parse_ll(tok[4], 1, proto::MAX_TICK, start) ||
            !ctrl::parse_ll(tok[5], 2, proto::MAX_TICK, end)) {
            return fmt("ERR FAULT %s bad_value", tok[1]);
        }
        ctrl::FaultEffect fx = std::strcmp(tok[3], "freeze") == 0    ? ctrl::FaultEffect::Freeze
                               : std::strcmp(tok[3], "invalid") == 0 ? ctrl::FaultEffect::Invalid
                                                                     : ctrl::FaultEffect::None;
        // a fault must start at least 2 ticks in the future of a running loop
        const std::int64_t horizon = s.snap.phase == Phase::Running ? s.snap.tick + 2 : -1;
        const char* err = s.faults.add(tok[1], static_cast<std::uint32_t>(comp), fx, start, end, horizon);
        return err ? fmt("ERR FAULT %s %s", tok[1], err) : fmt("OK FAULT %s", tok[1]);
    }
    if (std::strcmp(cmd, "CANCEL") == 0 && n == 2) {
        const std::int64_t horizon = s.snap.phase == Phase::Running ? s.snap.tick + 2 : -1;
        const char* err = s.faults.cancel(tok[1], horizon);
        return err ? fmt("ERR CANCEL %s %s", tok[1], err) : fmt("OK CANCEL %s", tok[1]);
    }
    if (std::strcmp(cmd, "RUN") == 0 && n == 4) {
        long long max_ticks, goal, speed;
        if (busy) return "ERR RUN busy";
        if (!s.armed) return "ERR RUN not_armed";
        for (std::uint32_t i = 0; i < gen::NCOMP; ++i) {
            if (s.bind[i] == ctrl::Source::None) return "ERR RUN unbound_component";
        }
        if (!s.cal.complete()) return "ERR RUN calibration_incomplete";
        if (!ctrl::parse_ll(tok[1], 1, ctrl::MAX_RUN_TICKS, max_ticks) || !ctrl::parse_ll(tok[2], 1, 1000000, goal) ||
            !ctrl::parse_ll(tok[3], 1, gen::MAX_SPEED_MM_S, speed)) {
            return "ERR RUN bad_value";
        }
        char why[64];
        if (!g_policy.verify(why, sizeof(why))) return fmt("ERR RUN %s", why);
        s.max_ticks = max_ticks;
        s.goal_mm = goal;
        s.max_speed = static_cast<std::int32_t>(speed);
        s.stop_requested = false;
        s.run_requested = true;
        s.snap.phase = Phase::Aligning;  // reported immediately; the loop confirms
        return "OK RUN";
    }
    if (std::strcmp(cmd, "STOP") == 0 && n == 1) {
        s.stop_requested = true;
        s.run_requested = false;
        return "OK STOP";
    }
    return "ERR UNKNOWN";
}

void writer_thread() {
    std::string line;
    while (!g_stop) {
        if (!g_out.pop(line, 100)) continue;
        const int fd = g_client.load();
        if (fd < 0) continue;  // no host: records are dropped (and counted only while a host is attached)
        line.push_back('\n');
        if (!send_all(fd, line.data(), line.size())) shutdown(fd, SHUT_RDWR);
    }
}

void net_thread(int lfd) {
    while (!g_stop) {
        pollfd pfd{lfd, POLLIN, 0};
        if (poll(&pfd, 1, 200) <= 0) continue;  // wake periodically to notice shutdown
        const int cfd = accept(lfd, nullptr, nullptr);
        if (cfd < 0) {
            if (errno == EINTR) continue;
            if (g_stop) break;
            std::this_thread::sleep_for(std::chrono::milliseconds(100));
            continue;
        }
        const int one = 1;
        setsockopt(cfd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
        g_out.clear();
        {
            std::lock_guard<std::mutex> g(g_shared.m);
            g_shared.host_connected = true;
            g_shared.host_last_ns = now_ns();
        }
        g_client = cfd;
        char buf[512];
        std::size_t used = 0;
        bool alive = true;
        while (alive && !g_stop) {
            pollfd cp{cfd, POLLIN, 0};
            if (poll(&cp, 1, 200) == 0) continue;
            const ssize_t r = recv(cfd, buf + used, sizeof(buf) - used, 0);
            if (r < 0 && errno == EINTR) continue;
            if (r <= 0) break;
            used += static_cast<std::size_t>(r);
            std::size_t start = 0;
            for (;;) {
                char* nl = static_cast<char*>(std::memchr(buf + start, '\n', used - start));
                if (!nl) break;
                *nl = '\0';
                if (nl > buf + start && nl[-1] == '\r') nl[-1] = '\0';
                char* line = buf + start;
                start = static_cast<std::size_t>(nl - buf) + 1;
                if (std::strcmp(line, "QUIT") == 0) {
                    alive = false;
                    break;
                }
                g_out.push(handle_command(line));
            }
            if (start > 0) {
                std::memmove(buf, buf + start, used - start);
                used -= start;
            }
            if (used == sizeof(buf)) {
                g_out.push("ERR OVERSIZE");
                break;
            }
        }
        {
            std::lock_guard<std::mutex> g(g_shared.m);
            g_shared.host_connected = false;
            g_shared.armed = false;  // never stay armed without an operator connection
        }
        g_client = -1;
        shutdown(cfd, SHUT_RDWR);
        close(cfd);
    }
}

// ---------------------------------------------------------------------------
// control loop
// ---------------------------------------------------------------------------
struct LoopState {
    Phase phase = Phase::Idle;
    std::int64_t tick = 0;
    std::uint64_t align_started_ns = 0;
    std::uint64_t next_request_id = 1;
    std::uint32_t cmd_seq = 0;
    std::uint32_t prev_flags = 0;
    bool prev_link = false;
    bool have_frame = false;
    std::uint64_t last_frame_ns = 0;
    std::uint64_t last_query_ns = 0;
    const char* halt_reason = nullptr;  // e-stop / MCU watchdog seen: end once the wheels stop
    std::int64_t halt_tick = 0;
    mcu::Telemetry latest{};
    ctrl::Tracker tracker;
    ctrl::Odometry odo;
};

void emit_hw(std::int64_t tick, const char* type, const std::string& detail) {
    g_out.push(fmt("HW %lld %s %s", static_cast<long long>(tick), type, detail.c_str()));
}

void hardware_events(LoopState& L, std::int64_t tick, bool link) {
    const std::uint32_t f = L.latest.flags;
    const std::uint32_t changed = f ^ L.prev_flags;
    if (link != L.prev_link) emit_hw(tick, link ? "mcu_link_restored" : "mcu_link_lost", fmt("timeout_ms=%d", ctrl::MCU_LINK_TIMEOUT_MS));
    if (link) {
        if (changed & mcu::F_ESTOP) emit_hw(tick, (f & mcu::F_ESTOP) ? "estop_engaged" : "estop_released", "source=button");
        if ((changed & mcu::F_MOTOR_POWER) && !(f & mcu::F_ESTOP)) {
            emit_hw(tick, (f & mcu::F_MOTOR_POWER) ? "motor_power_restored" : "motor_power_lost", "source=supply_sense");
        }
        if ((changed & mcu::F_WATCHDOG) && (f & mcu::F_WATCHDOG)) emit_hw(tick, "mcu_watchdog", "timeout_ms=100");
        if ((changed & mcu::F_MOTOR_FAULT) && (f & mcu::F_MOTOR_FAULT)) emit_hw(tick, "motor_fault", "source=driver");
        L.prev_flags = f;
    }
    L.prev_link = link;
}

void end_run(LoopState& L, const char* status, const char* reason) {
    g_out.push(fmt("END %s %lld %s", status, static_cast<long long>(L.phase == Phase::Running ? L.tick - 1 : -1), reason));
    std::lock_guard<std::mutex> g(g_shared.m);
    g_shared.armed = false;  // every run ends disarmed; the operator re-arms explicitly
    g_shared.run_requested = false;
    g_shared.stop_requested = false;
    g_shared.faults.clear();
    L.phase = Phase::Idle;
}

void control_loop(int serial_fd) {
    LoopState L;
    mcu::LineAssembler assembler;
    std::uint64_t frames = 0, bad = 0, jitter_max_us = 0, overruns = 0;
    const std::uint64_t period = static_cast<std::uint64_t>(gen::STEP_MS) * 1000000ull;
    std::uint64_t deadline = now_ns();
    char out[160];
    char rx[512];

    while (!g_stop) {
        deadline += period;
        sleep_until_ns(deadline);
        const std::uint64_t woke = now_ns();
        const std::uint64_t late_us = woke > deadline ? (woke - deadline) / 1000 : 0;
        if (late_us > jitter_max_us) jitter_max_us = late_us;
        if (woke > deadline + period) {  // a whole period missed: resynchronise, count it
            ++overruns;
            deadline = woke;
        }

        // 1. serial input
        ctrl::TickInput in;
        for (;;) {
            const ssize_t r = read(serial_fd, rx, sizeof(rx));
            if (r <= 0) break;
            assembler.feed(rx, static_cast<std::size_t>(r), [&](const char* line, std::size_t len) {
                mcu::Telemetry t;
                mcu::Info info;
                const mcu::FrameKind k = mcu::parse(line, len, t, info);
                if (k == mcu::FrameKind::Telemetry) {
                    L.latest = t;
                    L.have_frame = true;
                    L.last_frame_ns = woke;
                    in.new_frame = true;
                    ++frames;
                } else if (k == mcu::FrameKind::Info) {
                    std::lock_guard<std::mutex> g(g_shared.m);
                    g_shared.info = info;
                    g_shared.have_info = true;
                } else {
                    ++bad;
                }
            });
        }
        const bool link = L.have_frame && woke - L.last_frame_ns <= ctrl::MCU_LINK_TIMEOUT_MS * 1000000ull;
        in.link_up = link;
        in.latest = L.latest;
        in.last_cmd_seq = L.cmd_seq;

        // 2. commands from the host
        bool armed, run_req, stop_req, host_ok;
        std::int64_t max_ticks, goal_mm;
        std::int32_t max_speed;
        ctrl::FaultTable faults;
        ctrl::Calibration cal;
        {
            std::lock_guard<std::mutex> g(g_shared.m);
            armed = g_shared.armed;
            run_req = g_shared.run_requested;
            stop_req = g_shared.stop_requested;
            host_ok = g_shared.host_connected && woke - g_shared.host_last_ns <= ctrl::HOST_TIMEOUT_MS * 1000000ull;
            max_ticks = g_shared.max_ticks;
            goal_mm = g_shared.goal_mm;
            max_speed = g_shared.max_speed;
            faults = g_shared.faults;
            cal = g_shared.cal;
            for (std::uint32_t i = 0; i < gen::NCOMP; ++i) L.tracker.bind[i] = g_shared.bind[i];
            if (!g_shared.have_info && woke - L.last_query_ns > 1000000000ull) {
                L.last_query_ns = woke;
                const std::size_t qn = mcu::format_query(out, sizeof(out));
                if (qn) (void)!write(serial_fd, out, qn);
            }
        }

        // 3. phase machine
        std::int32_t target = 0;
        if (L.phase == Phase::Idle && run_req) {
            L.phase = Phase::Aligning;
            L.align_started_ns = woke;
        }
        if (L.phase == Phase::Aligning) {
            if (!armed || stop_req) {
                end_run(L, "STOPPED", armed ? "host_stop" : "disarmed");
            } else if (L.tracker.all_fresh(in) && link) {
                L.phase = Phase::Running;
                L.tick = 0;
                L.tracker.reset_run();
                L.odo.reset(L.latest);
                L.prev_flags = L.latest.flags;
                L.prev_link = link;
                L.halt_reason = nullptr;
                g_out.push(fmt("START %llu %s", static_cast<unsigned long long>(L.next_request_id), gen::BUILD_ID));
            } else if (woke - L.align_started_ns > ctrl::RUN_ALIGN_TIMEOUT_MS * 1000000ull) {
                end_run(L, "FAILED", "sensors_not_fresh");
            } else {
                L.tracker.commit(in);
            }
        } else if (L.phase == Phase::Idle) {
            L.tracker.commit(in);
            L.prev_flags = L.latest.flags;
            L.prev_link = link;
        }

        if (L.phase == Phase::Running) {
            const std::int64_t tick = L.tick;
            hardware_events(L, tick, link);
            std::uint32_t valid_mask, frozen, invalid;
            L.tracker.update(tick, in, faults, valid_mask, frozen, invalid);
            if (in.new_frame) L.odo.update(L.latest, cal);
            const ctrl::Proposal prop = ctrl::plan(L.odo.x_mm(), goal_mm, L.latest.front_mm, max_speed, cal);

            proto::Request req{};
            req.type = proto::MSG_STEP;
            req.version = proto::PROTOCOL_VERSION;
            req.ncomp = gen::NCOMP;
            req.request_id = L.next_request_id++;
            req.tick = tick;
            req.valid_mask = valid_mask;
            req.proposed_mm_s = prop.mm_s;
            for (std::uint32_t i = 0; i < proto::MAX_COMPONENTS; ++i) req.last_tick[i] = i < gen::NCOMP ? L.tracker.last(i) : -1;
            proto::Reply rep{};
            std::uint64_t ipc_ns = 0;
            const std::uint32_t err = g_policy.step(req, rep, ipc_ns);
            if (err == proto::E_OK) target = rep.target_mm_s;

            // 4. actuate (only the authorized target ever reaches the MCU)
            const std::size_t cn = mcu::format_command(out, sizeof(out), ++L.cmd_seq, cal.mm_s_to_ticks_s(target),
                                                       err == proto::E_OK && armed ? mcu::C_ARM : 0u);
            if (cn) (void)!write(serial_fd, out, cn);

            // 5. trace record
            std::string rec = fmt("T %lld %llu %u %u %u %d %s %s %llu %d %u %llu %llu %lld %d %d %u %llu %d",
                                  static_cast<long long>(tick), static_cast<unsigned long long>(req.request_id), valid_mask,
                                  frozen, invalid, prop.mm_s, prop.phase, proto::error_name(err),
                                  static_cast<unsigned long long>(err == proto::E_OK ? rep.available_mask : 0), target,
                                  err == proto::E_OK ? rep.reason : 0u,
                                  static_cast<unsigned long long>(err == proto::E_OK ? rep.eval_ns : 0),
                                  static_cast<unsigned long long>(ipc_ns), static_cast<long long>(L.odo.x_mm()),
                                  L.odo.v_mm_s(), L.latest.front_mm, L.latest.flags,
                                  static_cast<unsigned long long>(late_us), link ? 1 : 0);
            for (std::uint32_t i = 0; i < gen::NCOMP; ++i) rec += fmt(" %lld", static_cast<long long>(L.tracker.last(i)));
            g_out.push(std::move(rec));
            L.tick++;

            if (!L.halt_reason && link && (L.latest.flags & (mcu::F_ESTOP | mcu::F_WATCHDOG))) {
                L.halt_reason = (L.latest.flags & mcu::F_ESTOP) ? "estop_engaged" : "mcu_watchdog";
                L.halt_tick = tick;
            }
            const bool halted = L.halt_reason &&
                                (std::abs(L.odo.v_mm_s()) <= 5 || tick - L.halt_tick >= 3000 / static_cast<std::int64_t>(gen::STEP_MS));

            if (err != proto::E_OK) end_run(L, "FAILED", "supervisor_error");
            else if (halted) end_run(L, std::strcmp(L.halt_reason, "estop_engaged") == 0 ? "STOPPED" : "FAILED", L.halt_reason);
            else if (!host_ok) end_run(L, "FAILED", "host_link_lost");
            else if (stop_req) end_run(L, "STOPPED", "host_stop");
            else if (!armed) end_run(L, "STOPPED", "disarmed");
            else if (L.odo.x_mm() >= goal_mm) end_run(L, "COMPLETED", "goal_reached");
            else if (L.tick >= max_ticks) end_run(L, "COMPLETED", "max_ticks");
        } else {
            // idle heartbeat: keeps the MCU watchdog fed with a zero target
            const std::size_t cn = mcu::format_command(out, sizeof(out), ++L.cmd_seq, 0, armed ? mcu::C_ARM : 0u);
            if (cn) (void)!write(serial_fd, out, cn);
        }

        // 6. status snapshot for the host
        {
            std::lock_guard<std::mutex> g(g_shared.m);
            Snapshot& s = g_shared.snap;
            if (!(L.phase == Phase::Idle && g_shared.run_requested)) s.phase = L.phase;
            s.link = link;
            s.flags = L.latest.flags;
            s.front_mm = L.latest.front_mm;
            s.x_mm = L.odo.x_mm();
            s.v_mm_s = L.odo.v_mm_s();
            s.tick = L.phase == Phase::Running ? L.tick : -1;
            s.frames = frames;
            s.bad_frames = bad + assembler.dropped();
            s.jitter_max_us = jitter_max_us;
            s.overruns = overruns;
        }
    }
    // shutdown: leave the motors commanded to zero and disarmed
    const std::size_t cn = mcu::format_command(out, sizeof(out), ++L.cmd_seq, 0, 0);
    if (cn) (void)!write(serial_fd, out, cn);
}

void set_realtime(int priority) {
    if (priority <= 0) return;
#ifndef AION_HOST_BUILD
    sched_param sp{};
    sp.sched_priority = priority;
    const int rc = pthread_setschedparam(pthread_self(), SCHED_FIFO, &sp);
    if (rc != 0) std::fprintf(stderr, "aion_controller: SCHED_FIFO %d failed: %s\n", priority, std::strerror(rc));
#endif
}

}  // namespace

int main(int argc, char** argv) {
    const char* device = nullptr;
    int baud = 115200;
    int port = ctrl::CONTROL_PORT_DEFAULT;
    const char* bind_addr = "0.0.0.0";
    int priority = 30;
    int opt;
    while ((opt = getopt(argc, argv, "d:s:p:b:r:")) != -1) {
        switch (opt) {
            case 'd': device = optarg; break;
            case 's': baud = std::atoi(optarg); break;
            case 'p': port = std::atoi(optarg); break;
            case 'b': bind_addr = optarg; break;
            case 'r': priority = std::atoi(optarg); break;
            default:
                std::fprintf(stderr, "usage: %s -d /dev/ser1 [-s baud] [-p port] [-b bind_addr] [-r priority]\n", argv[0]);
                return 2;
        }
    }
    if (device == nullptr || baud_constant(baud) == 0 || port <= 0 || port > 65535) {
        std::fprintf(stderr, "aion_controller: -d <serial device> is required; baud 57600|115200|230400\n");
        return 2;
    }

    struct sigaction sa;
    std::memset(&sa, 0, sizeof(sa));
    sa.sa_handler = on_signal;
    sigaction(SIGTERM, &sa, nullptr);
    sigaction(SIGINT, &sa, nullptr);
    signal(SIGPIPE, SIG_IGN);

    const int sfd = open_serial(device, baud);
    if (sfd < 0) {
        std::fprintf(stderr, "aion_controller: cannot open %s: %s\n", device, std::strerror(errno));
        return 1;
    }

    const int lfd = socket(AF_INET, SOCK_STREAM, 0);
    const int one = 1;
    setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<std::uint16_t>(port));
    if (inet_pton(AF_INET, bind_addr, &addr.sin_addr) != 1 || bind(lfd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 ||
        listen(lfd, 1) != 0) {
        std::fprintf(stderr, "aion_controller: cannot listen on %s:%d: %s\n", bind_addr, port, std::strerror(errno));
        return 1;
    }
    std::fprintf(stderr, "aion_controller: %s build=%s spec=%.12s serial=%s port=%d\n", PLATFORM, gen::BUILD_ID,
                 gen::SPEC_HASH, device, port);

    std::thread net(net_thread, lfd);
    std::thread writer(writer_thread);
    set_realtime(priority);
    control_loop(sfd);

    shutdown(lfd, SHUT_RDWR);
    close(lfd);
    const int c = g_client.load();
    if (c >= 0) shutdown(c, SHUT_RDWR);
    net.join();
    writer.join();
    close(sfd);
    std::fprintf(stderr, "aion_controller: stopped\n");
    return 0;
}
