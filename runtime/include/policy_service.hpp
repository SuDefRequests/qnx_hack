// Request validation and policy evaluation used by aion_supervisor.
//
// Portable: only POSIX clock_gettime is needed, so the exact code path that
// runs on QNX is also exercised by runtime/tests/host_runtime_test.cpp.
// Requires capabilities.hpp (generated) to be included first.
#pragma once

#include <cstdint>
#include <cstring>
#include <ctime>

#include "protocol.hpp"

namespace aion {
namespace service {

inline std::uint64_t monotonic_ns() noexcept {
    timespec ts{};
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return static_cast<std::uint64_t>(ts.tv_sec) * 1000000000ull + static_cast<std::uint64_t>(ts.tv_nsec);
}

inline std::uint32_t validate_request(const proto::Request& r) noexcept {
    if (r.type != proto::MSG_STEP) return proto::E_MALFORMED;
    if (r.version != proto::PROTOCOL_VERSION) return proto::E_BAD_VERSION;
    if (r.ncomp != gen::NCOMP) return proto::E_BAD_COMPONENT_COUNT;
    if (r.reserved[0] != 0 || r.reserved[1] != 0) return proto::E_RESERVED_NONZERO;
    if (r.request_id == 0) return proto::E_BAD_REQUEST_ID;
    if (r.tick < 0 || r.tick > proto::MAX_TICK) return proto::E_BAD_TICK;
    if ((r.valid_mask & ~gen::COMPONENT_VALID_MASK) != 0) return proto::E_BAD_MASK;
    for (std::uint32_t i = 0; i < proto::MAX_COMPONENTS; ++i) {
        const std::int64_t last = r.last_tick[i];
        if (i < gen::NCOMP) {
            if (last < -1 || last > proto::MAX_TICK) return proto::E_BAD_TICK;
        } else if (last != -1) {
            return proto::E_RESERVED_NONZERO;
        }
    }
    if (r.proposed_mm_s < 0 || r.proposed_mm_s > proto::MAX_PROPOSED_MM_S) return proto::E_BAD_SPEED;
    return proto::E_OK;
}

// Evaluates the generated policy for one validated request.
inline proto::Reply handle_step(const proto::Request& r) noexcept {
    proto::Reply rep{};
    rep.type = proto::MSG_STEP_REPLY;
    rep.version = proto::PROTOCOL_VERSION;
    rep.request_id = r.request_id;
    rep.tick = r.tick;
    const std::uint32_t err = validate_request(r);
    if (err != proto::E_OK) {
        rep.status = err;
        rep.reason = gen::REASON_CAPABILITY_UNAVAILABLE;
        rep.target_mm_s = 0;
        return rep;
    }
    std::int64_t last[gen::NCOMP];
    for (std::uint32_t i = 0; i < gen::NCOMP; ++i) last[i] = r.last_tick[i];
    const std::uint64_t t0 = monotonic_ns();
    const gen::Decision d = gen::decide(r.valid_mask, last, r.tick, r.proposed_mm_s);
    const std::uint64_t t1 = monotonic_ns();
    rep.status = proto::E_OK;
    rep.available_mask = d.available_mask;
    rep.target_mm_s = d.target_mm_s;
    rep.reason = d.reason;
    rep.eval_ns = t1 >= t0 ? t1 - t0 : 0;
    return rep;
}

inline proto::HelloReply handle_hello(const proto::HelloRequest& h) noexcept {
    proto::HelloReply rep{};
    rep.type = proto::MSG_HELLO_REPLY;
    rep.version = proto::PROTOCOL_VERSION;
    rep.status = (h.type == proto::MSG_HELLO && h.version == proto::PROTOCOL_VERSION && h.reserved == 0)
                     ? proto::E_OK
                     : proto::E_BAD_VERSION;
    rep.ncomp = gen::NCOMP;
    rep.nnode = gen::NNODE;
    std::strncpy(rep.spec_hash, gen::SPEC_HASH, sizeof(rep.spec_hash) - 1);
    std::strncpy(rep.build_id, gen::BUILD_ID, sizeof(rep.build_id) - 1);
    return rep;
}

}  // namespace service
}  // namespace aion
