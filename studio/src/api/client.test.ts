import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SPEC_YAML, compileMachine, simulateRun } from "@aion/engine";
import { ApiError, createLiveClient, runtimeFromApi } from "./client";
import { loadWorkspace } from "../data/workspace";
import { runRef } from "../lib/run";

afterEach(() => {
  vi.unstubAllGlobals();
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("helpers", () => {
  it("shortens host run ids for display only", () => {
    expect(runRef("r20261213-160321-5fca")).toBe("160321-5fca");
    expect(runRef("local-nominal")).toBe("local-nominal");
  });

  it("maps the host runtime status without inventing fields", () => {
    const v = runtimeFromApi({ connected: false, os: null, spec_hash: "c".repeat(64), spec_match: false, build_id: null, last_error: "x", host: "h", port: 7070 });
    expect(v).toMatchObject({ connected: false, specHash: "c".repeat(64), specMatch: false, target: "h:7070", busy: false, activeRunId: null });
    expect(runtimeFromApi({ connected: true, os: "QNX", spec_hash: null, build_id: "b", last_error: null }).specMatch).toBeNull();
  });
});

describe("live client", () => {
  it("surfaces host errors and an unreachable host as ApiError", async () => {
    const client = createLiveClient("http://127.0.0.1:1");
    vi.stubGlobal("fetch", vi.fn(async () => json(409, { error: "busy: run x is in progress" })));
    await expect(client.startRun({ scenario: "nominal" })).rejects.toMatchObject({ status: 409, message: "busy: run x is in progress" });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("failed to fetch"))));
    const err = await client.getRuntimeStatus().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(0);
    expect((err as ApiError).message).toMatch(/npm run serve/);
  });

  it("waits until the run is recorded and the host slot is free, then returns the full run", async () => {
    const { spec, graph } = await compileMachine(DEFAULT_SPEC_YAML);
    const run = simulateRun({ runId: "r1", label: "x", spec: spec!, graph: graph!, faults: [] });
    let listCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/runs")) {
          listCalls++;
          if (listCalls === 1) return json(200, { runs: [{ meta: { ...run.meta, status: "RUNNING" }, metrics: null }], active_run_id: "r1" });
          if (listCalls === 2) return json(200, { runs: [{ meta: run.meta, metrics: run.metrics }], active_run_id: "r1" }); // stored, slot not yet released
          return json(200, { runs: [{ meta: run.meta, metrics: run.metrics }], active_run_id: null });
        }
        if (url.endsWith("/runs/r1")) return json(200, { ...run, eventsByTick: undefined });
        return json(404, { error: "no route" });
      }),
    );
    const done = await createLiveClient("http://h").waitForRun("r1");
    expect(listCalls).toBe(3);
    expect(done.outputs.length).toBe(run.outputs.length);
    expect(done.eventsByTick.get(done.events[0].tick)?.length).toBeGreaterThan(0);
  });

  it("reports a run the host lost before its first tick", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/runs")
          ? json(200, { runs: [], active_run_id: null })
          : json(200, { connected: false, os: null, spec_hash: null, build_id: null, last_error: "guest gone", active_run_id: null }),
      ),
    );
    await expect(createLiveClient("http://h").waitForRun("r9")).rejects.toMatchObject({ status: 409 });
  });
});

describe("local workspace (no host API)", () => {
  it("labels every run SIMULATED and supports the experiment flow", async () => {
    const { data, client } = await loadWorkspace();
    expect(data.source).toBe("local");
    expect(data.runs.every((r) => r.meta.mode === "SIMULATED")).toBe(true);
    expect(data.runtime.connected).toBe(false);
    expect(data.fork.meta.forkTick).toBe(150); // warehouse_bot: lidar_dropout starts at 200
    expect(data.replay.mismatches).toBe(0);

    const started = await client.startRun({ faults: [{ node: "motor", kind: "unavailable", startTick: 100, endTick: 140 }], label: "m" });
    const faultRun = await client.waitForRun(started.run_id);
    expect(faultRun.meta.scenarioId).toBeNull();
    expect(faultRun.metrics.firstRevocationTick).toBe(100);
    const forked = await client.fork(started.run_id, 99, [{ node: "motor", kind: "unavailable", startTick: 100, endTick: 110 }]);
    const fork = await client.waitForRun(forked.run_id);
    expect(fork.meta.parentRunId).toBe(started.run_id);
    expect(fork.metrics.revokedTicks).toBeLessThan(faultRun.metrics.revokedTicks);
    await expect(client.injectFault(started.run_id, { node: "imu", kind: "stale", startTick: 1, endTick: 2 })).rejects.toBeInstanceOf(ApiError);
  });
});
