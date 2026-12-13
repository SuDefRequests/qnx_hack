import { describe, expect, it } from "vitest";
import { canonicalJson, compileMachine, sha256Fallback, sha256Hex } from "./compile";
import { DEFAULT_SPEC_YAML } from "./spec";
import { replayRun, simulateRun } from "./sim";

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
    expect(a.graph?.edges).toHaveLength(7);
    expect(a.graph?.nodes).toHaveLength(8);
    expect(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe('{"a":[2,{"c":4,"d":3}],"b":1}');
  });

  it("rejects duplicate YAML keys", async () => {
    const bad = DEFAULT_SPEC_YAML.replace("machine: warehouse_bot", "machine: warehouse_bot\nmachine: other_bot");
    const result = await compileMachine(bad);
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0].message.toLowerCase()).toContain("map key");
  });

  it("rejects unknown dependencies and cycles", async () => {
    const unknown = DEFAULT_SPEC_YAML.replace("all_of: [lidar, imu]", "all_of: [lidar, ghost_sensor]");
    expect((await compileMachine(unknown)).ok).toBe(false);

    const cyclic = DEFAULT_SPEC_YAML.replace("all_of: [lidar, imu]", "all_of: [navigation]");
    const result = await compileMachine(cyclic);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.message.includes("cycle"))).toBe(true);
  });

  it("rejects an empty dependency list and an unknown field", async () => {
    expect((await compileMachine(DEFAULT_SPEC_YAML.replace("all_of: [motor, battery]", "all_of: []"))).ok).toBe(false);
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
    const bit = (mask: string, i: number) => ((BigInt(mask) >> BigInt(i)) & 1n) === 1n;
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
    const checkpoint = base.states.find((s) => s.tick === 150)!;
    const fork = simulateRun({
      runId: "t-fork",
      label: "fork",
      spec,
      graph,
      faults: [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 230 }],
      startTick: 150,
      startXmm: checkpoint.xMm,
      startVMmS: checkpoint.vMmS,
      parentRunId: base.meta.runId,
      forkTick: 150,
    });
    const tick = Math.min(base.metrics.ticks + base.inputs[0].tick, fork.metrics.ticks + fork.inputs[0].tick) - 1;
    const a = base.states.find((s) => s.tick === tick)!;
    const b = fork.states.find((s) => s.tick === tick)!;
    expect(b.xMm).toBeGreaterThan(a.xMm);
  });
});

const REDUNDANT_YAML = `schema_version: 1
machine: redundant_bot
step_ms: 20
components:
  lidar:   {kind: sensor,   max_age_ticks: 5, description: "2D safety LiDAR"}
  camera:  {kind: sensor,   max_age_ticks: 4, config: {fps: 30, source: cam.front}}
  imu:     {kind: sensor,   max_age_ticks: 3}
  motor:   {kind: actuator, max_age_ticks: 5}
  battery: {kind: power,    max_age_ticks: 10}
  planner: {kind: service,  max_age_ticks: 2}
capabilities:
  obstacle_detection:
    any_of: [lidar, camera]
  locomotion:
    all_of: [motor, battery]
  navigation:
    all_of: [obstacle_detection, imu, locomotion, planner]
control:
  requires: navigation
  max_speed_mm_s: 600
  fallback: zero_velocity_target
  ipc_timeout_ms: 20
`;

describe("machine DSL for arbitrary workspaces", () => {
  it("accepts description and config fields and capabilities that only use any_of", async () => {
    const result = await compileMachine(REDUNDANT_YAML);
    expect(result.diagnostics).toEqual([]);
    expect(result.ok).toBe(true);
    const header = result.artifacts["capabilities.hpp"];
    // no empty expressions, and every node is prefixed so names cannot clash with C macros
    expect(header).not.toMatch(/= ;/);
    expect(header).toContain("ok[NODE_OBSTACLE_DETECTION] = (ok[NODE_CAMERA] || ok[NODE_LIDAR]);");
    expect(result.graph?.nodes.find((n) => n.id === "obstacle_detection")?.rule).toBe(
      "obstacle_detection := any_of(camera, lidar)",
    );
  });

  it("hashes the canonical specification: key order, comments and CRLF do not change it, content does", async () => {
    const base = await compileMachine(REDUNDANT_YAML);
    const crlf = await compileMachine(REDUNDANT_YAML.replace(/\n/g, "\r\n"));
    const commented = await compileMachine(`# a comment\n${REDUNDANT_YAML}`);
    const reordered = await compileMachine(REDUNDANT_YAML.replace("all_of: [motor, battery]", "all_of: [battery, motor]"));
    const changed = await compileMachine(REDUNDANT_YAML.replace("max_age_ticks: 3", "max_age_ticks: 4"));
    expect(crlf.specHash).toBe(base.specHash);
    expect(commented.specHash).toBe(base.specHash);
    expect(reordered.specHash).toBe(base.specHash);
    expect(changed.specHash).not.toBe(base.specHash);
  });

  it("refuses unsafe or ambiguous YAML", async () => {
    const aliased = REDUNDANT_YAML.replace("imu:     {", "imu:     &x {").replace("motor:   {kind: actuator, max_age_ticks: 5}", "motor:   *x");
    expect((await compileMachine(aliased)).ok).toBe(false);
    expect((await compileMachine(REDUNDANT_YAML.replace("machine: redundant_bot", "machine: !!python/object/apply:os.getcwd []"))).ok).toBe(false);
    expect((await compileMachine(REDUNDANT_YAML.replace("max_age_ticks: 5, description", "max_age_ticks: 5.0, description"))).ok).toBe(false);
    expect((await compileMachine(REDUNDANT_YAML.replace("max_speed_mm_s: 600", "max_speed_mm_s: 450.5"))).ok).toBe(false);
    expect((await compileMachine(REDUNDANT_YAML.replace("max_age_ticks: 3", "max_age_ticks: 0o10"))).ok).toBe(false);
    expect((await compileMachine(REDUNDANT_YAML.replace("all_of: [motor, battery]", "all_of: [motor, motor]"))).ok).toBe(false);
    expect((await compileMachine(REDUNDANT_YAML.replace("machine: redundant_bot", `machine: ${"a".repeat(33)}`))).ok).toBe(false);
    expect((await compileMachine("")).ok).toBe(false);
    expect((await compileMachine("x".repeat(70 * 1024))).diagnostics[0].message).toContain("64 KiB");
  });

  it("enforces the 32 + 32 graph limit but accepts exactly 32 + 32", async () => {
    const comps = (n: number) => Array.from({ length: n }, (_, i) => `  c${String(i).padStart(2, "0")}: {kind: sensor, max_age_ticks: 4}`).join("\n");
    const caps = (n: number) =>
      Array.from({ length: n }, (_, i) => `  k${String(i).padStart(2, "0")}:\n    all_of: [c${String(i % 5).padStart(2, "0")}]`).join("\n");
    const spec = (c: number, k: number) =>
      `schema_version: 1\nmachine: big\nstep_ms: 20\ncomponents:\n${comps(c)}\ncapabilities:\n${caps(k)}\ncontrol:\n  requires: k00\n  max_speed_mm_s: 800\n  fallback: zero_velocity_target\n  ipc_timeout_ms: 20\n`;
    const max = await compileMachine(spec(32, 32));
    expect(max.ok).toBe(true);
    expect(max.graph?.nodes).toHaveLength(64);
    expect((await compileMachine(spec(33, 5))).ok).toBe(false);
    expect((await compileMachine(spec(5, 33))).ok).toBe(false);
  });

  it("falls back to a correct SHA-256 when SubtleCrypto is unavailable", async () => {
    const enc = (t: string) => new TextEncoder().encode(t);
    expect(sha256Fallback(enc("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Fallback(enc(""))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    const long = "x".repeat(1000);
    expect(sha256Fallback(enc(long))).toBe(await sha256Hex(long));
  });
});

describe("any_of causality", () => {
  const run = async (faults: { node: string; kind: string; startTick: number; endTick: number }[]) => {
    const { spec, graph } = await (async () => {
      const r = await compileMachine(REDUNDANT_YAML);
      return { spec: r.spec!, graph: r.graph! };
    })();
    return simulateRun({ runId: "t", label: "t", spec, graph, faults });
  };

  it("keeps the capability available while one any_of alternative remains", async () => {
    const r = await run([{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }]);
    expect(r.metrics.firstRevocationTick).toBeNull();
    expect(r.events.some((e) => e.type === "capability_revoked")).toBe(false);
  });

  it("blames only the prerequisites that blocked the rule", async () => {
    const r = await run([
      { node: "lidar", kind: "dropout", startTick: 200, endTick: 300 },
      { node: "camera", kind: "dropout", startTick: 250, endTick: 280 },
    ]);
    const detection = r.events.find((e) => e.type === "capability_revoked" && e.node === "obstacle_detection")!;
    const lidar = r.events.find((e) => e.type === "component_unavailable" && e.node === "lidar")!;
    const camera = r.events.find((e) => e.type === "component_unavailable" && e.node === "camera")!;
    expect(detection.parentEventIds.sort()).toEqual([lidar.eventId, camera.eventId].sort());
    expect(String(detection.payload.rule)).toContain("any_of(camera, lidar)");

    // an unrelated failed component is not named as a cause of a different capability
    const imuRun = await run([{ node: "imu", kind: "stale", startTick: 200, endTick: 260 }]);
    const nav = imuRun.events.find((e) => e.type === "capability_revoked" && e.node === "navigation")!;
    expect(nav.payload.unavailable_prerequisites).toBe("imu");
  });
});
