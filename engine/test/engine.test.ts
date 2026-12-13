import { describe, expect, it } from "vitest";
import { canonicalJson, compileMachine, DEFAULT_SPEC_YAML, forkOptions, replayRun, simulateRun } from "../src/index.ts";

async function compiled() {
  const result = await compileMachine(DEFAULT_SPEC_YAML);
  if (!result.ok || !result.spec || !result.graph) throw new Error("default spec must compile");
  return { spec: result.spec, graph: result.graph, result };
}

describe("machine compiler", () => {
  it("compiles the reference specification deterministically", async () => {
    const a = await compileMachine(DEFAULT_SPEC_YAML);
    const b = await compileMachine(DEFAULT_SPEC_YAML);
    expect(a.ok).toBe(true);
    expect(a.specHash).toBe(b.specHash);
    expect(a.graph?.edges).toHaveLength(9);
    expect(a.graph?.nodes).toHaveLength(11);
    expect(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe('{"a":[2,{"c":4,"d":3}],"b":1}');
  });

  it("rejects duplicate YAML keys", async () => {
    const bad = DEFAULT_SPEC_YAML.replace("machine: warehouse_bot", "machine: warehouse_bot\nmachine: other_bot");
    const result = await compileMachine(bad);
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0].message.toLowerCase()).toContain("map key");
  });

  it("rejects unknown dependencies and cycles", async () => {
    const unknown = DEFAULT_SPEC_YAML.replace("requires_all: [lidar, imu]", "requires_all: [lidar, ghost_sensor]");
    expect((await compileMachine(unknown)).ok).toBe(false);

    const cyclic = DEFAULT_SPEC_YAML.replace("requires_all: [lidar, imu]", "requires_all: [navigation]");
    const result = await compileMachine(cyclic);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.message.includes("cycle"))).toBe(true);
  });

  it("rejects an empty dependency list and an unknown field", async () => {
    expect((await compileMachine(DEFAULT_SPEC_YAML.replace("requires_all: [motor]", "requires_all: []"))).ok).toBe(false);
    expect((await compileMachine(DEFAULT_SPEC_YAML.replace("step_ms: 20", "step_ms: 20\nsurprise: true"))).ok).toBe(false);
  });
});

describe("policy and fault semantics", () => {
  it("revokes navigation exactly when LiDAR age exceeds its maximum", async () => {
    const { spec, graph } = await compiled();
    const run = simulateRun({
      runId: "t-lidar",
      label: "lidar dropout",
      spec,
      graph,
      faults: [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }],
    });
    const at = (tick: number) => run.outputs.find((o) => o.tick === tick)!;
    // frozen at 199: age is 5 at tick 204 (available), 6 at 205 (revoked)
    const localizationIndex = graph.nodes.find((n) => n.id === "localization")!.index;
    const navIndex = graph.nodes.find((n) => n.id === "navigation")!.index;
    const bit = (mask: string | null, i: number) => mask !== null && ((BigInt(mask) >> BigInt(i)) & 1n) === 1n;
    expect(bit(at(204).availableMask, localizationIndex)).toBe(true);
    expect(bit(at(205).availableMask, localizationIndex)).toBe(false);
    expect(bit(at(205).availableMask, navIndex)).toBe(false);
    expect(at(205).targetMmS).toBe(0);
    expect(at(205).reason).toBe(1);
    expect(run.metrics.firstRevocationTick).toBe(205);
    expect(run.metrics.detectionDelayMs).toBe(100);
  });

  it("keeps the plant deterministic and the trace replayable", async () => {
    const { spec, graph } = await compiled();
    const run = simulateRun({
      runId: "t-replay",
      label: "replay",
      spec,
      graph,
      faults: [{ node: "imu", kind: "stale", startTick: 200, endTick: 260 }],
    });
    expect(run.metrics.firstRevocationTick).toBe(203);
    const report = replayRun(spec, graph, run);
    expect(report.mismatches).toBe(0);
    expect(report.comparedTicks).toBe(run.inputs.length);
  });

  it("links every revocation to prerequisite evidence", async () => {
    const { spec, graph } = await compiled();
    const run = simulateRun({
      runId: "t-chain",
      label: "chain",
      spec,
      graph,
      faults: [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }],
    });
    const stop = run.events.find((e) => e.type === "controlled_stop")!;
    const nav = run.events.find((e) => e.type === "capability_revoked" && e.node === "navigation")!;
    const loc = run.events.find((e) => e.type === "capability_revoked" && e.node === "localization")!;
    const lidar = run.events.find((e) => e.type === "component_unavailable" && e.node === "lidar")!;
    expect(stop.parentEventIds).toContain(nav.eventId);
    expect(nav.parentEventIds).toContain(loc.eventId);
    expect(loc.parentEventIds).toContain(lidar.eventId);
  });

  it("a fork with an earlier repair makes more progress by the same tick", async () => {
    const { spec, graph } = await compiled();
    const base = simulateRun({
      runId: "t-base",
      label: "base",
      spec,
      graph,
      faults: [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }],
    });
    const fork = simulateRun(
      forkOptions(base, spec, graph, {
        runId: "t-fork",
        label: "fork",
        forkTick: 150,
        faults: [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 230 }],
      }),
    );
    const tick = Math.min(base.metrics.ticks + base.inputs[0].tick, fork.metrics.ticks + fork.inputs[0].tick) - 1;
    const a = base.states.find((s) => s.tick === tick)!;
    const b = fork.states.find((s) => s.tick === tick)!;
    expect(b.xMm).toBeGreaterThan(a.xMm);
  });
});
