#!/usr/bin/env node
/**
 * aion-host - starts the AION host API.
 *
 *   node host/src/cli/serve.ts [--port 8000] [--qnx-host 192.168.91.128] [--qnx-port 7070]
 *                              [--spec specifications/warehouse_bot.yaml] [--runs runs]
 *
 * Environment overrides: AION_PORT, AION_QNX_HOST, AION_QNX_PORT, AION_RUNS_DIR,
 * AION_ORIGINS (comma-separated Studio origins allowed by CORS).
 *
 * Every other machine of specifications/fleet.yaml is served too, under /machines/<id>/,
 * each against its own bridge port on the same QNX target (--no-fleet or AION_FLEET=0 to
 * serve the default machine only).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compileMachine, FLEET } from "@aion/engine";
import { createServer, type FleetMachineInit } from "../server.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const arg = (name: string, env: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : (process.env[env] ?? fallback);
};

const port = Number(arg("port", "AION_PORT", "8000"));
const qnxHost = arg("qnx-host", "AION_QNX_HOST", "192.168.91.128");
const qnxPort = Number(arg("qnx-port", "AION_QNX_PORT", "7070"));
const specPath = resolve(root, arg("spec", "AION_SPEC", "specifications/warehouse_bot.yaml"));
const runsDir = resolve(root, arg("runs", "AION_RUNS_DIR", "runs"));
const origins = (process.env.AION_ORIGINS ?? "http://127.0.0.1:5173,http://localhost:5173").split(",").map((s) => s.trim());

const specYaml = readFileSync(specPath, "utf8");
const compiled = await compileMachine(specYaml);
if (!compiled.ok || !compiled.spec || !compiled.graph) {
  for (const d of compiled.diagnostics) console.error(`${specPath}: ${d.path}: ${d.message}`);
  process.exit(1);
}

const fleet: FleetMachineInit[] = [];
if (!process.argv.includes("--no-fleet") && process.env.AION_FLEET !== "0") {
  for (const machine of FLEET) {
    if (machine.id === compiled.spec.machine) continue;
    const path = resolve(root, "specifications", machine.spec);
    const yaml = readFileSync(path, "utf8");
    const out = await compileMachine(yaml);
    if (!out.ok || !out.spec || !out.graph) {
      for (const d of out.diagnostics) console.error(`${path}: ${d.path}: ${d.message}`);
      process.exit(1);
    }
    fleet.push({ machine, spec: out.spec, graph: out.graph, specYaml: yaml });
  }
}

const app = createServer({
  spec: compiled.spec,
  graph: compiled.graph,
  specYaml,
  qnxHost,
  qnxPort,
  runsDir,
  allowedOrigins: origins,
  fleet,
});

app.server.listen(port, "127.0.0.1", async () => {
  console.log(`aion-host: http://127.0.0.1:${port}  (default machine ${compiled.spec!.machine} ${compiled.graph!.specHash.slice(0, 12)})`);
  for (const [id, m] of app.machines) {
    await m.link.probe();
    const s = m.link.status();
    console.log(
      s.connected
        ? `aion-host: ${id}: QNX ${qnxHost}:${s.port} connected: ${s.os ?? "os unknown"}, build ${s.build_id}, ${m.store.list().length} runs`
        : `aion-host: ${id}: QNX ${qnxHost}:${s.port} not connected: ${s.last_error}`,
    );
  }
});

const shutdown = () => {
  console.log("aion-host: shutting down");
  void app.close().then(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
