// aion_controller core logic: device freshness, fault overlay, planner and
// odometry. Pure functions and small classes with no I/O and no QNX headers,
// so the logic that runs on the robot is unit-tested on the host
// (runtime/tests/controller_core_test.cpp).
//
// Requires capabilities.hpp (generated) to be included first.
#pragma once

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>

#include "mcu_link.hpp"

namespace aion {
namespace ctrl {

inline constexpr int CONTROL_PORT_DEFAULT = 7071;
inline constexpr int MCU_LINK_TIMEOUT_MS = 60;     // 3 missed 50 Hz frames = link down
inline constexpr int HOST_TIMEOUT_MS = 1000;       // no host line during a run = stop
inline constexpr int RUN_ALIGN_TIMEOUT_MS = 1000;  // sensors must be fresh together within this
inline constexpr int MAX_FAULTS = 16;
inline constexpr int MAX_RUN_TICKS = 100000;

// ---------------------------------------------------------------------------
// bindings: component -> hardware channel (from the spec's config.source)
// ---------------------------------------------------------------------------
enum class Source : std::uint8_t { None = 0, McuLidar, McuEncoders, McuMotor, McuMotorPower, Planner };

inline Source parse_source(const char* s) noexcept {
    if (std::strcmp(s, "mcu.lidar") == 0) return Source::McuLidar;
    if (std::strcmp(s, "mcu.encoders") == 0) return Source::McuEncoders;
    if (std::strcmp(s, "mcu.motor") == 0) return Source::McuMotor;
    if (std::strcmp(s, "mcu.motor_power") == 0) return Source::McuMotorPower;
    if (std::strcmp(s, "controller.planner") == 0) return Source::Planner;
    return Source::None;
}

inline bool is_mcu(Source s) noexcept { return s != Source::None && s != Source::Planner; }

// ---------------------------------------------------------------------------
// calibration (from the spec's component config, sent by the host)
// ---------------------------------------------------------------------------
struct Calibration {
    std::int32_t ticks_per_rev = 0;
    std::int32_t wheel_diameter_mm = 0;
    std::int32_t stop_distance_mm = 300;
    std::int32_t decel_mm_s2 = 400;

    bool set(const char* key, long long v) noexcept {
        if (v < 0 || v > 1000000) return false;
        if (std::strcmp(key, "ticks_per_rev") == 0 && v > 0) ticks_per_rev = static_cast<std::int32_t>(v);
        else if (std::strcmp(key, "wheel_diameter_mm") == 0 && v > 0) wheel_diameter_mm = static_cast<std::int32_t>(v);
        else if (std::strcmp(key, "stop_distance_mm") == 0) stop_distance_mm = static_cast<std::int32_t>(v);
        else if (std::strcmp(key, "decel_mm_s2") == 0 && v > 0) decel_mm_s2 = static_cast<std::int32_t>(v);
        else return false;
        return true;
    }
    bool complete() const noexcept { return ticks_per_rev > 0 && wheel_diameter_mm > 0 && decel_mm_s2 > 0; }
    double mm_per_tick() const noexcept { return 3.14159265358979323846 * wheel_diameter_mm / ticks_per_rev; }
    std::int32_t mm_s_to_ticks_s(std::int32_t mm_s) const noexcept {
        return static_cast<std::int32_t>(std::lround(mm_s / mm_per_tick()));
    }
};

// ---------------------------------------------------------------------------
// faults: identical semantics to the host (half-open [start, end))
// ---------------------------------------------------------------------------
enum class FaultEffect : std::uint8_t { None = 0, Freeze = 1, Invalid = 2 };

struct FaultEntry {
    char id[16] = {0};
    std::uint32_t comp = 0;
    FaultEffect effect = FaultEffect::None;
    std::int64_t start = 0;
    std::int64_t end = 0;  // exclusive
};

class FaultTable {
public:
    // Returns nullptr on success or a short reason token.
    const char* add(const char* id, std::uint32_t comp, FaultEffect effect, std::int64_t start, std::int64_t end,
                    std::int64_t current_tick) noexcept {
        if (std::strlen(id) == 0 || std::strlen(id) >= sizeof(FaultEntry::id)) return "bad_id";
        if (comp >= gen::NCOMP) return "bad_component";
        if (effect == FaultEffect::None) return "bad_kind";
        if (start <= current_tick) return "not_future";
        if (end <= start) return "bad_window";
        if (n_ == MAX_FAULTS) return "table_full";
        for (int i = 0; i < n_; ++i) {
            if (std::strcmp(f_[i].id, id) == 0) return "duplicate_id";
            if (f_[i].comp == comp && start < f_[i].end && f_[i].start < end) return "overlap";
        }
        FaultEntry& e = f_[n_++];
        std::strncpy(e.id, id, sizeof(e.id) - 1);
        e.comp = comp;
        e.effect = effect;
        e.start = start;
        e.end = end;
        return nullptr;
    }

    const char* cancel(const char* id, std::int64_t current_tick) noexcept {
        for (int i = 0; i < n_; ++i) {
            if (std::strcmp(f_[i].id, id) == 0) {
                if (f_[i].start <= current_tick) return "already_started";
                f_[i] = f_[--n_];
                return nullptr;
            }
        }
        return "not_found";
    }

    FaultEffect active(std::uint32_t comp, std::int64_t tick) const noexcept {
        for (int i = 0; i < n_; ++i) {
            if (f_[i].comp == comp && f_[i].start <= tick && tick < f_[i].end) return f_[i].effect;
        }
        return FaultEffect::None;
    }

    void clear() noexcept { n_ = 0; }
    int size() const noexcept { return n_; }

private:
    FaultEntry f_[MAX_FAULTS];
    int n_ = 0;
};

// ---------------------------------------------------------------------------
// device freshness -> (valid_mask, last_tick[]) for the supervisor request
// ---------------------------------------------------------------------------
struct TickInput {
    bool new_frame = false;        // at least one $T arrived since the previous tick
    bool link_up = false;          // a $T arrived within MCU_LINK_TIMEOUT_MS
    mcu::Telemetry latest{};       // most recent $T (meaningful if a frame was ever seen)
    std::uint32_t last_cmd_seq = 0;  // seq of the last $C sent
};

class Tracker {
public:
    Source bind[gen::NCOMP] = {};

    bool fully_bound() const noexcept {
        for (std::uint32_t i = 0; i < gen::NCOMP; ++i) {
            if (bind[i] == Source::None) return false;
        }
        return true;
    }

    void reset_run() noexcept {
        for (std::uint32_t i = 0; i < gen::NCOMP; ++i) {
            last_[i] = -1;
            valid_[i] = true;
        }
    }

    // True when the device behind `s` produced a fresh, healthy sample this tick.
    bool fresh(Source s, const TickInput& in) noexcept {
        const mcu::Telemetry& t = in.latest;
        switch (s) {
            case Source::Planner:
                return true;
            case Source::McuLidar:
                return in.new_frame && t.lidar_seq != prev_lidar_seq_ && (t.flags & mcu::F_LIDAR_OK);
            case Source::McuEncoders:
                return in.new_frame && t.enc_seq != prev_enc_seq_ && (t.flags & mcu::F_ENC_OK);
            case Source::McuMotor:
                // the MCU acknowledged one of our last few commands and the driver is healthy
                return in.new_frame && in.last_cmd_seq - t.cmd_ack <= 3 &&
                       !(t.flags & (mcu::F_MOTOR_FAULT | mcu::F_WATCHDOG));
            case Source::McuMotorPower:
                return in.new_frame && (t.flags & mcu::F_MOTOR_POWER) && !(t.flags & mcu::F_ESTOP);
            default:
                return false;
        }
    }

    bool device_valid(Source s, const TickInput& in, bool previous) const noexcept {
        if (s == Source::Planner) return true;
        if (!in.link_up) return previous;  // unknown: keep the last known flag; freshness will expire
        const std::uint32_t f = in.latest.flags;
        switch (s) {
            case Source::McuLidar: return (f & mcu::F_LIDAR_OK) != 0;
            case Source::McuEncoders: return (f & mcu::F_ENC_OK) != 0;
            case Source::McuMotor: return (f & (mcu::F_MOTOR_FAULT | mcu::F_WATCHDOG)) == 0;
            case Source::McuMotorPower: return (f & mcu::F_MOTOR_POWER) && !(f & mcu::F_ESTOP);
            default: return false;
        }
    }

    // True if every bound source is fresh at this tick (used to align run tick 0).
    bool all_fresh(const TickInput& in) noexcept {
        for (std::uint32_t i = 0; i < gen::NCOMP; ++i) {
            if (!fresh(bind[i], in)) return false;
        }
        return true;
    }

    // Applies freshness and faults for `tick`; returns masks for the request and trace.
    void update(std::int64_t tick, const TickInput& in, const FaultTable& faults, std::uint32_t& valid_mask,
                std::uint32_t& frozen_mask, std::uint32_t& invalid_mask) noexcept {
        valid_mask = frozen_mask = invalid_mask = 0;
        for (std::uint32_t i = 0; i < gen::NCOMP; ++i) {
            const FaultEffect fx = faults.active(i, tick);
            const bool is_fresh = fresh(bind[i], in);
            valid_[i] = device_valid(bind[i], in, valid_[i]);
            if (fx == FaultEffect::Freeze) {
                frozen_mask |= 1u << i;  // sample withheld: last_tick does not advance
            } else if (fx == FaultEffect::Invalid) {
                invalid_mask |= 1u << i;
                valid_[i] = false;
            } else if (is_fresh) {
                last_[i] = tick;
            }
            if (valid_[i]) valid_mask |= 1u << i;
        }
        commit(in);
    }

    // Records the device sequence numbers seen this tick (also used while idle).
    void commit(const TickInput& in) noexcept {
        if (in.new_frame) {
            prev_lidar_seq_ = in.latest.lidar_seq;
            prev_enc_seq_ = in.latest.enc_seq;
        }
    }

    std::int64_t last(std::uint32_t i) const noexcept { return last_[i]; }

private:
    std::int64_t last_[gen::NCOMP] = {};
    bool valid_[gen::NCOMP] = {};
    std::uint32_t prev_lidar_seq_ = 0;
    std::uint32_t prev_enc_seq_ = 0;
};

// ---------------------------------------------------------------------------
// odometry (encoder counts -> position/speed along the run)
// ---------------------------------------------------------------------------
class Odometry {
public:
    void reset(const mcu::Telemetry& t) noexcept {
        prev_left_ = t.left;
        prev_right_ = t.right;
        prev_ms_ = t.mcu_ms;
        x_um_ = 0;
        v_mm_s_ = 0;
        primed_ = true;
    }

    void update(const mcu::Telemetry& t, const Calibration& cal) noexcept {
        if (!primed_) {
            reset(t);
            return;
        }
        // int32 counters wrap: the unsigned difference cast back to signed is exact
        const std::int32_t dl = static_cast<std::int32_t>(static_cast<std::uint32_t>(t.left) - static_cast<std::uint32_t>(prev_left_));
        const std::int32_t dr = static_cast<std::int32_t>(static_cast<std::uint32_t>(t.right) - static_cast<std::uint32_t>(prev_right_));
        const std::uint32_t dms = t.mcu_ms - prev_ms_;
        const double dmm = 0.5 * (static_cast<double>(dl) + static_cast<double>(dr)) * cal.mm_per_tick();
        x_um_ += static_cast<std::int64_t>(std::llround(dmm * 1000.0));
        if (dms > 0 && dms < 1000) v_mm_s_ = static_cast<std::int32_t>(std::lround(dmm * 1000.0 / dms));
        prev_left_ = t.left;
        prev_right_ = t.right;
        prev_ms_ = t.mcu_ms;
    }

    std::int64_t x_mm() const noexcept { return x_um_ / 1000; }
    std::int32_t v_mm_s() const noexcept { return v_mm_s_; }

private:
    std::int32_t prev_left_ = 0;
    std::int32_t prev_right_ = 0;
    std::uint32_t prev_ms_ = 0;
    std::int64_t x_um_ = 0;
    std::int32_t v_mm_s_ = 0;
    bool primed_ = false;
};

// ---------------------------------------------------------------------------
// planner: goal approach and obstacle clearance with a constant-deceleration
// envelope v = sqrt(2 a d). The policy, not the planner, gates motion.
// ---------------------------------------------------------------------------
struct Proposal {
    std::int32_t mm_s;
    const char* phase;  // cruise | approach | obstacle | arrived
};

inline std::int32_t envelope(std::int64_t distance_mm, std::int32_t decel_mm_s2) noexcept {
    if (distance_mm <= 0) return 0;
    return static_cast<std::int32_t>(std::sqrt(2.0 * decel_mm_s2 * static_cast<double>(distance_mm)));
}

inline Proposal plan(std::int64_t x_mm, std::int64_t goal_mm, std::int32_t front_mm, std::int32_t max_speed,
                     const Calibration& cal) noexcept {
    const std::int64_t remaining = goal_mm - x_mm;
    if (remaining <= 0) return {0, "arrived"};
    std::int32_t v = envelope(remaining, cal.decel_mm_s2);
    const char* phase = "approach";
    if (v >= max_speed) {
        v = max_speed;
        phase = "cruise";
    }
    if (front_mm >= 0) {  // -1 = nothing detected in the front sector
        const std::int64_t clearance = static_cast<std::int64_t>(front_mm) - cal.stop_distance_mm;
        const std::int32_t vo = envelope(clearance, cal.decel_mm_s2);
        if (vo < v) {
            v = vo;
            phase = "obstacle";
        }
    }
    return {v < 0 ? 0 : v, phase};
}

// ---------------------------------------------------------------------------
// host command line parsing (TCP, see contracts/controller_protocol.md)
// ---------------------------------------------------------------------------
inline int split(char* line, char** tok, int max_tok) noexcept {
    int n = 0;
    char* p = line;
    while (*p && n < max_tok) {
        while (*p == ' ') ++p;
        if (!*p) break;
        tok[n++] = p;
        while (*p && *p != ' ') ++p;
        if (*p) *p++ = '\0';
    }
    return n;
}

inline bool parse_ll(const char* s, long long lo, long long hi, long long& out) noexcept {
    return mcu::detail::parse_int(s, std::strlen(s), lo, hi, out);
}

inline bool ident_ok(const char* s, std::size_t max_len) noexcept {
    const std::size_t n = std::strlen(s);
    if (n == 0 || n > max_len) return false;
    for (std::size_t i = 0; i < n; ++i) {
        const char c = s[i];
        if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-' || c == '.')) return false;
    }
    return true;
}

}  // namespace ctrl
}  // namespace aion
