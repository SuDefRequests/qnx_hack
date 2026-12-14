#!/usr/bin/env node
// Writes the engine's embedded copies of the ontology, the default machine and the fleet, so the
// browser build (Studio) carries exactly the files in ontology/ and specifications/.
//   node scripts/embed.mjs            write
//   node scripts/embed.mjs --check    fail if an embedded copy differs
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const lit = (text) => "`" + text.replace(/\r\n/g, "\n").replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${") + "`";
const read = (p) => readFileSync(join(root, p), "utf8");

const fleetYaml = read("specifications/fleet.yaml");
const specFiles = [...fleetYaml.matchAll(/^\s+spec:\s*(\S+)\s*$/gm)].map((m) => m[1]);
const outputs = {
  "engine/src/ontology-core.ts":
    `// Embedded copy of ontology/aion-core.yaml (written by scripts/embed.mjs; kept identical by engine/test/ontology.test.ts).\nexport const CORE_ONTOLOGY_YAML = ${lit(read("ontology/aion-core.yaml"))};\n`,
  "engine/src/default-spec.ts":
    `// Embedded copy of specifications/warehouse_bot.yaml (written by scripts/embed.mjs; kept identical by the spec-sync test).\nexport const DEFAULT_SPEC_YAML = ${lit(read("specifications/warehouse_bot.yaml"))};\n`,
  "engine/src/fleet-data.ts":
    `// Embedded copies of specifications/fleet.yaml and every machine it lists (written by scripts/embed.mjs).\n` +
    `export const FLEET_YAML = ${lit(fleetYaml)};\n\n` +
    `export const FLEET_SPEC_YAML: Record<string, string> = {\n` +
    specFiles.map((f) => `  ${JSON.stringify(f)}: ${lit(read(`specifications/${f}`))},\n`).join("") +
    `};\n`,
};
const check = process.argv.includes("--check");
let stale = 0;
for (const [path, text] of Object.entries(outputs)) {
  const full = join(root, path);
  const current = existsSync(full) ? readFileSync(full, "utf8").replace(/\r\n/g, "\n") : null;
  if (current === text) continue;
  if (check) {
    console.error(`embed: ${path} is out of date (run node scripts/embed.mjs)`);
    stale += 1;
  } else {
    writeFileSync(full, text);
    console.log(`embed: wrote ${path}`);
  }
}
process.exit(stale ? 1 : 0);
