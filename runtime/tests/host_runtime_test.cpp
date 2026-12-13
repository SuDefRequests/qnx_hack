// Host-side tests for the portable parts of the native runtime: wire parsing,
// request validation, policy service and reply validation. These are the exact
// headers compiled into aion_supervisor / aion_bridge on QNX.
//
// Build: c++ -std=c++17 -I<generated dir> -Iruntime/include runtime/tests/host_runtime_test.cpp
#include "capabilities.hpp"
#include "policy_service.hpp"
#include "protocol.hpp"
#include "wire.hpp"

#include <cstdio>
#include <cstring>
#include <string>

namespace {
int g_fail = 0;
int g_total = 0;

void check(bool cond, const char* what) {
    ++g_total;
    if (!cond) {
        ++g_fail;
        std::printf("FAIL %s\n", what);
    }
}

std::string step_line(unsigned long long id, long long tick, unsigned long long mask, long long last, long long speed) {
    std::string s = "STEP " + std::to_string(id) + " " + std::to_string(tick) + " " + std::to_string(mask);
    for (unsigned i = 0; i < aion::gen::NCOMP; ++i) s += " " + std::to_string(last);
    s += " " + std::to_string(speed);
    return s;
}

aion::wire::Parsed parse(const std::string& s) { return aion::wire::parse_line(s.data(), s.size()); }
}  // namespace

int main() {
    using namespace aion;
    const unsigned long long full = gen::COMPONENT_VALID_MASK;

    // valid request -> evaluated by generated policy -> valid reply
    {
        auto p = parse(step_line(1, 100, full, 100, 500));
        check(p.command == wire::Command::Step && p.error == proto::E_OK, "valid STEP parses");
        proto::Reply rep = service::handle_step(p.request);
        check(rep.status == proto::E_OK, "valid request accepted");
        check(rep.available_mask == gen::ALL_NODES_MASK, "all nodes available when fresh");
        check(rep.target_mm_s == (500 < gen::MAX_SPEED_MM_S ? 500 : gen::MAX_SPEED_MM_S), "target equals proposal");
        check(wire::validate_reply(p.request, rep) == proto::E_OK, "reply validates");
        char buf[256];
        check(wire::format_ok(buf, sizeof(buf), rep, 1234) > 0 && std::strncmp(buf, "OK 1 100 ", 9) == 0, "OK line format");
    }
    // speed clamp
    {
        auto p = parse(step_line(2, 100, full, 100, 5000));
        proto::Reply rep = service::handle_step(p.request);
        check(rep.target_mm_s == gen::MAX_SPEED_MM_S, "speed clamped to MAX_SPEED_MM_S");
    }
    // zero-target fallback when everything is stale
    {
        auto p = parse(step_line(3, 1000, full, 0, 500));
        proto::Reply rep = service::handle_step(p.request);
        check(rep.target_mm_s == 0 && rep.reason == gen::REASON_CAPABILITY_UNAVAILABLE, "stale -> zero target");
        check((rep.available_mask & (1ull << gen::CONTROL_REQUIRES)) == 0, "required capability revoked");
    }
    // invalid mask -> zero
    {
        auto p = parse(step_line(4, 100, 0, 100, 500));
        proto::Reply rep = service::handle_step(p.request);
        check(rep.target_mm_s == 0, "invalid components -> zero target");
    }
    // malformed inputs
    check(parse("").error == proto::E_MALFORMED, "empty line rejected");
    check(parse("STEP").error == proto::E_BAD_COMPONENT_COUNT, "short STEP rejected");
    check(parse("HELLO extra").error == proto::E_MALFORMED, "HELLO with args rejected");
    check(parse("HELLO").error == proto::E_OK, "HELLO accepted");
    check(parse("QUIT").command == wire::Command::Quit, "QUIT accepted");
    check(parse("NOPE 1").error == proto::E_MALFORMED, "unknown command rejected");
    check(parse(step_line(0, 1, full, 1, 1)).error == proto::E_BAD_REQUEST_ID, "request id 0 rejected");
    check(parse(step_line(5, -1, full, 1, 1)).error == proto::E_BAD_TICK, "negative tick rejected");
    check(parse(step_line(5, 1, full, -2, 1)).error == proto::E_BAD_TICK, "last tick < -1 rejected");
    check(parse(step_line(5, 1, full << 1 | 1, 1, 1)).error == proto::E_BAD_MASK, "mask bit beyond NCOMP rejected");
    check(parse(step_line(5, 1, full, 1, -5)).error == proto::E_BAD_SPEED, "negative speed rejected");
    {
        std::string s = step_line(6, 1, full, 1, 1);
        std::string dbl = s;
        dbl.insert(4, " ");
        check(parse(dbl).error != proto::E_OK, "double space rejected");
        check(parse(s + "\r").error != proto::E_OK, "carriage return rejected");
        std::string lead = "STEP 07" + s.substr(6);
        check(parse(lead).error != proto::E_OK, "leading zero rejected");
        std::string alpha = s;
        alpha[5] = 'x';
        check(parse(alpha).error != proto::E_OK, "non-numeric token rejected");
        check(parse(std::string(5000, '1')).error == proto::E_OVERSIZE, "oversize line rejected");
        check(parse("STEP 99999999999999999999999 1").error != proto::E_OK, "u64 overflow rejected");
    }
    // request validation on the IPC structure
    {
        auto p = parse(step_line(7, 10, full, 10, 100));
        proto::Request r = p.request;
        r.version = 2;
        check(service::validate_request(r) == proto::E_BAD_VERSION, "invalid protocol version");
        r = p.request;
        r.reserved[1] = 1;
        check(service::validate_request(r) == proto::E_RESERVED_NONZERO, "reserved field must be zero");
        r = p.request;
        r.ncomp = gen::NCOMP + 1;
        check(service::validate_request(r) == proto::E_BAD_COMPONENT_COUNT, "component count mismatch");
        r = p.request;
        r.request_id = 0;
        proto::Reply rep = service::handle_step(r);
        check(rep.status == proto::E_BAD_REQUEST_ID && rep.target_mm_s == 0, "invalid request never authorizes");
    }
    // stale / mismatched replies are never accepted
    {
        auto p = parse(step_line(8, 50, full, 50, 300));
        proto::Reply rep = service::handle_step(p.request);
        proto::Reply bad = rep;
        bad.request_id = 7;
        check(wire::validate_reply(p.request, bad) == proto::E_REPLY_MISMATCH, "old request id rejected");
        bad = rep;
        bad.tick = 49;
        check(wire::validate_reply(p.request, bad) == proto::E_REPLY_MISMATCH, "wrong tick rejected");
        bad = rep;
        bad.target_mm_s = gen::MAX_SPEED_MM_S + 1;
        check(wire::validate_reply(p.request, bad) == proto::E_REPLY_MISMATCH, "over-limit target rejected");
        bad = rep;
        bad.reason = gen::REASON_CAPABILITY_UNAVAILABLE;
        bad.target_mm_s = 10;
        check(wire::validate_reply(p.request, bad) == proto::E_REPLY_MISMATCH, "revoked reply with motion rejected");
        bad = rep;
        bad.available_mask = ~0ull;
        check(gen::NNODE == 64 || wire::validate_reply(p.request, bad) == proto::E_REPLY_MISMATCH, "mask beyond NNODE rejected");
    }
    // HELLO identity
    {
        proto::HelloRequest h{proto::MSG_HELLO, proto::PROTOCOL_VERSION, 0};
        proto::HelloReply rep = service::handle_hello(h);
        check(rep.status == proto::E_OK && std::strcmp(rep.spec_hash, gen::SPEC_HASH) == 0, "HELLO reports spec hash");
        h.version = 9;
        check(service::handle_hello(h).status == proto::E_BAD_VERSION, "HELLO bad version");
        char buf[256];
        wire::format_hello(buf, sizeof(buf), gen::SPEC_HASH, gen::BUILD_ID);
        check(std::strncmp(buf, "HELLO 1 ", 8) == 0, "HELLO line format");
    }

    std::printf("%s %d/%d host runtime checks\n", g_fail == 0 ? "PASS" : "FAIL", g_total - g_fail, g_total);
    return g_fail == 0 ? 0 : 1;
}
