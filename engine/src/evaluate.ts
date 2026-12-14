import type { CommandLaw, EvalResult, EvalRule, MachineGraph, MachineSpec, Samples } from "./spec.ts";

/**
 * Executes the compiled evaluation plan exactly like the generated C++ policy.
 * An observed node (a Component) needs a valid sample no older than its
 * max_age_ticks; every rule group must then hold (all: every input available;
 * any: at least one). The plan is derived from the ontology's relation semantics
 * by MORPHEUS; nothing here knows relation names.
 */
export function evaluatePlan(
  spec: MachineSpec,
  graph: MachineGraph,
  samples: Samples,
  tick: number,
): Record<string, boolean> {
  const ok: Record<string, boolean> = {};
  const age = new Map(spec.components.map((c) => [c.id, c.max_age_ticks]));
  for (const rule of graph.plan) {
    let available = true;
    if (rule.observed) {
      const s = samples[rule.node];
      available = !!s && s.valid && s.lastTick >= 0 && s.lastTick <= tick && tick - s.lastTick <= (age.get(rule.node) ?? 0);
    }
    ok[rule.node] = available && groupsHold(rule, ok);
  }
  return ok;
}

export function groupsHold(rule: EvalRule, ok: Record<string, boolean>): boolean {
  return rule.groups.every((g) => (g.combine === "all" ? g.inputs.every((i) => ok[i] === true) : g.inputs.some((i) => ok[i] === true)));
}

/**
 * The compiled control law, in precedence order:
 * 1. an active fallback whose action commands zero (first declared wins): a
 *    specific stop, such as a protective stop or an emergency landing, names the
 *    reason even when the gate is lost too;
 * 2. gate lost -> the on-loss action (zero);
 * 3. otherwise the proposal is clamped to the machine maximum and every active
 *    capping fallback caps it; the lowest cap names the reason (first wins ties).
 */
export function commandFor(
  law: CommandLaw,
  ok: Record<string, boolean>,
  proposedMmS: number,
): { targetMmS: number; reason: number; action: string } {
  const stop = law.degraded.find((f) => f.zero && ok[f.whenLost] !== true);
  if (stop) return { targetMmS: 0, reason: stop.reason, action: stop.action };
  if (ok[law.gate] !== true) return { targetMmS: 0, reason: law.onLoss.reason, action: law.onLoss.action };
  let target = Math.max(0, Math.min(law.maxSpeedMmS, Math.round(proposedMmS)));
  let reason = law.nominalReason;
  let action = "nominal";
  let cap = Infinity;
  for (const f of law.degraded) {
    if (f.zero || ok[f.whenLost] === true || f.limitMmS >= cap) continue;
    cap = f.limitMmS;
    reason = f.reason;
    action = f.action;
  }
  if (cap !== Infinity) target = Math.min(target, cap);
  return { targetMmS: target, reason, action };
}

export function evaluate(
  spec: MachineSpec,
  graph: MachineGraph,
  samples: Samples,
  tick: number,
  proposedMmS: number,
): EvalResult {
  const ok = evaluatePlan(spec, graph, samples, tick);
  let availableMask = 0n;
  for (const n of graph.nodes) if (ok[n.id]) availableMask |= 1n << BigInt(n.index);
  const cmd = commandFor(graph.law, ok, proposedMmS);
  return {
    ok,
    availableMask,
    navigationAvailable: ok[graph.law.gate] === true,
    targetMmS: cmd.targetMmS,
    reason: cmd.reason,
    action: cmd.action,
  };
}

/**
 * Whether a returned mask can be produced by the plan: a derived node must equal
 * its rule, and an observed node can only be available if its groups hold.
 */
export function maskConsistent(graph: MachineGraph, ok: Record<string, boolean>): boolean {
  return graph.plan.every((rule) => {
    const holds = groupsHold(rule, ok);
    return rule.observed ? !ok[rule.node] || holds : ok[rule.node] === holds;
  });
}

/** Explains why a component is unavailable, using only observed sample facts and the plan. */
export function componentReason(
  spec: MachineSpec,
  samples: Samples,
  id: string,
  tick: number,
  graph?: MachineGraph,
  ok?: Record<string, boolean>,
): string {
  const def = spec.components.find((c) => c.id === id);
  const s = samples[id];
  if (!s) return "missing_sample";
  if (!s.valid) return "invalid_sample";
  if (s.lastTick < 0) return "unknown_sample";
  if (s.lastTick > tick) return "future_sample";
  if (def && tick - s.lastTick > def.max_age_ticks) return "stale_sample";
  const rule = graph?.plan.find((r) => r.node === id);
  if (rule && ok && !groupsHold(rule, ok)) return `${rule.groups.find((g) => !groupsHold({ ...rule, groups: [g] }, ok))?.property ?? "dependency"}_unavailable`;
  return "unavailable";
}

/**
 * The inputs that account for a node being unavailable, per the plan's semantics:
 * every lost input of an "all" group, and every input of an "any" group whose
 * inputs are all lost. Empty for an observed node lost through its own sample.
 */
export function lossCauses(rule: EvalRule, ok: Record<string, boolean>): { input: string; property: string; combine: "all" | "any" }[] {
  const out: { input: string; property: string; combine: "all" | "any" }[] = [];
  for (const g of rule.groups) {
    if (g.combine === "all") {
      for (const i of g.inputs) if (ok[i] !== true) out.push({ input: i, property: g.property, combine: g.combine });
    } else if (!g.inputs.some((i) => ok[i] === true)) {
      for (const i of g.inputs) out.push({ input: i, property: g.property, combine: g.combine });
    }
  }
  return out;
}

export function maskToBinary(mask: bigint, bits: number): string {
  return mask.toString(2).padStart(bits, "0");
}
