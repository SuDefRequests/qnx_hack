// AION native ABI shared by aion_supervisor and aion_bridge (QNX SDP 8.0).
//
// These structures travel only over QNX native message passing
// (MsgSend/MsgReceive/MsgReply) between two processes built from the same
// sources. They are NEVER written to TCP: the bridge serializes the
// newline-delimited ASCII protocol explicitly (see wire.hpp).
#pragma once

#include <cstddef>
#include <cstdint>
#include <type_traits>

namespace aion {
namespace proto {

inline constexpr std::uint16_t PROTOCOL_VERSION = 1;
inline constexpr char SUPERVISOR_NAME[] = "aion_supervisor";
inline constexpr std::uint16_t TCP_PORT_DEFAULT = 7070;
inline constexpr std::size_t MAX_LINE_BYTES = 4096;
inline constexpr std::uint32_t MAX_COMPONENTS = 32;
inline constexpr std::int64_t MAX_TICK = (std::int64_t{1} << 40);
inline constexpr std::int32_t MAX_PROPOSED_MM_S = 100000;  // absurd values are malformed, not clamped

// Message types live above the QNX resource-manager range (_IO_MAX = 0x1FF).
enum MsgType : std::uint16_t {
    MSG_STEP = 0x4A01,
    MSG_HELLO = 0x4A02,
    MSG_STEP_REPLY = 0x4A81,
    MSG_HELLO_REPLY = 0x4A82,
};

// Error codes used in Reply::status and in "ERR id code ipc_ns" lines.
enum Error : std::uint32_t {
    E_OK = 0,
    E_MALFORMED = 1,
    E_BAD_VERSION = 2,
    E_BAD_REQUEST_ID = 3,
    E_BAD_TICK = 4,
    E_BAD_MASK = 5,
    E_BAD_SPEED = 6,
    E_IPC_TIMEOUT = 7,
    E_IPC_ERROR = 8,
    E_SUPERVISOR_UNAVAILABLE = 9,
    E_OVERSIZE = 10,
    E_OUT_OF_ORDER = 11,
    E_REPLY_MISMATCH = 12,
    E_BAD_COMPONENT_COUNT = 13,
    E_RESERVED_NONZERO = 14,
    E_BUILD_MISMATCH = 15,
};

inline const char* error_name(std::uint32_t code) noexcept {
    switch (code) {
        case E_OK: return "OK";
        case E_MALFORMED: return "MALFORMED";
        case E_BAD_VERSION: return "BAD_VERSION";
        case E_BAD_REQUEST_ID: return "BAD_REQUEST_ID";
        case E_BAD_TICK: return "BAD_TICK";
        case E_BAD_MASK: return "BAD_MASK";
        case E_BAD_SPEED: return "BAD_SPEED";
        case E_IPC_TIMEOUT: return "IPC_TIMEOUT";
        case E_IPC_ERROR: return "IPC_ERROR";
        case E_SUPERVISOR_UNAVAILABLE: return "SUPERVISOR_UNAVAILABLE";
        case E_OVERSIZE: return "OVERSIZE";
        case E_OUT_OF_ORDER: return "OUT_OF_ORDER";
        case E_REPLY_MISMATCH: return "REPLY_MISMATCH";
        case E_BAD_COMPONENT_COUNT: return "BAD_COMPONENT_COUNT";
        case E_RESERVED_NONZERO: return "RESERVED_NONZERO";
        case E_BUILD_MISMATCH: return "BUILD_MISMATCH";
        default: return "UNKNOWN";
    }
}

struct Request {
    std::uint16_t type;          // MSG_STEP
    std::uint16_t version;       // PROTOCOL_VERSION
    std::uint32_t ncomp;         // must equal the generated NCOMP
    std::uint64_t request_id;    // > 0, strictly increasing per connection
    std::int64_t tick;           // logical tick, 0..MAX_TICK
    std::uint32_t valid_mask;    // bit i = component i reported valid
    std::int32_t proposed_mm_s;  // planner proposal, >= 0
    std::int64_t last_tick[MAX_COMPONENTS];  // -1 = never sampled
    std::uint64_t reserved[2];   // must be zero
};

struct Reply {
    std::uint16_t type;          // MSG_STEP_REPLY
    std::uint16_t version;
    std::uint32_t status;        // Error
    std::uint64_t request_id;
    std::int64_t tick;
    std::uint64_t available_mask;
    std::int32_t target_mm_s;
    std::uint32_t reason;        // gen::Reason
    std::uint64_t eval_ns;       // guest policy evaluation, CLOCK_MONOTONIC
    std::uint64_t reserved[2];
};

struct HelloRequest {
    std::uint16_t type;     // MSG_HELLO
    std::uint16_t version;
    std::uint32_t reserved;
};

struct HelloReply {
    std::uint16_t type;     // MSG_HELLO_REPLY
    std::uint16_t version;
    std::uint32_t status;
    std::uint32_t ncomp;
    std::uint32_t nnode;
    char spec_hash[72];     // NUL-terminated hex SHA-256
    char build_id[48];      // NUL-terminated
};

static_assert(std::is_standard_layout<Request>::value, "Request must be standard layout");
static_assert(std::is_trivially_copyable<Request>::value, "Request must be trivially copyable");
static_assert(std::is_standard_layout<Reply>::value, "Reply must be standard layout");
static_assert(std::is_trivially_copyable<Reply>::value, "Reply must be trivially copyable");
static_assert(std::is_standard_layout<HelloReply>::value, "HelloReply must be standard layout");
static_assert(std::is_trivially_copyable<HelloReply>::value, "HelloReply must be trivially copyable");
static_assert(sizeof(Request) == 304, "Request ABI size changed");
static_assert(sizeof(Reply) == 64, "Reply ABI size changed");
static_assert(sizeof(HelloRequest) == 8, "HelloRequest ABI size changed");
static_assert(sizeof(HelloReply) == 136, "HelloReply ABI size changed");
static_assert(offsetof(Request, last_tick) == 32, "Request layout changed");

}  // namespace proto
}  // namespace aion
