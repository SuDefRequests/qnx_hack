import { useMemo, useState } from "react";
import { GitFork, History, Play } from "lucide-react";
import {
  buildTemporalGraph,
  checkpointAtOrBefore,
  compareRuns,
  CORE_ONTOLOGY,
  explainLoss,
  minimalRepairs,
  planCounterfactual,
  rootFaults,
} from "@aion/engine";
import type { FaultWindow, MachineGraph, MachineRun, MachineSpec, RunComparison } from "@aion/engine";
import { useWorkspace } from "../app/WorkspaceProvider";
import { Chip, EmptyState, Panel } from "./ui";
import { formatMm, runRef } from "../lib/run";

interface Plan {
  forkTick: number;
  faults: FaultWindow[];
  description: string;
}

/** Fork plan that removes a whole set of faults (minimal repairs can need more than one). */
function removalPlan(run: MachineRun, remove: FaultWindow[]): Plan | null {
  if (remove.length === 1) {
    const i = run.meta.faults.indexOf(remove[0]);
    return i < 0 ? null : planCounterfactual(run, { kind: "remove_fault", fault: i });
  }
  const from = Math.min(...remove.map((f) => f.startTick));
  const forkTick = checkpointAtOrBefore(run, from);
  if (forkTick === null) return null;
  return {
    forkTick,
    faults: run.meta.faults.filter((f) => !remove.includes(f)),
    description: `without ${remove.map((f) => `${f.node} ${f.kind}`).join(" and ")}`,
  };
}

/**
 * CHRONOS: the run's temporal knowledge graph. Explains a loss at the playhead through the
 * ontology relations that propagated it, finds the minimal fault repairs (re-evaluating the
 * compiled plan), and executes "what if" changes as forks from recorded checkpoints.
 */
export function ChronosPanel({
  run,
  spec,
  graph,
  tick,
  onSeek,
  onOpenRun,
}: {
  run: MachineRun;
  spec: MachineSpec;
  graph: MachineGraph;
  tick: number;
  onSeek: (tick: number) => void;
  onOpenRun: (runId: string) => void;
}) {
  const { client, runtime, telemetryOpen, runToCompletion } = useWorkspace();
  const tkg = useMemo(() => buildTemporalGraph(run, graph, CORE_ONTOLOGY), [run, graph]);
  const lostNow = useMemo(
    () => tkg.states.filter((s) => s.available === false && s.from <= tick && tick < s.to).map((s) => s.node),
    [tkg, tick],
  );
  const [picked, setPicked] = useState<string | null>(null);
  const node = picked && lostNow.includes(picked) ? picked : lostNow.includes(graph.law.gate) ? graph.law.gate : (lostNow[lostNow.length - 1] ?? null);
  const steps = node ? explainLoss(tkg, node, tick) : [];
  const roots = node ? rootFaults(tkg, node, tick) : [];
  const repairs = useMemo(() => (node ? minimalRepairs(run, spec, graph, node, tick) : []), [run, spec, graph, node, tick]);

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ plan: Plan; fork: MachineRun; cmp: RunComparison } | null>(null);
  const qnxUsable = client.mode === "live" && telemetryOpen && runtime.connected && runtime.specMatch !== false;
  const backend = client.mode === "live" && !qnxUsable ? ("simulated" as const) : undefined;
  const sameSpec = run.meta.specHash === graph.specHash;

  const execute = async (plan: Plan | null) => {
    if (!plan) return;
    setBusy(plan.description);
    setError(null);
    try {
      const fork = await runToCompletion(() => client.fork(run.meta.runId, plan.forkTick, plan.faults, { pace: "fast", backend }));
      setResult({ plan, fork, cmp: compareRuns(run, fork, graph) });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const repairHere = roots.length === 1 && tick > roots[0].from && tick < roots[0].to ? planCounterfactual(run, { kind: "repair_at", fault: roots[0].index, tick }) : null;

  return (
    <Panel
      className="chronos-card"
      title="CHRONOS · temporal knowledge graph"
      subtitle={`${tkg.states.length} state intervals · ${tkg.faults.length} fault${tkg.faults.length === 1 ? "" : "s"} · ${tkg.links.length} causal links · ontology ${tkg.ontology.ref}`}
      actions={
        lostNow.length > 0 ? (
          <select className="select" value={node ?? ""} onChange={(e) => setPicked(e.target.value)} aria-label="Node to explain">
            {lostNow.map((id) => (
              <option key={id} value={id}>
                explain {id}
              </option>
            ))}
          </select>
        ) : undefined
      }
    >
      {!sameSpec ? (
        <EmptyState icon={<History size={15} />} title="Different specification" body="This run was recorded against another spec hash; CHRONOS explains runs of the compiled specification only." />
      ) : !node ? (
        <EmptyState icon={<History size={15} />} title="Nothing is lost at this tick" body="Seek to a tick where a node is unavailable to see how the loss propagated through the ontology relations." />
      ) : (
        <div className="chronos-grid">
          <div>
            <div className="chronos-label">Why is {node} unavailable at tick {tick}?</div>
            <ol className="chronos-steps">
              {steps.map((s, i) => (
                <li key={`${s.node}-${s.since}-${i}`} className={s.root ? "is-root" : ""} style={{ paddingLeft: `${s.depth * 16}px` }}>
                  <button type="button" className="chronos-step" onClick={() => onSeek(s.since)} title={`Seek to tick ${s.since}`}>
                    <span className="mono chronos-node">{s.root ? (s.fault ? `${s.fault.node} ${s.fault.failureMode}` : s.node) : s.node}</span>
                    <span className="chronos-via">
                      {s.root
                        ? s.fault
                          ? `root fault ${s.fault.from}–${s.fault.to} · ${s.fault.effect ?? "no ontology effect"}`
                          : `root: ${s.via}`
                        : s.depth === 0
                          ? `lost since tick ${s.since}`
                          : `${s.via} · lost since ${s.since}`}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </div>
          <div>
            <div className="chronos-label">Minimal repairs</div>
            {repairs.length === 0 ? (
              <p className="hint">No set of active faults restores {node} at this tick (or none is active).</p>
            ) : (
              <ul className="chronos-repairs">
                {repairs.map((set) => {
                  const plan = removalPlan(run, set);
                  return (
                    <li key={set.map((f) => `${f.node}-${f.kind}-${f.startTick}`).join("|")}>
                      <span className="mono">{set.map((f) => `${f.node} ${f.kind} ${f.startTick}–${f.endTick}`).join(" + ")}</span>
                      <button className="btn btn-sm" type="button" disabled={!plan || busy !== null || runtime.busy} onClick={() => void execute(plan)} title={plan ? `Fork from checkpoint ${plan.forkTick} ${plan.description}` : "No checkpoint before this fault"}>
                        <GitFork size={12} aria-hidden="true" /> Fork without it
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {repairHere && (
              <button className="btn btn-sm chronos-repair-here" type="button" disabled={busy !== null || runtime.busy} onClick={() => void execute(repairHere)} title={`Fork from checkpoint ${repairHere.forkTick}`}>
                <Play size={12} aria-hidden="true" /> What if {roots[0].node} were repaired at tick {tick}?
              </button>
            )}
            <p className="hint">
              Repairs are found by re-evaluating the compiled plan on counterfactual samples; forks re-run the plant
              {client.mode === "live" ? (qnxUsable ? " with every step decided by the QNX guest." : " on the host model (QNX link not usable).") : " on the local engine."}
            </p>
            {busy && <p className="hint" role="status">Running fork {busy}…</p>}
            {error && <p className="hint exp-error" role="alert">{error}</p>}
            {result && (
              <div className="chronos-result">
                <div className="chronos-label">
                  Fork #{runRef(result.fork.meta.runId)} · {result.plan.description}
                </div>
                <div className="chronos-result-row">
                  <Chip tone="neutral">diverges at {result.cmp.divergenceTick ?? "never"}</Chip>
                  <Chip tone={result.cmp.fork.lostGateTicks < result.cmp.parent.lostGateTicks ? "success" : "neutral"}>
                    {graph.law.gate} lost {result.cmp.parent.lostGateTicks} → {result.cmp.fork.lostGateTicks} ticks
                  </Chip>
                  <Chip tone="neutral">
                    at tick {result.cmp.commonFinalTick}: {formatMm(result.cmp.parent.distanceMm)} → {formatMm(result.cmp.fork.distanceMm)}
                  </Chip>
                  <Chip tone={result.fork.meta.mode === "LIVE_QNX" ? "success" : "info"}>{result.fork.meta.mode === "LIVE_QNX" ? "QNX guest" : "host model"}</Chip>
                </div>
                <button className="btn btn-sm" type="button" onClick={() => onOpenRun(result.fork.meta.runId)}>
                  Open fork in the debugger
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}
