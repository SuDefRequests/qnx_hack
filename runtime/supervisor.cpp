// aion_supervisor - QNX 8.0 native policy supervisor.
//
// Registers "aion_supervisor" with name_attach() and serves STEP / HELLO
// messages over QNX native message passing. Every STEP is validated and then
// evaluated by the generated policy in capabilities.hpp; this file contains no
// copy of any dependency graph.
//
// Build (see scripts/build_qnx.sh):
//   q++ -Vgcc_ntox86_64 -std=c++17 -O2 -I<generated> -Iruntime/include \
//       -DAION_BUILD_ID=\"<id>\" runtime/supervisor.cpp -o build/aion_supervisor

#include "capabilities.hpp"
#include "policy_service.hpp"
#include "protocol.hpp"

#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/dispatch.h>
#include <sys/iomsg.h>
#include <sys/neutrino.h>

namespace {

using aion::proto::HelloReply;
using aion::proto::HelloRequest;
using aion::proto::Reply;
using aion::proto::Request;

union ReceiveBuffer {
    struct _pulse pulse;
    std::uint16_t type;
    Request step;
    HelloRequest hello;
};

volatile sig_atomic_t g_stop = 0;

void on_signal(int) { g_stop = 1; }

unsigned long long g_steps = 0;
unsigned long long g_rejected = 0;

void reply_error(rcvid_t rcvid, std::uint32_t status, const Request* partial) {
    Reply rep{};
    rep.type = aion::proto::MSG_STEP_REPLY;
    rep.version = aion::proto::PROTOCOL_VERSION;
    rep.status = status;
    rep.reason = aion::gen::REASON_CAPABILITY_UNAVAILABLE;
    if (partial != nullptr) {
        rep.request_id = partial->request_id;
        rep.tick = partial->tick;
    }
    if (MsgReply(rcvid, EOK, &rep, sizeof(rep)) == -1) {
        fprintf(stderr, "aion_supervisor: MsgReply(error) failed: %s\n", strerror(errno));
    }
}

}  // namespace

int main() {
    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = on_signal;
    sigaction(SIGTERM, &sa, nullptr);
    sigaction(SIGINT, &sa, nullptr);

    name_attach_t* attach = name_attach(nullptr, aion::proto::SUPERVISOR_NAME, 0);
    if (attach == nullptr) {
        fprintf(stderr, "aion_supervisor: name_attach(%s) failed: %s\n", aion::proto::SUPERVISOR_NAME, strerror(errno));
        return 1;
    }
    fprintf(stderr, "aion_supervisor: ready machine=%s spec=%s build=%s ncomp=%u nnode=%u\n", aion::gen::MACHINE,
            aion::gen::SPEC_HASH, aion::gen::BUILD_ID, aion::gen::NCOMP, aion::gen::NNODE);

    while (!g_stop) {
        ReceiveBuffer msg;
        struct _msg_info info;
        const rcvid_t rcvid = MsgReceive(attach->chid, &msg, sizeof(msg), &info);
        if (rcvid == -1) {
            if (errno == EINTR) continue;
            fprintf(stderr, "aion_supervisor: MsgReceive failed: %s\n", strerror(errno));
            break;
        }
        if (rcvid == 0) {  // pulse
            switch (msg.pulse.code) {
                case _PULSE_CODE_DISCONNECT:
                    ConnectDetach(msg.pulse.scoid);
                    break;
                case _PULSE_CODE_UNBLOCK:
                    break;
                default:
                    break;
            }
            continue;
        }
        if (msg.type == _IO_CONNECT) {  // name_open() from the bridge
            MsgReply(rcvid, EOK, nullptr, 0);
            continue;
        }
        if (msg.type > _IO_BASE && msg.type <= _IO_MAX) {
            MsgError(rcvid, ENOSYS);
            continue;
        }

        switch (msg.type) {
            case aion::proto::MSG_STEP: {
                if (info.srcmsglen != sizeof(Request)) {
                    ++g_rejected;
                    reply_error(rcvid, aion::proto::E_MALFORMED, nullptr);
                    break;
                }
                const Reply rep = aion::service::handle_step(msg.step);
                if (rep.status != aion::proto::E_OK) ++g_rejected;
                ++g_steps;
                if (MsgReply(rcvid, EOK, &rep, sizeof(rep)) == -1) {
                    // The sender timed out (TimerTimeout) and is gone: the late
                    // reply is dropped by the kernel and never authorizes anything.
                    fprintf(stderr, "aion_supervisor: late/failed reply id=%llu: %s\n",
                            static_cast<unsigned long long>(rep.request_id), strerror(errno));
                }
                break;
            }
            case aion::proto::MSG_HELLO: {
                if (info.srcmsglen != sizeof(HelloRequest)) {
                    MsgError(rcvid, EBADMSG);
                    break;
                }
                const HelloReply rep = aion::service::handle_hello(msg.hello);
                MsgReply(rcvid, EOK, &rep, sizeof(rep));
                break;
            }
            default:
                MsgError(rcvid, EINVAL);
                break;
        }
    }

    fprintf(stderr, "aion_supervisor: stopping after %llu steps (%llu rejected)\n", g_steps, g_rejected);
    name_detach(attach, 0);
    return 0;
}
