#!/usr/bin/env node
/**
 * aionc - AION machine compiler CLI.
 *
 *   node engine/src/cli/aionc.ts compile <spec.yaml> --out <dir>
 *       Validate the specification and write capabilities.hpp, graph.json,
 *       generated_tests.cpp and manifest.json (manifest last, only on success).
 *
 *   node engine/src/cli/aionc.ts check <spec.yaml> --out <dir>
 *       Exit 1 unless the files in <dir> are exactly what <spec.yaml> generates.
 *
 * The CLI only generates source. It never claims a QNX build: that is q++'s job
 * (scripts/build_qnx), and its exit status is reported separately.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { compileMachine } from "../compile.ts";

const ARTIFACT_ORDER = ["capabilities.hpp", "graph.json", "generated_tests.cpp", "manifest.json"];

function usage(): never {
  console.error("usage: aionc <compile|check> <spec.yaml> --out <dir>");
  process.exit(2);
}

async function main(argv: string[]): Promise<number> {
  const [command, specPath, ...rest] = argv;
  if ((command !== "compile" && command !== "check") || !specPath) usage();
  const outIndex = rest.indexOf("--out");
  if (outIndex < 0 || !rest[outIndex + 1]) usage();
  const outDir = resolve(rest[outIndex + 1]);

  const yaml = readFileSync(specPath, "utf8");
  const result = await compileMachine(yaml);
  for (const d of result.diagnostics) {
    console.error(`${specPath}: ${d.severity}: ${d.path}: ${d.message}`);
  }
  if (!result.ok || !result.graph) {
    console.error(`aionc: ${specPath} rejected (${result.diagnostics.length} diagnostic(s)); nothing written`);
    return 1;
  }

  if (command === "check") {
    const stale = ARTIFACT_ORDER.filter((name) => {
      const path = join(outDir, name);
      return !existsSync(path) || readFileSync(path, "utf8") !== result.artifacts[name];
    });
    if (stale.length) {
      console.error(`aionc: ${outDir} is out of date: ${stale.join(", ")}. Run "npm run compile:spec".`);
      return 1;
    }
    console.log(`aionc: ${outDir} matches spec ${result.specHash}`);
    return 0;
  }

  mkdirSync(outDir, { recursive: true });
  for (const name of ARTIFACT_ORDER) {
    const target = join(outDir, name);
    writeFileSync(`${target}.tmp`, result.artifacts[name], "utf8");
    renameSync(`${target}.tmp`, target);
  }
  const g = result.graph;
  const caps = g.nodes.filter((n) => n.kind === "capability").length;
  console.log(
    `aionc: ${result.spec!.machine}: ${g.componentOrder.length} components, ${caps} capabilities, ${g.edges.length} edges`,
  );
  console.log(`aionc: spec ${result.specHash}`);
  console.log(`aionc: wrote ${ARTIFACT_ORDER.join(", ")} to ${outDir}`);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(`aionc: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
