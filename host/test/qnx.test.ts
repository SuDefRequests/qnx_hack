import { afterEach, describe, expect, it } from "vitest";
import { simulateRun, simulateRunAsync, type MachineRun } from "@aion/engine";
import { QnxPolicy, SpecMismatchError } from "../src/qnx.ts";
import { compiled, fakeBridge } from "./fake-bridge.ts";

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

  it("reads the guest identity with SYS, and tolerates a bridge without SYS", async () => {
    const { spec, graph } = await compiled();
    const withSys = await fakeBridge(spec, graph);
    const old = await fakeBridge(spec, graph, { noSys: true });
    cleanups.push(withSys.close, old.close);
    const a = await QnxPolicy.connect(spec, graph, "127.0.0.1", withSys.port);
    const b = await QnxPolicy.connect(spec, graph, "127.0.0.1", old.port);
    cleanups.push(() => a.close(), () => b.close());
    expect(a.identity.sys).toEqual({ sysname: "FakeOS", release: "0.0", machine: "x86_64", nodename: "fake-node" });
    expect(b.identity.sys).toBeNull();
    expect(b.connected).toBe(true);
    await a.ping();
    expect(a.connected).toBe(true);
  });
});
