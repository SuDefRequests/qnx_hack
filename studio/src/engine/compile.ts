import YAML, { isAlias, isMap, isScalar, isSeq, LineCounter } from "yaml";
import { COMPILER_NAME, COMPILER_VERSION, emitCapabilitiesHeader, emitGeneratedTests, graphJson, ruleText } from "./codegen";
import type {
  CapabilityDef,
  ComponentDef,
  ComponentKind,
  CompileResult,
  ConfigValue,
  ControlDef,
  Diagnostic,
  GraphEdge,
  GraphNode,
  MachineGraph,
  MachineSpec,
} from "./spec";

/**
 * Machine DSL compiler (browser build). A faithful port of the host compiler in
 * backend/app/compiler: same validation rules, same canonical specification
 * hash, same node ordering and the same generated C++ / JSON artifacts, so a
 * workspace gives the same result whether it is compiled here or by the backend.
 */

const MAX_YAML_BYTES = 64 * 1024;
const MAX_COMPONENTS = 32;
const MAX_CAPABILITIES = 32;
const MAX_AGE_TICKS = 1000;
const MAX_SPEED_LIMIT_MM_S = 800;
const MAX_IPC_TIMEOUT_MS = 1000;
const MAX_CONFIG_ENTRIES = 16;
const MAX_CONFIG_STRING = 128;
const ID_RE = /^[a-z][a-z0-9_]{0,31}$/;
const CONFIG_KEY_RE = /^[a-z][a-z0-9_]{0,31}$/;
const COMPONENT_KINDS: readonly ComponentKind[] = ["sensor", "actuator", "power", "service"];
const FALLBACKS = ["zero_velocity_target"] as const;

const TOP_KEYS = ["schema_version", "machine", "step_ms", "components", "capabilities", "control"] as const;
const COMPONENT_KEYS = ["kind", "max_age_ticks", "description", "config"] as const;
const CAPABILITY_KEYS = ["all_of", "any_of", "description"] as const;
const CONTROL_KEYS = ["requires", "max_speed_mm_s", "fallback", "ipc_timeout_ms"] as const;

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

/* ---------------------------------------------------------------------------
   Canonical JSON and SHA-256
   --------------------------------------------------------------------------- */

/** Deterministic JSON: object keys sorted at every level, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "bigint") return value.toString();
  if (isRecord(value)) {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Pure-JS SHA-256, used when SubtleCrypto is unavailable (non-secure origins such as http://<lan-ip>). */
export function sha256Fallback(bytes: Uint8Array): string {
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));
  view.setUint32(padded.length - 4, bitLen >>> 0);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return sha256Fallback(bytes);
}

/* ---------------------------------------------------------------------------
   Graph: cycle detection and deterministic ordering
   --------------------------------------------------------------------------- */

/** Returns one dependency cycle (closed path) if any exists, else null. */
export function findCycle(deps: Record<string, readonly string[]>): string[] | null {
  const colour = new Map<string, 0 | 1 | 2>(Object.keys(deps).map((n) => [n, 0]));
  const stack: string[] = [];
  const visit = (node: string): string[] | null => {
    colour.set(node, 1);
    stack.push(node);
    for (const dep of [...new Set(deps[node] ?? [])].sort()) {
      if (!colour.has(dep)) continue;
      if (colour.get(dep) === 1) return [...stack.slice(stack.indexOf(dep)), dep];
      if (colour.get(dep) === 0) {
        const found = visit(dep);
        if (found) return found;
      }
    }
    stack.pop();
    colour.set(node, 2);
    return null;
  };
  for (const node of Object.keys(deps).sort()) {
    if (colour.get(node) === 0) {
      const found = visit(node);
      if (found) return found;
    }
  }
  return null;
}

/** Kahn's algorithm, smallest identifier first among ready nodes. `deps[n]` lists prerequisites of `n`. */
export function topologicalOrder(
  nodes: string[],
  deps: Record<string, string[]>,
): { order: string[]; cycle: string[] | null } {
  const known = new Set(nodes);
  const children = new Map<string, string[]>(nodes.map((n) => [n, []]));
  const indegree = new Map<string, number>(nodes.map((n) => [n, 0]));
  for (const child of nodes) {
    for (const parent of [...new Set(deps[child] ?? [])].sort()) {
      if (!known.has(parent)) continue;
      children.get(parent)!.push(child);
      indegree.set(child, indegree.get(child)! + 1);
    }
  }
  const ready = nodes.filter((n) => indegree.get(n) === 0).sort();
  const order: string[] = [];
  while (ready.length > 0) {
    const n = ready.shift()!;
    order.push(n);
    for (const child of children.get(n)!) {
      indegree.set(child, indegree.get(child)! - 1);
      if (indegree.get(child) === 0) {
        ready.push(child);
        ready.sort();
      }
    }
  }
  const placed = new Set(order);
  return { order, cycle: order.length === nodes.length ? null : nodes.filter((n) => !placed.has(n)).sort() };
}

export function buildGraph(spec: MachineSpec, specHash: string): MachineGraph {
  const componentOrder = spec.components.map((c) => c.id).sort();
  const capIds = spec.capabilities.map((c) => c.id).sort();
  const capSet = new Set(capIds);
  const capDeps: Record<string, string[]> = {};
  for (const cap of spec.capabilities) {
    capDeps[cap.id] = [...cap.all_of, ...(cap.any_of ?? [])].filter((d) => capSet.has(d));
  }
  const { order: capOrder } = topologicalOrder(capIds, capDeps);
  const nodeOrder = [...componentOrder, ...capOrder];

  const nodes: GraphNode[] = nodeOrder.map((id, index) => {
    const comp = spec.components.find((c) => c.id === id);
    if (comp) {
      const node: GraphNode = {
        id,
        label: id,
        kind: "component",
        index,
        componentKind: comp.kind,
        maxAgeTicks: comp.max_age_ticks,
      };
      if (comp.description) node.description = comp.description;
      if (comp.config && Object.keys(comp.config).length > 0) node.config = comp.config;
      return node;
    }
    const cap = spec.capabilities.find((c) => c.id === id)!;
    const node: GraphNode = {
      id,
      label: id,
      kind: "capability",
      index,
      allOf: [...cap.all_of].sort(),
      anyOf: [...(cap.any_of ?? [])].sort(),
      rule: ruleText(spec, id),
    };
    if (cap.description) node.description = cap.description;
    return node;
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
  return { nodes, edges, componentOrder, topologicalOrder: nodeOrder, specHash, requires: spec.control.requires };
}

/* ---------------------------------------------------------------------------
   YAML loading (YAML 1.1 core types like PyYAML SafeLoader)
   --------------------------------------------------------------------------- */

type Marks = Map<string, [number, number]>;

class SpecYamlError extends Error {
  line: number | null;
  column: number | null;
  constructor(message: string, line: number | null = null, column: number | null = null) {
    super(message);
    this.line = line;
    this.column = column;
  }
}

function collectMarks(node: unknown, path: string, marks: Marks, lc: LineCounter): void {
  const at = (n: unknown): [number, number] | null => {
    const range = (n as { range?: [number, number, number] } | null)?.range;
    if (!range) return null;
    const p = lc.linePos(range[0]);
    return [p.line, p.col];
  };
  if (!marks.has(path)) {
    const m = at(node);
    if (m) marks.set(path, m);
  }
  if (isMap(node)) {
    for (const pair of node.items) {
      const key = isScalar(pair.key) ? String(pair.key.value) : "?";
      const child = path === "$" ? key : `${path}.${key}`;
      const m = at(pair.key);
      if (m) marks.set(child, m);
      collectMarks(pair.value, child, marks, lc);
    }
  } else if (isSeq(node)) {
    node.items.forEach((item, i) => collectMarks(item, `${path}[${i}]`, marks, lc));
  }
}

function loadYaml(text: string): { data: unknown; marks: Marks } {
  const lc = new LineCounter();
  let doc: YAML.Document.Parsed;
  try {
    doc = YAML.parseDocument(text, { version: "1.1", uniqueKeys: true, intAsBigInt: true, lineCounter: lc });
  } catch (err) {
    throw new SpecYamlError(`YAML error: ${(err as Error).message}`);
  }
  if (doc.errors.length > 0) {
    const err = doc.errors[0];
    const pos = err.linePos?.[0];
    throw new SpecYamlError(`YAML syntax error: ${err.message.split("\n")[0]}`, pos?.line ?? null, pos?.col ?? null);
  }

  // Unknown tags (for example !!python/object) are never constructed; refuse them like SafeLoader does.
  const badTag = doc.warnings.find((w) => w.code === "TAG_RESOLVE_FAILED");
  if (badTag) {
    const pos = badTag.linePos?.[0];
    throw new SpecYamlError(`YAML syntax error: ${badTag.message.split("\n")[0]}`, pos?.line ?? null, pos?.col ?? null);
  }

  let rejected: SpecYamlError | null = null;
  YAML.visit(doc, {
    Alias(_key, node) {
      const p = node.range ? lc.linePos(node.range[0]) : null;
      rejected = new SpecYamlError("YAML aliases are not allowed in machine specifications", p?.line ?? null, p?.col ?? null);
      return YAML.visit.BREAK;
    },
    Pair(_key, pair) {
      if (!(isScalar(pair.key) && typeof pair.key.value === "string") && !isAlias(pair.key)) {
        const r = (pair.key as { range?: [number, number, number] } | null)?.range;
        const p = r ? lc.linePos(r[0]) : null;
        const shown = isScalar(pair.key) ? String(pair.key.value) : "?";
        rejected = new SpecYamlError(`mapping key ${JSON.stringify(shown)} must be a string`, p?.line ?? null, p?.col ?? null);
        return YAML.visit.BREAK;
      }
      return undefined;
    },
  });
  if (rejected) throw rejected;

  const marks: Marks = new Map();
  if (doc.contents === null) return { data: null, marks };
  collectMarks(doc.contents, "$", marks, lc);
  return { data: doc.toJS(), marks };
}

/* ---------------------------------------------------------------------------
   Validation
   --------------------------------------------------------------------------- */

const isInt = (v: unknown): v is bigint => typeof v === "bigint";

class Validator {
  diagnostics: Diagnostic[] = [];
  private readonly marks: Marks;
  constructor(marks: Marks) {
    this.marks = marks;
  }

  error(path: string, message: string, code = "E_SPEC"): void {
    let mark = this.marks.get(path);
    let parent = path;
    while (!mark && parent.includes(".")) {
      parent = parent.slice(0, parent.lastIndexOf("."));
      mark = this.marks.get(parent);
    }
    this.diagnostics.push({
      severity: "error",
      path,
      message,
      line: mark ? mark[0] : null,
      column: mark ? mark[1] : null,
      code,
    });
  }

  checkKeys(value: Raw, allowed: readonly string[], path: string): void {
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) {
        this.error(path === "$" ? key : `${path}.${key}`, `unknown field "${key}"`, "E_UNKNOWN_FIELD");
      }
    }
  }

  intField(value: unknown, path: string, lo: number, hi: number): number | null {
    if (!isInt(value)) {
      this.error(path, `must be an integer ${lo}..${hi}`, "E_TYPE");
      return null;
    }
    if (value < BigInt(lo) || value > BigInt(hi)) {
      this.error(path, `must be an integer ${lo}..${hi}`, "E_RANGE");
      return null;
    }
    return Number(value);
  }
}

function has(obj: Raw, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function validateData(raw: unknown, marks: Marks): { spec: MachineSpec | null; diagnostics: Diagnostic[] } {
  const v = new Validator(marks);
  if (!isRecord(raw)) {
    v.error("$", "specification must be a mapping", "E_TYPE");
    return { spec: null, diagnostics: v.diagnostics };
  }
  v.checkKeys(raw, TOP_KEYS, "$");
  for (const key of TOP_KEYS) {
    if (!has(raw, key)) v.error(key, "required", "E_REQUIRED");
  }

  if (has(raw, "schema_version") && !(isInt(raw.schema_version) && raw.schema_version === 1n)) {
    v.error("schema_version", "must be 1", "E_SCHEMA_VERSION");
  }
  const machine = raw.machine;
  if (has(raw, "machine") && (typeof machine !== "string" || !ID_RE.test(machine))) {
    v.error("machine", "must be lowercase snake_case (max 32 characters)", "E_IDENTIFIER");
  }
  const stepMs = has(raw, "step_ms") ? v.intField(raw.step_ms, "step_ms", 1, 1000) : null;

  /* ---- components ---- */
  const components: ComponentDef[] = [];
  let rawComponents: Raw = {};
  if (has(raw, "components")) {
    if (isRecord(raw.components)) rawComponents = raw.components;
    else v.error("components", "must be a mapping of component id to definition", "E_TYPE");
    const n = Object.keys(rawComponents).length;
    if (!(n >= 1 && n <= MAX_COMPONENTS)) {
      v.error("components", `must contain 1..${MAX_COMPONENTS} components`, "E_LIMIT");
    }
  }
  for (const [cid, value] of Object.entries(rawComponents)) {
    const path = `components.${cid}`;
    if (!ID_RE.test(cid)) v.error(path, "identifier must be lowercase snake_case (max 32 characters)", "E_IDENTIFIER");
    if (!isRecord(value)) {
      v.error(path, "must be a mapping", "E_TYPE");
      continue;
    }
    v.checkKeys(value, COMPONENT_KEYS, path);
    const kind = value.kind;
    const kindOk = typeof kind === "string" && (COMPONENT_KINDS as readonly string[]).includes(kind);
    if (!kindOk) v.error(`${path}.kind`, `must be one of ${COMPONENT_KINDS.join(", ")}`, "E_ENUM");
    let age: number | null = null;
    if (!has(value, "max_age_ticks")) v.error(`${path}.max_age_ticks`, "required", "E_REQUIRED");
    else age = v.intField(value.max_age_ticks, `${path}.max_age_ticks`, 0, MAX_AGE_TICKS);

    let description: string | undefined;
    if (value.description !== undefined && value.description !== null) {
      if (typeof value.description !== "string" || value.description.length > 200) {
        v.error(`${path}.description`, "must be a string of at most 200 characters", "E_TYPE");
      } else description = value.description;
    }
    const config: Record<string, ConfigValue> = {};
    if (value.config !== undefined && value.config !== null) {
      if (!isRecord(value.config) || Object.keys(value.config).length > MAX_CONFIG_ENTRIES) {
        v.error(`${path}.config`, `must be a mapping of at most ${MAX_CONFIG_ENTRIES} scalar entries`, "E_TYPE");
      } else {
        for (const [ck, cv] of Object.entries(value.config)) {
          const cpath = `${path}.config.${ck}`;
          if (!CONFIG_KEY_RE.test(ck)) v.error(cpath, "config keys must be lowercase snake_case", "E_IDENTIFIER");
          else if (typeof cv === "boolean") config[ck] = cv;
          else if (isInt(cv)) config[ck] = Number(cv);
          else if (typeof cv === "string" && cv.length <= MAX_CONFIG_STRING) config[ck] = cv;
          else if (typeof cv === "number") v.error(cpath, "floating-point values are not allowed; use integer units", "E_TYPE");
          else v.error(cpath, "must be a boolean, integer or short string", "E_TYPE");
        }
      }
    }
    if (kindOk && age !== null && ID_RE.test(cid)) {
      const def: ComponentDef = { id: cid, kind: kind as ComponentKind, max_age_ticks: age };
      if (description) def.description = description;
      if (Object.keys(config).length > 0) def.config = Object.fromEntries(Object.entries(config).sort(([a], [b]) => (a < b ? -1 : 1)));
      components.push(def);
    }
  }

  /* ---- capabilities ---- */
  const capabilities: CapabilityDef[] = [];
  let rawCaps: Raw = {};
  if (has(raw, "capabilities")) {
    if (isRecord(raw.capabilities)) rawCaps = raw.capabilities;
    else v.error("capabilities", "must be a mapping of capability id to rule", "E_TYPE");
    const n = Object.keys(rawCaps).length;
    if (!(n >= 1 && n <= MAX_CAPABILITIES)) {
      v.error("capabilities", `must contain 1..${MAX_CAPABILITIES} capabilities`, "E_LIMIT");
    }
  }
  const componentNames = new Set(Object.keys(rawComponents));
  const capabilityNames = new Set(Object.keys(rawCaps));
  for (const name of [...componentNames].filter((n) => capabilityNames.has(n)).sort()) {
    v.error(`capabilities.${name}`, `"${name}" is used by both a component and a capability`, "E_NAME_COLLISION");
  }

  for (const [cid, value] of Object.entries(rawCaps)) {
    const path = `capabilities.${cid}`;
    if (!ID_RE.test(cid)) v.error(path, "identifier must be lowercase snake_case (max 32 characters)", "E_IDENTIFIER");
    if (!isRecord(value)) {
      v.error(path, "must be a mapping with all_of and/or any_of", "E_TYPE");
      continue;
    }
    v.checkKeys(value, CAPABILITY_KEYS, path);
    const lists: Record<string, string[]> = {};
    let ok = true;
    for (const key of ["all_of", "any_of"] as const) {
      if (!has(value, key)) continue;
      const items = value[key];
      const lpath = `${path}.${key}`;
      if (!Array.isArray(items) || items.length === 0) {
        v.error(lpath, "must be a non-empty list", "E_EMPTY_DEPENDENCIES");
        ok = false;
        continue;
      }
      const seen = new Set<string>();
      const clean: string[] = [];
      items.forEach((dep, i) => {
        const ipath = `${lpath}[${i}]`;
        if (typeof dep !== "string") {
          v.error(ipath, "must be a string identifier", "E_TYPE");
          ok = false;
        } else if (dep === cid) {
          v.error(ipath, `capability "${cid}" cannot depend on itself`, "E_SELF_DEPENDENCY");
          ok = false;
        } else if (!componentNames.has(dep) && !capabilityNames.has(dep)) {
          v.error(ipath, `unknown dependency "${dep}"`, "E_UNKNOWN_DEPENDENCY");
          ok = false;
        } else if (seen.has(dep)) {
          v.error(ipath, `duplicate dependency "${dep}"`, "E_DUPLICATE_DEPENDENCY");
          ok = false;
        } else {
          seen.add(dep);
          clean.push(dep);
        }
      });
      lists[key] = clean;
    }
    if (!has(value, "all_of") && !has(value, "any_of")) {
      v.error(path, "must declare all_of and/or any_of", "E_EMPTY_DEPENDENCIES");
      ok = false;
    }
    const anySet = new Set(lists.any_of ?? []);
    for (const dep of (lists.all_of ?? []).filter((d) => anySet.has(d)).sort()) {
      v.error(path, `"${dep}" appears in both all_of and any_of`, "E_DUPLICATE_DEPENDENCY");
      ok = false;
    }
    let description: string | undefined;
    if (value.description !== undefined && value.description !== null) {
      if (typeof value.description !== "string" || value.description.length > 200) {
        v.error(`${path}.description`, "must be a string of at most 200 characters", "E_TYPE");
      } else description = value.description;
    }
    if (ok && ID_RE.test(cid)) {
      const def: CapabilityDef = { id: cid, all_of: [...(lists.all_of ?? [])].sort() };
      if (lists.any_of && lists.any_of.length > 0) def.any_of = [...lists.any_of].sort();
      if (description) def.description = description;
      capabilities.push(def);
    }
  }

  /* ---- cycles ---- */
  const capDeps: Record<string, string[]> = {};
  for (const c of capabilities) capDeps[c.id] = [...c.all_of, ...(c.any_of ?? [])].filter((d) => capabilityNames.has(d));
  const cycle = findCycle(capDeps);
  if (cycle) v.error("capabilities", `dependency cycle: ${cycle.join(" -> ")}`, "E_CYCLE");

  /* ---- control ---- */
  let control: ControlDef | null = null;
  if (has(raw, "control") && !isRecord(raw.control)) {
    v.error("control", "must be a mapping", "E_TYPE");
  } else if (isRecord(raw.control)) {
    const c = raw.control;
    v.checkKeys(c, CONTROL_KEYS, "control");
    for (const key of CONTROL_KEYS) {
      if (!has(c, key)) v.error(`control.${key}`, "required", "E_REQUIRED");
    }
    const requires = c.requires;
    const requiresOk = typeof requires === "string" && capabilityNames.has(requires);
    if (has(c, "requires") && !requiresOk) {
      v.error("control.requires", "must reference a declared capability", "E_UNKNOWN_DEPENDENCY");
    }
    const speed = has(c, "max_speed_mm_s") ? v.intField(c.max_speed_mm_s, "control.max_speed_mm_s", 1, MAX_SPEED_LIMIT_MM_S) : null;
    const fallbackOk = (FALLBACKS as readonly unknown[]).includes(c.fallback);
    if (has(c, "fallback") && !fallbackOk) {
      v.error("control.fallback", `unsupported fallback; must be one of ${FALLBACKS.join(", ")}`, "E_POLICY");
    }
    const timeout = has(c, "ipc_timeout_ms") ? v.intField(c.ipc_timeout_ms, "control.ipc_timeout_ms", 1, MAX_IPC_TIMEOUT_MS) : null;
    if (requiresOk && speed !== null && timeout !== null && fallbackOk) {
      control = {
        requires: requires as string,
        max_speed_mm_s: speed,
        fallback: "zero_velocity_target",
        ipc_timeout_ms: timeout,
      };
    }
  }

  if (v.diagnostics.some((d) => d.severity === "error") || control === null || stepMs === null) {
    if (v.diagnostics.length === 0) v.error("$", "specification is incomplete", "E_REQUIRED");
    return { spec: null, diagnostics: v.diagnostics };
  }

  const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return {
    spec: {
      schema_version: 1,
      machine: String(machine),
      step_ms: stepMs,
      components: components.sort(byId),
      capabilities: capabilities.sort(byId),
      control,
    },
    diagnostics: v.diagnostics,
  };
}

/** Parses and validates YAML text into a MachineSpec (canonical: ids and dependency lists sorted). */
export function parseSpec(text: string): { spec: MachineSpec | null; diagnostics: Diagnostic[] } {
  const bytes = new TextEncoder().encode(text).length;
  const fail = (message: string, code: string, line: number | null = null, column: number | null = null) => ({
    spec: null,
    diagnostics: [{ severity: "error" as const, path: "$", message, line, column, code }],
  });
  if (bytes > MAX_YAML_BYTES) return fail(`YAML exceeds the 64 KiB limit (${bytes} bytes)`, "E_LIMIT");
  if (text.trim() === "") return fail("specification is empty", "E_REQUIRED");
  try {
    const { data, marks } = loadYaml(text);
    return validateData(data, marks);
  } catch (err) {
    if (err instanceof SpecYamlError) return fail(`YAML: ${err.message}`, "E_YAML", err.line, err.column);
    throw err;
  }
}

/* ---------------------------------------------------------------------------
   Pipeline
   --------------------------------------------------------------------------- */

async function generateArtifacts(spec: MachineSpec, graph: MachineGraph): Promise<Record<string, string>> {
  const content: Record<string, string> = {
    "capabilities.hpp": emitCapabilitiesHeader(spec, graph),
    "graph.json": graphJson(spec, graph),
    "generated_tests.cpp": emitGeneratedTests(spec, graph),
  };
  const hashes: Record<string, { sha256: string; bytes: number }> = {};
  for (const [name, text] of Object.entries(content)) {
    hashes[name] = { sha256: await sha256Hex(text), bytes: new TextEncoder().encode(text).length };
  }
  const combined = await sha256Hex(
    Object.keys(hashes)
      .sort()
      .map((n) => hashes[n].sha256)
      .join(""),
  );
  const manifest = {
    schema_version: spec.schema_version,
    compiler: COMPILER_NAME,
    compiler_version: COMPILER_VERSION,
    machine: spec.machine,
    spec_hash: graph.specHash,
    content_hash: combined,
    component_count: graph.componentOrder.length,
    capability_count: graph.topologicalOrder.length - graph.componentOrder.length,
    node_count: graph.topologicalOrder.length,
    control_requires: spec.control.requires,
    artifacts: hashes,
    generated_at: `${new Date().toISOString().slice(0, 19)}+00:00`,
    status: "generated",
    note: "Generated source only. A native binary exists only after scripts/build_qnx.sh succeeds.",
  };
  content["manifest.json"] = JSON.stringify(manifest, null, 2) + "\n";
  return content;
}

export async function compileMachine(yamlText: string): Promise<CompileResult> {
  const { spec, diagnostics } = parseSpec(yamlText);
  if (!spec) return { ok: false, diagnostics, artifacts: {} };

  const specHash = await sha256Hex(canonicalJson(spec));
  const graph = buildGraph(spec, specHash);
  const artifacts = await generateArtifacts(spec, graph);
  return { ok: true, spec, graph, diagnostics, artifacts, specHash };
}
