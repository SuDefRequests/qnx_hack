#!/usr/bin/env node
/**
 * aionc - the AION compiler CLI (MORPHEUS).
 *
 *   node engine/src/cli/aionc.ts compile <spec.yaml> --out <dir> [--ontology <file.yaml>]
 *       Validate the machine knowledge graph against the ontology and write every
 *       generated artifact (manifest.json last, only on success).
 *
 *   node engine/src/cli/aionc.ts check <spec.yaml> --out <dir> [--ontology <file.yaml>]
 *       Exit 1 unless the files in <dir> are exactly what <spec.yaml> generates.
 *
 *   node engine/src/cli/aionc.ts ontology [--ontology <file.yaml>] --out <dir> [--check]
 *       Validate an ontology and write its OWL/SHACL-compatible JSON-LD
 *       (<id>.jsonld); with --check, exit 1 if that file is out of date.
 *
 * Without --ontology the built-in aion-core ontology (ontology/aion-core.yaml) is used.
 * The CLI only generates source. It never claims a QNX build: that is q++'s job
 * (scripts/build_qnx), and its exit status is reported separately.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compileMachine } from "../compile.ts";
import { CORE_ONTOLOGY, ontologyToJsonLd, parseOntology, type Ontology } from "../ontology.ts";

// manifest.json is written last: its presence means the set is complete.
const ARTIFACT_ORDER = ["capabilities.hpp", "generated_tests.cpp", "graph.json", "inference.json", "knowledge_graph.jsonld", "manifest.json"];

function usage(): never {
  console.error("usage: aionc <compile|check> <spec.yaml> --out <dir> [--ontology <file>] | aionc ontology [--ontology <file>] --out <dir> [--check]");
  process.exit(2);
}

function option(args: string[], name: string): string | null {
  const i = args.indexOf(name);
  if (i < 0) return null;
  if (!args[i + 1]) usage();
  return args[i + 1];
}

function loadOntology(path: string | null): Ontology | null {
  if (!path) return CORE_ONTOLOGY;
  const { ontology, diagnostics } = parseOntology(readFileSync(path, "utf8"));
  for (const d of diagnostics) console.error(`${path}: ${d.severity}: ${d.path}: ${d.message}`);
  return ontology;
}

function writeAtomic(dir: string, name: string, text: string) {
  const target = join(dir, name);
  writeFileSync(`${target}.tmp`, text, "utf8");
  renameSync(`${target}.tmp`, target);
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "ontology") {
    const out = option(rest, "--out");
    if (!out) usage();
    const onto = loadOntology(option(rest, "--ontology"));
    if (!onto) {
      console.error("aionc: ontology rejected; nothing written");
      return 1;
    }
    const name = `${onto.id}.jsonld`;
    const text = JSON.stringify(ontologyToJsonLd(onto), null, 2) + "\n";
    const outDir = resolve(out);
    if (rest.includes("--check")) {
      const path = join(outDir, name);
      if (!existsSync(path) || readFileSync(path, "utf8") !== text) {
        console.error(`aionc: ${path} is out of date. Run "npm run compile:spec".`);
        return 1;
      }
      console.log(`aionc: ${path} matches ontology ${onto.id} ${onto.version}`);
      return 0;
    }
    mkdirSync(outDir, { recursive: true });
    writeAtomic(outDir, name, text);
    const c = Object.keys(onto.classes).length, p = Object.keys(onto.properties).length;
    console.log(`aionc: ontology ${onto.id} ${onto.version}: ${c} classes, ${p} relations, ${Object.keys(onto.failureModes).length} failure modes, ${Object.keys(onto.shapes).length} shapes`);
    console.log(`aionc: wrote ${name} to ${outDir}`);
    return 0;
  }

  const [specPath, ...opts] = rest;
  if ((command !== "compile" && command !== "check") || !specPath) usage();
  const out = option(opts, "--out");
  if (!out) usage();
  const outDir = resolve(out);
  const onto = loadOntology(option(opts, "--ontology"));
  if (!onto) {
    console.error("aionc: ontology rejected; nothing written");
    return 1;
  }

  const result = await compileMachine(readFileSync(specPath, "utf8"), onto);
  for (const d of result.diagnostics) console.error(`${specPath}: ${d.severity}: ${d.path}: ${d.message}`);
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
  for (const name of ARTIFACT_ORDER) writeAtomic(outDir, name, result.artifacts[name]);
  const g = result.graph;
  console.log(
    `aionc: ${result.spec!.machine} (${g.ontology.ref}): ${g.componentOrder.length} components, ${g.resourceOrder.length} resources, ${g.capabilityOrder.length} capabilities, ${g.edges.length} relations, ${g.law.degraded.length} fallbacks`,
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
