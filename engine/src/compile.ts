import YAML from "yaml";
import { evaluate } from "./evaluate.ts";
import type {
  CapabilityDef,
  ComponentDef,
  ComponentKind,
  CompileResult,
  ControlDef,
  Diagnostic,
  GraphEdge,
  GraphNode,
  MachineGraph,
  MachineSpec,
  Samples,
} from "./spec.ts";

const MAX_YAML_BYTES = 64 * 1024;
const ID_RE = /^[a-z][a-z0-9_]*$/;
const COMPONENT_KINDS: ComponentKind[] = ["sensor", "actuator", "power", "service"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  diagnostics: Diagnostic[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      diagnostics.push({ severity: "error", path: `${path}.${key}`, message: `unknown field "${key}"` });
    }
  }
}

/** Deterministic JSON: object keys sorted at every level. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Deterministic topological order with lexicographic tie-breaking. */
export function topologicalOrder(
  nodes: string[],
  deps: Record<string, string[]>,
): { order: string[]; cycle: string[] | null } {
  const children = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (const n of nodes) {
    children.set(n, []);
    indegree.set(n, 0);
  }
  for (const [child, parents] of Object.entries(deps)) {
    for (const parent of [...new Set(parents)].sort()) {
      if (!children.has(parent)) continue;
      children.get(parent)!.push(child);
      indegree.set(child, (indegree.get(child) ?? 0) + 1);
    }
  }
  const ready = nodes.filter((n) => (indegree.get(n) ?? 0) === 0).sort();
  const order: string[] = [];
  while (ready.length > 0) {
    const n = ready.shift()!;
    order.push(n);
    for (const child of (children.get(n) ?? []).sort()) {
      indegree.set(child, (indegree.get(child) ?? 1) - 1);
      if ((indegree.get(child) ?? 0) === 0) {
        ready.push(child);
        ready.sort();
      }
    }
  }
  if (order.length !== nodes.length) {
    const remaining = nodes.filter((n) => !order.includes(n));
    return { order, cycle: remaining };
  }
  return { order, cycle: null };
}

export function buildGraph(spec: MachineSpec, specHash: string): MachineGraph {
  const componentOrder = spec.components.map((c) => c.id).sort();
  const capIds = spec.capabilities.map((c) => c.id);
  const capDeps: Record<string, string[]> = {};
  for (const cap of spec.capabilities) {
    capDeps[cap.id] = [...cap.all_of, ...(cap.any_of ?? [])].filter((d) => capIds.includes(d));
  }
  const { order: capOrder } = topologicalOrder(capIds, capDeps);

  const nodes: GraphNode[] = [];
  componentOrder.forEach((id, index) => {
    const def = spec.components.find((c) => c.id === id)!;
    nodes.push({
      id,
      label: id,
      kind: "component",
      index,
      componentKind: def.kind,
      maxAgeTicks: def.max_age_ticks,
    });
  });
  capOrder.forEach((id, i) => {
    nodes.push({ id, label: id, kind: "capability", index: componentOrder.length + i });
  });

  const edges: GraphEdge[] = [];
  for (const capId of capOrder) {
    const cap = spec.capabilities.find((c) => c.id === capId)!;
    for (const dep of [...cap.all_of].sort()) {
      edges.push({ id: `${dep}->${capId}:all_of`, source: dep, target: capId, relation: "all_of" });
    }
    for (const dep of [...(cap.any_of ?? [])].sort()) {
      edges.push({ id: `${dep}->${capId}:any_of`, source: dep, target: capId, relation: "any_of" });
    }
  }

  return { nodes, edges, componentOrder, topologicalOrder: [...componentOrder, ...capOrder], specHash };
}

function parseSpec(raw: unknown, diagnostics: Diagnostic[]): MachineSpec | null {
  if (!isRecord(raw)) {
    diagnostics.push({ severity: "error", path: "$", message: "specification must be a mapping" });
    return null;
  }
  checkKeys(
    raw,
    ["schema_version", "machine", "step_ms", "components", "capabilities", "control"],
    "$",
    diagnostics,
  );

  if (raw.schema_version !== 1) {
    diagnostics.push({ severity: "error", path: "schema_version", message: "must be 1" });
  }
  const machine = typeof raw.machine === "string" ? raw.machine : "";
  if (!ID_RE.test(machine)) {
    diagnostics.push({ severity: "error", path: "machine", message: "must be lowercase snake_case" });
  }
  const stepMs = raw.step_ms;
  if (typeof stepMs !== "number" || !Number.isInteger(stepMs) || stepMs < 1 || stepMs > 1000) {
    diagnostics.push({ severity: "error", path: "step_ms", message: "must be an integer 1..1000" });
  }

  const components: ComponentDef[] = [];
  const componentNames = new Set<string>();
  if (!isRecord(raw.components)) {
    diagnostics.push({ severity: "error", path: "components", message: "must be a mapping" });
  } else {
    const entries = Object.entries(raw.components);
    if (entries.length < 1 || entries.length > 32) {
      diagnostics.push({ severity: "error", path: "components", message: "must contain 1..32 components" });
    }
    for (const [id, value] of entries) {
      const path = `components.${id}`;
      if (!ID_RE.test(id)) {
        diagnostics.push({ severity: "error", path, message: "identifier must be lowercase snake_case" });
      }
      if (componentNames.has(id)) {
        diagnostics.push({ severity: "error", path, message: "duplicate component name" });
      }
      componentNames.add(id);
      if (!isRecord(value)) {
        diagnostics.push({ severity: "error", path, message: "must be a mapping" });
        continue;
      }
      checkKeys(value, ["kind", "max_age_ticks"], path, diagnostics);
      const kind = value.kind;
      if (typeof kind !== "string" || !COMPONENT_KINDS.includes(kind as ComponentKind)) {
        diagnostics.push({
          severity: "error",
          path: `${path}.kind`,
          message: `must be one of ${COMPONENT_KINDS.join(", ")}`,
        });
      }
      const age = value.max_age_ticks;
      if (typeof age !== "number" || !Number.isInteger(age) || age < 0 || age > 1000) {
        diagnostics.push({ severity: "error", path: `${path}.max_age_ticks`, message: "must be an integer 0..1000" });
      }
      components.push({
        id,
        kind: (typeof kind === "string" ? kind : "sensor") as ComponentKind,
        max_age_ticks: typeof age === "number" ? age : 0,
      });
    }
  }

  const capabilities: CapabilityDef[] = [];
  const capabilityNames = new Set<string>();
  const allNodeNames = new Set<string>([...componentNames]);
  if (!isRecord(raw.capabilities)) {
    diagnostics.push({ severity: "error", path: "capabilities", message: "must be a mapping" });
  } else {
    const entries = Object.entries(raw.capabilities);
    if (entries.length < 1 || entries.length > 32) {
      diagnostics.push({ severity: "error", path: "capabilities", message: "must contain 1..32 capabilities" });
    }
    for (const [id, value] of entries) {
      const path = `capabilities.${id}`;
      if (!ID_RE.test(id)) {
        diagnostics.push({ severity: "error", path, message: "identifier must be lowercase snake_case" });
      }
      if (capabilityNames.has(id)) {
        diagnostics.push({ severity: "error", path, message: "duplicate capability name" });
      }
      capabilityNames.add(id);
      if (!isRecord(value)) {
        diagnostics.push({ severity: "error", path, message: "must be a mapping" });
        continue;
      }
      checkKeys(value, ["all_of", "any_of"], path, diagnostics);
      const readList = (key: "all_of" | "any_of"): string[] | undefined => {
        const list = value[key];
        if (list === undefined) return undefined;
        if (!Array.isArray(list) || list.length === 0) {
          diagnostics.push({ severity: "error", path: `${path}.${key}`, message: "must be a non-empty list" });
          return [];
        }
        return list.map((dep, i) => {
          if (typeof dep !== "string") {
            diagnostics.push({ severity: "error", path: `${path}.${key}[${i}]`, message: "must be a string" });
            return "";
          }
          return dep;
        });
      };
      const allOf = readList("all_of") ?? [];
      const anyOf = readList("any_of");
      if (!Array.isArray(value.all_of)) {
        diagnostics.push({ severity: "error", path: `${path}.all_of`, message: "required" });
      }
      for (const dep of [...allOf, ...(anyOf ?? [])]) {
        if (!dep) continue;
        if (!allNodeNames.has(dep) && !capabilityNames.has(dep) && !Object.hasOwn(raw.capabilities ?? {}, dep)) {
          diagnostics.push({ severity: "error", path, message: `unknown dependency "${dep}"` });
        }
        if (dep === id) {
          diagnostics.push({ severity: "error", path, message: "capability cannot depend on itself" });
        }
      }
      capabilities.push({ id, all_of: allOf, ...(anyOf ? { any_of: anyOf } : {}) });
    }
  }

  const collision = [...componentNames].find((n) => capabilityNames.has(n));
  if (collision) {
    diagnostics.push({ severity: "error", path: collision, message: "name is used by both a component and a capability" });
  }

  let control: ControlDef = {
    requires: "navigation",
    max_speed_mm_s: 800,
    fallback: "zero_velocity_target",
    ipc_timeout_ms: 20,
  };
  if (!isRecord(raw.control)) {
    diagnostics.push({ severity: "error", path: "control", message: "must be a mapping" });
  } else {
    const c = raw.control;
    checkKeys(c, ["requires", "max_speed_mm_s", "fallback", "ipc_timeout_ms"], "control", diagnostics);
    if (typeof c.requires !== "string" || !capabilityNames.has(c.requires)) {
      diagnostics.push({ severity: "error", path: "control.requires", message: "must reference a capability" });
    }
    if (typeof c.max_speed_mm_s !== "number" || c.max_speed_mm_s < 1 || c.max_speed_mm_s > 800) {
      diagnostics.push({ severity: "error", path: "control.max_speed_mm_s", message: "must be 1..800" });
    }
    if (c.fallback !== "zero_velocity_target") {
      diagnostics.push({
        severity: "error",
        path: "control.fallback",
        message: 'must be "zero_velocity_target"',
      });
    }
    if (typeof c.ipc_timeout_ms !== "number" || c.ipc_timeout_ms < 1 || c.ipc_timeout_ms > 1000) {
      diagnostics.push({ severity: "error", path: "control.ipc_timeout_ms", message: "must be 1..1000" });
    }
    control = {
      requires: typeof c.requires === "string" ? c.requires : "navigation",
      max_speed_mm_s: typeof c.max_speed_mm_s === "number" ? c.max_speed_mm_s : 800,
      fallback: "zero_velocity_target",
      ipc_timeout_ms: typeof c.ipc_timeout_ms === "number" ? c.ipc_timeout_ms : 20,
    };
  }

  // Cycle detection across capabilities.
  const capDeps: Record<string, string[]> = {};
  for (const cap of capabilities) capDeps[cap.id] = [...cap.all_of, ...(cap.any_of ?? [])];
  const { cycle } = topologicalOrder(capabilities.map((c) => c.id), capDeps);
  if (cycle && cycle.length > 0) {
    diagnostics.push({ severity: "error", path: "capabilities", message: `dependency cycle: ${cycle.join(" -> ")}` });
  }

  if (diagnostics.some((d) => d.severity === "error")) return null;
  return {
    schema_version: 1,
    machine,
    step_ms: stepMs as number,
    components,
    capabilities,
    control,
  };
}

export const COMPILER_ID = "aion-compiler 0.2.0";

/** Generated C++ header: node ids, freshness limits and one rule per capability. */
export function emitCapabilitiesHeader(spec: MachineSpec, graph: MachineGraph): string {
  const comps = graph.componentOrder;
  const capIds = spec.capabilities.map((c) => c.id);
  const capOrder = graph.topologicalOrder.filter((n) => capIds.includes(n));
  const allNodes = [...comps, ...capOrder];
  const enumNames = allNodes.map((n) => n.toUpperCase());
  const ages = comps.map((id) => spec.components.find((c) => c.id === id)!.max_age_ticks).join(", ");
  const rules = capOrder.map((id) => {
    const cap = spec.capabilities.find((c) => c.id === id)!;
    const allOf = cap.all_of.map((d) => `ok[${d.toUpperCase()}]`).join(" && ");
    const anyOf = (cap.any_of ?? []).map((d) => `ok[${d.toUpperCase()}]`).join(" || ");
    const expr = cap.any_of && cap.any_of.length > 0 ? `(${allOf}) && (${anyOf})` : allOf;
    return `    ok[${id.toUpperCase()}] = ${expr};`;
  });
  return `// generated by ${COMPILER_ID} from machine "${spec.machine}" - do not edit
// spec sha256 ${graph.specHash}
#pragma once
#include <array>
#include <cstdint>

namespace aion {
constexpr const char* MACHINE = "${spec.machine}";
constexpr const char* SPEC_HASH = "${graph.specHash}";
constexpr unsigned STEP_MS = ${spec.step_ms};
constexpr unsigned NCOMP = ${comps.length};
constexpr unsigned NCAP = ${capOrder.length};
constexpr unsigned NNODE = NCOMP + NCAP;
static_assert(NNODE <= 64, "node masks are uint64_t");

// Node order: components alphabetical, then capabilities in topological order.
enum Node : unsigned { ${enumNames.join(", ")} };
constexpr std::array<const char*, NNODE> NODE_NAMES = {${allNodes.map((n) => `"${n}"`).join(", ")}};
constexpr std::array<const char*, NCOMP> COMPONENTS = {${comps.map((c) => `"${c}"`).join(", ")}};

constexpr std::array<uint32_t, NCOMP> AGE = {${ages}};
constexpr Node CONTROL_NODE = ${spec.control.requires.toUpperCase()};
constexpr int MAX_SPEED_MM_S = ${spec.control.max_speed_mm_s};
constexpr uint64_t IPC_TIMEOUT_NS = ${spec.control.ipc_timeout_ms}ULL * 1000000ULL;

struct Sample { bool valid; int64_t last_tick; };
using Samples = std::array<Sample, NCOMP>;
using State = std::array<bool, NNODE>;

// A component is available iff valid and 0 <= tick - last_tick <= AGE[i].
// Capabilities follow, each a fixed expression over earlier nodes.
inline State evaluate(const Samples& in, int64_t tick) {
    State ok{};
    for (unsigned i = 0; i < NCOMP; ++i) {
        const auto& s = in[i];
        ok[i] = s.valid && s.last_tick >= 0 && s.last_tick <= tick
             && (tick - s.last_tick) <= static_cast<int64_t>(AGE[i]);
    }
${rules.join("\n")}
    return ok;
}

inline uint64_t available_mask(const State& ok) {
    uint64_t mask = 0;
    for (unsigned i = 0; i < NNODE; ++i)
        if (ok[i]) mask |= uint64_t(1) << i;
    return mask;
}
} // namespace aion
`;
}

/**
 * Generated C++ truth-table tests. Expected masks are computed by the host
 * evaluator at generation time, so running this binary on the QNX target
 * proves the compiled policy agrees with the specification.
 */
export function emitGeneratedTests(spec: MachineSpec, graph: MachineGraph): string {
  const T = 2000;
  const comps = graph.componentOrder;
  const fresh = (): Samples => Object.fromEntries(comps.map((id) => [id, { valid: true, lastTick: T, source: "live" as const }]));
  const maskOf = (samples: Samples) => evaluate(spec, graph, samples, T, 0).availableMask;
  const hex = (m: bigint) => `0x${m.toString(16)}ULL`;

  const cases: string[] = [`    expect("nominal", fresh(), ${hex(maskOf(fresh()))});`];
  for (const id of comps) {
    const age = spec.components.find((c) => c.id === id)!.max_age_ticks;
    const C = id.toUpperCase();
    const variants: [string, boolean, number][] = [
      [`${id} at max age`, true, T - age],
      [`${id} one tick stale`, true, T - age - 1],
      [`${id} invalid`, false, T],
      [`${id} future sample`, true, T + 1],
      [`${id} never sampled`, true, -1],
    ];
    for (const [name, valid, last] of variants) {
      const s = fresh();
      s[id] = { valid, lastTick: last, source: "live" };
      cases.push(
        `    { auto s = fresh(); s[aion::${C}] = {${valid}, ${last}}; expect("${name}", s, ${hex(maskOf(s))}); }`,
      );
    }
  }

  return `// generated by ${COMPILER_ID} from machine "${spec.machine}" - do not edit
// Truth-table tests for capabilities.hpp; expected masks come from the AION host model.
#include "capabilities.hpp"
#include <cinttypes>
#include <cstdio>

namespace {
constexpr int64_t T = ${T};
int checks = 0;
int failures = 0;

aion::Samples fresh() {
    aion::Samples s{};
    for (auto& x : s) x = {true, T};
    return s;
}

void expect(const char* name, const aion::Samples& in, uint64_t expected) {
    ++checks;
    const uint64_t got = aion::available_mask(aion::evaluate(in, T));
    if (got != expected) {
        ++failures;
        std::printf("FAIL %s: mask 0x%" PRIx64 ", expected 0x%" PRIx64 "\\n", name, got, expected);
    }
}
} // namespace

int main() {
${cases.join("\n")}
    std::printf("aion policy tests: %d/%d passed, machine %s, spec %.12s\\n",
                checks - failures, checks, aion::MACHINE, aion::SPEC_HASH);
    return failures == 0 ? 0 : 1;
}
`;
}

export async function compileMachine(yamlText: string): Promise<CompileResult> {
  const diagnostics: Diagnostic[] = [];
  const artifacts: Record<string, string> = {};

  if (new TextEncoder().encode(yamlText).length > MAX_YAML_BYTES) {
    return {
      ok: false,
      diagnostics: [{ severity: "error", path: "$", message: "YAML exceeds the 64 KiB limit" }],
      artifacts,
    };
  }

  let doc: YAML.Document;
  try {
    doc = YAML.parseDocument(yamlText, { uniqueKeys: true });
  } catch (err) {
    return {
      ok: false,
      diagnostics: [{ severity: "error", path: "$", message: `YAML error: ${(err as Error).message}` }],
      artifacts,
    };
  }
  for (const err of doc.errors) {
    diagnostics.push({
      severity: "error",
      path: "$",
      message: `YAML: ${err.message.split("\n")[0]}`,
    });
  }
  if (doc.errors.length > 0) return { ok: false, diagnostics, artifacts };

  let raw: unknown;
  try {
    raw = doc.toJS();
  } catch (err) {
    return {
      ok: false,
      diagnostics: [{ severity: "error", path: "$", message: `YAML error: ${(err as Error).message}` }],
      artifacts,
    };
  }

  const spec = parseSpec(raw, diagnostics);
  if (!spec) return { ok: false, diagnostics, artifacts };

  const canonicalSpec = canonicalJson(spec);
  const specHash = await sha256Hex(canonicalSpec);
  const graph = buildGraph(spec, specHash);

  const header = emitCapabilitiesHeader(spec, graph);
  const graphJson = JSON.stringify(
    {
      schema_version: 1,
      spec_hash: specHash,
      nodes: graph.nodes,
      edges: graph.edges,
      limits: {
        max_components: 32,
        max_capabilities: 32,
        max_nodes: 64,
        max_speed_mm_s: spec.control.max_speed_mm_s,
        ipc_timeout_ms: spec.control.ipc_timeout_ms,
      },
    },
    null,
    2,
  );
  const tests = emitGeneratedTests(spec, graph);
  const manifest = JSON.stringify(
    {
      schema_version: 1,
      compiler: COMPILER_ID,
      spec_hash: specHash,
      machine: spec.machine,
      artifacts: {
        "capabilities.hpp": await sha256Hex(header),
        "graph.json": await sha256Hex(graphJson),
        "generated_tests.cpp": await sha256Hex(tests),
      },
    },
    null,
    2,
  );

  artifacts["capabilities.hpp"] = header;
  artifacts["graph.json"] = graphJson;
  artifacts["generated_tests.cpp"] = tests;
  artifacts["manifest.json"] = manifest;

  return { ok: true, spec, graph, diagnostics, artifacts, specHash };
}
