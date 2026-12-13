import type { EvalResult, MachineGraph, MachineSpec, Samples } from "./spec.ts";

/**
 * Evaluates one request snapshot exactly like the generated C++ policy:
 * component freshness first, then all_of / any_of per capability in
 * topological order.
 */
export function evaluate(
  spec: MachineSpec,
  graph: MachineGraph,
  samples: Samples,
  tick: number,
  proposedMmS: number,
): EvalResult {
  const ok: Record<string, boolean> = {};
  const indexById = new Map(graph.nodes.map((n) => [n.id, n.index]));
  let availableMask = 0n;

  for (const id of graph.componentOrder) {
    const def = spec.components.find((c) => c.id === id)!;
    const s = samples[id];
    const fresh =
      !!s && s.valid && s.lastTick >= 0 && s.lastTick <= tick && tick - s.lastTick <= def.max_age_ticks;
    ok[id] = fresh;
    if (fresh) availableMask |= 1n << BigInt(indexById.get(id)!);
  }

  const capIds = spec.capabilities.map((c) => c.id);
  const capOrder = graph.topologicalOrder.filter((n) => capIds.includes(n));
  for (const id of capOrder) {
    const cap = spec.capabilities.find((c) => c.id === id)!;
    const allOf = cap.all_of.every((dep) => ok[dep] === true);
    const anyOf = !cap.any_of || cap.any_of.length === 0 || cap.any_of.some((dep) => ok[dep] === true);
    const available = allOf && anyOf;
    ok[id] = available;
    if (available) availableMask |= 1n << BigInt(indexById.get(id)!);
  }

  const navigationAvailable = ok[spec.control.requires] === true;
  const clamped = Math.max(0, Math.min(spec.control.max_speed_mm_s, Math.round(proposedMmS)));
  return {
    ok,
    availableMask,
    navigationAvailable,
    targetMmS: navigationAvailable ? clamped : 0,
    reason: navigationAvailable ? 0 : 1,
  };
}

/** Explains why a component is unavailable, using only observed sample facts. */
export function componentReason(
  spec: MachineSpec,
  samples: Samples,
  id: string,
  tick: number,
): string {
  const def = spec.components.find((c) => c.id === id);
  const s = samples[id];
  if (!s) return "missing_sample";
  if (!s.valid) return "invalid_sample";
  if (s.lastTick < 0) return "unknown_sample";
  if (s.lastTick > tick) return "future_sample";
  if (def && tick - s.lastTick > def.max_age_ticks) return "stale_sample";
  return "unavailable";
}

export function maskToBinary(mask: bigint, bits: number): string {
  return mask.toString(2).padStart(bits, "0");
}
