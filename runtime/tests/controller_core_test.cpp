// Host unit tests for the robot-side logic: MCU framing, fault table,
// freshness tracking, odometry and the planner. Compile against any
// generated capabilities.hpp with at least one component.
#include "capabilities.hpp"
#include "controller_core.hpp"
#include "mcu_link.hpp"

#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

namespace mcu = aion::mcu;
namespace ctrl = aion::ctrl;
namespace gen = aion::gen;

static int g_pass = 0, g_fail = 0;
#define CHECK(cond)                                                    \
    do {                                                               \
        if (cond) {                                                    \
            ++g_pass;                                                  \
        } else {                                                       \
            ++g_fail;                                                  \
            std::printf("FAIL %s:%d %s\n", __FILE__, __LINE__, #cond); \
        }                                                              \
    } while (0)

static std::string frame(const char* body) {
    char buf[160];
    const std::size_t n = mcu::format_frame(buf, sizeof(buf), body);
    return std::string(buf, n);
}

static mcu::FrameKind parse_str(const std::string& s, mcu::Telemetry& t, mcu::Info& i) {
    std::string line = s;
    if (!line.empty() && line.back() == '\n') line.pop_back();
    return mcu::parse(line.data(), line.size(), t, i);
}

static void test_framing() {
    mcu::Telemetry t;
    mcu::Info info;
    // known CRC-16/CCITT-FALSE check value
    CHECK(mcu::crc16("123456789", 9) == 0x29B1);
    std::string f = frame("T,7,1000,89,3,812,9,-120,130,6");
    CHECK(parse_str(f, t, info) == mcu::FrameKind::Telemetry);
    CHECK(t.seq == 7 && t.mcu_ms == 1000 && t.flags == 89 && t.lidar_seq == 3 && t.front_mm == 812);
    CHECK(t.enc_seq == 9 && t.left == -120 && t.right == 130 && t.cmd_ack == 6);
    std::string bad = f;
    bad[3] = '8';  // corrupt a digit: CRC must fail
    CHECK(parse_str(bad, t, info) == mcu::FrameKind::Bad);
    CHECK(parse_str(frame("T,07,1000,89,3,812,9,-120,130,6"), t, info) == mcu::FrameKind::Bad);  // leading zero
    CHECK(parse_str(frame("T,7,1000,300,3,812,9,-120,130,6"), t, info) == mcu::FrameKind::Bad);  // flags > 255
    CHECK(parse_str(frame("T,7,1000,89,3,812,9,-120,130"), t, info) == mcu::FrameKind::Bad);     // field missing
    CHECK(parse_str(frame("I,aion-mcu-1.0.0,1,esp32-devkitc"), t, info) == mcu::FrameKind::Info);
    CHECK(std::strcmp(info.firmware, "aion-mcu-1.0.0") == 0 && info.proto == 1 && std::strcmp(info.board, "esp32-devkitc") == 0);
    CHECK(parse_str(frame("I,bad firmware,1,x"), t, info) == mcu::FrameKind::Bad);
    char buf[64];
    const std::size_t n = mcu::format_command(buf, sizeof(buf), 42, -15, mcu::C_ARM);
    CHECK(n > 0 && std::string(buf, n) == frame("C,42,-15,1"));
    CHECK(parse_str("$T,1*0000", t, info) == mcu::FrameKind::Bad);

    // assembler: split delivery, garbage and a lost newline
    std::vector<std::string> lines;
    mcu::LineAssembler a;
    auto sink = [&](const char* l, std::size_t len) { lines.emplace_back(l, len); };
    const std::string good = frame("T,1,20,25,1,-1,1,0,0,0");
    a.feed(good.data(), 10, sink);
    a.feed(good.data() + 10, good.size() - 10, sink);
    const std::string noisy = "$T,garb" + good;  // new '$' resynchronises
    a.feed(noisy.data(), noisy.size(), sink);
    CHECK(lines.size() == 2 && lines[0] + "\n" == good && lines[1] + "\n" == good);
    CHECK(a.dropped() == 1);
}

static void test_faults() {
    ctrl::FaultTable ft;
    CHECK(ft.add("f-1", 0, ctrl::FaultEffect::Freeze, 10, 20, 5) == nullptr);
    CHECK(std::strcmp(ft.add("f-2", 0, ctrl::FaultEffect::Invalid, 15, 30, 5), "overlap") == 0);
    CHECK(ft.add("f-3", 0, ctrl::FaultEffect::Invalid, 20, 30, 5) == nullptr);  // half-open: no overlap
    CHECK(std::strcmp(ft.add("f-4", 0, ctrl::FaultEffect::Freeze, 5, 9, 5), "not_future") == 0);
    CHECK(std::strcmp(ft.add("f-1", 0, ctrl::FaultEffect::Freeze, 40, 50, 5), "duplicate_id") == 0);
    CHECK(std::strcmp(ft.add("f-5", gen::NCOMP, ctrl::FaultEffect::Freeze, 40, 50, 5), "bad_component") == 0);
    CHECK(ft.active(0, 9) == ctrl::FaultEffect::None);
    CHECK(ft.active(0, 10) == ctrl::FaultEffect::Freeze);
    CHECK(ft.active(0, 19) == ctrl::FaultEffect::Freeze);
    CHECK(ft.active(0, 20) == ctrl::FaultEffect::Invalid);
    CHECK(std::strcmp(ft.cancel("f-1", 12), "already_started") == 0);
    CHECK(ft.cancel("f-3", 12) == nullptr);
    CHECK(ft.active(0, 25) == ctrl::FaultEffect::None);
}

static void test_tracker() {
    ctrl::Tracker tr;
    for (std::uint32_t i = 0; i < gen::NCOMP; ++i) tr.bind[i] = ctrl::Source::Planner;
    tr.bind[0] = ctrl::Source::McuLidar;
    CHECK(tr.fully_bound());
    ctrl::FaultTable none;
    ctrl::TickInput in;
    in.link_up = true;
    in.new_frame = true;
    in.latest.flags = mcu::F_LIDAR_OK | mcu::F_ENC_OK | mcu::F_MOTOR_POWER;
    in.latest.lidar_seq = 1;
    tr.commit(in);  // idle: remember seq 1
    CHECK(!tr.all_fresh(in));  // same lidar seq: not fresh
    in.latest.lidar_seq = 2;
    CHECK(tr.all_fresh(in));
    tr.reset_run();
    std::uint32_t valid, frozen, invalid;
    tr.update(0, in, none, valid, frozen, invalid);
    CHECK(tr.last(0) == 0 && (valid & 1u) && frozen == 0 && invalid == 0);
    tr.update(1, in, none, valid, frozen, invalid);  // no new lidar sample
    CHECK(tr.last(0) == 0);
    in.latest.lidar_seq = 3;
    ctrl::FaultTable ft;
    CHECK(ft.add("f-a", 0, ctrl::FaultEffect::Freeze, 2, 4, 1) == nullptr);
    tr.update(2, in, ft, valid, frozen, invalid);  // fresh device but frozen by the fault
    CHECK(tr.last(0) == 0 && frozen == 1u && (valid & 1u));
    in.latest.lidar_seq = 4;
    tr.update(4, in, ft, valid, frozen, invalid);  // fault over
    CHECK(tr.last(0) == 4 && frozen == 0);
    in.latest.flags &= ~static_cast<std::uint32_t>(mcu::F_LIDAR_OK);  // device reports itself unhealthy
    in.latest.lidar_seq = 5;
    tr.update(5, in, none, valid, frozen, invalid);
    CHECK(!(valid & 1u) && tr.last(0) == 4);
    in.link_up = false;  // link lost: last known validity kept, freshness stops
    in.new_frame = false;
    tr.update(6, in, none, valid, frozen, invalid);
    CHECK(!(valid & 1u) && tr.last(0) == 4);

    // motor_power invalid while the e-stop is pressed
    ctrl::Tracker tp;
    for (std::uint32_t i = 0; i < gen::NCOMP; ++i) tp.bind[i] = ctrl::Source::Planner;
    tp.bind[0] = ctrl::Source::McuMotorPower;
    tp.reset_run();
    ctrl::TickInput e;
    e.link_up = e.new_frame = true;
    e.latest.flags = mcu::F_MOTOR_POWER;
    tp.update(0, e, none, valid, frozen, invalid);
    CHECK((valid & 1u) && tp.last(0) == 0);
    e.latest.flags = mcu::F_ESTOP;
    tp.update(1, e, none, valid, frozen, invalid);
    CHECK(!(valid & 1u) && tp.last(0) == 0);
}

static void test_odometry_and_planner() {
    ctrl::Calibration cal;
    CHECK(!cal.complete());
    CHECK(cal.set("ticks_per_rev", 1000) && cal.set("wheel_diameter_mm", 100) && cal.complete());
    CHECK(!cal.set("unknown", 1) && !cal.set("ticks_per_rev", 0));
    CHECK(cal.mm_s_to_ticks_s(31416) == 100000);  // 314.159 mm per 1000 ticks
    ctrl::Odometry odo;
    mcu::Telemetry t;
    t.left = 2147483000;
    t.right = 2147483000;
    t.mcu_ms = 1000;
    odo.reset(t);
    t.left = static_cast<std::int32_t>(-2147483296);  // wrapped by +1000 ticks
    t.right = static_cast<std::int32_t>(-2147483296);
    t.mcu_ms = 1020;
    odo.update(t, cal);
    CHECK(odo.x_mm() == 314);
    CHECK(odo.v_mm_s() == 15708);

    cal.set("decel_mm_s2", 400);
    cal.set("stop_distance_mm", 300);
    ctrl::Proposal p = ctrl::plan(0, 5000, -1, 400, cal);
    CHECK(p.mm_s == 400 && std::strcmp(p.phase, "cruise") == 0);
    p = ctrl::plan(4950, 5000, -1, 400, cal);  // sqrt(2*400*50) = 200
    CHECK(p.mm_s == 200 && std::strcmp(p.phase, "approach") == 0);
    p = ctrl::plan(0, 5000, 350, 400, cal);  // clearance 50 mm
    CHECK(p.mm_s == 200 && std::strcmp(p.phase, "obstacle") == 0);
    p = ctrl::plan(0, 5000, 250, 400, cal);  // inside stop distance
    CHECK(p.mm_s == 0 && std::strcmp(p.phase, "obstacle") == 0);
    p = ctrl::plan(5000, 5000, -1, 400, cal);
    CHECK(p.mm_s == 0 && std::strcmp(p.phase, "arrived") == 0);
}

static void test_parsing_helpers() {
    char line[] = "FAULT  f-1 0 freeze 10 20";
    char* tok[8];
    CHECK(ctrl::split(line, tok, 8) == 6 && std::strcmp(tok[1], "f-1") == 0 && std::strcmp(tok[5], "20") == 0);
    long long v;
    CHECK(ctrl::parse_ll("42", 0, 100, v) && v == 42);
    CHECK(!ctrl::parse_ll("042", 0, 100, v) && !ctrl::parse_ll("101", 0, 100, v) && !ctrl::parse_ll("4x", 0, 100, v));
    CHECK(ctrl::ident_ok("f-0a1b2c3d4e", 15) && !ctrl::ident_ok("F;rm", 15));
    CHECK(ctrl::parse_source("mcu.lidar") == ctrl::Source::McuLidar && ctrl::parse_source("/dev/x") == ctrl::Source::None);
}

int main() {
    test_framing();
    test_faults();
    test_tracker();
    test_odometry_and_planner();
    test_parsing_helpers();
    std::printf("%s %d/%d\n", g_fail == 0 ? "PASS" : "FAIL", g_pass, g_pass + g_fail);
    return g_fail == 0 ? 0 : 1;
}
