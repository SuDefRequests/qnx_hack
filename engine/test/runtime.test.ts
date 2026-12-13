import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  checkReply,
  compileMachine,
  DEFAULT_SPEC_YAML,
  encodeStep,
  forkOptions,
  LocalPolicy,
  parseHello,
  parseStepReply,
  preStepState,
  replayRun,
  replayRunAsync,
  simulateRun,
  simulateRunAsync,
  toPolicyRequest,
  WireError,
} from "../src/index.ts";
import type { MachineGraph, MachineRun, MachineSpec, PolicyBackend, PolicyReply, PolicyRequest } from "../src/index.ts";

async function compiled() {
  const result = await compileMachine(DEFAULT_SPEC_YAML);
  if (!result.ok || !result.spec || !result.graph) throw new Error("default spec must compile");
  return { spec: result.spec, graph: result.graph, result };
}

const bit = (mask: string | null, i: number) => mask !== null && ((BigInt(mask) >> BigInt(i)) & 1n) === 1n;
const index = (graph: MachineGraph, id: string) => graph.nodes.find((n) => n.id === id)!.index;

/** Normalized per-tick tuple used for equivalence checks (timings excluded). */
const tuples = (run: MachineRun) =>
  run.outputs.map((o, i) => `${o.tick}|${o.availableMask}|${o.targetMmS}|${o.reason}|${run.states[i].xMm}|${run.states[i].vMmS}`);

/** Wraps the host model as an asynchronous "remote" backend, like the QNX bridge. */
class AsyncLocal implements PolicyBackend {
  readonly mode = "LIVE_QNX" as const;
  readonly buildId = "test-build";
  private readonly inner: LocalPolicy;
  private readonly tamper?: (reply: PolicyReply, request: PolicyRequest) => PolicyReply;
  constructor(spec: MachineSpec, graph: MachineGraph, tamper?: (reply: PolicyReply, request: PolicyRequest) => PolicyReply) {
    this.inner = new LocalPolicy(spec, graph);
    this.tamper = tamper;
  }
  async step(request: PolicyRequest): Promise<PolicyReply> {
    const reply = { ...this.inner.step(request), ipcNs: 1000 };
    return this.tamper ? this.tamper(reply, request) : reply;
  }
}

describe("fault scenarios (handbook p.17)", () => {
  const cases = [
    { node: "lidar", kind: "dropout", revoked: 205, cap: "localization" },
    { node: "imu", kind: "stale", revoked: 203, cap: "localization" },
    { node: "motor", kind: "unavailable", revoked: 200, cap: "locomotion" },
    { node: "planner", kind: "delay", revoked: 202, cap: "navigation" },
  ];
  for (const c of cases) {
    it(`${c.node} ${c.kind} revokes ${c.cap} and navigation at tick ${c.revoked}`, async () => {
      const { spec, graph } = await compiled();
      const run = simulateRun({
        runId: `t-${c.node}`,
        label: c.node,
        spec,
        graph,
        faults: [{ node: c.node, kind: c.kind, startTick: 200, endTick: 300 }],
      });
      const at = (t: number) => run.outputs.find((o) => o.tick === t)!;
      expect(bit(at(c.revoked - 1).availableMask, index(graph, "navigation"))).toBe(true);
      expect(bit(at(c.revoked).availableMask, index(graph, c.cap))).toBe(false);
      expect(bit(at(c.revoked).availableMask, index(graph, "navigation"))).toBe(false);
      expect(at(c.revoked).targetMmS).toBe(0);
      expect(run.metrics.firstRevocationTick).toBe(c.revoked);
      const stop = run.events.find((e) => e.type === "controlled_stop")!;
      expect(stop.tick).toBe(c.revoked);
      expect(stop.parentEventIds.length).toBe(1);
      // Plant decelerates by at most 20 mm/s per tick after the stop command.
      const v0 = run.states.find((s) => s.tick === c.revoked - 1)!.vMmS;
      const v1 = run.states.find((s) => s.tick === c.revoked)!.vMmS;
      expect(v0 - v1).toBeLessThanOrEqual(20);
    });
  }

  it("a goal stop is not reported as a controlled stop", async () => {
    const { spec, graph } = await compiled();
    const run = simulateRun({ runId: "t-goal", label: "goal", spec, graph, faults: [], goalMm: 2000 });
    expect(run.metrics.goalReached).toBe(true);
    expect(run.events.some((e) => e.type === "controlled_stop")).toBe(false);
  });
});

describe("checkpoints, forks and replay", () => {
  it("a fork with an unchanged schedule reproduces its parent exactly from the checkpoint", async () => {
    const { spec, graph } = await compiled();
    const faults = [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }];
    const parent = simulateRun({ runId: "t-p", label: "p", spec, graph, faults });
    const fork = simulateRun(forkOptions(parent, spec, graph, { runId: "t-f", label: "f", forkTick: 150, faults }));
    expect(fork.meta.forkTick).toBe(150);
    expect(fork.inputs[0].tick).toBe(150);
    const parentTail = tuples(parent).slice(150);
    expect(tuples(fork)).toEqual(parentTail);
  });

  it("preStepState is the state before the tick, not after it", async () => {
    const { spec, graph } = await compiled();
    const run = simulateRun({ runId: "t-s", label: "s", spec, graph, faults: [] });
    expect(preStepState(run, 0)).toEqual({ tick: 0, xMm: 0, vMmS: 0, targetMmS: 0 });
    const after149 = run.states[149];
    expect(preStepState(run, 150)).toMatchObject({ xMm: after149.xMm, vMmS: after149.vMmS });
  });

  it("forks start from the latest checkpoint at or before the requested tick", async () => {
    const { spec, graph } = await compiled();
    const faults = [{ node: "imu", kind: "stale", startTick: 220, endTick: 260 }];
    const parent = simulateRun({ runId: "t-p2", label: "p", spec, graph, faults });
    expect(parent.checkpoints).toEqual(expect.arrayContaining([0, 50, 100, 150, 200, 220]));
    const fork = simulateRun(forkOptions(parent, spec, graph, { runId: "t-f2", label: "f", forkTick: 219, faults: [] }));
    expect(fork.meta.forkTick).toBe(200);
  });

  it("replays a fork (non-zero initial speed) with zero mismatches", async () => {
    const { spec, graph } = await compiled();
    const faults = [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }];
    const parent = simulateRun({ runId: "t-p3", label: "p", spec, graph, faults });
    const fork = simulateRun(
      forkOptions(parent, spec, graph, {
        runId: "t-f3",
        label: "f",
        forkTick: 150,
        faults: [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 230 }],
      }),
    );
    expect(fork.meta.initialVMmS).toBeGreaterThan(0);
    const report = replayRun(spec, graph, fork);
    expect(report.mismatches).toBe(0);
    expect(report.comparedTicks).toBe(fork.inputs.length);
  });

  it("replay detects a policy that decides differently on the recorded inputs", async () => {
    const { spec, graph } = await compiled();
    const run = simulateRun({
      runId: "t-r",
      label: "r",
      spec,
      graph,
      faults: [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }],
    });
    // A policy whose LiDAR limit is 6 ticks instead of 5 must disagree at tick 205.
    const looser = await compileMachine(DEFAULT_SPEC_YAML.replace("lidar:   {class: Sensor,      max_age_ticks: 5}", "lidar:   {class: Sensor,      max_age_ticks: 6}"));
    const report = replayRun(spec, graph, run, new LocalPolicy(looser.spec!, looser.graph!));
    expect(report.mismatches).toBeGreaterThan(0);
    expect(report.firstMismatchTick).toBe(205);
  });
});

describe("policy backends", () => {
  it("an asynchronous (QNX-style) backend yields the same logical run as the host model", async () => {
    const { spec, graph } = await compiled();
    const faults = [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }];
    const local = simulateRun({ runId: "t-l", label: "l", spec, graph, faults });
    const remote = await simulateRunAsync({ runId: "t-q", label: "q", spec, graph, faults }, new AsyncLocal(spec, graph));
    expect(tuples(remote)).toEqual(tuples(local));
    expect(remote.meta.mode).toBe("LIVE_QNX");
    expect(remote.meta.buildId).toBe("test-build");
    expect(remote.metrics.evalSource).toBe("guest");
    expect(remote.metrics.shadowMismatches).toBe(0);
    expect(remote.metrics.p50IpcUs).toBe(1);
    expect(local.metrics.p50IpcUs).toBeNull();
    expect(remote.events.find((e) => e.type === "capability_revoked")!.source).toBe("host_derived_from_guest");
    expect(local.events.find((e) => e.type === "capability_revoked")!.source).toBe("host");
    const replay = await replayRunAsync(spec, graph, remote, new AsyncLocal(spec, graph));
    expect(replay.mismatches).toBe(0);
    expect(replay.mode).toBe("LIVE_QNX");
  });

  it("link loss freezes the plant, records the error and fails the run", async () => {
    const { spec, graph } = await compiled();
    const inner = new LocalPolicy(spec, graph);
    const dropping: PolicyBackend = {
      mode: "LIVE_QNX",
      buildId: "test-build",
      async step(request) {
        if (request.tick >= 120) throw new Error("ECONNRESET");
        return inner.step(request);
      },
    };
    const run = await simulateRunAsync({ runId: "t-d", label: "d", spec, graph, faults: [] }, dropping);
    expect(run.meta.status).toBe("FAILED");
    const last = run.outputs[run.outputs.length - 1];
    expect(last.tick).toBe(120);
    expect(last.transportStatus).toBe("DISCONNECTED");
    expect(last.targetMmS).toBe(0);
    expect(last.availableMask).toBeNull();
    expect(run.states[run.states.length - 1].xMm).toBe(run.states[run.states.length - 2].xMm);
    const err = run.events.find((e) => e.type === "transport_error")!;
    const stop = run.events.find((e) => e.type === "controlled_stop")!;
    expect(stop.parentEventIds).toEqual([err.eventId]);
    expect(run.metrics.transportErrors).toBe(1);
  });

  it("a reply that commands motion its own mask forbids is zeroed and counted", async () => {
    const { spec, graph } = await compiled();
    const faults = [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }];
    const unsafe = new AsyncLocal(spec, graph, (reply, request) =>
      reply.reason === 1 ? { ...reply, targetMmS: request.proposedMmS, reason: 0 } : reply,
    );
    const run = await simulateRunAsync({ runId: "t-v", label: "v", spec, graph, faults }, unsafe);
    expect(run.metrics.policyViolations).toBeGreaterThan(0);
    expect(run.outputs.filter((o) => o.tick >= 205 && o.tick < 300).every((o) => o.targetMmS === 0)).toBe(true);
    expect(run.events.some((e) => e.type === "policy_violation")).toBe(true);
  });

  it("the host shadow evaluator flags a guest whose (consistent) mask disagrees with the spec", async () => {
    const { spec, graph } = await compiled();
    // Clearing planner and navigation together and stopping is internally consistent, so it passes
    // checkReply, but it disagrees with the host's own evaluation of the same samples.
    const drop = (1n << BigInt(index(graph, "planner"))) | (1n << BigInt(index(graph, "navigation")));
    const drifted = new AsyncLocal(spec, graph, (reply) =>
      reply.tick === 50 && reply.availableMask !== null
        ? { ...reply, availableMask: reply.availableMask & ~drop, targetMmS: 0, reason: 1 }
        : reply,
    );
    const run = await simulateRunAsync({ runId: "t-sh", label: "sh", spec, graph, faults: [] }, drifted);
    expect(run.metrics.shadowMismatches).toBeGreaterThan(0);
    expect(run.outputs.find((o) => o.tick === 50)!.shadowMatch).toBe(false);
    expect(run.metrics.policyViolations).toBe(0);
  });

  it("checkReply rejects masks that contradict the compiled ontology rules", async () => {
    const { spec, graph } = await compiled();
    const req = toPolicyRequest(graph, 3, 10, Object.fromEntries(graph.componentOrder.map((id) => [id, { valid: true, lastTick: 10, source: "live" as const }])), 800);
    const good = new LocalPolicy(spec, graph).step(req);
    // planner cleared but navigation still claimed: navigation is derived from planner.
    const plannerOnly = good.availableMask! & ~(1n << BigInt(index(graph, "planner")));
    expect(checkReply(spec, graph, req, { ...good, availableMask: plannerOnly }).reply).toMatchObject({ status: "MALFORMED", errorCode: "mask_inconsistent", targetMmS: 0 });
    expect(checkReply(spec, graph, req, { ...good, reason: 9 }).reply.errorCode).toBe("bad_reason");
    // A reply that ignores the collision-guard speed limit is capped, not trusted.
    const noBumper = good.availableMask! & ~(1n << BigInt(index(graph, "bumper"))) & ~(1n << BigInt(index(graph, "collision_guard")));
    const checked = checkReply(spec, graph, req, { ...good, availableMask: noBumper, targetMmS: 800, reason: 0 });
    expect(checked.violation).toBeTruthy();
    expect(checked.reply.targetMmS).toBe(0);
  });

  it("checkReply rejects mismatched ids, ticks and out-of-range masks", async () => {
    const { spec, graph } = await compiled();
    const req = toPolicyRequest(graph, 7, 10, Object.fromEntries(graph.componentOrder.map((id) => [id, { valid: true, lastTick: 10, source: "live" as const }])), 800);
    const good = new LocalPolicy(spec, graph).step(req);
    expect(checkReply(spec, graph, req, good).reply.status).toBe("OK");
    expect(checkReply(spec, graph, req, { ...good, requestId: 6 }).reply).toMatchObject({ status: "MALFORMED", targetMmS: 0, errorCode: "request_id_mismatch" });
    expect(checkReply(spec, graph, req, { ...good, tick: 9 }).reply.errorCode).toBe("tick_mismatch");
    expect(checkReply(spec, graph, req, { ...good, availableMask: 1n << 40n }).reply.errorCode).toBe("mask_high_bits");
    expect(checkReply(spec, graph, req, { ...good, targetMmS: 900 }).reply.errorCode).toBe("target_out_of_range");
  });
});

describe("wire protocol", () => {
  it("encodes STEP in manifest order and parses OK/ERR/HELLO strictly", async () => {
    const { spec, graph } = await compiled();
    const samples = Object.fromEntries(graph.componentOrder.map((id) => [id, { valid: true, lastTick: 17, source: "live" as const }]));
    const req = toPolicyRequest(graph, 17, 17, samples, 800);
    expect(encodeStep(req, 6, 800)).toBe("STEP 17 17 63 17 17 17 17 17 17 800\n");

    const ok = parseStepReply("OK 17 17 2047 800 0 4200 51000\n", graph.nodes.length, 800);
    expect(ok).toMatchObject({ requestId: 17, tick: 17, availableMask: 2047n, targetMmS: 800, reason: 0, evalNs: 4200, ipcNs: 51000 });
    expect(checkReply(spec, graph, req, ok).reply.status).toBe("OK");

    const err = parseStepReply("ERR 17 2 20000000", graph.nodes.length, 800);
    expect(err).toMatchObject({ status: "TIMEOUT", errorCode: "IPC_TIMEOUT", targetMmS: 0 });
    expect(checkReply(spec, graph, req, err).reply).toMatchObject({ status: "TIMEOUT", tick: 17, targetMmS: 0 });

    const hash = "a".repeat(64);
    expect(parseHello(`HELLO 2 ${hash} qnx-x86_64-1`)).toEqual({ version: 2, specHash: hash, buildId: "qnx-x86_64-1" });
  });

  it("rejects malformed lines", async () => {
    const { graph } = await compiled();
    const bad = [
      "OK 1 1 255 800 0 4200",
      "OK 1 1 2048 800 0 1 1",
      "OK 1 1 255 900 0 1 1",
      "OK 1 1 255 800 16 1 1",
      "OK 1 1 0x1 800 0 1 1",
      "OK  1 1 255 800 0 1 1",
      "OK 1 1 255 800 0 1 1 9",
      "NOPE 1",
      "OK 01 1 255 800 0 1 1",
    ];
    for (const line of bad) expect(() => parseStepReply(line, graph.nodes.length, 800), line).toThrow(WireError);
    expect(() => parseHello("HELLO 1 " + "a".repeat(64) + " b")).toThrow(WireError);
    expect(() => parseHello("HELLO 2 xyz b")).toThrow(WireError);
    expect(() => parseHello("HELLO 2 " + "a".repeat(64) + " b;rm")).toThrow(WireError);
  });
});

describe("generated artifacts", () => {
  it("emits a header with the control node and a computed truth table", async () => {
    const { result, graph } = await compiled();
    const header = result.artifacts["capabilities.hpp"];
    expect(header).toContain("constexpr Node CONTROL_NODE = NAVIGATION;");
    expect(header).toContain(`constexpr const char* SPEC_HASH = "${graph.specHash}";`);
    expect(header).toMatch(/ok\[LOCALIZATION\]\s*= \(ok\[IMU\] && ok\[LIDAR\]\);/);
    expect(header).toMatch(/ok\[MOTOR\]\s*= fresh\[MOTOR\] && ok\[DRIVE_POWER\];/);
    const tests = result.artifacts["generated_tests.cpp"];
    // nominal + 5 variants per component
    expect(tests.match(/expect_mask\("/g)!.length).toBe(1 + 5 * graph.componentOrder.length);
    // all nodes available when every sample is fresh
    expect(tests).toContain(`expect_mask("nominal", fresh(), 0x${((1n << BigInt(graph.nodes.length)) - 1n).toString(16)}ULL);`);
    // a stale LiDAR clears lidar, localization and navigation only
    const cleared = ["lidar", "localization", "navigation"].reduce((m, id) => m | (1n << BigInt(index(graph, id))), 0n);
    const expected = ((1n << BigInt(graph.nodes.length)) - 1n) & ~cleared;
    expect(tests).toContain(`expect_mask("lidar one tick stale", s, 0x${expected.toString(16)}ULL);`);
  });

  it("changing the spec changes the generated rules", async () => {
    const changed = await compileMachine(
      DEFAULT_SPEC_YAML.replace("requires_all: [lidar, imu]", "requires_all: [imu]\n    requires_any: [lidar, motor]"),
    );
    expect(changed.ok).toBe(true);
    expect(changed.artifacts["capabilities.hpp"]).toMatch(/ok\[LOCALIZATION\]\s*= ok\[IMU\] && \(ok\[LIDAR\] \|\| ok\[MOTOR\]\);/);
    // == binds tighter than && in C++: a multi-group rule must be parenthesised in the reply check.
    expect(changed.artifacts["capabilities.hpp"]).toContain("(ok[LOCALIZATION] == (ok[IMU] && (ok[LIDAR] || ok[MOTOR])))");
  });

  it("specifications/warehouse_bot.yaml is the bundled default spec", () => {
    const path = fileURLToPath(new URL("../../specifications/warehouse_bot.yaml", import.meta.url));
    const lf = (s: string) => s.replace(/\r\n/g, "\n");
    expect(lf(readFileSync(path, "utf8"))).toBe(lf(DEFAULT_SPEC_YAML));
  });
});
