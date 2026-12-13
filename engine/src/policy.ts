import { evaluate } from "./evaluate.ts";
import type { MachineGraph, MachineSpec, Samples, TransportStatus } from "./spec.ts";

/**
 * One policy step, in the frozen wire/ABI shape: component samples are
 * flattened into `valid_mask` + `last_tick[]` in node order (components
 * alphabetical), exactly as `protocol.hpp` and the `STEP` line carry them.
 */
export interface PolicyRequest {
  requestId: number;
  tick: number;
  /** bit i = component graph.componentOrder[i] has valid=true */
  validMask: bigint;
  /** last sample tick per component, graph.componentOrder order; -1 = never sampled */
  lastTicks: number[];
  proposedMmS: number;
}

export interface PolicyReply {
  requestId: number;
  tick: number;
  status: TransportStatus;
  /** Evaluated node mask (bit = graph node index). Null unless status is OK. */
  availableMask: bigint | null;
  targetMmS: number;
  reason: 0 | 1 | null;
  evalNs: number | null;
  ipcNs: number | null;
  errorCode?: string;
}

/**
 * Where capability policies are evaluated. LocalPolicy runs the host model of
 * the generated rules; the QNX backend (host package) sends the same request
 * over TCP to aion_bridge, which forwards it to aion_supervisor via MsgSend.
 */
export interface PolicyBackend {
  readonly mode: "SIMULATED" | "LIVE_QNX";
  readonly buildId: string;
  step(request: PolicyRequest): PolicyReply | Promise<PolicyReply>;
}

export const TICK_LIMIT = 1_000_000;

export function toPolicyRequest(
  graph: MachineGraph,
  requestId: number,
  tick: number,
  samples: Samples,
  proposedMmS: number,
): PolicyRequest {
  let validMask = 0n;
  const lastTicks: number[] = [];
  graph.componentOrder.forEach((id, i) => {
    const s = samples[id];
    if (s?.valid) validMask |= 1n << BigInt(i);
    lastTicks.push(s ? s.lastTick : -1);
  });
  return { requestId, tick, validMask, lastTicks, proposedMmS };
}

/** Inverse of toPolicyRequest: rebuilds the evaluator's sample map. */
export function samplesFromRequest(graph: MachineGraph, request: PolicyRequest): Samples {
  const samples: Samples = {};
  graph.componentOrder.forEach((id, i) => {
    const valid = ((request.validMask >> BigInt(i)) & 1n) === 1n;
    const lastTick = request.lastTicks[i] ?? -1;
    samples[id] = { valid, lastTick, source: lastTick < 0 ? "missing" : valid ? "live" : "invalid" };
  });
  return samples;
}

/** Decodes an available mask into per-node availability using graph indices. */
export function decodeMask(graph: MachineGraph, mask: bigint): Record<string, boolean> {
  const ok: Record<string, boolean> = {};
  for (const node of graph.nodes) ok[node.id] = ((mask >> BigInt(node.index)) & 1n) === 1n;
  return ok;
}

export function nowNs(): number {
  return Math.round(performance.now() * 1e6);
}

/** Host model of the generated policy. Never labelled as QNX execution. */
export class LocalPolicy implements PolicyBackend {
  readonly mode = "SIMULATED" as const;
  readonly buildId = "host-model";
  private readonly spec: MachineSpec;
  private readonly graph: MachineGraph;

  constructor(spec: MachineSpec, graph: MachineGraph) {
    this.spec = spec;
    this.graph = graph;
  }

  step(request: PolicyRequest): PolicyReply {
    const samples = samplesFromRequest(this.graph, request);
    const t0 = nowNs();
    const ev = evaluate(this.spec, this.graph, samples, request.tick, request.proposedMmS);
    const evalNs = Math.max(0, nowNs() - t0);
    return {
      requestId: request.requestId,
      tick: request.tick,
      status: "OK",
      availableMask: ev.availableMask,
      targetMmS: ev.targetMmS,
      reason: ev.reason,
      evalNs,
      ipcNs: null,
    };
  }
}

export interface CheckedReply {
  reply: PolicyReply;
  /** The reply was OK on the wire but commanded motion its own mask forbids. */
  violation: boolean;
}

/**
 * Host-side acceptance of a policy reply (handbook p.14/16): the echoed id
 * and tick must match, the mask must fit the graph, the target must be in
 * range and agree with the reason/mask. Anything else becomes a zero
 * command. A late or mismatched reply can never actuate the plant.
 */
export function checkReply(
  spec: MachineSpec,
  graph: MachineGraph,
  request: PolicyRequest,
  reply: PolicyReply,
): CheckedReply {
  const reject = (status: TransportStatus, code: string): CheckedReply => ({
    reply: {
      requestId: request.requestId,
      tick: request.tick,
      status,
      availableMask: null,
      targetMmS: 0,
      reason: null,
      evalNs: reply.evalNs,
      ipcNs: reply.ipcNs,
      errorCode: code,
    },
    violation: false,
  });

  if (reply.status !== "OK") {
    return {
      reply: { ...reply, requestId: request.requestId, tick: request.tick, availableMask: null, targetMmS: 0, reason: null },
      violation: false,
    };
  }
  if (reply.requestId !== request.requestId) return reject("MALFORMED", "request_id_mismatch");
  if (reply.tick !== request.tick) return reject("MALFORMED", "tick_mismatch");
  if (reply.availableMask === null || reply.availableMask < 0n) return reject("MALFORMED", "missing_mask");
  if (reply.availableMask >> BigInt(graph.nodes.length) !== 0n) return reject("MALFORMED", "mask_high_bits");
  if (!Number.isInteger(reply.targetMmS) || reply.targetMmS < 0 || reply.targetMmS > spec.control.max_speed_mm_s) {
    return reject("MALFORMED", "target_out_of_range");
  }
  if (reply.reason !== 0 && reply.reason !== 1) return reject("MALFORMED", "bad_reason");

  const controlNode = graph.nodes.find((n) => n.id === spec.control.requires)!;
  const allowed = ((reply.availableMask >> BigInt(controlNode.index)) & 1n) === 1n;
  if (!allowed && reply.targetMmS > 0) {
    // Guest commanded motion while its own mask says the control capability is
    // revoked. Record it as a violation and apply the zero fallback.
    return { reply: { ...reply, targetMmS: 0, reason: 1 }, violation: true };
  }
  if (reply.targetMmS > request.proposedMmS) {
    return { reply: { ...reply, targetMmS: 0, reason: 1 }, violation: true };
  }
  return { reply, violation: false };
}
