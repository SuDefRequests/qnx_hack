/**
 * The knowledge-graph layer: one machine's instantiated knowledge, written in an
 * ontology's vocabulary (ontology.ts).
 *
 * - parseKnowledgeGraph checks a machine document against the ontology: classes,
 *   domains and ranges, attribute types, SHACL-like shapes and structural rules.
 * - buildGraph derives, from the ontology's relation and action semantics, the
 *   deterministic evaluation plan and command law that every executor runs: the TS
 *   evaluator, the generated C++ on QNX, and CHRONOS.
 * - inferKnowledge computes the deterministic inferences shipped with the compiled
 *   artifacts: type closure, inverse relations, dependency closures, single-failure
 *   impact and fault-detection predictions.
 */
import { evaluate } from "./evaluate.ts";
import { lagTicks } from "./lag.ts";
import { ancestors, effectOf, failureModesFor, isA, ontologyRef, type Ontology } from "./ontology.ts";
import type {
  CapabilityDef,
  CommandLaw,
  ComponentDef,
  ControlDef,
  DegradedRule,
  Diagnostic,
  EntityDef,
  EvalRule,
  GraphEdge,
  GraphNode,
  MachineGraph,
  MachineSpec,
  ResourceDef,
  RuleGroup,
  Samples,
} from "./spec.ts";

const ID_RE = /^[a-z][a-z0-9_]*$/;
/** Wire and ABI limits (contracts/wire.md): component validity is a uint32 mask, nodes a uint64 mask. */
export const LIMITS = { maxComponents: 32, maxNodes: 64, maxSpeedMmS: 800 } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Annotations are only stored when present, so unannotated graphs keep their hash. */
function notesOf(notes: Record<string, string>): { annotations?: Record<string, string> } {
  return Object.keys(notes).length ? { annotations: Object.fromEntries(Object.entries(notes).sort(([a], [b]) => a.localeCompare(b))) } : {};
}

/** Deterministic topological order with lexicographic tie-breaking. `deps[n]` = what n depends on. */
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
      if (!children.has(parent) || !children.has(child)) continue;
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
  if (order.length !== nodes.length) return { order, cycle: nodes.filter((n) => !order.includes(n)) };
  return { order, cycle: null };
}

/** One dependency derived from a relation: `dependent` needs `input`. */
export interface Dependency {
  dependent: string;
  input: string;
  property: string;
  combine: "all" | "any";
}

/** Turns asserted relations into dependencies, following each property's `dependent` semantics. */
export function dependenciesOf(spec: MachineSpec, onto: Ontology): Dependency[] {
  const out: Dependency[] = [];
  for (const e of entitiesOf(spec)) {
    for (const [property, objects] of Object.entries(e.relations)) {
      const p = onto.properties[property];
      if (!p) continue;
      for (const o of objects) {
        out.push(
          p.dependent === "subject"
            ? { dependent: e.id, input: o, property, combine: p.combine }
            : { dependent: o, input: e.id, property, combine: p.combine },
        );
      }
    }
  }
  return out;
}

export function entitiesOf(spec: MachineSpec): EntityDef[] {
  return [...spec.components, ...spec.resources, ...spec.capabilities];
}

/** schema_version 1 documents (kind / all_of / any_of / fallback) are upgraded to the ontology form. */
function upgradeLegacy(raw: Record<string, unknown>, diagnostics: Diagnostic[]): Record<string, unknown> {
  const classOfKind: Record<string, string> = { sensor: "Sensor", actuator: "Actuator", power: "PowerSource", service: "Service" };
  const components: Record<string, unknown> = {};
  if (isRecord(raw.components)) {
    for (const [id, def] of Object.entries(raw.components)) {
      if (!isRecord(def)) {
        components[id] = def;
        continue;
      }
      const { kind, ...rest } = def;
      components[id] = { ...rest, class: typeof kind === "string" ? (classOfKind[kind] ?? kind) : kind };
    }
  }
  const capabilities: Record<string, unknown> = {};
  if (isRecord(raw.capabilities)) {
    for (const [id, def] of Object.entries(raw.capabilities)) {
      if (!isRecord(def)) {
        capabilities[id] = def;
        continue;
      }
      const { all_of, any_of, ...rest } = def;
      capabilities[id] = {
        ...rest,
        ...(all_of !== undefined ? { requires_all: all_of } : {}),
        ...(any_of !== undefined ? { requires_any: any_of } : {}),
      };
    }
  }
  let control: unknown = raw.control;
  if (isRecord(raw.control)) {
    const { fallback, ...rest } = raw.control;
    control = { ...rest, on_loss: fallback };
  }
  diagnostics.push({ severity: "info", path: "schema_version", message: "schema_version 1 was upgraded to the aion-core ontology form" });
  const { schema_version: _v, ...rest } = raw;
  return { ...rest, schema_version: 2, ontology: "aion-core@1", components, capabilities, control };
}

/**
 * Parses a machine document (YAML already converted to JS) into a typed knowledge
 * graph, validated against the ontology. Returns null when any error was reported.
 */
export function parseKnowledgeGraph(input: unknown, onto: Ontology, diagnostics: Diagnostic[]): MachineSpec | null {
  const err = (path: string, message: string) => diagnostics.push({ severity: "error", path, message });
  const warn = (path: string, message: string) => diagnostics.push({ severity: "warning", path, message });
  if (!isRecord(input)) {
    err("$", "specification must be a mapping");
    return null;
  }
  let raw = input;
  if (raw.schema_version === 1) raw = upgradeLegacy(raw, diagnostics);
  else if (raw.schema_version !== 2) err("schema_version", "must be 2 (1 is upgraded automatically)");

  for (const key of Object.keys(raw)) {
    if (!["schema_version", "ontology", "machine", "step_ms", "components", "resources", "capabilities", "control"].includes(key)) {
      err(`$.${key}`, `unknown field "${key}"`);
    }
  }
  if (raw.ontology !== ontologyRef(onto)) err("ontology", `must be "${ontologyRef(onto)}" (the ontology this compiler was given)`);
  const machine = typeof raw.machine === "string" ? raw.machine : "";
  if (!ID_RE.test(machine)) err("machine", "must be lowercase snake_case");
  const stepMs = raw.step_ms;
  if (typeof stepMs !== "number" || !Number.isInteger(stepMs) || stepMs < 1 || stepMs > 1000) err("step_ms", "must be an integer 1..1000");

  // ---- entities ------------------------------------------------------------
  const seen = new Map<string, string>();
  const classOf = new Map<string, string>();
  const readSection = (section: string, base: string, required: boolean, defaultClass: string | null) => {
    const value = raw[section];
    const out: { id: string; cls: string; attrs: Record<string, number>; relations: Record<string, string[]>; notes: Record<string, string> }[] = [];
    if (value === undefined && !required) return out;
    if (!isRecord(value)) {
      err(section, "must be a mapping");
      return out;
    }
    for (const [id, def] of Object.entries(value)) {
      const path = `${section}.${id}`;
      if (!ID_RE.test(id)) err(path, "identifier must be lowercase snake_case");
      if (seen.has(id)) err(path, `name is already used in ${seen.get(id)}`);
      seen.set(id, section);
      if (!isRecord(def)) {
        err(path, "must be a mapping");
        continue;
      }
      const cls = def.class === undefined && defaultClass ? defaultClass : def.class;
      if (typeof cls !== "string" || !onto.classes[cls]) {
        err(`${path}.class`, `must be an ontology class (${Object.keys(onto.classes).filter((c) => isA(onto, c, base) && !onto.classes[c].abstract).join(", ")})`);
        continue;
      }
      if (!isA(onto, cls, base)) err(`${path}.class`, `${cls} is not a ${base}`);
      if (onto.classes[cls].abstract) err(`${path}.class`, `${cls} is abstract; use one of its subclasses`);
      classOf.set(id, cls);
      const attrs: Record<string, number> = {};
      const relations: Record<string, string[]> = {};
      const notes: Record<string, string> = {};
      for (const [key, v] of Object.entries(def)) {
        if (key === "class") continue;
        const attr = onto.attributes[key];
        const prop = onto.properties[key];
        if (onto.annotations[key]) {
          if (typeof v !== "string" || v.length > 240) err(`${path}.${key}`, "must be text of at most 240 characters");
          else notes[key] = v;
        } else if (attr) {
          if (!isA(onto, cls, attr.domain)) err(`${path}.${key}`, `attribute ${key} applies to ${attr.domain}, not ${cls}`);
          if (typeof v !== "number" || !Number.isInteger(v) || v < attr.min || v > attr.max) {
            err(`${path}.${key}`, `must be an integer ${attr.min}..${attr.max}`);
          } else attrs[key] = v;
        } else if (prop) {
          if (!isA(onto, cls, prop.domain)) err(`${path}.${key}`, `relation ${key} applies to ${prop.domain}, not ${cls}`);
          if (!Array.isArray(v) || v.length === 0 || v.some((x) => typeof x !== "string")) {
            err(`${path}.${key}`, "must be a non-empty list of entity names");
            continue;
          }
          if (new Set(v).size !== v.length) err(`${path}.${key}`, "lists an entity twice");
          relations[key] = [...(v as string[])].sort();
        } else {
          err(`${path}.${key}`, `unknown field "${key}" (not an attribute or relation of the ontology)`);
        }
      }
      out.push({ id, cls, attrs, relations, notes });
    }
    return out;
  };
  const comps = readSection("components", "Component", true, null);
  const ress = readSection("resources", "Resource", false, null);
  const caps = readSection("capabilities", "Capability", true, "Capability");
  if (comps.length < 1 || comps.length > LIMITS.maxComponents) err("components", `must contain 1..${LIMITS.maxComponents} components`);
  if (caps.length < 1) err("capabilities", "must contain at least one capability");
  if (comps.length + ress.length + caps.length > LIMITS.maxNodes) err("$", `at most ${LIMITS.maxNodes} entities in total`);

  // Relation objects must exist and fall in the property's range.
  for (const e of [...comps, ...ress, ...caps]) {
    for (const [property, objects] of Object.entries(e.relations)) {
      const range = onto.properties[property].range;
      for (const o of objects) {
        const path = `${seen.get(e.id)}.${e.id}.${property}`;
        if (o === e.id) err(path, "an entity cannot relate to itself");
        else if (!classOf.has(o)) err(path, `unknown entity "${o}"`);
        else if (!isA(onto, classOf.get(o)!, range)) err(path, `${o} is a ${classOf.get(o)}, but ${property} needs a ${range}`);
      }
    }
  }

  // ---- control law ---------------------------------------------------------
  const isCapability = (name: unknown) => typeof name === "string" && caps.some((c) => c.id === name);
  let control: ControlDef = { requires: "", on_loss: "zero_velocity_target", max_speed_mm_s: 800, ipc_timeout_ms: 20, degraded: [] };
  const gateRule = onto.rules.control_gates_are_capabilities?.message ?? "must name a capability";
  if (!isRecord(raw.control)) err("control", "must be a mapping");
  else {
    const c = raw.control;
    for (const key of Object.keys(c)) {
      if (!["requires", "on_loss", "max_speed_mm_s", "ipc_timeout_ms", "degraded"].includes(key)) err(`control.${key}`, `unknown field "${key}"`);
    }
    if (!isCapability(c.requires)) err("control.requires", gateRule);
    const onLoss = c.on_loss;
    if (typeof onLoss !== "string" || onto.actions[onLoss]?.command !== "zero") {
      err("control.on_loss", `must be an ontology action that commands zero (${Object.values(onto.actions).filter((a) => a.command === "zero").map((a) => a.id).join(", ")})`);
    }
    const maxSpeed = c.max_speed_mm_s;
    if (typeof maxSpeed !== "number" || !Number.isInteger(maxSpeed) || maxSpeed < 1 || maxSpeed > LIMITS.maxSpeedMmS) {
      err("control.max_speed_mm_s", `must be an integer 1..${LIMITS.maxSpeedMmS}`);
    }
    const ipc = c.ipc_timeout_ms;
    if (typeof ipc !== "number" || !Number.isInteger(ipc) || ipc < 1 || ipc > 1000) err("control.ipc_timeout_ms", "must be an integer 1..1000");
    const degraded: DegradedRule[] = [];
    if (c.degraded !== undefined) {
      if (!Array.isArray(c.degraded)) err("control.degraded", "must be a list");
      else {
        c.degraded.forEach((d, i) => {
          const path = `control.degraded[${i}]`;
          if (!isRecord(d)) {
            err(path, "must be a mapping");
            return;
          }
          const action = typeof d.action === "string" ? onto.actions[d.action] : undefined;
          const usable = action && ((action.command === "cap" && action.parameter) || action.command === "zero");
          if (!action || !usable) {
            err(
              `${path}.action`,
              `must be an ontology action that caps the command or commands zero (${Object.values(onto.actions)
                .filter((a) => a.command === "cap" || a.command === "zero")
                .map((a) => a.id)
                .join(", ")})`,
            );
            return;
          }
          const allowed = ["when_lost", "action", ...(action.parameter ? [action.parameter] : [])];
          for (const key of Object.keys(d)) {
            if (!allowed.includes(key)) err(`${path}.${key}`, `unknown field "${key}"`);
          }
          if (!isCapability(d.when_lost)) err(`${path}.when_lost`, gateRule);
          if (d.when_lost === c.requires) err(`${path}.when_lost`, "the control gate already stops the machine when it is lost");
          // A zero action is a cap of 0: the lowest cap always wins, so it overrides every slow-down.
          let limit: unknown = 0;
          if (action.command === "cap") {
            limit = d[action.parameter!];
            if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 0 || limit > (typeof maxSpeed === "number" ? maxSpeed : 800)) {
              err(`${path}.${action.parameter}`, "must be an integer from 0 to max_speed_mm_s");
            }
          }
          degraded.push({ when_lost: String(d.when_lost), action: action.id, speed_limit_mm_s: typeof limit === "number" ? limit : 0 });
        });
      }
    }
    control = {
      requires: typeof c.requires === "string" ? c.requires : "",
      on_loss: typeof onLoss === "string" ? onLoss : "zero_velocity_target",
      max_speed_mm_s: typeof maxSpeed === "number" ? maxSpeed : 800,
      ipc_timeout_ms: typeof ipc === "number" ? ipc : 20,
      degraded,
    };
  }

  const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const spec: MachineSpec = {
    schema_version: 2,
    ontology: ontologyRef(onto),
    machine,
    step_ms: typeof stepMs === "number" ? stepMs : 20,
    components: comps
      .map(
        (c): ComponentDef => ({
          id: c.id,
          class: c.cls,
          kind: onto.classes[c.cls].category ?? "component",
          max_age_ticks: c.attrs.max_age_ticks ?? 0,
          relations: c.relations,
          ...notesOf(c.notes),
        }),
      )
      .sort(byId),
    resources: ress.map((r): ResourceDef => ({ id: r.id, class: r.cls, relations: r.relations, ...notesOf(r.notes) })).sort(byId),
    capabilities: caps.map((c): CapabilityDef => ({ id: c.id, class: c.cls, relations: c.relations, ...notesOf(c.notes) })).sort(byId),
    control,
  };

  // ---- shapes --------------------------------------------------------------
  const deps = dependenciesOf(spec, onto);
  const all = [...comps, ...ress, ...caps];
  for (const shape of Object.values(onto.shapes)) {
    for (const e of all) {
      if (!isA(onto, e.cls, shape.target)) continue;
      const path = shape.path;
      const count =
        path.kind === "inverse"
          ? all.filter((s) => (s.relations[path.property] ?? []).includes(e.id)).length
          : path.ids.reduce((n, p) => n + (e.relations[p]?.length ?? 0) + (e.attrs[p] !== undefined ? 1 : 0), 0);
      const tooFew = shape.minCount !== null && count < shape.minCount;
      const tooMany = shape.maxCount !== null && count > shape.maxCount;
      if (tooFew || tooMany) {
        diagnostics.push({ severity: shape.severity, path: `${seen.get(e.id)}.${e.id}`, message: `${shape.message} (shape ${shape.id})` });
      }
    }
  }

  // ---- structural rules ----------------------------------------------------
  const depMap: Record<string, string[]> = {};
  for (const d of deps) (depMap[d.dependent] ??= []).push(d.input);
  const { cycle } = topologicalOrder(all.map((e) => e.id), depMap);
  if (cycle && cycle.length) {
    const rule = onto.rules.acyclic_dependencies;
    diagnostics.push({ severity: rule?.severity ?? "error", path: "$", message: `${rule?.message ?? "dependencies must not form a cycle"}: ${cycle.join(", ")}` });
    // A cycle cannot be compiled, whatever severity the ontology gives the rule.
    if (rule && rule.severity !== "error") err("$", "cyclic dependencies cannot be compiled");
  }
  if (onto.rules.influences_control && control.requires) {
    const roots = [control.requires, ...control.degraded.map((d) => d.when_lost)];
    const upstream = new Set<string>(roots);
    const stack = [...roots];
    while (stack.length) {
      const n = stack.pop()!;
      for (const i of depMap[n] ?? []) if (!upstream.has(i)) {
        upstream.add(i);
        stack.push(i);
      }
    }
    for (const e of all) {
      if (!upstream.has(e.id)) {
        const r = onto.rules.influences_control;
        diagnostics.push({ severity: r.severity, path: `${seen.get(e.id)}.${e.id}`, message: r.message });
      }
    }
  }
  if (!onto.rules.influences_control) warn("$", "ontology has no influences_control rule; unused entities are not reported");

  if (diagnostics.some((d) => d.severity === "error")) return null;
  return spec;
}

/** Derives the node order, edges, evaluation plan and command law from the knowledge graph and ontology. */
export function buildGraph(
  spec: MachineSpec,
  onto: Ontology,
  specHash: string,
  ontologyInfo: { ref: string; version: string; hash: string },
): MachineGraph {
  const deps = dependenciesOf(spec, onto);
  const componentOrder = spec.components.map((c) => c.id).sort();
  const resourceOrder = spec.resources.map((r) => r.id).sort();
  const entities = entitiesOf(spec);
  const depMap: Record<string, string[]> = {};
  for (const d of deps) (depMap[d.dependent] ??= []).push(d.input);
  const { order } = topologicalOrder(entities.map((e) => e.id).sort(), depMap);
  const capIds = new Set(spec.capabilities.map((c) => c.id));
  const capabilityOrder = order.filter((n) => capIds.has(n));

  const nodeOrder = [...componentOrder, ...resourceOrder, ...capabilityOrder];
  const nodes: GraphNode[] = nodeOrder.map((id, index) => {
    const comp = spec.components.find((c) => c.id === id);
    const entity = entities.find((e) => e.id === id)!;
    return {
      id,
      label: id,
      kind: comp ? "component" : capIds.has(id) ? "capability" : "resource",
      index,
      classes: ancestors(onto, entity.class),
      ...(comp ? { componentKind: comp.kind, maxAgeTicks: comp.max_age_ticks } : {}),
    };
  });

  const rank = new Map(order.map((id, i) => [id, i]));
  const edges: GraphEdge[] = [...deps]
    .sort((a, b) => rank.get(a.dependent)! - rank.get(b.dependent)! || a.property.localeCompare(b.property) || a.input.localeCompare(b.input))
    .map((d) => ({ id: `${d.input}->${d.dependent}:${d.property}`, source: d.input, target: d.dependent, relation: d.property, combine: d.combine }));

  const plan: EvalRule[] = order.map((id) => {
    const entity = entities.find((e) => e.id === id)!;
    const groups = new Map<string, RuleGroup>();
    for (const d of deps.filter((x) => x.dependent === id)) {
      const g = groups.get(d.property) ?? { property: d.property, combine: d.combine, inputs: [] };
      g.inputs.push(d.input);
      groups.set(d.property, g);
    }
    return {
      node: id,
      observed: onto.classes[entity.class].monitoring === "observed",
      groups: [...groups.values()].sort((a, b) => a.property.localeCompare(b.property)).map((g) => ({ ...g, inputs: g.inputs.sort() })),
    };
  });

  const law: CommandLaw = {
    gate: spec.control.requires,
    maxSpeedMmS: spec.control.max_speed_mm_s,
    nominalReason: onto.actions.nominal.reason,
    onLoss: { action: spec.control.on_loss, reason: onto.actions[spec.control.on_loss].reason },
    degraded: spec.control.degraded.map((d) => ({
      whenLost: d.when_lost,
      action: d.action,
      reason: onto.actions[d.action].reason,
      limitMmS: onto.actions[d.action].command === "zero" ? 0 : d.speed_limit_mm_s,
      zero: onto.actions[d.action].command === "zero",
    })),
    reasons: Object.fromEntries(Object.values(onto.actions).map((a) => [a.reason, a.id])),
  };

  return { nodes, edges, componentOrder, resourceOrder, capabilityOrder, topologicalOrder: order, plan, law, specHash, ontology: ontologyInfo };
}

export interface Triple {
  s: string;
  p: string;
  o: string;
  /** true for triples the ontology implies (inverse relations), false for asserted ones. */
  inferred: boolean;
}

export interface SingleFailureImpact {
  component: string;
  /** Every node that is lost when this component alone is unavailable, in node order. */
  lost: string[];
  /** Ontology action the control law takes, at full proposed speed. */
  action: string;
  targetMmS: number;
}

export interface DetectionPrediction {
  component: string;
  failureMode: string;
  effect: string;
  /**
   * Ticks from fault start to the first tick the component is unavailable; null when
   * the effect is never detected (a lag that stays within max_age_ticks at the
   * default delay and jitter).
   */
  detectionTicks: number | null;
}

export interface Inference {
  /** Entity -> class closure (rdf:type inference over subclass_of). */
  types: Record<string, string[]>;
  triples: Triple[];
  /** Entity -> everything it depends on, transitively. */
  upstream: Record<string, string[]>;
  /** Entity -> everything that depends on it, transitively (what its loss can affect). */
  downstream: Record<string, string[]>;
  singleFailures: SingleFailureImpact[];
  detection: DetectionPrediction[];
}

/** Deterministic inference over the knowledge graph; no reasoner, no search. */
export function inferKnowledge(spec: MachineSpec, graph: MachineGraph, onto: Ontology): Inference {
  const entities = entitiesOf(spec);
  const types = Object.fromEntries(entities.map((e) => [e.id, ancestors(onto, e.class)]));

  const triples: Triple[] = [];
  for (const e of entities) {
    for (const [p, objects] of Object.entries(e.relations)) {
      for (const o of objects) {
        triples.push({ s: e.id, p, o, inferred: false });
        const inv = onto.properties[p]?.inverse;
        if (inv) triples.push({ s: o, p: inv, o: e.id, inferred: true });
      }
    }
  }
  triples.sort((a, b) => Number(a.inferred) - Number(b.inferred) || a.s.localeCompare(b.s) || a.p.localeCompare(b.p) || a.o.localeCompare(b.o));

  const inputs = new Map(graph.plan.map((r) => [r.node, r.groups.flatMap((g) => g.inputs)]));
  const upstream: Record<string, string[]> = {};
  for (const r of graph.plan) {
    const set = new Set<string>();
    for (const i of inputs.get(r.node) ?? []) {
      set.add(i);
      for (const u of upstream[i] ?? []) set.add(u);
    }
    upstream[r.node] = graph.topologicalOrder.filter((n) => set.has(n));
  }
  const downstream: Record<string, string[]> = Object.fromEntries(
    graph.topologicalOrder.map((n) => [n, graph.topologicalOrder.filter((m) => upstream[m].includes(n))]),
  );

  const T = 1000;
  const fresh = (): Samples => Object.fromEntries(graph.componentOrder.map((id) => [id, { valid: true, lastTick: T, source: "live" as const }]));
  const nodeOrder = graph.nodes.map((n) => n.id);
  const singleFailures = graph.componentOrder.map((component): SingleFailureImpact => {
    const s = fresh();
    s[component] = { valid: false, lastTick: T, source: "invalid" };
    const ev = evaluate(spec, graph, s, T, spec.control.max_speed_mm_s);
    return { component, lost: nodeOrder.filter((n) => !ev.ok[n]), action: ev.action, targetMmS: ev.targetMmS };
  });

  const detection: DetectionPrediction[] = [];
  for (const c of spec.components) {
    for (const mode of failureModesFor(onto, c.class)) {
      const effect = effectOf(onto, mode)!;
      detection.push({
        component: c.id,
        failureMode: mode,
        effect: onto.failureModes[mode].effect,
        detectionTicks:
          effect.detection === "immediate"
            ? 0
            : effect.detection === "after_max_age"
              ? c.max_age_ticks
              : firstLagBeyond(c.max_age_ticks),
      });
    }
  }

  return { types, triples, upstream, downstream, singleFailures, detection };
}

/** First tick, from fault start, where a default lag exceeds max_age (null if never within 1000 ticks). */
function firstLagBeyond(maxAge: number): number | null {
  for (let k = 0; k < 1000; k += 1) if (lagTicks({}, k) > maxAge) return k;
  return null;
}

/** RDF-compatible JSON-LD rendering of one machine's knowledge graph. */
export function knowledgeToJsonLd(spec: MachineSpec, onto: Ontology, specHash: string): Record<string, unknown> {
  const m = (id: string) => ({ "@id": `m:${id}` });
  const graph: Record<string, unknown>[] = entitiesOf(spec).map((e) => {
    const comp = spec.components.find((c) => c.id === e.id);
    return {
      "@id": `m:${e.id}`,
      "@type": `aion:${e.class}`,
      ...(comp ? { "aion:max_age_ticks": comp.max_age_ticks } : {}),
      ...Object.fromEntries(Object.entries(e.annotations ?? {}).map(([k, v]) => [`aion:${k}`, v])),
      ...Object.fromEntries(Object.entries(e.relations).map(([p, objects]) => [`aion:${p}`, objects.map(m)])),
    };
  });
  graph.push({
    "@id": "m:control",
    "@type": "aion:ControlLaw",
    "aion:gate": m(spec.control.requires),
    "aion:onLoss": { "@id": `aion:${spec.control.on_loss}` },
    "aion:maxSpeedMmS": spec.control.max_speed_mm_s,
    "aion:ipcTimeoutMs": spec.control.ipc_timeout_ms,
    "aion:degraded": spec.control.degraded.map((d) => ({
      "aion:whenLost": m(d.when_lost),
      "aion:action": { "@id": `aion:${d.action}` },
      "aion:speed_limit_mm_s": d.speed_limit_mm_s,
    })),
  });
  return {
    "@context": { aion: onto.namespace, m: `urn:aion:machine:${spec.machine}:` },
    "@id": `urn:aion:machine:${spec.machine}`,
    "aion:conformsTo": { "@id": onto.namespace.replace(/:$/, "") },
    "aion:ontologyVersion": onto.version,
    "aion:specHash": specHash,
    "aion:stepMs": spec.step_ms,
    "@graph": graph,
  };
}
