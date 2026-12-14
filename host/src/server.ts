/**
 * AION host API (handbook p.21) on node:http + ws. Binds to loopback only,
 * restricts CORS to the Studio origins, caps request bodies and never runs
 * shell commands. Build/deploy stay explicit CLI steps (scripts/).
 */
import http from "node:http";
import { join } from "node:path";
import { URL } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import {
  buildTemporalGraph,
  commandAt,
  compileMachine,
  CORE_ONTOLOGY,
  explainLoss,
  inferKnowledge,
  knowledgeToJsonLd,
  minimalRepairs,
  ontologyHash,
  ontologyToJsonLd,
  rootFaults,
  scenariosFor,
  FLEET,
  temporalToJsonLd,
  type FleetMachine,
  type MachineGraph,
  type MachineRun,
  type MachineSpec,
} from "@aion/engine";
import { HttpError, Orchestrator, RUNTIME_FAULT_KINDS, RUNTIME_NODE, type TelemetrySink } from "./orchestrator.ts";
import { RuntimeLink } from "./runtime.ts";
import { RUN_ID_RE, RunStore } from "./store.ts";

const MAX_BODY = 256 * 1024;

/** One more machine of the fleet, served under /machines/<id>/ next to the default machine. */
export interface FleetMachineInit {
  machine: FleetMachine;
  spec: MachineSpec;
  graph: MachineGraph;
  specYaml: string;
}

export interface ServerOptions {
  /** The default machine: served at the top-level routes and under /machines/<id>/. */
  spec: MachineSpec;
  graph: MachineGraph;
  specYaml: string;
  qnxHost: string;
  qnxPort: number;
  runsDir: string;
  allowedOrigins: string[];
  heartbeatMs?: number;
  /** Catalogue entry of the default machine (looked up in FLEET by spec.machine when omitted). */
  defaultMachine?: FleetMachine;
  /** Further fleet machines; each has its own bridge port, run store and orchestrator. */
  fleet?: FleetMachineInit[];
}

/** Everything the host keeps per machine. */
interface MachineContext {
  machine: FleetMachine;
  spec: MachineSpec;
  graph: MachineGraph;
  specYaml: string;
  store: RunStore;
  link: RuntimeLink;
  orchestrator: Orchestrator;
}

class Telemetry implements TelemetrySink {
  private seq = 0;
  readonly wss: WebSocketServer;
  constructor(wss: WebSocketServer) {
    this.wss = wss;
  }
  frame(type: string, runId: string, payload: unknown, machine: string): string {
    return JSON.stringify({ type, run_id: runId, machine, seq: ++this.seq, payload });
  }
  publish(type: string, runId: string, payload: unknown, machine = ""): void {
    const data = this.frame(type, runId, payload, machine);
    for (const client of this.wss.clients) if (client.readyState === WebSocket.OPEN) client.send(data);
  }
  /** The sink one machine's orchestrator publishes into: every frame names its machine. */
  forMachine(machine: string): TelemetrySink {
    return { publish: (type, runId, payload) => this.publish(type, runId, payload, machine) };
  }
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(data);
}

function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, "request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) return resolve({});
      try {
        const value = JSON.parse(text);
        if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("not an object");
        resolve(value as Record<string, unknown>);
      } catch {
        reject(new HttpError(422, "body must be a JSON object"));
      }
    });
    req.on("error", reject);
  });
}

function intParam(url: URL, name: string, def: number): number {
  const raw = url.searchParams.get(name);
  if (raw === null) return def;
  if (!/^-?\d{1,16}$/.test(raw)) throw new HttpError(422, `${name} must be an integer`);
  return Number(raw);
}

export interface AionServer {
  server: http.Server;
  /** The default machine's link, store and orchestrator. */
  link: RuntimeLink;
  store: RunStore;
  orchestrator: Orchestrator;
  machines: Map<string, { link: RuntimeLink; store: RunStore; orchestrator: Orchestrator }>;
  close(): Promise<void>;
}

/** A catalogue entry for a machine that is not in the fleet file (a custom --spec). */
function adHocMachine(spec: MachineSpec, port: number): FleetMachine {
  return {
    id: spec.machine,
    name: spec.machine,
    kind: "amr",
    spec: "",
    workspace: spec.machine,
    environment: "warehouse",
    port,
    generated: "generated",
    build: "build",
    targetDir: "/tmp/aion",
    supervisorName: "aion_supervisor",
    mission: { name: "Aisle transit", maxTicks: 500, waypoints: [[0, 0, 0], [6, 0, 0]], goalMm: 6000 },
    scenarios: [],
  };
}

export function createServer(options: ServerOptions): AionServer {
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });
  const telemetry = new Telemetry(wss);

  const makeContext = (machine: FleetMachine, spec: MachineSpec, graph: MachineGraph, specYaml: string, runsDir: string, port: number): MachineContext => {
    const store = new RunStore(runsDir);
    const link = new RuntimeLink(spec, graph, options.qnxHost, port);
    const orchestrator = new Orchestrator(spec, graph, link, store, telemetry.forMachine(machine.id), {
      machine: machine.id,
      goalMm: machine.mission.goalMm,
      maxTicks: machine.mission.maxTicks,
    });
    return { machine: { ...machine, port }, spec, graph, specYaml, store, link, orchestrator };
  };
  const catalogued = FLEET.find((m) => m.id === options.spec.machine);
  const defaultMachine = options.defaultMachine ?? (catalogued ? { ...catalogued } : adHocMachine(options.spec, options.qnxPort));
  const primary = makeContext(defaultMachine, options.spec, options.graph, options.specYaml, options.runsDir, options.qnxPort);
  const contexts = new Map<string, MachineContext>([[primary.machine.id, primary]]);
  for (const f of options.fleet ?? []) {
    if (contexts.has(f.machine.id)) continue;
    contexts.set(f.machine.id, makeContext(f.machine, f.spec, f.graph, f.specYaml, join(options.runsDir, "fleet", f.machine.id), f.machine.port));
  }
  const { link, store, orchestrator } = primary;
  const statusOf = (ctx: MachineContext) => ({ ...ctx.link.status(), busy: ctx.orchestrator.busy, active_run_id: ctx.orchestrator.activeRunId });

  const allowed = new Set(options.allowedOrigins);
  const cors = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const origin = req.headers.origin;
    if (origin && allowed.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    }
  };

  const machineRoute = async (ctx: MachineContext, req: http.IncomingMessage, url: URL, parts: string[]): Promise<[number, unknown]> => {
    const { spec, graph, link, store, orchestrator } = ctx;
    const method = req.method ?? "GET";
    const path = `/${parts.join("/")}`;
  const runPayload = (id: string) => {
    const live = orchestrator.activeSnapshot(id);
    if (live) return { ...live, metrics: null, eventsByTick: undefined };
    const run = store.load(id);
    if (run) return { ...run, eventsByTick: undefined, replays: store.replays(id) };
    const summary = store.summary(id);
    if (summary) return { meta: summary.meta, metrics: summary.metrics, incomplete: true };
    if (orchestrator.activeRunId === id) return { run_id: id, status: "STARTING", meta: null, events: [], states: [] };
    throw new HttpError(404, `unknown run ${id}`);
  };

    if (method === "GET" && path === "/scenarios") return [200, { scenarios: scenariosFor(ctx.machine.id), runtime_faults: { node: RUNTIME_NODE, kinds: RUNTIME_FAULT_KINDS } }];
    if (method === "GET" && path === "/machine") return [200, { machine: ctx.machine, status: statusOf(ctx) }];

    if (method === "POST" && path === "/compile") {
      const body = await readJson(req);
      if (typeof body.yaml !== "string") throw new HttpError(422, "yaml must be a string");
      const result = await compileMachine(body.yaml);
      const deployed = link.status().spec_hash;
      return [
        200,
        {
          ok: result.ok,
          spec_hash: result.specHash ?? null,
          spec: result.spec ?? null,
          graph: result.graph ?? null,
          diagnostics: result.diagnostics,
          artifacts: result.artifacts,
          deployed_hash: deployed,
          matches_deployed: deployed === null || !result.specHash ? null : result.specHash === deployed,
        },
      ];
    }

    if (method === "GET" && path === "/graph") {
      return [200, { spec_hash: graph.specHash, deployed_hash: link.status().spec_hash, graph, spec, spec_yaml: ctx.specYaml, machine: ctx.machine }];
    }

    if (method === "GET" && path === "/ontology") {
      return [200, { ref: graph.ontology.ref, version: graph.ontology.version, hash: await ontologyHash(CORE_ONTOLOGY), ontology: CORE_ONTOLOGY, jsonld: ontologyToJsonLd(CORE_ONTOLOGY) }];
    }

    if (method === "GET" && path === "/knowledge") {
      return [200, { spec_hash: graph.specHash, inference: inferKnowledge(spec, graph, CORE_ONTOLOGY), jsonld: knowledgeToJsonLd(spec, CORE_ONTOLOGY, graph.specHash) }];
    }

    if (method === "GET" && path === "/runtime/status") {
      if (!orchestrator.busy && !link.connected) await link.probe();
      return [200, statusOf(ctx)];
    }

    if (parts[0] === "runs") {
      if (parts.length === 1 && method === "GET") {
        return [200, { runs: store.list(), active_run_id: orchestrator.activeRunId }];
      }
      if (parts.length === 1 && method === "POST") return [202, await orchestrator.startRun(await readJson(req))];

      const id = parts[1];
      if (!id || !RUN_ID_RE.test(id)) throw new HttpError(404, "unknown run");
      const action = parts[2];

      if (method === "GET" && parts.length === 2) return [200, runPayload(id)];
      if (method === "GET" && action === "events" && parts.length === 3) {
        const run = runPayload(id) as { events?: { eventId: number }[] };
        const since = intParam(url, "since_event_id", 0);
        const limit = Math.min(1000, Math.max(1, intParam(url, "limit", 200)));
        const events = (run.events ?? []).filter((e) => e.eventId > since).slice(0, limit);
        const last = events[events.length - 1];
        return [200, { events, next_since_event_id: events.length === limit && last ? last.eventId : null }];
      }
      if (method === "GET" && action === "states" && parts.length === 3) {
        const run = runPayload(id) as { states?: { tick: number }[] };
        const from = intParam(url, "from_tick", 0);
        const to = intParam(url, "to_tick", Number.MAX_SAFE_INTEGER);
        return [200, { states: (run.states ?? []).filter((s) => s.tick >= from && s.tick <= to) }];
      }
      if (method === "GET" && action === "chronos" && parts.length === 3) {
        // CHRONOS: temporal knowledge graph of a finished run, optionally explaining one loss.
        const run = store.load(id) as MachineRun | null;
        if (!run) throw new HttpError(orchestrator.activeRunId === id ? 409 : 404, orchestrator.activeRunId === id ? "run still active" : `unknown run ${id}`);
        if (run.meta.specHash !== graph.specHash) throw new HttpError(409, "run was recorded against a different specification");
        const tkg = buildTemporalGraph(run, graph, CORE_ONTOLOGY);
        const node = url.searchParams.get("node");
        const tickRaw = url.searchParams.get("tick");
        let query: unknown = null;
        if (node !== null || tickRaw !== null) {
          if (!node || !graph.nodes.some((n) => n.id === node)) throw new HttpError(422, "node must be a node id");
          const tick = Number(tickRaw);
          if (!Number.isInteger(tick) || tick < tkg.firstTick || tick > tkg.lastTick) throw new HttpError(422, `tick must be an integer ${tkg.firstTick}..${tkg.lastTick}`);
          query = {
            node,
            tick,
            explanation: explainLoss(tkg, node, tick),
            root_faults: rootFaults(tkg, node, tick),
            minimal_repairs: minimalRepairs(run, spec, graph, node, tick),
            command: commandAt(run, graph, tick),
          };
        }
        return [200, { temporal_graph: tkg, query, jsonld: url.searchParams.get("format") === "jsonld" ? temporalToJsonLd(tkg, spec.machine, CORE_ONTOLOGY) : undefined }];
      }
      if (method === "POST" && action === "stop" && parts.length === 3) return [202, orchestrator.stop(id)];
      if (method === "POST" && action === "faults" && parts.length === 3) {
        return [202, orchestrator.injectFault(id, await readJson(req))];
      }
      if (method === "POST" && action === "replay" && parts.length === 3) {
        const report = await orchestrator.replay(id, await readJson(req));
        return [
          200,
          {
            run_id: report.runId,
            compared_ticks: report.comparedTicks,
            mismatches: report.mismatches,
            first_mismatch_tick: report.firstMismatchTick,
            mismatch_ticks: report.mismatchTicks ?? [],
            mode: report.mode,
            build_id: report.buildId,
            transport_errors: report.transportErrors ?? 0,
            note: report.note,
            replayed_at: report.replayed_at,
          },
        ];
      }
      if (method === "POST" && action === "fork" && parts.length === 3) return [202, await orchestrator.fork(id, await readJson(req))];
    }
    throw new HttpError(404, `no route for ${method} ${url.pathname}`);
  };

  const route = async (req: http.IncomingMessage, url: URL): Promise<[number, unknown]> => {
    const method = req.method ?? "GET";
    const parts = url.pathname.split("/").filter(Boolean);
    if (method === "GET" && url.pathname === "/health") return [200, { ok: true }];
    if (method === "GET" && url.pathname === "/machines") {
      if (![...contexts.values()].some((c) => c.orchestrator.busy)) await Promise.all([...contexts.values()].filter((c) => !c.link.connected).map((c) => c.link.probe()));
      return [200, { default: primary.machine.id, machines: [...contexts.values()].map((c) => ({ ...c.machine, spec_hash: c.graph.specHash, status: statusOf(c) })) }];
    }
    if (parts[0] === "machines" && parts.length >= 2) {
      const ctx = contexts.get(parts[1]);
      if (!ctx) throw new HttpError(404, `unknown machine ${parts[1]}`);
      return machineRoute(ctx, req, url, parts.slice(2));
    }
    return machineRoute(primary, req, url, parts);
  };

  server.on("request", (req, res) => {
    cors(req, res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    route(req, url).then(
      ([status, body]) => send(res, status, body),
      (err) => {
        if (err instanceof HttpError) send(res, err.status, { error: err.message });
        else {
          console.error("aion-host: unhandled", err);
          send(res, 500, { error: "internal error" });
        }
      },
    );
  });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const origin = req.headers.origin;
    if (url.pathname !== "/telemetry" || (origin && !allowed.has(origin))) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      for (const c of contexts.values()) ws.send(telemetry.frame("status", "", statusOf(c), c.machine.id));
      ws.on("message", () => {
        // Telemetry is observation-only; client messages are ignored.
      });
    });
  });

  // Idle heartbeat: keeps runtime status truthful without touching an active run.
  const heartbeat = setInterval(async () => {
    for (const c of contexts.values()) {
      if (c.orchestrator.busy) continue;
      const before = c.link.connected;
      await c.link.probe();
      if (c.link.connected !== before || !c.link.connected) telemetry.publish("status", "", { ...c.link.status(), busy: false, active_run_id: null }, c.machine.id);
    }
  }, options.heartbeatMs ?? 5000);
  heartbeat.unref();

  return {
    server,
    link,
    store,
    orchestrator,
    machines: new Map([...contexts].map(([id, c]) => [id, { link: c.link, store: c.store, orchestrator: c.orchestrator }])),
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(heartbeat);
        for (const c of wss.clients) c.terminate();
        wss.close();
        for (const c of contexts.values()) c.link.close();
        server.close(() => resolve());
      }),
  };
}
