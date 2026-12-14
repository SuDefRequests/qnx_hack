import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  affectedByFault,
  buildTemporalGraph,
  checkFault,
  commandFor,
  compareRuns,
  compileMachine,
  evaluate,
  CORE_ONTOLOGY,
  DEFAULT_SPEC_YAML,
  explainLoss,
  failureModesFor,
  forkOptions,
  inferKnowledge,
  isA,
  maskConsistent,
  minimalRepairs,
  parseOntology,
  planCounterfactual,
  rootFaults,
  simulateRun,
} from "../src/index.ts";
import type { FaultWindow, MachineGraph, MachineSpec, Samples } from "../src/index.ts";
import { CORE_ONTOLOGY_YAML } from "../src/ontology-core.ts";

const lf = (s: string) => s.replace(/\r\n/g, "\n");
const ONTOLOGY_FILE = fileURLToPath(new URL("../../ontology/aion-core.yaml", import.meta.url));

async function compiled(yaml = DEFAULT_SPEC_YAML) {
  const result = await compileMachine(yaml);
  if (!result.ok || !result.spec || !result.graph) throw new Error(result.diagnostics.map((d) => d.message).join("; "));
  return { spec: result.spec, graph: result.graph, result };
}

const errors = async (yaml: string) => (await compileMachine(yaml)).diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
const bit = (graph: MachineGraph, mask: string | null, id: string) =>
  mask !== null && ((BigInt(mask) >> BigInt(graph.nodes.find((n) => n.id === id)!.index)) & 1n) === 1n;

describe("ontology (aion-core)", () => {
  it("the embedded ontology is ontology/aion-core.yaml", () => {
    expect(lf(readFileSync(ONTOLOGY_FILE, "utf8"))).toBe(lf(CORE_ONTOLOGY_YAML));
  });

  it("resolves the class hierarchy and the failure modes each class admits", () => {
    expect(isA(CORE_ONTOLOGY, "Sensor", "Component")).toBe(true);
    expect(isA(CORE_ONTOLOGY, "ElectricalPower", "Resource")).toBe(true);
    expect(isA(CORE_ONTOLOGY, "Sensor", "Capability")).toBe(false);
    expect(failureModesFor(CORE_ONTOLOGY, "Service")).toContain("delay");
    expect(failureModesFor(CORE_ONTOLOGY, "Sensor")).not.toContain("delay");
    expect(failureModesFor(CORE_ONTOLOGY, "Sensor")).toEqual(expect.arrayContaining(["dropout", "stale", "invalid", "unavailable"]));
  });

  it("gives relations explicit dependency semantics", () => {
    expect(CORE_ONTOLOGY.properties.requires_all).toMatchObject({ dependent: "subject", combine: "all" });
    expect(CORE_ONTOLOGY.properties.requires_any).toMatchObject({ dependent: "subject", combine: "any" });
    expect(CORE_ONTOLOGY.properties.provides).toMatchObject({ dependent: "object", combine: "any" });
    expect(CORE_ONTOLOGY.actions.speed_limit.reason).toBe(2);
  });

  it("rejects an ontology that references an undefined superclass or property range", () => {
    const ghostParent = CORE_ONTOLOGY_YAML.replace(/(\n  Sensor:[^\n]*\n(?:    [^\n]*\n)*?    subclass_of: )Component/, "$1GhostClass");
    expect(ghostParent).not.toBe(CORE_ONTOLOGY_YAML);
    const a = parseOntology(ghostParent);
    expect(a.ontology).toBeNull();
    expect(a.diagnostics.some((d) => d.message.includes("GhostClass"))).toBe(true);
  });
});

describe("knowledge graph validation", () => {
  it("rejects an instance of an abstract class", async () => {
    const msgs = await errors(DEFAULT_SPEC_YAML.replace("lidar:   {class: Sensor,", "lidar:   {class: Component,"));
    expect(msgs.some((m) => m.toLowerCase().includes("abstract"))).toBe(true);
  });

  it("rejects an unknown class and a relation outside its domain", async () => {
    expect((await errors(DEFAULT_SPEC_YAML.replace("{class: Sensor,      max_age_ticks: 3}", "{class: Gyroscope,   max_age_ticks: 3}"))).length).toBeGreaterThan(0);
    // requires_all is a Capability property; a sensor cannot use it.
    const msgs = await errors(DEFAULT_SPEC_YAML.replace("bumper:  {class: Sensor,      max_age_ticks: 5}", "bumper:  {class: Sensor,      max_age_ticks: 5, requires_all: [imu]}"));
    expect(msgs.length).toBeGreaterThan(0);
  });

  it("enforces the resource_has_provider shape", async () => {
    const r = await compileMachine(DEFAULT_SPEC_YAML.replace("battery: {class: PowerSource, max_age_ticks: 10, provides: [drive_power]}", "battery: {class: PowerSource, max_age_ticks: 10}"));
    expect(r.ok).toBe(false);
    expect(r.diagnostics).toContainEqual(expect.objectContaining({ severity: "error", path: "resources.drive_power", message: expect.stringContaining("resource_has_provider") }));
    expect(r.diagnostics).toContainEqual(expect.objectContaining({ severity: "warning", path: "components.battery", message: expect.stringContaining("power_source_provides") }));
  });

  it("enforces attribute ranges and that the control gate is a capability", async () => {
    expect((await errors(DEFAULT_SPEC_YAML.replace("max_age_ticks: 10,", "max_age_ticks: 5000,"))).length).toBeGreaterThan(0);
    expect((await errors(DEFAULT_SPEC_YAML.replace("requires: navigation", "requires: lidar"))).length).toBeGreaterThan(0);
    expect((await errors(DEFAULT_SPEC_YAML.replace("on_loss: zero_velocity_target", "on_loss: speed_limit"))).length).toBeGreaterThan(0);
  });

  it("orders nodes components, resources, then capabilities in evaluation order", async () => {
    const { graph } = await compiled();
    expect(graph.nodes.map((n) => n.id)).toEqual([
      "battery", "bumper", "imu", "lidar", "motor", "planner",
      "drive_power",
      "collision_guard", "localization", "locomotion", "navigation",
    ]);
    expect(graph.nodes.find((n) => n.id === "drive_power")!.kind).toBe("resource");
    expect(graph.ontology.ref).toBe("aion-core@1");
  });
});

describe("deterministic inference", () => {
  it("infers inverse relations, closures, single-failure impact and detection latency", async () => {
    const { spec, graph } = await compiled();
    const inf = inferKnowledge(spec, graph, CORE_ONTOLOGY);
    expect(inf.types.lidar).toEqual(expect.arrayContaining(["Sensor", "Component", "Entity"]));
    expect(inf.triples).toContainEqual({ s: "drive_power", p: "provided_by", o: "battery", inferred: true });
    expect(inf.triples).toContainEqual({ s: "battery", p: "provides", o: "drive_power", inferred: false });
    expect(inf.downstream.battery).toEqual(expect.arrayContaining(["drive_power", "motor", "locomotion", "navigation"]));
    expect(inf.downstream.bumper).toEqual(["collision_guard"]);
    expect(inf.upstream.navigation).toEqual(expect.arrayContaining(["lidar", "imu", "motor", "battery", "drive_power", "planner"]));

    const bumper = inf.singleFailures.find((f) => f.component === "bumper")!;
    expect(bumper).toMatchObject({ lost: ["bumper", "collision_guard"], action: "speed_limit", targetMmS: 300 });
    const battery = inf.singleFailures.find((f) => f.component === "battery")!;
    expect(battery.lost).toEqual(["battery", "motor", "drive_power", "locomotion", "navigation"]);
    expect(battery).toMatchObject({ action: "zero_velocity_target", targetMmS: 0 });

    const det = (c: string, m: string) => inf.detection.find((d) => d.component === c && d.failureMode === m)?.detectionTicks;
    expect(det("imu", "stale")).toBe(3);
    expect(det("lidar", "dropout")).toBe(5);
    expect(det("motor", "unavailable")).toBe(0);
    expect(det("lidar", "delay")).toBeUndefined();
    expect(det("planner", "delay")).toBe(2);
    // latency lags samples by 3 +- 2 ticks: the imu (max age 3) is caught, the lidar (5) never is.
    expect(det("lidar", "latency")).toBeNull();
    expect(det("imu", "latency")).toBeGreaterThanOrEqual(0);
  });

  it("predicted detection latency matches the simulated revocation tick", async () => {
    const { spec, graph } = await compiled();
    const inf = inferKnowledge(spec, graph, CORE_ONTOLOGY);
    for (const d of inf.detection.filter((x) => ["lidar", "imu", "planner", "motor", "battery"].includes(x.component))) {
      const run = simulateRun({ runId: `t-${d.component}-${d.failureMode}`, label: "d", spec, graph, faults: [{ node: d.component, kind: d.failureMode, startTick: 200, endTick: 300 }] });
      const lost = run.outputs.find((o) => o.tick >= 200 && o.tick < 300 && !bit(graph, o.availableMask, d.component))?.tick;
      // null: a lag that never exceeds max_age_ticks is never detected.
      expect(lost === undefined ? null : lost - 200, `${d.component} ${d.failureMode}`).toBe(d.detectionTicks);
    }
  });
});

describe("command law (compiled from the ontology actions)", () => {
  it("stops when the gate is lost and caps speed when a degraded capability is lost", async () => {
    const { graph } = await compiled();
    const all = Object.fromEntries(graph.nodes.map((n) => [n.id, true]));
    expect(commandFor(graph.law, all, 800)).toEqual({ targetMmS: 800, reason: 0, action: "nominal" });
    expect(commandFor(graph.law, { ...all, collision_guard: false, bumper: false }, 800)).toEqual({ targetMmS: 300, reason: 2, action: "speed_limit" });
    expect(commandFor(graph.law, { ...all, collision_guard: false, bumper: false }, 200)).toEqual({ targetMmS: 200, reason: 2, action: "speed_limit" });
    expect(commandFor(graph.law, { ...all, navigation: false }, 800)).toEqual({ targetMmS: 0, reason: 1, action: "zero_velocity_target" });
  });

  it("checks that a mask obeys the compiled rules", async () => {
    const { graph } = await compiled();
    const all = Object.fromEntries(graph.nodes.map((n) => [n.id, true]));
    expect(maskConsistent(graph, all)).toBe(true);
    // battery lost but drive_power (provided only by battery) still claimed
    expect(maskConsistent(graph, { ...all, battery: false })).toBe(false);
    expect(maskConsistent(graph, { ...all, battery: false, drive_power: false, motor: false, locomotion: false, navigation: false })).toBe(true);
  });

  it("battery loss propagates through drive_power to the motor on the same tick", async () => {
    const { spec, graph } = await compiled();
    const run = simulateRun({ runId: "t-bat", label: "bat", spec, graph, faults: [{ node: "battery", kind: "unavailable", startTick: 200, endTick: 240 }] });
    const at = (t: number) => run.outputs.find((o) => o.tick === t)!;
    expect(bit(graph, at(199).availableMask, "motor")).toBe(true);
    for (const id of ["battery", "drive_power", "motor", "locomotion", "navigation"]) expect(bit(graph, at(200).availableMask, id), id).toBe(false);
    expect(bit(graph, at(200).availableMask, "localization")).toBe(true);
    expect(at(200).targetMmS).toBe(0);
    const res = run.events.find((e) => e.type === "resource_lost" && e.node === "drive_power")!;
    const motor = run.events.find((e) => e.type === "component_unavailable" && e.node === "motor")!;
    expect(motor.parentEventIds).toContain(res.eventId);
  });

  it("a bumper fault slows the robot to 300 mm/s instead of stopping it", async () => {
    const { spec, graph } = await compiled();
    const run = simulateRun({ runId: "t-bump", label: "bump", spec, graph, faults: [{ node: "bumper", kind: "invalid", startTick: 150, endTick: 250 }] });
    const during = run.outputs.filter((o) => o.tick >= 150 && o.tick < 250);
    expect(during.every((o) => o.targetMmS <= 300 && o.reason === 2)).toBe(true);
    expect(during.every((o) => bit(graph, o.availableMask, "navigation"))).toBe(true);
    expect(run.events.some((e) => e.type === "controlled_stop")).toBe(false);
    expect(run.events.find((e) => e.type === "command_limited")!.tick).toBe(150);
    expect(run.events.find((e) => e.type === "command_restored")!.tick).toBe(250);
  });
});

describe("fault validation against the ontology", () => {
  it("accepts only failure modes the component's class admits", async () => {
    const { spec } = await compiled();
    expect(checkFault(spec, { node: "planner", kind: "delay" })).toBeNull();
    expect(checkFault(spec, { node: "lidar", kind: "dropout" })).toBeNull();
    expect(checkFault(spec, { node: "lidar", kind: "delay" })).toMatch(/does not apply/);
    expect(checkFault(spec, { node: "navigation", kind: "dropout" })).toMatch(/not a component/);
    expect(checkFault(spec, { node: "lidar", kind: "melt" })).toMatch(/unknown failure mode/);
  });
});

describe("CHRONOS temporal knowledge graph", () => {
  it("explains a loss back to its root fault through named relations", async () => {
    const { spec, graph } = await compiled();
    const run = simulateRun({ runId: "t-ch", label: "ch", spec, graph, faults: [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }] });
    const tkg = buildTemporalGraph(run, graph);
    expect(tkg.faults).toHaveLength(1);
    expect(tkg.faults[0]).toMatchObject({ node: "lidar", failureMode: "dropout", effect: "freeze_sample" });
    const steps = explainLoss(tkg, "navigation", 250);
    expect(steps[0]).toMatchObject({ node: "navigation", since: 205, depth: 0 });
    expect(steps.map((s) => s.node)).toEqual(expect.arrayContaining(["navigation", "localization", "lidar"]));
    expect(steps.some((s) => s.via.startsWith("requires_all(all)"))).toBe(true);
    expect(steps.some((s) => s.root && s.fault?.index === 0)).toBe(true);
    expect(rootFaults(tkg, "navigation", 250).map((f) => f.node)).toEqual(["lidar"]);
    expect(affectedByFault(tkg, 0, 250).sort()).toEqual(["lidar", "localization", "navigation"]);
    expect(explainLoss(tkg, "navigation", 100)).toEqual([]);
  });

  it("finds the minimal set of faults whose repair restores a capability", async () => {
    const { spec, graph } = await compiled();
    const both: FaultWindow[] = [
      { node: "lidar", kind: "dropout", startTick: 200, endTick: 300 },
      { node: "planner", kind: "delay", startTick: 210, endTick: 300 },
    ];
    const run = simulateRun({ runId: "t-mr", label: "mr", spec, graph, faults: both });
    // navigation needs localization AND planner (requires_all), so both faults must go.
    expect(minimalRepairs(run, spec, graph, "navigation", 250).map((s) => s.map((f) => f.node))).toEqual([["lidar", "planner"]]);
    // localization only needs the LiDAR fault repaired.
    expect(minimalRepairs(run, spec, graph, "localization", 250).map((s) => s.map((f) => f.node))).toEqual([["lidar"]]);
    expect(minimalRepairs(run, spec, graph, "navigation", 150)).toEqual([]);
  });

  it("executes a counterfactual as a fork from a recorded checkpoint", async () => {
    const { spec, graph } = await compiled();
    const run = simulateRun({ runId: "t-cf", label: "cf", spec, graph, faults: [{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }] });
    const plan = planCounterfactual(run, { kind: "repair_at", fault: 0, tick: 230 })!;
    expect(plan.forkTick).toBeLessThanOrEqual(230);
    expect(plan.faults).toEqual([{ node: "lidar", kind: "dropout", startTick: 200, endTick: 230 }]);
    const fork = simulateRun(forkOptions(run, spec, graph, { runId: "t-cf2", label: "cf2", forkTick: plan.forkTick, faults: plan.faults }));
    const cmp = compareRuns(run, fork, graph);
    expect(cmp.divergenceTick).not.toBeNull();
    expect(cmp.divergenceTick!).toBeGreaterThanOrEqual(230);
    expect(cmp.fork.lostGateTicks).toBeLessThan(cmp.parent.lostGateTicks);
    expect(cmp.fork.distanceMm).toBeGreaterThan(cmp.parent.distanceMm);
    expect(planCounterfactual(run, { kind: "repair_at", fault: 0, tick: 400 })).toBeNull();
    expect(planCounterfactual(run, { kind: "remove_fault", fault: 0 })!.faults).toEqual([]);
  });
});

describe("fleet machines (stopping fallbacks override the gate)", () => {
  const load = async (file: string) => {
    const { FLEET_SPEC_YAML } = await import("../src/fleet-data.ts");
    const out = await compileMachine(FLEET_SPEC_YAML[file]);
    expect(out.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    return { spec: out.spec!, graph: out.graph! };
  };
  const fresh = (spec: MachineSpec, t: number): Samples => Object.fromEntries(spec.components.map((c) => [c.id, { valid: true, lastTick: t, source: "live" as const }]));

  it("quadcopter: rotor loss lands, GPS loss holds position", async () => {
    const { spec, graph } = await load("quadcopter.yaml");
    const rotor = fresh(spec, 100);
    rotor.rotor_3 = { valid: false, lastTick: 99, source: "invalid" };
    expect(evaluate(spec, graph, rotor, 100, 800)).toMatchObject({ targetMmS: 0, action: "emergency_land", reason: 4 });
    const gps = fresh(spec, 100);
    gps.gps = { valid: false, lastTick: 99, source: "invalid" };
    expect(evaluate(spec, graph, gps, 100, 800)).toMatchObject({ targetMmS: 0, action: "hold_position", reason: 3 });
    // The barometer backs up altitude estimation, so losing it alone changes nothing.
    const baro = fresh(spec, 100);
    baro.barometer = { valid: false, lastTick: 99, source: "invalid" };
    expect(evaluate(spec, graph, baro, 100, 800)).toMatchObject({ targetMmS: 800, action: "nominal" });
  });

  it("arm cell: light curtain trips a protective stop even when the gate is also lost", async () => {
    const { spec, graph } = await load("arm_cell.yaml");
    const s = fresh(spec, 50);
    s.light_curtain = { valid: false, lastTick: 49, source: "invalid" };
    s.j3 = { valid: false, lastTick: 49, source: "invalid" };
    expect(evaluate(spec, graph, s, 50, 500)).toMatchObject({ targetMmS: 0, action: "protective_stop", reason: 5 });
    const ft = fresh(spec, 50);
    ft.ft_sensor = { valid: false, lastTick: 49, source: "invalid" };
    expect(evaluate(spec, graph, ft, 50, 500)).toMatchObject({ targetMmS: 150, action: "speed_limit" });
  });

  it("field rover: losing the MCU serial link stops the drive and odometry", async () => {
    const { spec, graph } = await load("field_rover.yaml");
    const s = fresh(spec, 10);
    s.mcu = { valid: false, lastTick: 9, source: "invalid" };
    const ev = evaluate(spec, graph, s, 10, 600);
    expect(ev.ok).toMatchObject({ serial_link: false, drive_left: false, wheel_encoders: false, odometry: false, navigation: false, obstacle_detection: true });
    expect(ev).toMatchObject({ targetMmS: 0, action: "zero_velocity_target" });
  });
});

describe("fleet catalogue", () => {
  it("every scenario fault applies to its machine, and every machine reaches its goal when nominal", async () => {
    const { FLEET, fleetSpecYaml, scenariosFor, poseAt } = await import("../src/index.ts");
    expect(FLEET.map((m) => m.id)).toEqual(["warehouse_bot", "arm_cell", "field_rover", "quadcopter"]);
    expect(FLEET[0].mission.goalMm).toBe(6000);
    for (const m of FLEET) {
      const out = await compileMachine(fleetSpecYaml(m));
      expect(out.ok, m.id).toBe(true);
      for (const s of scenariosFor(m.id)) for (const f of s.faults) expect(checkFault(out.spec!, f), `${m.id} ${s.id}`).toBeNull();
      const run = simulateRun({ runId: `t-${m.id}`, label: "n", spec: out.spec!, graph: out.graph!, faults: [], goalMm: m.mission.goalMm, maxTicks: m.mission.maxTicks });
      expect(run.metrics.goalReached, m.id).toBe(true);
      const end = poseAt(m.mission, m.mission.goalMm);
      const last = m.mission.waypoints[m.mission.waypoints.length - 1];
      expect([end.x, end.y, end.z].map((v) => +v.toFixed(3))).toEqual(last);
    }
  });
});
