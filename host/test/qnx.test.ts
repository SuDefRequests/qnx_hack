import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  compileMachine,
  DEFAULT_SPEC_YAML,
  LocalPolicy,
  simulateRun,
  simulateRunAsync,
  type MachineGraph,
  type MachineRun,
  type MachineSpec,
} from "@aion/engine";
import { QnxPolicy, SpecMismatchError } from "../src/qnx.ts";

async function compiled() {
  const r = await compileMachine(DEFAULT_SPEC_YAML);
  return { spec: r.spec!, graph: r.graph! };
}

type Behaviour = (stepLine: string, defaultReply: string, tick: number) => string | null;

/** A stand-in for aion_bridge that answers with the host model (tests only). */
function fakeBridge(spec: MachineSpec, graph: MachineGraph, opts: { hash?: string; behaviour?: Behaviour } = {}) {
  const local = new LocalPolicy(spec, graph);
  const ncomp = graph.componentOrder.length;
  const server = net.createServer((sock) => {
    let buf = "";
    sock.setEncoding("ascii");
    sock.on("data", (chunk: string) => {
      buf += chunk;
      let k: number;
      while ((k = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, k);
        buf = buf.slice(k + 1);
        if (line === "HELLO") {
          sock.write(`HELLO 1 ${opts.hash ?? graph.specHash} test-bridge\n`);
        } else if (line === "QUIT") {
          sock.end();
        } else if (line.startsWith("STEP ")) {
          const t = line.split(" ").slice(1).map(Number);
          const [id, tick, mask] = t;
          const reply = local.step({
            requestId: id,
            tick,
            validMask: BigInt(mask),
            lastTicks: t.slice(3, 3 + ncomp),
            proposedMmS: t[3 + ncomp],
          });
          const ok = `OK ${id} ${tick} ${reply.availableMask} ${reply.targetMmS} ${reply.reason} 40 3000\n`;
          const out = opts.behaviour ? opts.behaviour(line, ok, tick) : ok;
          if (out !== null) sock.write(out);
        }
      }
    });
  });
  return new Promise<{ port: number; close: () => void }>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      resolve({ port, close: () => server.close() });
    }),
  );
}

const tuples = (run: MachineRun) =>
  run.outputs.map((o, i) => `${o.tick}|${o.availableMask}|${o.targetMmS}|${o.reason}|${run.states[i].xMm}|${run.states[i].vMmS}`);

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

describe("QnxPolicy over TCP", () => {
  it("refuses a guest built from a different spec", async () => {
    const { spec, graph } = await compiled();
    const bridge = await fakeBridge(spec, graph, { hash: "b".repeat(64) });
    cleanups.push(bridge.close);
    await expect(QnxPolicy.connect(spec, graph, "127.0.0.1", bridge.port)).rejects.toBeInstanceOf(SpecMismatchError);
  });

  it("runs a fault scenario through the bridge with the same logical result as the host model", async () => {
    const { spec, graph } = await compiled();
    const bridge = await fakeBridge(spec, graph);
    cleanups.push(bridge.close);
    const qnx = await QnxPolicy.connect(spec, graph, "127.0.0.1", bridge.port);
    cleanups.push(() => qnx.close());
    const faults = [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }];
    const live = await simulateRunAsync({ runId: "l", label: "l", spec, graph, faults }, qnx);
    const model = simulateRun({ runId: "m", label: "m", spec, graph, faults });
    expect(live.meta.mode).toBe("LIVE_QNX");
    expect(live.meta.buildId).toBe("test-bridge");
    expect(tuples(live)).toEqual(tuples(model));
    expect(live.metrics.p50IpcUs).toBe(3);
    expect(live.metrics.p50EvalUs).toBe(0.04);
    expect(qnx.linkNs.length).toBe(live.outputs.length);
  });

  it("records guest ERR lines as zero commands and keeps running", async () => {
    const { spec, graph } = await compiled();
    const bridge = await fakeBridge(spec, graph, {
      behaviour: (line, ok, tick) => (tick === 100 ? `ERR ${line.split(" ")[1]} 2 20000000\n` : ok),
    });
    cleanups.push(bridge.close);
    const qnx = await QnxPolicy.connect(spec, graph, "127.0.0.1", bridge.port);
    cleanups.push(() => qnx.close());
    const run = await simulateRunAsync({ runId: "e", label: "e", spec, graph, faults: [] }, qnx);
    const at100 = run.outputs.find((o) => o.tick === 100)!;
    expect(at100).toMatchObject({ transportStatus: "TIMEOUT", targetMmS: 0, availableMask: null, errorCode: "IPC_TIMEOUT" });
    expect(run.meta.status).toBe("COMPLETED");
    expect(run.metrics.transportErrors).toBe(1);
  });

  it("treats a garbage line as MALFORMED without trusting it", async () => {
    const { spec, graph } = await compiled();
    const bridge = await fakeBridge(spec, graph, { behaviour: (_l, ok, tick) => (tick === 50 ? "OK 1 2 3\n" : ok) });
    cleanups.push(bridge.close);
    const qnx = await QnxPolicy.connect(spec, graph, "127.0.0.1", bridge.port);
    cleanups.push(() => qnx.close());
    const run = await simulateRunAsync({ runId: "g", label: "g", spec, graph, faults: [] }, qnx);
    expect(run.outputs.find((o) => o.tick === 50)).toMatchObject({ transportStatus: "MALFORMED", targetMmS: 0 });
  });

  it("a silent guest ends the run as FAILED with the plant frozen", async () => {
    const { spec, graph } = await compiled();
    const bridge = await fakeBridge(spec, graph, { behaviour: (_l, ok, tick) => (tick >= 80 ? null : ok) });
    cleanups.push(bridge.close);
    const qnx = await QnxPolicy.connect(spec, graph, "127.0.0.1", bridge.port, { replyTimeoutMs: 100 });
    const run = await simulateRunAsync({ runId: "s", label: "s", spec, graph, faults: [] }, qnx);
    expect(run.meta.status).toBe("FAILED");
    const last = run.outputs[run.outputs.length - 1];
    expect(last).toMatchObject({ tick: 80, transportStatus: "DISCONNECTED", targetMmS: 0 });
    expect(qnx.connected).toBe(false);
  });
});
