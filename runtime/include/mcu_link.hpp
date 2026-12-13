// ESP32 <-> aion_controller serial protocol v1 (see contracts/mcu_protocol.md).
//
//   MCU -> QNX  $T,<seq>,<mcu_ms>,<flags>,<lidar_seq>,<front_mm>,<enc_seq>,<left>,<right>,<cmd_ack>*CRC
//   MCU -> QNX  $I,<firmware>,<proto>,<board>*CRC
//   QNX -> MCU  $C,<seq>,<target_ticks_s>,<cmd_flags>*CRC
//   QNX -> MCU  $Q*CRC
//
// CRC-16/CCITT-FALSE over the characters between '$' and '*', 4 upper-case
// hex digits. Portable (no QNX headers) so it is unit-tested on the host.
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>

namespace aion {
namespace mcu {

inline constexpr std::size_t MAX_FRAME = 128;
inline constexpr int PROTO_VERSION = 1;

enum Flag : std::uint32_t {
    F_MOTOR_POWER = 1u << 0,
    F_ESTOP = 1u << 1,
    F_WATCHDOG = 1u << 2,
    F_LIDAR_OK = 1u << 3,
    F_ENC_OK = 1u << 4,
    F_MOTOR_FAULT = 1u << 5,
    F_ARMED = 1u << 6,
};

enum CmdFlag : std::uint32_t { C_ARM = 1u << 0 };

inline std::uint16_t crc16(const char* data, std::size_t len) noexcept {
    std::uint16_t crc = 0xFFFF;
    for (std::size_t i = 0; i < len; ++i) {
        crc = static_cast<std::uint16_t>(crc ^ (static_cast<std::uint8_t>(data[i]) << 8));
        for (int b = 0; b < 8; ++b) {
            crc = (crc & 0x8000) ? static_cast<std::uint16_t>((crc << 1) ^ 0x1021) : static_cast<std::uint16_t>(crc << 1);
        }
    }
    return crc;
}

struct Telemetry {
    std::uint32_t seq = 0;
    std::uint32_t mcu_ms = 0;
    std::uint32_t flags = 0;
    std::uint32_t lidar_seq = 0;
    std::int32_t front_mm = -1;
    std::uint32_t enc_seq = 0;
    std::int32_t left = 0;
    std::int32_t right = 0;
    std::uint32_t cmd_ack = 0;
};

struct Info {
    char firmware[25] = {0};
    int proto = 0;
    char board[25] = {0};
};

enum class FrameKind { None, Telemetry, Info, Bad };

namespace detail {

inline bool parse_int(const char* s, std::size_t len, long long lo, long long hi, long long& out) noexcept {
    if (len == 0 || len > 12) return false;
    std::size_t i = 0;
    bool neg = false;
    if (s[0] == '-') {
        neg = true;
        i = 1;
        if (len == 1) return false;
    }
    if (s[i] == '0' && len - i > 1) return false;  // no leading zeros
    long long v = 0;
    for (; i < len; ++i) {
        if (s[i] < '0' || s[i] > '9') return false;
        v = v * 10 + (s[i] - '0');
    }
    if (neg) v = -v;
    if (v < lo || v > hi) return false;
    out = v;
    return true;
}

inline bool token_ok(const char* s, std::size_t len) noexcept {
    if (len == 0 || len > 24) return false;
    for (std::size_t i = 0; i < len; ++i) {
        const char c = s[i];
        const bool ok = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '.' ||
                        c == '_' || c == '-';
        if (!ok) return false;
    }
    return true;
}

}  // namespace detail

// Parses one line without the trailing newline ('\r' tolerated).
inline FrameKind parse(const char* line, std::size_t len, Telemetry& t, Info& info) noexcept {
    if (len > 0 && line[len - 1] == '\r') --len;
    if (len < 7 || len > MAX_FRAME || line[0] != '$' || line[len - 5] != '*') return FrameKind::Bad;
    const char* body = line + 1;
    const std::size_t blen = len - 6;
    unsigned crc_rx = 0;
    for (std::size_t i = len - 4; i < len; ++i) {
        const char c = line[i];
        unsigned d;
        if (c >= '0' && c <= '9') d = static_cast<unsigned>(c - '0');
        else if (c >= 'A' && c <= 'F') d = static_cast<unsigned>(c - 'A' + 10);
        else return FrameKind::Bad;
        crc_rx = (crc_rx << 4) | d;
    }
    if (crc16(body, blen) != crc_rx) return FrameKind::Bad;

    const char* tok[13];
    std::size_t tlen[13];
    std::size_t n = 0;
    std::size_t start = 0;
    for (std::size_t i = 0; i <= blen; ++i) {
        if (i == blen || body[i] == ',') {
            if (n == 13) return FrameKind::Bad;
            tok[n] = body + start;
            tlen[n] = i - start;
            ++n;
            start = i + 1;
        }
    }
    if (tlen[0] != 1) return FrameKind::Bad;
    long long v[10];
    if (tok[0][0] == 'T' && n == 10) {
        const long long U32 = 4294967295LL;
        const long long lo[10] = {0, 0, 0, 0, 0, -1, 0, -2147483648LL, -2147483648LL, 0};
        const long long hi[10] = {0, U32, U32, 255, U32, 65535, U32, 2147483647LL, 2147483647LL, U32};
        for (std::size_t i = 1; i < 10; ++i) {
            if (!detail::parse_int(tok[i], tlen[i], lo[i], hi[i], v[i])) return FrameKind::Bad;
        }
        t.seq = static_cast<std::uint32_t>(v[1]);
        t.mcu_ms = static_cast<std::uint32_t>(v[2]);
        t.flags = static_cast<std::uint32_t>(v[3]);
        t.lidar_seq = static_cast<std::uint32_t>(v[4]);
        t.front_mm = static_cast<std::int32_t>(v[5]);
        t.enc_seq = static_cast<std::uint32_t>(v[6]);
        t.left = static_cast<std::int32_t>(v[7]);
        t.right = static_cast<std::int32_t>(v[8]);
        t.cmd_ack = static_cast<std::uint32_t>(v[9]);
        return FrameKind::Telemetry;
    }
    if (tok[0][0] == 'I' && n == 4) {
        if (!detail::token_ok(tok[1], tlen[1]) || !detail::token_ok(tok[3], tlen[3])) return FrameKind::Bad;
        if (!detail::parse_int(tok[2], tlen[2], 0, 255, v[2])) return FrameKind::Bad;
        std::memcpy(info.firmware, tok[1], tlen[1]);
        info.firmware[tlen[1]] = '\0';
        info.proto = static_cast<int>(v[2]);
        std::memcpy(info.board, tok[3], tlen[3]);
        info.board[tlen[3]] = '\0';
        return FrameKind::Info;
    }
    return FrameKind::Bad;
}

inline std::size_t format_frame(char* buf, std::size_t size, const char* body) noexcept {
    const std::size_t blen = std::strlen(body);
    if (blen + 8 > size) return 0;
    const int n = std::snprintf(buf, size, "$%s*%04X\n", body, static_cast<unsigned>(crc16(body, blen)));
    return n > 0 && static_cast<std::size_t>(n) < size ? static_cast<std::size_t>(n) : 0;
}

inline std::size_t format_command(char* buf, std::size_t size, std::uint32_t seq, std::int32_t target_ticks_s,
                                  std::uint32_t flags) noexcept {
    char body[64];
    std::snprintf(body, sizeof(body), "C,%u,%d,%u", seq, target_ticks_s, flags);
    return format_frame(buf, size, body);
}

inline std::size_t format_query(char* buf, std::size_t size) noexcept { return format_frame(buf, size, "Q"); }

// Accumulates bytes from a non-blocking serial fd into complete lines.
class LineAssembler {
public:
    // Feeds bytes; calls on_line(const char*, size_t) per complete line.
    // Over-long garbage is dropped and counted.
    template <typename F>
    void feed(const char* data, std::size_t len, F&& on_line) {
        for (std::size_t i = 0; i < len; ++i) {
            const char c = data[i];
            if (c == '\n') {
                if (!overflow_ && used_ > 0) on_line(buf_, used_);
                used_ = 0;
                overflow_ = false;
            } else if (c == '$' && used_ > 0 && !overflow_) {
                // resynchronise on a new frame start (lost newline)
                ++dropped_;
                buf_[0] = c;
                used_ = 1;
            } else if (used_ < sizeof(buf_)) {
                buf_[used_++] = c;
            } else {
                if (!overflow_) ++dropped_;
                overflow_ = true;
            }
        }
    }
    std::uint64_t dropped() const noexcept { return dropped_; }

private:
    char buf_[MAX_FRAME + 2] = {0};
    std::size_t used_ = 0;
    bool overflow_ = false;
    std::uint64_t dropped_ = 0;
};

}  // namespace mcu
}  // namespace aion
