/**
 * CHRONOS: the temporal knowledge graph of a recorded run.
 *
 * It combines what was recorded (the availability mask the policy returned each
 * tick, the commands, the fault schedule) with the ontology semantics compiled into
 * the evaluation plan, to answer:
 *   - what held when: availability, fault and command intervals;
 *   - why something was lost: causal links labelled with the ontology relation that
 *     propagated the failure, back to the root faults;
 *   - what a failure affects: downstream impact, per the knowledge graph;
 *   - what would have happened otherwise: minimal repairs, checked against the plan,
 *     and counterfactual forks that any policy backend (QNX or host model) can execute.
 */
import { commandFor, evaluatePlan, lossCauses } from "./evaluate.ts";
import { CORE_ONTOLOGY, effectOf, type Ontology } from "./ontology.ts";
import { decodeMask } from "./policy.ts";
import { checkpointAtOrBefore, sampleFor } from "./sim.ts";
import type { FaultWindow, MachineGraph, MachineRun, MachineSpec, NodeKind, Samples } from "./spec.ts";

export interface StateInterval {
  node: string;
  kind: NodeKind;
  /** null: no accepted policy reply on these ticks, so the state is unknown. */
  available: boolean | null;
  from: number;
  /** Exclusive. */
  to: number;
}

export interface FaultInterval {
  index: number;
  node: string;
  failureMode: string;
  /** Ontology observation effect of the failure mode (freeze_sample, invalidate_sample). */
  effect: string | null;
  from: number;
  to: number;
}

export interface CommandInterval {
  /** Ontology action in force ("nominal", "zero_velocity_target", "speed_limit"), or "no_reply". */
  action: string;
  reason: number | null;
  from: number;
  to: number;
}

/** "effect was lost at tick because cause was lost, via relation". */
export interface CausalLink {
  node: string;
  tick: number;
  cause: { kind: "node"; node: string; since: number } | { kind: "fault"; fault: number } | { kind: "sample"; reason: string };
  /** Ontology relation (requires_all, consumes, provides, ...) or the observation that explains the loss. */
  relation: string;
  combine: "all" | "any" | null;
}

export interface TemporalKnowledgeGraph {
  runId: string;
  specHash: string;
  ontology: MachineGraph["ontology"];
  firstTick: number;
  lastTick: number;
  states: StateInterval[];
  faults: FaultInterval[];
  commands: CommandInterval[];
  links: CausalLink[];
}

/** Builds the temporal knowledge graph of a run from its recorded outputs. */
export function buildTemporalGraph(run: MachineRun, graph: MachineGraph, onto: Ontology = CORE_ONTOLOGY): TemporalKnowledgeGraph {
  const ticks = run.outputs.map((o) => o.tick);
  const firstTick = ticks[0] ?? 0;
  const lastTick = ticks.length ? ticks[ticks.length - 1] : firstTick;
  const okAt = run.outputs.map((o) => (o.transportStatus === "OK" && o.availableMask !== null ? decodeMask(graph, BigInt(o.availableMask)) : null));

  const states: StateInterval[] = [];
  for (const n of graph.nodes) {
    let cur: StateInterval | null = null;
    run.outputs.forEach((o, i) => {
      const v = okAt[i] ? okAt[i]![n.id] : null;
      if (cur && cur.available === v) cur.to = o.tick + 1;
      else {
        if (cur) states.push(cur);
        cur = { node: n.id, kind: n.kind, available: v, from: o.tick, to: o.tick + 1 };
      }
    });
    if (cur) states.push(cur);
  }

  const faults: FaultInterval[] = run.meta.faults.map((f, index) => ({
    index,
    node: f.node,
    failureMode: f.kind,
    effect: onto.failureModes[f.kind]?.effect ?? null,
    from: f.startTick,
    to: f.endTick,
  }));

  const commands: CommandInterval[] = [];
  for (const o of run.outputs) {
    const action = o.transportStatus === "OK" && o.reason !== null ? (graph.law.reasons[o.reason] ?? `reason_${o.reason}`) : "no_reply";
    const last = commands[commands.length - 1];
    if (last && last.action === action) last.to = o.tick + 1;
    else commands.push({ action, reason: o.transportStatus === "OK" ? o.reason : null, from: o.tick, to: o.tick + 1 });
  }

  // A causal link for every loss transition, per the plan's semantics.
  const lostSince = (node: string, tick: number) => {
    const s = states.find((x) => x.node === node && x.available === false && x.from <= tick && tick < x.to);
    return s ? s.from : tick;
  };
  const links: CausalLink[] = [];
  const ruleOf = new Map(graph.plan.map((r) => [r.node, r]));
  for (const s of states) {
    if (s.available !== false) continue;
    const i = s.from - firstTick;
    const ok = okAt[i];
    if (!ok) continue;
    const rule = ruleOf.get(s.node)!;
    const causes = lossCauses(rule, ok);
    for (const c of causes) {
      links.push({ node: s.node, tick: s.from, cause: { kind: "node", node: c.input, since: lostSince(c.input, s.from) }, relation: c.property, combine: c.combine });
    }
    if (rule.observed && causes.length === 0) {
      const input = run.inputs[i];
      const sample = input?.samples[s.node];
      const fault = faults.find((f) => f.node === s.node && f.from <= s.from && s.from < f.to);
      const reason = !sample ? "missing_sample" : !sample.valid ? "invalid_sample" : sample.lastTick < 0 ? "unknown_sample" : "stale_sample";
      links.push({
        node: s.node,
        tick: s.from,
        cause: fault ? { kind: "fault", fault: fault.index } : { kind: "sample", reason },
        relation: fault ? `failure_mode:${fault.failureMode}` : `observation:${reason}`,
        combine: null,
      });
    }
  }

  return { runId: run.meta.runId, specHash: run.meta.specHash, ontology: graph.ontology, firstTick, lastTick, states, faults, commands, links };
}

/** Availability of a node at a tick, per the temporal graph (null = unknown). */
export function availableAt(tkg: TemporalKnowledgeGraph, node: string, tick: number): boolean | null {
  return tkg.states.find((s) => s.node === node && s.from <= tick && tick < s.to)?.available ?? null;
}

export interface ExplanationStep {
  node: string;
  /** Tick the node was lost (start of its unavailable interval). */
  since: number;
  /** How this step was caused, e.g. "requires_all(all) <- localization" or "failure_mode:dropout". */
  via: string;
  depth: number;
  /** A root cause (a fault or a sample observation) rather than a propagated loss. */
  root: boolean;
  fault?: FaultInterval;
}

/**
 * Explains why `node` is unavailable at `tick`: the propagation path back to its root
 * causes, deepest-first per branch, each step naming the ontology relation involved.
 * Empty if the node is available (or unknown) at that tick.
 */
export function explainLoss(tkg: TemporalKnowledgeGraph, node: string, tick: number): ExplanationStep[] {
  const out: ExplanationStep[] = [];
  const interval = tkg.states.find((s) => s.node === node && s.from <= tick && tick < s.to);
  if (!interval || interval.available !== false) return out;
  const seen = new Set<string>();
  const visit = (n: string, since: number, via: string, depth: number) => {
    const key = `${n}@${since}`;
    if (seen.has(key)) return;
    seen.add(key);
    const causes = tkg.links.filter((l) => l.node === n && l.tick === since);
    out.push({ node: n, since, via, depth, root: false });
    for (const l of causes) {
      if (l.cause.kind === "node") visit(l.cause.node, l.cause.since, `${l.relation}(${l.combine}) -> ${n}`, depth + 1);
      else out.push({ node: n, since, via: l.relation, depth: depth + 1, root: true, ...(l.cause.kind === "fault" ? { fault: tkg.faults[l.cause.fault] } : {}) });
    }
  };
  visit(node, interval.from, "", 0);
  return out;
}

/** The root faults behind a loss (deduplicated). */
export function rootFaults(tkg: TemporalKnowledgeGraph, node: string, tick: number): FaultInterval[] {
  const out = new Map<number, FaultInterval>();
  for (const s of explainLoss(tkg, node, tick)) if (s.fault) out.set(s.fault.index, s.fault);
  return [...out.values()].sort((a, b) => a.index - b.index);
}

/** Every node lost at `tick` whose explanation reaches the given fault. */
export function affectedByFault(tkg: TemporalKnowledgeGraph, faultIndex: number, tick: number): string[] {
  return tkg.states
    .filter((s) => s.available === false && s.from <= tick && tick < s.to)
    .map((s) => s.node)
    .filter((n) => rootFaults(tkg, n, tick).some((f) => f.index === faultIndex));
}

/**
 * Smallest sets of active faults whose removal alone would keep `node` available at
 * `tick`, checked by re-evaluating the compiled plan on the counterfactual samples.
 * The plant trajectory is not re-simulated here; see planCounterfactual for that.
 */
export function minimalRepairs(run: MachineRun, spec: MachineSpec, graph: MachineGraph, node: string, tick: number): FaultWindow[][] {
  const active = run.meta.faults.filter((f) => f.startTick <= tick && tick < f.endTick);
  const holdsWithout = (removed: FaultWindow[]) => {
    const faults = run.meta.faults.filter((f) => !removed.includes(f));
    const samples: Samples = {};
    for (const c of spec.components) samples[c.id] = sampleFor(faults, c.id, tick);
    return evaluatePlan(spec, graph, samples, tick)[node] === true;
  };
  if (holdsWithout([])) return [];
  const found: FaultWindow[][] = [];
  const n = active.length;
  for (let size = 1; size <= n && found.length === 0; size++) {
    for (let bits = 1; bits < 1 << n; bits++) {
      const subset = active.filter((_, i) => (bits >> i) & 1);
      if (subset.length === size && holdsWithout(subset)) found.push(subset);
    }
  }
  return found;
}

export type CounterfactualChange =
  | { kind: "remove_fault"; fault: number }
  | { kind: "repair_at"; fault: number; tick: number }
  | { kind: "inject"; fault: FaultWindow };

/**
 * Turns a "what if" into a fork request: the fault schedule after the change, and the
 * latest recorded checkpoint at or before the first tick the change can matter.
 * Execute it with forkOptions + any policy backend (the host API runs it on QNX).
 */
export function planCounterfactual(run: MachineRun, change: CounterfactualChange): { forkTick: number; faults: FaultWindow[]; description: string } | null {
  const faults = run.meta.faults.map((f) => ({ ...f }));
  let from: number;
  let description: string;
  if (change.kind === "remove_fault") {
    const f = faults[change.fault];
    if (!f) return null;
    faults.splice(change.fault, 1);
    from = f.startTick;
    description = `without ${f.node} ${f.kind} (${f.startTick}-${f.endTick})`;
  } else if (change.kind === "repair_at") {
    const f = faults[change.fault];
    if (!f || change.tick <= f.startTick || change.tick >= f.endTick) return null;
    faults[change.fault] = { ...f, endTick: change.tick };
    from = change.tick;
    description = `${f.node} ${f.kind} repaired at ${change.tick} instead of ${f.endTick}`;
  } else {
    faults.push({ ...change.fault });
    from = change.fault.startTick;
    description = `with ${change.fault.node} ${change.fault.kind} (${change.fault.startTick}-${change.fault.endTick})`;
  }
  const forkTick = checkpointAtOrBefore(run, Math.min(from, run.outputs[run.outputs.length - 1]?.tick ?? from));
  if (forkTick === null) return null;
  return { forkTick, faults, description };
}

export interface RunComparison {
  divergenceTick: number | null;
  commonFinalTick: number;
  parent: { distanceMm: number; lostGateTicks: number; goalTick: number | null; stopDurationMs: number | null };
  fork: { distanceMm: number; lostGateTicks: number; goalTick: number | null; stopDurationMs: number | null };
}

/** Compares a fork with its parent on the ticks they share. */
export function compareRuns(parent: MachineRun, fork: MachineRun, graph: MachineGraph): RunComparison {
  const start = fork.outputs[0]?.tick ?? 0;
  const common = Math.min(parent.outputs[parent.outputs.length - 1]?.tick ?? 0, fork.outputs[fork.outputs.length - 1]?.tick ?? 0);
  const at = (r: MachineRun, t: number) => r.states[t - r.outputs[0].tick];
  let divergenceTick: number | null = null;
  for (let t = start; t <= common; t++) {
    const a = parent.outputs[t - parent.outputs[0].tick];
    const b = fork.outputs[t - fork.outputs[0].tick];
    if (!a || !b) break;
    if (a.availableMask !== b.availableMask || a.targetMmS !== b.targetMmS) {
      divergenceTick = t;
      break;
    }
  }
  const gate = graph.nodes.find((n) => n.id === graph.law.gate)!;
  const lostGate = (r: MachineRun) =>
    r.outputs.filter((o) => o.tick >= start && o.tick <= common && (o.availableMask === null || ((BigInt(o.availableMask) >> BigInt(gate.index)) & 1n) === 0n)).length;
  const goal = (r: MachineRun) => r.events.find((e) => e.type === "goal_reached")?.tick ?? null;
  const summary = (r: MachineRun) => ({
    distanceMm: at(r, common)?.xMm ?? 0,
    lostGateTicks: lostGate(r),
    goalTick: goal(r),
    stopDurationMs: r.metrics.stopDurationMs,
  });
  return { divergenceTick, commonFinalTick: common, parent: summary(parent), fork: summary(fork) };
}

/** The command the compiled law gives at a recorded tick (for "what was enforced, and why"). */
export function commandAt(run: MachineRun, graph: MachineGraph, tick: number) {
  const o = run.outputs.find((x) => x.tick === tick);
  const input = run.inputs.find((x) => x.tick === tick);
  if (!o || !input || o.availableMask === null) return null;
  return commandFor(graph.law, decodeMask(graph, BigInt(o.availableMask)), input.proposedMmS);
}

/** RDF-compatible JSON-LD of the temporal graph: intervals and causal links as reified facts. */
export function temporalToJsonLd(tkg: TemporalKnowledgeGraph, machine: string, onto: Ontology = CORE_ONTOLOGY): Record<string, unknown> {
  const run = `r:${tkg.runId}`;
  const graph: Record<string, unknown>[] = [];
  tkg.states.forEach((s, i) =>
    graph.push({
      "@id": `${run}/state/${i}`,
      "@type": "aion:StateInterval",
      "aion:node": { "@id": `m:${s.node}` },
      "aion:available": s.available,
      "aion:fromTick": s.from,
      "aion:toTick": s.to,
    }),
  );
  tkg.faults.forEach((f) =>
    graph.push({
      "@id": `${run}/fault/${f.index}`,
      "@type": "aion:FaultInterval",
      "aion:node": { "@id": `m:${f.node}` },
      "aion:failureMode": { "@id": `aion:${f.failureMode}` },
      "aion:fromTick": f.from,
      "aion:toTick": f.to,
    }),
  );
  tkg.links.forEach((l, i) =>
    graph.push({
      "@id": `${run}/cause/${i}`,
      "@type": "aion:CausalLink",
      "aion:effect": { "@id": `m:${l.node}` },
      "aion:atTick": l.tick,
      "aion:relation": l.relation,
      ...(l.cause.kind === "node"
        ? { "aion:causeNode": { "@id": `m:${l.cause.node}` }, "aion:causeSince": l.cause.since }
        : l.cause.kind === "fault"
          ? { "aion:causeFault": { "@id": `${run}/fault/${l.cause.fault}` } }
          : { "aion:observation": l.cause.reason }),
    }),
  );
  return {
    "@context": { aion: onto.namespace, m: `urn:aion:machine:${machine}:`, r: `urn:aion:run:` },
    "@id": run,
    "aion:specHash": tkg.specHash,
    "@graph": graph,
  };
}

/** Failure modes known to the ontology, with their observation effect (for UIs). */
export function failureModeEffect(kind: string, onto: Ontology = CORE_ONTOLOGY): string | null {
  return effectOf(onto, kind) ? onto.failureModes[kind].effect : null;
}
