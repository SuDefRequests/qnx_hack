import type { MachineGraph } from "@aion/engine";
import type { MachineRunOutputs } from "@aion/engine";
import { componentHealth, nodeAvailable, outputAt, stateAt, type RunLike } from "../../lib/run";
import type { Status } from "./palette";

export interface TwinFrame {
  xMm: number;
  vMmS: number;
  ok: Record<string, boolean>;
  status: Status;
  /** Unavailable components at this tick, with the observed reason. */
  callouts: { id: string; text: string }[];
  action: string | null;
}

/** Everything a twin draws at one tick, read from the recorded (or streamed) run. */
export function twinFrame(run: RunLike, graph: MachineGraph, tick: number): TwinFrame {
  const state = stateAt(run, tick);
  const output = outputAt(run, tick);
  const ok = Object.fromEntries(graph.nodes.map((n) => [n.id, nodeAvailable(run, graph, tick, n.id)]));
  const action = output && output.reason !== null ? (graph.law.reasons[output.reason] ?? null) : null;
  const status = outputStatus(graph, output);
  const callouts: TwinFrame["callouts"] = [];
  if (output && output.transportStatus === "OK") {
    for (const id of graph.componentOrder) {
      if (ok[id]) continue;
      const node = graph.nodes.find((n) => n.id === id);
      const h = componentHealth(run, tick, id, node?.maxAgeTicks ?? 0);
      callouts.push({ id, text: !h.valid ? "invalid" : h.available ? "input lost" : h.age === null ? "no sample" : `stale ${h.age}t` });
    }
  }
  return { xMm: state?.xMm ?? 0, vMmS: state?.vMmS ?? 0, ok, status, callouts, action };
}

/** How the compiled law treated the machine at one output: nominal, capped, or commanded to stop. */
export function outputStatus(graph: MachineGraph, output: MachineRunOutputs | undefined): Status {
  if (!output) return "offline";
  if (output.transportStatus !== "OK") return "stopped";
  const action = output.reason !== null ? (graph.law.reasons[output.reason] ?? null) : null;
  if (!action || action === "nominal") return "nominal";
  const fallback = graph.law.degraded.find((d) => d.action === action);
  return action === graph.law.onLoss.action || fallback?.zero ? "stopped" : "limited";
}
