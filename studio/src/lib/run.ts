import type { MachineGraph, MachineRun, MachineRunOutputs, MachineRunState } from "../engine/spec";

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function formatTick(tick: number, stepMs = 20): string {
  const ms = tick * stepMs;
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  const millis = ms % 1000;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

export function tickToSeconds(tick: number, stepMs = 20): number {
  return (tick * stepMs) / 1000;
}

export function formatMm(value: number): string {
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(2)} m`;
  return `${Math.round(value)} mm`;
}

export function formatSpeed(value: number): string {
  return `${Math.round(value)} mm/s`;
}

export function formatMask(mask: string, bits: number): string {
  return BigInt(mask).toString(2).padStart(bits, "0");
}

export function bitAt(mask: string, index: number): boolean {
  return ((BigInt(mask) >> BigInt(index)) & 1n) === 1n;
}

export function runStartTick(run: MachineRun): number {
  return run.inputs[0]?.tick ?? 0;
}

export function outputAt(run: MachineRun, tick: number): MachineRunOutputs | undefined {
  const offset = tick - runStartTick(run);
  return run.outputs[offset];
}

export function stateAt(run: MachineRun, tick: number): MachineRunState | undefined {
  const offset = tick - runStartTick(run);
  return run.states[offset];
}

export function nodeAvailable(run: MachineRun, graph: MachineGraph, tick: number, nodeId: string): boolean {
  const output = outputAt(run, tick);
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!output || !node) return false;
  return bitAt(output.availableMask, node.index);
}

export function componentHealth(
  run: MachineRun,
  tick: number,
  id: string,
  maxAge: number,
): { available: boolean; age: number | null; valid: boolean } {
  const state = stateAt(run, tick);
  if (!state) return { available: false, age: null, valid: false };
  const age = state.ages[id] ?? null;
  const valid = state.valid[id] ?? false;
  const available = valid && age !== null && age <= maxAge;
  return { available, age, valid };
}

export function eventsUpTo(run: MachineRun, tick: number) {
  return run.events.filter((e) => e.tick <= tick);
}

export function latestEvent(
  run: MachineRun,
  type: string,
  atOrBefore: number,
): (typeof run.events)[number] | undefined {
  let found: (typeof run.events)[number] | undefined;
  for (const e of run.events) {
    if (e.tick > atOrBefore) break;
    if (e.type === type) found = e;
  }
  return found;
}

/** Walks parent_event_ids backwards and returns the chain, root first. */
export function causalChain(run: MachineRun, eventId: number): (typeof run.events)[number][] {
  const byId = new Map(run.events.map((e) => [e.eventId, e]));
  const seen = new Set<number>();
  const chain: (typeof run.events)[number][] = [];
  const visit = (id: number) => {
    if (seen.has(id)) return;
    seen.add(id);
    const event = byId.get(id);
    if (!event) return;
    for (const parent of event.parentEventIds) visit(parent);
    chain.push(event);
  };
  visit(eventId);
  return chain;
}

export function findLatestEventOfType(run: MachineRun, types: string[], atOrBefore: number) {
  const matches = run.events.filter((e) => e.tick <= atOrBefore && types.includes(e.type));
  return matches[matches.length - 1];
}

export function percent(part: number, whole: number): number {
  if (whole === 0) return 0;
  return Math.round((part / whole) * 1000) / 10;
}

export function shortHash(hash: string | null | undefined): string {
  return hash ? hash.slice(0, 12) : "unresolved";
}

/** Display form of a run id: host UUIDs are shortened to their first 8 hex digits. */
export function shortRunId(runId: string): string {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(runId) ? runId.slice(0, 8) : runId;
}

/**
 * True when the run was recorded from the very specification this graph was compiled from.
 * Mask bits and sample names only mean something for that specification: against any other
 * graph a run would colour nodes with another machine's data, so callers show neutral instead.
 */
export function runMatchesGraph(run: MachineRun, graph: MachineGraph): boolean {
  return !run.meta.specHash || !graph.specHash || run.meta.specHash === graph.specHash;
}
