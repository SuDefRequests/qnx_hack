import { describe, expect, it } from "vitest";
import { compileMachine } from "../engine/compile";
import { simulateRun } from "../engine/sim";
import { DEFAULT_SPEC_YAML } from "../engine/spec";
import type { CompileResult, HardwareStatus, MachineRun, RuntimeStatus } from "../engine/spec";
import { deriveAlerts } from "./alerts";
import type { AlertInput } from "./alerts";

const runtime = (over: Partial<RuntimeStatus> = {}): RuntimeStatus => ({
  connected: true,
  os: "QNX",
  specHash: null,
  buildId: null,
  lastError: null,
  ...over,
});

async function fixtures() {
  const compile = await compileMachine(DEFAULT_SPEC_YAML);
  const spec = compile.spec!;
  const graph = compile.graph!;
  const make = (id: string, faults: { node: string; kind: string; startTick: number; endTick: number }[]): MachineRun =>
    simulateRun({ runId: id, label: id, spec, graph, faults, startedAt: `2026-01-01T00:00:0${id.length}Z` });
  const clean = make("clean", []);
  const faulted = make("faulted-run", [{ node: "lidar", kind: "dropout", startTick: 100, endTick: 300 }]);
  return { compile, clean, faulted };
}

const base = (compile: CompileResult, runs: MachineRun[], over: Partial<AlertInput> = {}): AlertInput => ({
  mode: "live",
  workspaceName: "W",
  savedCompile: compile,
  editorCompile: compile,
  runs,
  runtime: runtime(),
  hardware: null,
  hardwareError: null,
  ...over,
});

describe("alerts", () => {
  it("raises nothing when the machine, host and runs are healthy", async () => {
    const { compile, clean } = await fixtures();
    expect(deriveAlerts(base(compile, [clean]))).toEqual([]);
  });

  it("reports a revoked capability with its first failing input, from the recorded events", async () => {
    const { compile, faulted } = await fixtures();
    const alerts = deriveAlerts(base(compile, [faulted]));
    expect(alerts).toHaveLength(1);
    expect(alerts[0].level).toBe("warning");
    expect(alerts[0].title).toContain("revoked at tick");
    expect(alerts[0].detail).toContain("lidar");
    expect(alerts[0].to).toBe("/debugger");
  });

  it("uses stable ids so read/dismissed state survives a refresh", async () => {
    const { compile, faulted } = await fixtures();
    const a = deriveAlerts(base(compile, [faulted]));
    const b = deriveAlerts(base(compile, [faulted]));
    expect(a.map((x) => x.id)).toEqual(b.map((x) => x.id));
    expect(new Set(a.map((x) => x.id)).size).toBe(a.length);
  });

  it("flags compile errors, most severe first, and offline guests as information", async () => {
    const { compile, clean } = await fixtures();
    const broken = await compileMachine("machine: Bad Name\n");
    const alerts = deriveAlerts(base(compile, [clean], { editorCompile: broken, runtime: runtime({ connected: false }) }));
    expect(alerts.map((a) => a.level)).toEqual(["danger", "info"]);
    expect(alerts[0].title).toMatch(/Specification has \d+ error/);
    expect(alerts[0].to).toBe("/machine");
  });

  it("reports an unreachable host as danger and says nothing false about the QNX guest", async () => {
    const { compile, clean } = await fixtures();
    const alerts = deriveAlerts(base(compile, [clean], { runtime: runtime({ connected: false, lastError: "host API unreachable: fetch failed" }) }));
    expect(alerts.map((a) => a.id)).toEqual(["host:unreachable"]);
    expect(alerts[0].level).toBe("danger");
  });

  it("warns when runs were recorded from a different spec", async () => {
    const { compile, clean } = await fixtures();
    const old: MachineRun = { ...clean, meta: { ...clean.meta, runId: "old-run", specHash: "0".repeat(64) } };
    const alerts = deriveAlerts(base(compile, [clean, old]));
    expect(alerts).toHaveLength(1);
    expect(alerts[0].title).toBe("1 run was recorded from an older spec");
  });

  it("surfaces robot safety states and nothing when the robot is not connected", async () => {
    const { compile, clean } = await fixtures();
    const robot = (over: Partial<HardwareStatus>): HardwareStatus => ({
      configuredEndpoint: "x",
      connected: true,
      mode: "HARDWARE",
      controller: { buildId: "b", platform: "p", board: "bd", firmware: "f", emulated: false },
      hashMatch: true,
      configured: true,
      armed: false,
      readyToRun: false,
      runActive: false,
      robot: { phase: "idle", link: 1, frontMm: -1, xMm: 0, vMmS: 0, jitterMaxUs: 0, badFrames: 0, flagNames: { estop: true } },
      profileProblems: [],
      lastError: null,
      ...over,
    });
    const alerts = deriveAlerts(base(compile, [clean], { hardware: robot({ armed: true }) }));
    expect(alerts.map((a) => a.id)).toEqual(["robot:estop", "robot:armed"]);
    expect(deriveAlerts(base(compile, [clean], { hardware: robot({ connected: false }) }))).toEqual([]);
  });

  it("is explicit that the in-browser engine has no host", async () => {
    const { compile, clean } = await fixtures();
    const alerts = deriveAlerts(base(compile, [clean], { mode: "mock", runtime: runtime({ connected: false }) }));
    expect(alerts.map((a) => a.id)).toEqual(["engine:local"]);
  });
});
