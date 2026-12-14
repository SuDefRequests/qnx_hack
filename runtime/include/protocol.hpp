// protocol.hpp - frozen native ABI between aion_bridge and aion_supervisor.
//
// These structs cross only a QNX message-passing boundary between two
// processes built with the same SDK for the same target, so a fixed
// standard-layout struct is safe here. They never cross the host TCP
// boundary: that uses the ASCII line protocol in contracts/wire.md.
#pragma once

#include <cstdint>
#include <ctime>
#include <type_traits>

#include <sys/iomsg.h>
#include <sys/neutrino.h>
#include <sys/syspage.h>

#include "capabilities.hpp"

namespace aion::proto {

// Default name of the supervisor's channel. Every machine of a fleet runs its own
// supervisor under its own name (-n on aion_supervisor and aion_bridge).
constexpr const char* SUPERVISOR_NAME = "aion_supervisor";
// 2: reasons are the generated ontology action codes (aion::Reason), and the bridge
//    accepts a reply only if aion::reply_consistent() holds.
constexpr uint16_t VERSION = 2;

// Private message types live above the QNX system range (_IO_BASE.._IO_MAX).
constexpr uint16_t MSG_STEP = _IO_MAX + 1;
constexpr uint16_t MSG_INFO = _IO_MAX + 2;

constexpr int64_t TICK_LIMIT = 1'000'000;
static_assert(aion::NCOMP <= 32 && aion::NNODE <= 64, "masks are uint64_t");

struct StepRequest {
    uint16_t type;        // MSG_STEP
    uint16_t version;     // VERSION
    uint32_t reserved;    // 0
    uint64_t request_id;
    int64_t tick;         // 0..TICK_LIMIT
    uint64_t valid_mask;  // bit i = component i (generated order) is valid
    int64_t last_tick[aion::NCOMP];  // -1 = never sampled
    int32_t proposed_mm_s;           // 0..MAX_SPEED_MM_S
    uint32_t reserved2;              // 0
};

struct StepReply {
    uint64_t request_id;
    int64_t tick;
    uint64_t available_mask;  // bit i = node i available
    int32_t target_mm_s;
    uint32_t reason;          // aion::Reason (generated from the ontology's actions)
    uint64_t eval_ns;         // policy evaluation time inside the supervisor
};

struct InfoRequest {
    uint16_t type;     // MSG_INFO
    uint16_t version;  // VERSION
    uint32_t reserved;
};

struct InfoReply {
    char spec_hash[65];  // NUL-terminated SHA-256 hex of the compiled spec
    char machine[39];
    uint32_t ncomp;
    uint32_t nnode;
    int32_t pid;
    uint32_t reserved;
};

static_assert(std::is_standard_layout_v<StepRequest> && std::is_trivially_copyable_v<StepRequest>);
static_assert(std::is_standard_layout_v<StepReply> && std::is_trivially_copyable_v<StepReply>);
static_assert(std::is_standard_layout_v<InfoRequest> && std::is_trivially_copyable_v<InfoRequest>);
static_assert(std::is_standard_layout_v<InfoReply> && std::is_trivially_copyable_v<InfoReply>);

// ERR codes on the wire (keep in sync with engine/src/wire.ts ERR_CODES).
enum WireError : int {
    ERR_BAD_REQUEST = 1,
    ERR_IPC_TIMEOUT = 2,
    ERR_IPC_ERROR = 3,
    ERR_SUPERVISOR_UNAVAILABLE = 4,
    ERR_BAD_SUPERVISOR_REPLY = 5,
    ERR_UNKNOWN_COMMAND = 6,
    ERR_SPEC_MISMATCH = 7,
};

inline uint64_t monotonic_ns() {
    timespec ts{};
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return uint64_t(ts.tv_sec) * 1'000'000'000ULL + uint64_t(ts.tv_nsec);
}

// Free-running cycle counter converted to ns (QNX ClockCycles + syspage rate).
inline uint64_t cycles_to_ns(uint64_t cycles) {
    static const uint64_t cps = SYSPAGE_ENTRY(qtime)->cycles_per_sec;
    return cps ? uint64_t((__uint128_t(cycles) * 1'000'000'000ULL) / cps) : 0;
}

// Validates a request snapshot. Returns true if every field is in range.
inline bool valid_step(const StepRequest& r) {
    if (r.type != MSG_STEP || r.version != VERSION || r.reserved != 0 || r.reserved2 != 0) return false;
    if (r.tick < 0 || r.tick > TICK_LIMIT) return false;
    if (r.valid_mask >> aion::NCOMP) return false;
    for (unsigned i = 0; i < aion::NCOMP; ++i)
        if (r.last_tick[i] < -1 || r.last_tick[i] > TICK_LIMIT) return false;
    return r.proposed_mm_s >= 0 && r.proposed_mm_s <= aion::MAX_SPEED_MM_S;
}

}  // namespace aion::proto
