/**
 * The ontology layer: the formal vocabulary and relationship semantics that every
 * machine knowledge graph is written in (see ontology/aion-core.yaml).
 *
 * This module only knows about the vocabulary. A specific machine is a knowledge
 * graph (knowledge.ts), MORPHEUS turns that graph into executable artifacts
 * (compile.ts), and CHRONOS explains recorded runs with it (chronos.ts).
 */
import YAML from "yaml";
import { CORE_ONTOLOGY_YAML } from "./ontology-core.ts";
import type { Diagnostic } from "./spec.ts";

export type Monitoring = "observed" | "derived";
export type Combine = "all" | "any";
export type Dependent = "subject" | "object";
export type SampleEffect = "frozen" | "invalid" | "lagged";
export type Detection = "after_max_age" | "immediate" | "when_lag_exceeds_max_age";
export type CommandKind = "pass" | "zero" | "cap";
export type Severity = "error" | "warning";

export interface OntologyClass {
  id: string;
  iri: string;
  subclassOf: string | null;
  abstract: boolean;
  /** Own or inherited: "observed" (samples) or "derived" (computed from relations). */
  monitoring: Monitoring | null;
  /** Own or inherited display category (sensor, actuator, power, service). */
  category: string | null;
  comment: string;
}

export interface OntologyProperty {
  id: string;
  iri: string;
  domain: string;
  range: string;
  /** Whose availability the relation constrains. */
  dependent: Dependent;
  /** How the dependencies of this relation combine for one dependent entity. */
  combine: Combine;
  inverse: string | null;
  comment: string;
}

export interface OntologyAttribute {
  id: string;
  iri: string;
  domain: string;
  datatype: "integer";
  min: number;
  max: number;
  comment: string;
}

export interface OntologyEffect {
  id: string;
  sample: SampleEffect;
  detection: Detection;
}

export interface OntologyFailureMode {
  id: string;
  iri: string;
  appliesTo: string[];
  effect: string;
  comment: string;
}

export interface OntologyAction {
  id: string;
  iri: string;
  reason: number;
  command: CommandKind;
  parameter: string | null;
  comment: string;
}

export type ShapePath = { kind: "forward"; ids: string[] } | { kind: "inverse"; property: string };

export interface OntologyShape {
  id: string;
  target: string;
  path: ShapePath;
  minCount: number | null;
  maxCount: number | null;
  severity: Severity;
  message: string;
}

/** A free-text annotation entities may carry (rdfs:label, rdfs:comment); never compiled. */
export interface OntologyAnnotation {
  id: string;
  iri: string;
}

export interface OntologyRule {
  id: string;
  severity: Severity;
  message: string;
}

export interface Ontology {
  id: string;
  version: string;
  namespace: string;
  classes: Record<string, OntologyClass>;
  properties: Record<string, OntologyProperty>;
  attributes: Record<string, OntologyAttribute>;
  effects: Record<string, OntologyEffect>;
  failureModes: Record<string, OntologyFailureMode>;
  actions: Record<string, OntologyAction>;
  shapes: Record<string, OntologyShape>;
  rules: Record<string, OntologyRule>;
  annotations: Record<string, OntologyAnnotation>;
}

/** Structural rules the validator implements; an ontology may enable any of them. */
export const KNOWN_RULES = ["acyclic_dependencies", "control_gates_are_capabilities", "influences_control"] as const;

const NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/;
const VERSION_RE = /^\d+\.\d+\.\d+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses and validates an ontology document. Never throws. */
export function parseOntology(yamlText: string): { ontology: Ontology | null; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const err = (path: string, message: string) => diagnostics.push({ severity: "error", path, message });

  let raw: unknown;
  try {
    const doc = YAML.parseDocument(yamlText, { uniqueKeys: true });
    if (doc.errors.length) {
      for (const e of doc.errors) err("$", `YAML: ${e.message.split("\n")[0]}`);
      return { ontology: null, diagnostics };
    }
    raw = doc.toJS();
  } catch (e) {
    err("$", `YAML error: ${(e as Error).message}`);
    return { ontology: null, diagnostics };
  }
  if (!isRecord(raw)) {
    err("$", "ontology must be a mapping");
    return { ontology: null, diagnostics };
  }

  const keys = (value: Record<string, unknown>, allowed: string[], path: string) => {
    for (const k of Object.keys(value)) if (!allowed.includes(k)) err(`${path}.${k}`, `unknown field "${k}"`);
  };
  const section = (name: string): [string, Record<string, unknown>][] => {
    const value = raw[name];
    if (value === undefined) return [];
    if (!isRecord(value)) {
      err(name, "must be a mapping");
      return [];
    }
    const out: [string, Record<string, unknown>][] = [];
    for (const [id, def] of Object.entries(value)) {
      if (!NAME_RE.test(id)) err(`${name}.${id}`, "name must start with a letter and use letters, digits or _");
      if (!isRecord(def)) {
        err(`${name}.${id}`, "must be a mapping");
        continue;
      }
      out.push([id, def]);
    }
    return out;
  };
  const str = (v: unknown, path: string, required = true): string => {
    if (typeof v === "string" && v.length > 0) return v;
    if (v === undefined && !required) return "";
    err(path, "must be a non-empty string");
    return "";
  };
  const oneOf = <T extends string>(v: unknown, options: readonly T[], path: string): T => {
    if (typeof v === "string" && (options as readonly string[]).includes(v)) return v as T;
    err(path, `must be one of ${options.join(", ")}`);
    return options[0];
  };

  keys(
    raw,
    ["ontology", "version", "namespace", "classes", "properties", "attributes", "annotations", "effects", "failure_modes", "actions", "shapes", "rules"],
    "$",
  );
  const id = str(raw.ontology, "ontology");
  const version = str(raw.version, "version");
  if (version && !VERSION_RE.test(version)) err("version", "must be MAJOR.MINOR.PATCH");
  const namespace = str(raw.namespace, "namespace");
  const iri = (name: string) => `${namespace}${name}`;

  // Classes and their hierarchy.
  const classes: Record<string, OntologyClass> = {};
  for (const [cid, def] of section("classes")) {
    const path = `classes.${cid}`;
    keys(def, ["subclass_of", "abstract", "monitoring", "category", "comment"], path);
    if (def.abstract !== undefined && typeof def.abstract !== "boolean") err(`${path}.abstract`, "must be true or false");
    classes[cid] = {
      id: cid,
      iri: iri(cid),
      subclassOf: def.subclass_of === undefined ? null : str(def.subclass_of, `${path}.subclass_of`),
      abstract: def.abstract === true,
      monitoring: def.monitoring === undefined ? null : oneOf(def.monitoring, ["observed", "derived"] as const, `${path}.monitoring`),
      category: def.category === undefined ? null : str(def.category, `${path}.category`),
      comment: str(def.comment, `${path}.comment`, false),
    };
  }
  if (Object.keys(classes).length === 0) err("classes", "at least one class is required");
  for (const c of Object.values(classes)) {
    if (c.subclassOf !== null && !classes[c.subclassOf]) err(`classes.${c.id}.subclass_of`, `unknown class "${c.subclassOf}"`);
  }
  // The hierarchy must be a forest: walking up from any class terminates.
  for (const c of Object.values(classes)) {
    const seen = new Set<string>();
    for (let cur: OntologyClass | undefined = c; cur; cur = cur.subclassOf ? classes[cur.subclassOf] : undefined) {
      if (seen.has(cur.id)) {
        err(`classes.${c.id}`, "class hierarchy has a cycle");
        break;
      }
      seen.add(cur.id);
    }
  }
  const classOk = (name: string, path: string) => {
    if (!classes[name]) err(path, `unknown class "${name}"`);
  };

  // Relations.
  const properties: Record<string, OntologyProperty> = {};
  for (const [pid, def] of section("properties")) {
    const path = `properties.${pid}`;
    keys(def, ["domain", "range", "dependent", "combine", "inverse", "comment"], path);
    const p: OntologyProperty = {
      id: pid,
      iri: iri(pid),
      domain: str(def.domain, `${path}.domain`),
      range: str(def.range, `${path}.range`),
      dependent: oneOf(def.dependent, ["subject", "object"] as const, `${path}.dependent`),
      combine: oneOf(def.combine, ["all", "any"] as const, `${path}.combine`),
      inverse: def.inverse === undefined ? null : str(def.inverse, `${path}.inverse`),
      comment: str(def.comment, `${path}.comment`, false),
    };
    classOk(p.domain, `${path}.domain`);
    classOk(p.range, `${path}.range`);
    properties[pid] = p;
  }

  const attributes: Record<string, OntologyAttribute> = {};
  for (const [aid, def] of section("attributes")) {
    const path = `attributes.${aid}`;
    keys(def, ["domain", "datatype", "min", "max", "comment"], path);
    const min = def.min, max = def.max;
    if (!Number.isInteger(min) || !Number.isInteger(max) || (min as number) > (max as number)) {
      err(path, "min and max must be integers with min <= max");
    }
    attributes[aid] = {
      id: aid,
      iri: iri(aid),
      domain: str(def.domain, `${path}.domain`),
      datatype: oneOf(def.datatype, ["integer"] as const, `${path}.datatype`),
      min: typeof min === "number" ? min : 0,
      max: typeof max === "number" ? max : 0,
      comment: str(def.comment, `${path}.comment`, false),
    };
    classOk(attributes[aid].domain, `${path}.domain`);
  }

  // Every term name is unique across relations, inverses and attributes.
  const terms = new Map<string, string>();
  const claim = (name: string, path: string) => {
    if (classes[name] || terms.has(name)) err(path, `name "${name}" is already used by ${terms.get(name) ?? "a class"}`);
    else terms.set(name, path);
  };
  for (const p of Object.values(properties)) {
    claim(p.id, `properties.${p.id}`);
    if (p.inverse) claim(p.inverse, `properties.${p.id}.inverse`);
  }
  for (const a of Object.values(attributes)) claim(a.id, `attributes.${a.id}`);

  const effects: Record<string, OntologyEffect> = {};
  for (const [eid, def] of section("effects")) {
    const path = `effects.${eid}`;
    keys(def, ["sample", "detection"], path);
    effects[eid] = {
      id: eid,
      sample: oneOf(def.sample, ["frozen", "invalid", "lagged"] as const, `${path}.sample`),
      detection: oneOf(def.detection, ["after_max_age", "immediate", "when_lag_exceeds_max_age"] as const, `${path}.detection`),
    };
  }

  const failureModes: Record<string, OntologyFailureMode> = {};
  for (const [fid, def] of section("failure_modes")) {
    const path = `failure_modes.${fid}`;
    keys(def, ["applies_to", "effect", "comment"], path);
    const appliesTo = Array.isArray(def.applies_to) ? def.applies_to.map((c, i) => str(c, `${path}.applies_to[${i}]`)) : [];
    if (appliesTo.length === 0) err(`${path}.applies_to`, "must be a non-empty list of classes");
    for (const c of appliesTo) classOk(c, `${path}.applies_to`);
    const effect = str(def.effect, `${path}.effect`);
    if (effect && !effects[effect]) err(`${path}.effect`, `unknown effect "${effect}"`);
    failureModes[fid] = { id: fid, iri: iri(fid), appliesTo, effect, comment: str(def.comment, `${path}.comment`, false) };
  }

  const actions: Record<string, OntologyAction> = {};
  const reasons = new Set<number>();
  for (const [aid, def] of section("actions")) {
    const path = `actions.${aid}`;
    keys(def, ["reason", "command", "parameter", "comment"], path);
    const reason = def.reason;
    if (!Number.isInteger(reason) || (reason as number) < 0 || (reason as number) > 15) err(`${path}.reason`, "must be an integer 0..15");
    else if (reasons.has(reason as number)) err(`${path}.reason`, `reason ${reason} is used twice`);
    else reasons.add(reason as number);
    const command = oneOf(def.command, ["pass", "zero", "cap"] as const, `${path}.command`);
    const parameter = def.parameter === undefined ? null : str(def.parameter, `${path}.parameter`);
    if (command === "cap" && !parameter) err(`${path}.parameter`, "a cap action needs a parameter name");
    actions[aid] = { id: aid, iri: iri(aid), reason: typeof reason === "number" ? reason : 0, command, parameter, comment: str(def.comment, `${path}.comment`, false) };
  }
  if (!actions.nominal || actions.nominal.reason !== 0 || actions.nominal.command !== "pass") {
    err("actions.nominal", "an action named nominal with reason 0 and command pass is required");
  }

  const shapes: Record<string, OntologyShape> = {};
  for (const [sid, def] of section("shapes")) {
    const path = `shapes.${sid}`;
    keys(def, ["target", "path", "min_count", "max_count", "severity", "message"], path);
    const target = str(def.target, `${path}.target`);
    classOk(target, `${path}.target`);
    let shapePath: ShapePath = { kind: "forward", ids: [] };
    if (typeof def.path === "string") shapePath = { kind: "forward", ids: [def.path] };
    else if (Array.isArray(def.path)) shapePath = { kind: "forward", ids: def.path.map((p, i) => str(p, `${path}.path[${i}]`)) };
    else if (isRecord(def.path) && typeof def.path.inverse === "string") shapePath = { kind: "inverse", property: def.path.inverse };
    else err(`${path}.path`, "must be a property or attribute name, a list of them, or {inverse: property}");
    const known = (name: string) => !!properties[name] || !!attributes[name];
    if (shapePath.kind === "forward") for (const p of shapePath.ids) if (!known(p)) err(`${path}.path`, `unknown property or attribute "${p}"`);
    if (shapePath.kind === "inverse" && !properties[shapePath.property]) err(`${path}.path`, `unknown property "${shapePath.property}"`);
    const count = (v: unknown, key: string) => {
      if (v === undefined) return null;
      if (!Number.isInteger(v) || (v as number) < 0) {
        err(`${path}.${key}`, "must be a non-negative integer");
        return null;
      }
      return v as number;
    };
    const minCount = count(def.min_count, "min_count");
    const maxCount = count(def.max_count, "max_count");
    if (minCount === null && maxCount === null) err(path, "needs min_count or max_count");
    shapes[sid] = {
      id: sid,
      target,
      path: shapePath,
      minCount,
      maxCount,
      severity: oneOf(def.severity, ["error", "warning"] as const, `${path}.severity`),
      message: str(def.message, `${path}.message`),
    };
  }

  const annotations: Record<string, OntologyAnnotation> = {};
  for (const [nid, def] of section("annotations")) {
    const path = `annotations.${nid}`;
    keys(def, ["iri"], path);
    annotations[nid] = { id: nid, iri: str(def.iri, `${path}.iri`) };
    claim(nid, path);
  }

  const rules: Record<string, OntologyRule> = {};
  for (const [rid, def] of section("rules")) {
    const path = `rules.${rid}`;
    keys(def, ["severity", "message"], path);
    if (!(KNOWN_RULES as readonly string[]).includes(rid)) err(path, `unknown structural rule (known: ${KNOWN_RULES.join(", ")})`);
    rules[rid] = { id: rid, severity: oneOf(def.severity, ["error", "warning"] as const, `${path}.severity`), message: str(def.message, `${path}.message`) };
  }

  if (diagnostics.some((d) => d.severity === "error")) return { ontology: null, diagnostics };

  // Resolve inherited monitoring and category.
  for (const c of Object.values(classes)) {
    for (let cur: OntologyClass | undefined = c; cur; cur = cur.subclassOf ? classes[cur.subclassOf] : undefined) {
      if (c.monitoring === null && cur.monitoring !== null) c.monitoring = cur.monitoring;
      if (c.category === null && cur.category !== null) c.category = cur.category;
    }
  }

  return {
    ontology: { id, version, namespace, classes, properties, attributes, effects, failureModes, actions, shapes, rules, annotations },
    diagnostics,
  };
}

function loadCore(): Ontology {
  const { ontology, diagnostics } = parseOntology(CORE_ONTOLOGY_YAML);
  if (!ontology) throw new Error(`aion-core ontology is invalid: ${diagnostics.map((d) => `${d.path}: ${d.message}`).join("; ")}`);
  return ontology;
}

/** The built-in aion-core ontology (ontology/aion-core.yaml). */
export const CORE_ONTOLOGY: Ontology = loadCore();

/** "aion-core@1": the reference a knowledge graph uses (major version only). */
export function ontologyRef(o: Ontology): string {
  return `${o.id}@${o.version.split(".")[0]}`;
}

/** The class and all its superclasses, most specific first. */
export function ancestors(o: Ontology, cls: string): string[] {
  const out: string[] = [];
  let cur: OntologyClass | undefined = o.classes[cls];
  while (cur && !out.includes(cur.id)) {
    out.push(cur.id);
    cur = cur.subclassOf ? o.classes[cur.subclassOf] : undefined;
  }
  return out;
}

export function isA(o: Ontology, cls: string, superclass: string): boolean {
  return ancestors(o, cls).includes(superclass);
}

/** Failure modes that may be injected into an entity of this class. */
export function failureModesFor(o: Ontology, cls: string): string[] {
  return Object.values(o.failureModes)
    .filter((f) => f.appliesTo.some((c) => isA(o, cls, c)))
    .map((f) => f.id);
}

/** The observation effect of a failure mode, or null for an unknown mode. */
export function effectOf(o: Ontology, failureMode: string): OntologyEffect | null {
  const f = o.failureModes[failureMode];
  return f ? (o.effects[f.effect] ?? null) : null;
}

/** OWL/SHACL-compatible JSON-LD rendering of the ontology. */
export function ontologyToJsonLd(o: Ontology): Record<string, unknown> {
  const ref = (name: string) => ({ "@id": `aion:${name}` });
  const graph: Record<string, unknown>[] = [];
  for (const c of Object.values(o.classes)) {
    graph.push({
      "@id": `aion:${c.id}`,
      "@type": "owl:Class",
      ...(c.subclassOf ? { "rdfs:subClassOf": ref(c.subclassOf) } : {}),
      ...(c.comment ? { "rdfs:comment": c.comment } : {}),
      ...(c.abstract ? { "aion:abstract": true } : {}),
      ...(c.monitoring ? { "aion:monitoring": c.monitoring } : {}),
      ...(c.category ? { "aion:category": c.category } : {}),
    });
  }
  for (const p of Object.values(o.properties)) {
    graph.push({
      "@id": `aion:${p.id}`,
      "@type": "owl:ObjectProperty",
      "rdfs:domain": ref(p.domain),
      "rdfs:range": ref(p.range),
      "aion:dependent": p.dependent,
      "aion:combine": p.combine,
      ...(p.inverse ? { "owl:inverseOf": ref(p.inverse) } : {}),
      ...(p.comment ? { "rdfs:comment": p.comment } : {}),
    });
    if (p.inverse) graph.push({ "@id": `aion:${p.inverse}`, "@type": "owl:ObjectProperty", "owl:inverseOf": ref(p.id) });
  }
  for (const a of Object.values(o.attributes)) {
    graph.push({
      "@id": `aion:${a.id}`,
      "@type": "owl:DatatypeProperty",
      "rdfs:domain": ref(a.domain),
      "rdfs:range": { "@id": "xsd:integer" },
      "aion:min": a.min,
      "aion:max": a.max,
      ...(a.comment ? { "rdfs:comment": a.comment } : {}),
    });
  }
  for (const n of Object.values(o.annotations)) {
    graph.push({ "@id": `aion:${n.id}`, "@type": "owl:AnnotationProperty", "rdfs:subPropertyOf": { "@id": n.iri } });
  }
  for (const e of Object.values(o.effects)) {
    graph.push({ "@id": `aion:${e.id}`, "@type": "aion:ObservationEffect", "aion:sample": e.sample, "aion:detection": e.detection });
  }
  for (const f of Object.values(o.failureModes)) {
    graph.push({
      "@id": `aion:${f.id}`,
      "@type": "aion:FailureMode",
      "aion:appliesTo": f.appliesTo.map(ref),
      "aion:effect": ref(f.effect),
      ...(f.comment ? { "rdfs:comment": f.comment } : {}),
    });
  }
  for (const a of Object.values(o.actions)) {
    graph.push({
      "@id": `aion:${a.id}`,
      "@type": "aion:FallbackAction",
      "aion:reason": a.reason,
      "aion:command": a.command,
      ...(a.parameter ? { "aion:parameter": a.parameter } : {}),
      ...(a.comment ? { "rdfs:comment": a.comment } : {}),
    });
  }
  for (const s of Object.values(o.shapes)) {
    const path =
      s.path.kind === "inverse"
        ? { "sh:inversePath": ref(s.path.property) }
        : s.path.ids.length === 1
          ? ref(s.path.ids[0])
          : { "sh:alternativePath": { "@list": s.path.ids.map(ref) } };
    graph.push({
      "@id": `aion:shape_${s.id}`,
      "@type": "sh:NodeShape",
      "sh:targetClass": ref(s.target),
      "sh:property": {
        "sh:path": path,
        ...(s.minCount !== null ? { "sh:minCount": s.minCount } : {}),
        ...(s.maxCount !== null ? { "sh:maxCount": s.maxCount } : {}),
      },
      "sh:severity": { "@id": s.severity === "error" ? "sh:Violation" : "sh:Warning" },
      "sh:message": s.message,
    });
  }
  for (const r of Object.values(o.rules)) {
    graph.push({
      "@id": `aion:rule_${r.id}`,
      "@type": "aion:StructuralRule",
      "sh:severity": { "@id": r.severity === "error" ? "sh:Violation" : "sh:Warning" },
      "sh:message": r.message,
    });
  }
  return {
    "@context": {
      aion: o.namespace,
      owl: "http://www.w3.org/2002/07/owl#",
      rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
      rdfs: "http://www.w3.org/2000/01/rdf-schema#",
      sh: "http://www.w3.org/ns/shacl#",
      xsd: "http://www.w3.org/2001/XMLSchema#",
    },
    "@id": o.namespace.replace(/:$/, ""),
    "@type": "owl:Ontology",
    "owl:versionInfo": o.version,
    "@graph": graph,
  };
}
