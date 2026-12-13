// Newline-delimited ASCII host<->guest protocol (TCP, port 7070).
//
//   host  -> guest : HELLO
//   guest -> host  : HELLO 1 <spec_hash> <build_id>
//   host  -> guest : STEP id tick mask last0 ... lastN-1 speed
//   guest -> host  : OK id tick mask speed reason eval_ns ipc_ns
//                    ERR id code ipc_ns
//   host  -> guest : QUIT
//
// Portable (no QNX headers) so it can be unit-tested on the development host.
// Requires capabilities.hpp to be included first (for gen::NCOMP).
#pragma once

#include <cerrno>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>

#include "protocol.hpp"

namespace aion {
namespace wire {

inline constexpr std::size_t MAX_TOKENS = 4 + proto::MAX_COMPONENTS + 2;

enum class Command { Hello, Step, Quit, Invalid };

struct Parsed {
    Command command = Command::Invalid;
    std::uint32_t error = proto::E_MALFORMED;
    std::uint64_t request_id = 0;  // best-effort id for ERR replies
    proto::Request request{};
};

inline bool parse_u64(const char* s, std::size_t n, std::uint64_t& out) noexcept {
    if (n == 0 || n > 20) return false;
    std::uint64_t value = 0;
    for (std::size_t i = 0; i < n; ++i) {
        const char c = s[i];
        if (c < '0' || c > '9') return false;
        const std::uint64_t digit = static_cast<std::uint64_t>(c - '0');
        if (value > (UINT64_MAX - digit) / 10u) return false;
        value = value * 10u + digit;
    }
    if (n > 1 && s[0] == '0') return false;  // no leading zeros: one canonical spelling
    out = value;
    return true;
}

inline bool parse_i64(const char* s, std::size_t n, std::int64_t& out) noexcept {
    if (n == 0) return false;
    const bool neg = s[0] == '-';
    std::uint64_t mag = 0;
    if (!parse_u64(s + (neg ? 1 : 0), n - (neg ? 1u : 0u), mag)) return false;
    if (neg) {
        if (mag == 0 || mag > static_cast<std::uint64_t>(INT64_MAX)) return false;
        out = -static_cast<std::int64_t>(mag);
    } else {
        if (mag > static_cast<std::uint64_t>(INT64_MAX)) return false;
        out = static_cast<std::int64_t>(mag);
    }
    return true;
}

struct Token {
    const char* p;
    std::size_t n;
};

// Splits on single ASCII spaces. Empty tokens (double spaces), tabs and any
// non-printable byte make the line malformed.
inline std::size_t tokenize(const char* line, std::size_t len, Token* tokens, std::size_t max_tokens) noexcept {
    std::size_t count = 0;
    std::size_t start = 0;
    for (std::size_t i = 0; i <= len; ++i) {
        if (i == len || line[i] == ' ') {
            if (i == start) return 0;  // empty token
            if (count == max_tokens) return 0;
            tokens[count++] = Token{line + start, i - start};
            start = i + 1;
        } else if (static_cast<unsigned char>(line[i]) < 0x21 || static_cast<unsigned char>(line[i]) > 0x7e) {
            return 0;
        }
    }
    return count;
}

inline bool tok_eq(const Token& t, const char* word) noexcept {
    const std::size_t n = std::strlen(word);
    return t.n == n && std::memcmp(t.p, word, n) == 0;
}

// Parses one line (without the trailing '\n'; a trailing '\r' is rejected).
inline Parsed parse_line(const char* line, std::size_t len) noexcept {
    Parsed out;
    if (len == 0 || len >= proto::MAX_LINE_BYTES) {
        out.error = len == 0 ? proto::E_MALFORMED : proto::E_OVERSIZE;
        return out;
    }
    Token tokens[MAX_TOKENS + 1];
    const std::size_t n = tokenize(line, len, tokens, MAX_TOKENS + 1);
    if (n == 0) return out;

    if (tok_eq(tokens[0], "HELLO")) {
        if (n != 1) return out;
        out.command = Command::Hello;
        out.error = proto::E_OK;
        return out;
    }
    if (tok_eq(tokens[0], "QUIT")) {
        if (n != 1) return out;
        out.command = Command::Quit;
        out.error = proto::E_OK;
        return out;
    }
    if (!tok_eq(tokens[0], "STEP")) return out;

    out.command = Command::Step;
    if (n >= 2) {
        std::uint64_t id = 0;
        if (parse_u64(tokens[1].p, tokens[1].n, id)) out.request_id = id;
    }
    const std::size_t expected = 1 + 3 + gen::NCOMP + 1;
    if (n != expected) {
        out.error = proto::E_BAD_COMPONENT_COUNT;
        return out;
    }

    proto::Request& r = out.request;
    r.type = proto::MSG_STEP;
    r.version = proto::PROTOCOL_VERSION;
    r.ncomp = gen::NCOMP;

    std::uint64_t id = 0, mask = 0;
    std::int64_t tick = 0, speed = 0;
    if (!parse_u64(tokens[1].p, tokens[1].n, id) || id == 0) {
        out.error = proto::E_BAD_REQUEST_ID;
        return out;
    }
    if (!parse_i64(tokens[2].p, tokens[2].n, tick) || tick < 0 || tick > proto::MAX_TICK) {
        out.error = proto::E_BAD_TICK;
        return out;
    }
    if (!parse_u64(tokens[3].p, tokens[3].n, mask) || (mask & ~static_cast<std::uint64_t>(gen::COMPONENT_VALID_MASK)) != 0) {
        out.error = proto::E_BAD_MASK;
        return out;
    }
    for (std::uint32_t i = 0; i < gen::NCOMP; ++i) {
        std::int64_t last = 0;
        const Token& t = tokens[4 + i];
        if (!parse_i64(t.p, t.n, last) || last < -1 || last > proto::MAX_TICK) {
            out.error = proto::E_BAD_TICK;
            return out;
        }
        r.last_tick[i] = last;
    }
    for (std::uint32_t i = gen::NCOMP; i < proto::MAX_COMPONENTS; ++i) r.last_tick[i] = -1;
    const Token& st = tokens[4 + gen::NCOMP];
    if (!parse_i64(st.p, st.n, speed) || speed < 0 || speed > proto::MAX_PROPOSED_MM_S) {
        out.error = proto::E_BAD_SPEED;
        return out;
    }
    r.request_id = id;
    r.tick = tick;
    r.valid_mask = static_cast<std::uint32_t>(mask);
    r.proposed_mm_s = static_cast<std::int32_t>(speed);
    out.error = proto::E_OK;
    return out;
}

// Formatting helpers return the number of bytes written (including '\n'),
// or 0 if the buffer is too small.
inline std::size_t format_ok(char* buf, std::size_t size, const proto::Reply& r, std::uint64_t ipc_ns) noexcept {
    const int n = std::snprintf(buf, size, "OK %llu %lld %llu %d %u %llu %llu\n",
                                static_cast<unsigned long long>(r.request_id), static_cast<long long>(r.tick),
                                static_cast<unsigned long long>(r.available_mask), r.target_mm_s, r.reason,
                                static_cast<unsigned long long>(r.eval_ns), static_cast<unsigned long long>(ipc_ns));
    return (n > 0 && static_cast<std::size_t>(n) < size) ? static_cast<std::size_t>(n) : 0;
}

inline std::size_t format_err(char* buf, std::size_t size, std::uint64_t id, std::uint32_t code, std::uint64_t ipc_ns) noexcept {
    const int n = std::snprintf(buf, size, "ERR %llu %u %llu\n", static_cast<unsigned long long>(id), code,
                                static_cast<unsigned long long>(ipc_ns));
    return (n > 0 && static_cast<std::size_t>(n) < size) ? static_cast<std::size_t>(n) : 0;
}

inline std::size_t format_hello(char* buf, std::size_t size, const char* spec_hash, const char* build_id) noexcept {
    const int n = std::snprintf(buf, size, "HELLO %u %s %s\n", static_cast<unsigned>(proto::PROTOCOL_VERSION), spec_hash, build_id);
    return (n > 0 && static_cast<std::size_t>(n) < size) ? static_cast<std::size_t>(n) : 0;
}

// The reply must answer exactly this request; anything else never authorizes.
inline std::uint32_t validate_reply(const proto::Request& req, const proto::Reply& rep) noexcept {
    if (rep.type != proto::MSG_STEP_REPLY || rep.version != proto::PROTOCOL_VERSION) return proto::E_REPLY_MISMATCH;
    if (rep.status != proto::E_OK) return rep.status;
    if (rep.request_id != req.request_id || rep.tick != req.tick) return proto::E_REPLY_MISMATCH;
    if ((rep.available_mask & ~gen::ALL_NODES_MASK) != 0) return proto::E_REPLY_MISMATCH;
    if (rep.target_mm_s < 0 || rep.target_mm_s > gen::MAX_SPEED_MM_S) return proto::E_REPLY_MISMATCH;
    if (rep.reason > gen::REASON_CAPABILITY_UNAVAILABLE) return proto::E_REPLY_MISMATCH;
    if (rep.reason != gen::REASON_AUTHORIZED && rep.target_mm_s != 0) return proto::E_REPLY_MISMATCH;
    return proto::E_OK;
}

}  // namespace wire
}  // namespace aion
