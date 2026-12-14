import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { DEFAULT_SPEC_YAML } from "@aion/engine";
import { createServer, type AionServer } from "../src/server.ts";
import { RunStore } from "../src/store.ts";
import { compiled, fakeBridge, type FakeBridgeOptions } from "./fake-bridge.ts";

const ORIGIN = "http://127.0.0.1:5173";
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

interface Harness {
  base: string;
  app: AionServer;
  runsDir: string;
  bridge: Awaited<ReturnType<typeof fakeBridge>> | null;
  get<T = any>(path: string): Promise<{ status: number; body: T }>;
  post<T = any>(path: string, body?: unknown): Promise<{ status: number; body: T }>;
  waitDone(id: string, timeoutMs?: number): Promise<any>;
}

async function harness(opts: { bridge?: FakeBridgeOptions | false; runsDir?: string } = {}): Promise<Harness> {
  const { spec, graph } = await compiled();
  const bridge = opts.bridge === false ? null : await fakeBridge(spec, graph, opts.bridge ?? {});
  if (bridge) cleanups.push(bridge.close);
  const runsDir = opts.runsDir ?? mkdtempSync(join(tmpdir(), "aion-runs-"));
  if (!opts.runsDir) cleanups.push(() => rmSync(runsDir, { recursive: true, force: true }));
  const app = createServer({
    spec,
    graph,
    specYaml: DEFAULT_SPEC_YAML,
    qnxHost: "127.0.0.1",
    qnxPort: bridge?.port ?? 1, // port 1: nothing listens, connection refused
    runsDir,
    allowedOrigins: [ORIGIN],
    heartbeatMs: 60_000,
  });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  cleanups.push(() => app.close());
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const h: Harness = {
    base,
    app,
    runsDir,
    bridge,
    get: (p) => call("GET", p),
    post: (p, b) => call("POST", p, b ?? {}),
    async waitDone(id, timeoutMs = 10_000) {
      const end = Date.now() + timeoutMs;
      for (;;) {
        const r = await h.get(`/runs/${id}`);
        if (r.status === 200 && r.body.meta && r.body.meta.status !== "RUNNING" && r.body.metrics) {
          // The run is published to the store before the slot is released.
          while (app.orchestrator.busy && Date.now() < end) await new Promise((x) => setTimeout(x, 5));
          return r.body;
        }
        if (Date.now() > end) throw new Error(`run ${id} did not finish: ${JSON.stringify(r.body).slice(0, 200)}`);
        await new Promise((x) => setTimeout(x, 20));
      }
    },
  };
  return h;
}

describe("host API", () => {
  it("serves health, scenarios, graph and a truthful runtime status", async () => {
    const h = await harness();
    expect((await h.get("/health")).body).toEqual({ ok: true });
    const scenarios = await h.get("/scenarios");
    expect(scenarios.body.scenarios.map((s: { id: string }) => s.id)).toContain("lidar_dropout");
    const graph = await h.get("/graph");
    expect(graph.body.graph.nodes.length).toBe(11);
    const onto = await h.get("/ontology");
    expect(onto.body.ref).toBe("aion-core@1");
    expect(onto.body.hash).toMatch(/^[0-9a-f]{64}$/);
    const kg = await h.get("/knowledge");
    expect(kg.body.inference.singleFailures.find((f: { component: string }) => f.component === "bumper").action).toBe("speed_limit");
    const status = await h.get("/runtime/status");
    expect(status.body).toMatchObject({
      connected: true,
      os: "FakeOS 0.0 x86_64",
      build_id: "test-bridge",
      spec_match: true,
      busy: false,
    });
    expect(status.body.spec_hash).toBe(graph.body.spec_hash);
  });

  it("restricts CORS to the Studio origin", async () => {
    const h = await harness({ bridge: false });
    const ok = await fetch(`${h.base}/health`, { headers: { Origin: ORIGIN } });
    expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    const other = await fetch(`${h.base}/health`, { headers: { Origin: "http://evil.example" } });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
    const pre = await fetch(`${h.base}/runs`, { method: "OPTIONS", headers: { Origin: ORIGIN } });
    expect(pre.status).toBe(204);
  });

  it("compiles a spec without deploying it", async () => {
    const h = await harness();
    // Before the guest has been asked, the deployed hash is unknown, not "different".
    expect((await h.post("/compile", { yaml: DEFAULT_SPEC_YAML })).body).toMatchObject({ ok: true, matches_deployed: null });
    await h.get("/runtime/status");
    const good = await h.post("/compile", { yaml: DEFAULT_SPEC_YAML });
    expect(good.body).toMatchObject({ ok: true, matches_deployed: true });
    expect(Object.keys(good.body.artifacts)).toContain("capabilities.hpp");
    const bad = await h.post("/compile", { yaml: "machine: [" });
    expect(bad.body.ok).toBe(false);
    expect(bad.body.diagnostics.length).toBeGreaterThan(0);
    expect((await h.post("/compile", { yaml: 3 })).status).toBe(422);
    expect((await h.post("/compile", "{not json")).status).toBe(422);
  });

  it("runs a scenario through the guest, persists it, replays it and forks it", async () => {
    const h = await harness();
    const start = await h.post("/runs", { scenario: "lidar_dropout", max_ticks: 400, pace: "fast" });
    expect(start.status).toBe(202);
    const id = start.body.run_id;
    const busy = await h.post("/runs", { scenario: "nominal", pace: "fast" });
    expect(busy.status).toBe(409);

    const run = await h.waitDone(id);
    expect(run.meta).toMatchObject({ mode: "LIVE_QNX", buildId: "test-bridge", status: "COMPLETED", scenarioId: "lidar_dropout" });
    expect(run.metrics.transportErrors).toBe(0);
    expect(run.metrics.shadowMismatches).toBe(0);
    const lost = run.events.find((e: { type: string; node: string }) => e.type === "component_unavailable" && e.node === "lidar");
    expect(lost?.tick).toBeGreaterThanOrEqual(200);
    expect(run.events.some((e: { type: string; node: string }) => e.type === "capability_revoked" && e.node === "localization")).toBe(true);
    expect(h.bridge!.steps).toBe(run.outputs.length);

    // Event paging and state windows.
    const page1 = await h.get(`/runs/${id}/events?since_event_id=0&limit=2`);
    expect(page1.body.events.length).toBe(2);
    const page2 = await h.get(`/runs/${id}/events?since_event_id=${page1.body.next_since_event_id}&limit=1000`);
    expect(page2.body.events[0].eventId).toBeGreaterThan(page1.body.events[1].eventId);
    expect(page2.body.next_since_event_id).toBeNull();
    const states = await h.get(`/runs/${id}/states?from_tick=200&to_tick=209`);
    expect(states.body.states.map((s: { tick: number }) => s.tick)).toEqual([200, 201, 202, 203, 204, 205, 206, 207, 208, 209]);
    expect((await h.get(`/runs/${id}/states?from_tick=abc`)).status).toBe(422);

    // Replay through the guest.
    const replay = await h.post(`/runs/${id}/replay`);
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ run_id: id, mismatches: 0, mode: "LIVE_QNX", transport_errors: 0 });
    expect(replay.body.compared_ticks).toBe(run.outputs.length);

    // CHRONOS: the stop is explained back to the LiDAR fault through ontology relations.
    const chronos = await h.get(`/runs/${id}/chronos?node=navigation&tick=250`);
    expect(chronos.status).toBe(200);
    expect(chronos.body.query.root_faults.map((f: { node: string }) => f.node)).toEqual(["lidar"]);
    expect(chronos.body.query.explanation.map((s: { node: string }) => s.node)).toEqual(expect.arrayContaining(["navigation", "localization", "lidar"]));
    expect(chronos.body.query.minimal_repairs).toEqual([[{ node: "lidar", kind: "dropout", startTick: 200, endTick: 300 }]]);
    expect((await h.get(`/runs/${id}/chronos?node=ghost&tick=250`)).status).toBe(422);

    // Fork before the fault with a shorter dropout.
    const fork = await h.post(`/runs/${id}/fork`, {
      fork_tick: 150,
      patch: [{ node: "lidar", kind: "dropout", start_tick: 200, end_tick: 230 }],
    });
    expect(fork.status).toBe(202);
    expect(fork.body.parent_run_id).toBe(id);
    const child = await h.waitDone(fork.body.run_id);
    expect(child.meta).toMatchObject({ parentRunId: id, mode: "LIVE_QNX", status: "COMPLETED", scenarioId: null });
    // A 30-tick dropout costs fewer revoked ticks than the parent's 100-tick one.
    expect(child.metrics.revokedTicks).toBeLessThan(run.metrics.revokedTicks);
    expect(child.states[0].tick).toBe(150);

    const list = await h.get("/runs");
    expect(list.body.runs.map((r: { meta: { runId: string } }) => r.meta.runId).sort()).toEqual([id, fork.body.run_id].sort());
    expect(list.body.active_run_id).toBeNull();

    // Recorded on disk and reloadable by a fresh store.
    for (const f of ["meta.json", "inputs.jsonl", "outputs.jsonl", "states.jsonl", "events.jsonl", "checkpoints.json", "metrics.json"]) {
      expect(existsSync(join(h.runsDir, id, f))).toBe(true);
    }
    expect(readFileSync(join(h.runsDir, id, "replays.jsonl"), "utf8")).toContain('"mismatches":0');
    const reloaded = new RunStore(h.runsDir).load(id)!;
    expect(reloaded.outputs.length).toBe(run.outputs.length);
    expect(reloaded.meta.status).toBe("COMPLETED");
  });

  it("refuses QNX work when no guest answers, and labels host-model runs SIMULATED", async () => {
    const h = await harness({ bridge: false });
    const status = await h.get("/runtime/status");
    expect(status.body.connected).toBe(false);
    expect(status.body.last_error).toBeTruthy();
    const refused = await h.post("/runs", { scenario: "nominal", pace: "fast" });
    expect(refused.status).toBe(503);
    expect(h.app.orchestrator.busy).toBe(false);

    const sim = await h.post("/runs", { scenario: "imu_stale", backend: "simulated", pace: "fast", max_ticks: 300 });
    expect(sim.status).toBe(202);
    const run = await h.waitDone(sim.body.run_id);
    expect(run.meta.mode).toBe("SIMULATED");
    expect(run.metrics.p50IpcUs).toBeNull();
    // Replaying a SIMULATED run defaults to the host model and never claims QNX.
    const replay = await h.post(`/runs/${sim.body.run_id}/replay`);
    expect(replay.body).toMatchObject({ mode: "SIMULATED", mismatches: 0 });
  });

  it("refuses a guest built from a different spec with 409", async () => {
    const h = await harness({ bridge: { hash: "c".repeat(64) } });
    const status = await h.get("/runtime/status");
    expect(status.body).toMatchObject({ connected: false, spec_hash: "c".repeat(64), spec_match: false });
    const r = await h.post("/runs", { scenario: "nominal", pace: "fast" });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/rebuild and redeploy/);
  });

  it("validates input and never resolves paths from run ids", async () => {
    const h = await harness();
    expect((await h.get("/runs/..%2F..%2Fetc")).status).toBe(404);
    expect((await h.get("/runs/nope")).status).toBe(404);
    expect((await h.post("/runs/nope/replay")).status).toBe(404);
    expect((await h.post("/runs", { scenario: "volcano" })).status).toBe(422);
    expect((await h.post("/runs", { max_ticks: 9 })).status).toBe(422);
    expect((await h.post("/runs", { backend: "cloud" })).status).toBe(422);
    expect((await h.post("/runs", { faults: [{ node: "planner2", kind: "dropout", start_tick: 5, end_tick: 9 }] })).status).toBe(422);
    expect((await h.post("/runs", { faults: [{ node: "lidar", kind: "dropout", start_tick: 9, end_tick: 5 }] })).status).toBe(422);
    expect((await h.post("/runs", "[1,2]")).status).toBe(422);
    // The ontology admits "delay" only for services, not for a sensor.
    const delay = await h.post("/runs", { faults: [{ node: "lidar", kind: "delay", start_tick: 5, end_tick: 9 }] });
    expect(delay.status).toBe(422);
    expect(delay.body.error).toMatch(/does not apply/);
    const big = await fetch(`${h.base}/compile`, { method: "POST", body: "x".repeat(300 * 1024) }).catch(() => null);
    if (big) expect(big.status).toBe(413);
    expect((await h.get("/nothing")).status).toBe(404);
    expect(h.app.orchestrator.busy).toBe(false);
  });

  it("streams telemetry, accepts a live fault and stops a real-time run", async () => {
    const h = await harness();
    const ws = new WebSocket(`${h.base.replace("http", "ws")}/telemetry`, { headers: { Origin: ORIGIN } });
    cleanups.push(() => ws.terminate());
    const frames: { type: string; run_id: string; seq: number; payload: any }[] = [];
    ws.on("message", (d) => frames.push(JSON.parse(String(d))));
    await new Promise((r) => ws.once("open", r));

    const start = await h.post("/runs", { scenario: "nominal", max_ticks: 2000, pace: "realtime" });
    const id = start.body.run_id;
    const until = async (pred: () => boolean, ms = 5000) => {
      const end = Date.now() + ms;
      while (!pred()) {
        if (Date.now() > end) throw new Error("timed out");
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    await until(() => frames.filter((f) => f.type === "tick").length >= 5);
    const partial = await h.get(`/runs/${id}`);
    expect(partial.body.meta.status).toBe("RUNNING");

    const tickNow = frames.filter((f) => f.type === "tick").at(-1)!.payload.tick as number;
    const fault = await h.post(`/runs/${id}/faults`, { node: "motor", kind: "unavailable", start_tick: tickNow + 10, end_tick: tickNow + 20 });
    expect(fault.status).toBe(202);
    const past = await h.post(`/runs/${id}/faults`, { node: "motor", kind: "unavailable", start_tick: 1, end_tick: 3 });
    expect(past.status).toBe(422);

    await until(() => frames.some((f) => f.type === "tick" && f.payload.tick >= tickNow + 12));
    expect((await h.post(`/runs/${id}/stop`)).status).toBe(202);
    const run = await h.waitDone(id);
    expect(run.meta.status).toBe("STOPPED");
    expect(run.meta.scenarioId).toBeNull();
    expect(run.meta.label).toMatch(/\+ 1 live fault$/);
    expect(run.meta.faults).toContainEqual({ node: "motor", kind: "unavailable", startTick: tickNow + 10, endTick: tickNow + 20 });
    expect(run.events.some((e: { type: string; node: string }) => e.type === "component_unavailable" && e.node === "motor")).toBe(true);
    // Real-time pacing: elapsed wall time tracks ticks x 20 ms.
    expect(run.outputs.length).toBeLessThan(200);

    expect(frames[0].type).toBe("status");
    const seqs = frames.map((f) => f.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(frames.some((f) => f.type === "fault")).toBe(true);
    await until(() => frames.some((f) => f.type === "run" && f.payload.meta.status === "STOPPED"));
    expect((await h.post(`/runs/${id}/stop`)).status).toBe(409);
  });

  it("marks a run FAILED when the guest vanishes mid-run and reports the link down", async () => {
    const h = await harness();
    const start = await h.post("/runs", { scenario: "nominal", max_ticks: 2000, pace: "realtime" });
    const id = start.body.run_id;
    await new Promise((r) => setTimeout(r, 300));
    h.bridge!.drop();
    const run = await h.waitDone(id);
    expect(run.meta.status).toBe("FAILED");
    expect(run.outputs.at(-1).transportStatus).toBe("DISCONNECTED");
    expect(run.outputs.at(-1).targetMmS).toBe(0);
    const status = h.app.link.status();
    expect(status.connected).toBe(false);
    // The fake bridge still listens, so the next probe reconnects.
    await h.app.link.probe();
    expect(h.app.link.status().connected).toBe(true);
  });

  it("injects a real IPC stall through the bridge and refuses it on the host model", async () => {
    const h = await harness();
    const sim = await h.post("/runs", { backend: "simulated", pace: "fast", faults: [{ node: "runtime", kind: "ipc_stall", start_tick: 50, end_tick: 60 }] });
    expect(sim.status).toBe(422);
    const start = await h.post("/runs", { pace: "fast", faults: [{ node: "runtime", kind: "ipc_stall", start_tick: 50, end_tick: 60 }] });
    expect(start.status).toBe(202);
    const run = await h.waitDone(start.body.run_id);
    const timeouts = run.outputs.filter((o: any) => o.transportStatus === "TIMEOUT").map((o: any) => o.tick);
    expect(timeouts).toEqual([50, 51, 52, 53, 54, 55, 56, 57, 58, 59]);
    expect(run.outputs.every((o: any) => o.transportStatus === "OK" || o.targetMmS === 0)).toBe(true);
    expect(run.metrics.goalReached).toBe(true);
  });

  it("serves every fleet machine under /machines/<id>/ with its own mission and scenarios", async () => {
    const { FLEET, fleetSpecYaml, compileMachine } = await import("@aion/engine");
    const { spec, graph } = await compiled();
    const arm = FLEET.find((m) => m.id === "arm_cell")!;
    const armOut = await compileMachine(fleetSpecYaml(arm));
    const runsDir = mkdtempSync(join(tmpdir(), "aion-runs-"));
    cleanups.push(() => rmSync(runsDir, { recursive: true, force: true }));
    const app = createServer({
      spec,
      graph,
      specYaml: DEFAULT_SPEC_YAML,
      qnxHost: "127.0.0.1",
      qnxPort: 1,
      runsDir,
      allowedOrigins: [ORIGIN],
      heartbeatMs: 60_000,
      fleet: [{ machine: { ...arm, port: 1 }, spec: armOut.spec!, graph: armOut.graph!, specYaml: fleetSpecYaml(arm) }],
    });
    await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
    cleanups.push(() => app.close());
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const get = async (p: string) => (await fetch(base + p)).json();
    const list = await get("/machines");
    expect(list.default).toBe("warehouse_bot");
    expect(list.machines.map((m: any) => m.id)).toEqual(["warehouse_bot", "arm_cell"]);
    expect((await get("/machines/arm_cell/graph")).spec.machine).toBe("arm_cell");
    expect((await get("/machines/arm_cell/scenarios")).scenarios.map((s: any) => s.id)).toContain("light_curtain_trip");
    const res = await fetch(`${base}/machines/arm_cell/runs`, { method: "POST", body: JSON.stringify({ backend: "simulated", pace: "fast", scenario: "light_curtain_trip" }) });
    const { run_id } = await res.json();
    let run: any;
    for (let i = 0; i < 200; i += 1) {
      run = await get(`/machines/arm_cell/runs/${run_id}`);
      if (run.metrics) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(run.meta).toMatchObject({ mode: "SIMULATED", goalMm: arm.mission.goalMm, maxTicks: arm.mission.maxTicks });
    expect(run.outputs.find((o: any) => o.tick === 150).reason).toBe(5);
    expect((await get("/runs")).runs.some((r: any) => r.meta.runId === run_id)).toBe(false);
    expect(existsSync(join(runsDir, "fleet", "arm_cell", run_id))).toBe(true);
  });
});
