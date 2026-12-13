import type { MachineGraph, MachineRun, MachineRunOutputs, MachineRunState } from "@aion/engine";

/** The recorded arrays of a run; a run still streaming from the host has these but no metrics. */
export type RunLike = Pick<MachineRun, "inputs" | "outputs" | "states" | "events">;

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

/** Binary mask, or "unknown" when the policy returned no valid reply for the tick. */
export function formatMask(mask: string | null, bits: number): string {
  return mask === null ? "unknown" : BigInt(mask).toString(2).padStart(bits, "0");
}

/** A node with no valid policy reply is treated as unavailable (zero command applied). */
export function bitAt(mask: string | null, index: number): boolean {
  return mask !== null && ((BigInt(mask) >> BigInt(index)) & 1n) === 1n;
}

export function runStartTick(run: RunLike): number {
  return run.inputs[0]?.tick ?? 0;
}

export function outputAt(run: RunLike, tick: number): MachineRunOutputs | undefined {
  const offset = tick - runStartTick(run);
  return run.outputs[offset];
}

export function stateAt(run: RunLike, tick: number): MachineRunState | undefined {
  const offset = tick - runStartTick(run);
  return run.states[offset];
}

export function nodeAvailable(run: RunLike, graph: MachineGraph, tick: number, nodeId: string): boolean {
  const output = outputAt(run, tick);
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!output || !node) return false;
  return bitAt(output.availableMask, node.index);
}

export function componentHealth(
  run: RunLike,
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

export function eventsUpTo(run: RunLike, tick: number) {
  return run.events.filter((e) => e.tick <= tick);
}

export function latestEvent(
  run: RunLike,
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
export function causalChain(run: RunLike, eventId: number): (typeof run.events)[number][] {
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

export function findLatestEventOfType(run: RunLike, types: string[], atOrBefore: number) {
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

/** Short display form of a host run id (r20261213-160321-5fca -> 160321-5fca); other ids pass through. */
export function runRef(runId: string): string {
  const m = /^r\d{8}-(\d{6}-[0-9a-f]{4})$/.exec(runId);
  return m ? m[1] : runId;
}
