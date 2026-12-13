import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Download,
  Flag,
  GitFork,
  Pause,
  Play,
  RotateCcw,
} from "lucide-react";
import { Link } from "react-router-dom";
import { useWorkspace } from "../app/WorkspaceProvider";
import {
  Chip,
  EmptyState,
  Metric,
  PageHeader,
  Panel,
  Segmented,
  StatusDot,
} from "../components/ui";
import type { MachineGraph, MachineRun, ReplayReport, TraceEvent } from "../engine/spec";
import {
  causalChain,
  findLatestEventOfType,
  formatMm,
  formatSpeed,
  formatTick,
  nodeAvailable,
  outputAt,
  runStartTick,
  shortRunId,
  stateAt,
} from "../lib/run";

type Speed = "1" | "5" | "10";
type SegmentTone = "ok" | "warn" | "bad";

const TYPE_LABEL: Record<string, string> = {
  component_unavailable: "Component unavailable",
  component_available: "Component available",
  capability_revoked: "Capability revoked",
  capability_restored: "Capability restored",
  command_limited: "Command limited",
  command_restored: "Command restored",
  controlled_stop: "Controlled stop",
  goal_reached: "Goal reached",
  fault_injected: "Fault injected",
  fault_cleared: "Fault window end",
  transport_error: "Transport error",
  replay_mismatch: "Replay mismatch",
  run_started: "Run started",
  run_ended: "Run ended",
  estop_engaged: "E-stop engaged",
  estop_released: "E-stop released",
  motor_power_lost: "Motor power lost",
  motor_power_restored: "Motor power restored",
  mcu_link_lost: "MCU link lost",
  mcu_link_restored: "MCU link restored",
  mcu_watchdog: "MCU watchdog",
  motor_fault: "Motor fault",
};

const MARKER_LABEL: Record<string, string> = {
  fault_injected: "Fault in",
  fault_cleared: "Fault out",
  capability_revoked: "revoked",
  capability_restored: "restored",
  controlled_stop: "Stop",
  goal_reached: "Goal",
  transport_error: "Transport",
  estop_engaged: "E-stop",
  motor_power_lost: "Power lost",
  mcu_link_lost: "Link lost",
  mcu_watchdog: "Watchdog",
  motor_fault: "Motor fault",
};

/** Events that start a failure: host-scheduled faults and faults the robot itself reported. */
const FAULT_EVENTS = new Set(["fault_injected", "estop_engaged", "motor_power_lost", "mcu_link_lost", "mcu_watchdog", "motor_fault"]);
const HW_EVENT_PREFIXES = ["estop", "motor_power", "mcu_", "motor_fault"];

function lastTick(run: MachineRun): number {
  return run.states[run.states.length - 1]?.tick ?? 0;
}

interface Segment {
  start: number;
  end: number;
  tone: SegmentTone;
}

function buildSegments(run: MachineRun, value: (tick: number) => SegmentTone): Segment[] {
  const out: Segment[] = [];
  for (const s of run.states) {
    const tone = value(s.tick);
    const last = out[out.length - 1];
    if (last && last.tone === tone && last.end === s.tick) last.end = s.tick + 1;
    else out.push({ start: s.tick, end: s.tick + 1, tone });
  }
  return out;
}

function evidenceTag(event: TraceEvent): string {
  if (event.type === "controlled_stop") return "capability_unavailable";
  if (event.type === "capability_revoked") return "dependency_unavailable";
  if (event.type === "component_unavailable") return String(event.payload.reason ?? "sample_unavailable");
  if (event.type === "goal_reached") return "goal";
  return event.type;
}

/* ---- Host causal graph (GET /runs/{id}/causal-graph): only the fields shown here ---- */
interface CausalEvidence {
  known?: boolean;
  reason?: string;
  age_ticks?: number | null;
  max_age_ticks?: number;
  valid?: boolean;
  rule_result?: boolean;
  unavailable_prerequisites?: string[];
  command?: { from_mm_s: number | null; to_mm_s: number };
  kind?: string;
  effect?: string;
  status?: string;
  error?: string;
}
interface CausalNode {
  event: TraceEvent;
  dependency_rule?: string;
  evidence?: CausalEvidence;
  tick_evidence?: { guest_matches_reference: boolean | null; output_mask?: { binary: string | null } };
}
interface CausalGraph {
  failure_event_id: number | null;
  nodes: CausalNode[];
  summary: string;
  unknown_evidence: { node?: string; reason: string }[];
}

function evidenceText(node: CausalNode | undefined): string | null {
  const ev = node?.evidence;
  if (!ev) return null;
  if (ev.known === false) return ev.reason ?? "evidence unknown";
  if (ev.command) return `target ${ev.command.from_mm_s ?? "?"} → 0 mm/s`;
  if (ev.unavailable_prerequisites) {
    return ev.unavailable_prerequisites.length ? `missing: ${ev.unavailable_prerequisites.join(", ")}` : "all prerequisites available";
  }
  if (ev.max_age_ticks !== undefined) {
    return `${ev.valid ? "valid" : "invalid"} · age ${ev.age_ticks ?? "none"} / ${ev.max_age_ticks}${ev.reason ? ` · ${ev.reason}` : ""}`;
  }
  if (ev.status) return `${ev.status}${ev.error ? ` · ${ev.error}` : ""}`;
  if (ev.kind) return `${ev.kind}${ev.effect ? ` · ${ev.effect}` : ""}`;
  return null;
}

function triggerDownload(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function TimeDebugger() {
  const { data, compile, client } = useWorkspace();
  const currentGraph = compile.graph ?? data.compile.graph!;
  const runs = data.runs;
  const [runId, setRunId] = useState(data.faulty.meta.runId);
  const run = runs.find((r) => r.meta.runId === runId) ?? runs[runs.length - 1] ?? data.faulty;
  const start = runStartTick(run);
  const end = lastTick(run);
  const [tick, setTick] = useState(run.metrics.firstRevocationTick ?? start);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<Speed>("10");
  const [eventFilter, setEventFilter] = useState("all");
  const logRef = useRef<HTMLDivElement>(null);

  // Decode every run against the specification it was recorded with, not the
  // one currently in the editor: node indices differ between specs.
  const [historicGraph, setHistoricGraph] = useState<{ hash: string; graph: MachineGraph | null } | null>(null);
  const runHash = run.meta.specHash;
  const knownGraph =
    currentGraph.specHash === runHash
      ? currentGraph
      : data.compile.graph?.specHash === runHash
        ? data.compile.graph
        : historicGraph?.hash === runHash
          ? historicGraph.graph
          : null;
  useEffect(() => {
    if (knownGraph || historicGraph?.hash === runHash) return;
    let cancelled = false;
    client
      .getGraphForHash(runHash)
      .then((g) => !cancelled && setHistoricGraph({ hash: runHash, graph: g }))
      .catch(() => !cancelled && setHistoricGraph({ hash: runHash, graph: null }));
    return () => {
      cancelled = true;
    };
  }, [client, runHash, knownGraph, historicGraph]);
  const graph = knownGraph ?? currentGraph;
  const graphMismatch = knownGraph === null;
  const requires = run.meta.requires ?? compile.spec?.control.requires ?? "navigation";

  useEffect(() => {
    setTick(run.metrics.firstRevocationTick ?? runStartTick(run));
    setPlaying(false);
  }, [run]);

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setTick((t) => {
        if (t >= end) {
          setPlaying(false);
          return end;
        }
        return Math.min(end, t + Number(speed));
      });
    }, 140);
    return () => window.clearInterval(id);
  }, [playing, speed, end]);

  const seek = useCallback(
    (value: number) => {
      setTick(Math.max(start, Math.min(end, value)));
      setPlaying(false);
    },
    [start, end],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable)) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        seek(tick - (e.shiftKey ? 10 : 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        seek(tick + (e.shiftKey ? 10 : 1));
      } else if (e.key === "Home") {
        e.preventDefault();
        seek(start);
      } else if (e.key === "End") {
        e.preventDefault();
        seek(end);
      } else if (e.key === " ") {
        e.preventDefault();
        setPlaying((p) => !p);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tick, start, end, seek]);

  const state = stateAt(run, tick);
  const output = outputAt(run, tick);
  const pct = (t: number) => (end > start ? ((t - start) / (end - start)) * 100 : 0);
  const maskKnown = output !== undefined && output.maskKnown !== false;
  const mask = BigInt(output?.availableMask ?? "0");

  const firstFaultTick = useMemo(() => {
    const ev = run.events.find((e) => FAULT_EVENTS.has(e.type));
    const scheduled = run.meta.faults.length ? Math.min(...run.meta.faults.map((f) => f.startTick)) : null;
    const candidates = [ev?.tick, scheduled].filter((t): t is number => typeof t === "number");
    return candidates.length ? Math.min(...candidates) : null;
  }, [run]);

  const tracks = useMemo(() => {
    const groups: { group: string; rows: { id: string; kind: string; segments: Segment[] }[] }[] = [];
    const componentRows = graph.componentOrder.map((id) => {
      const node = graph.nodes.find((n) => n.id === id);
      return {
        id,
        kind: "component",
        segments: buildSegments(run, (t) => {
          const s = stateAt(run, t);
          const age = s?.ages[id] ?? null;
          const valid = s?.valid[id] ?? false;
          const maxAge = node?.maxAgeTicks ?? 0;
          if (!valid || age === null || age > maxAge) return "bad";
          if (age > maxAge * 0.7) return "warn";
          return "ok";
        }),
      };
    });
    groups.push({ group: "Components", rows: componentRows });
    const capRows = graph.nodes
      .filter((n) => n.kind === "capability")
      .map((node) => ({
        id: node.id,
        kind: "capability",
        segments: buildSegments(run, (t) => (nodeAvailable(run, graph, t, node.id) ? "ok" : "bad")),
      }));
    groups.push({ group: "Capabilities", rows: capRows });
    groups.push({
      group: "Command",
      rows: [
        {
          id: "speed command",
          kind: "control",
          segments: buildSegments(run, (t) => {
            const o = outputAt(run, t);
            if (!o || o.transportStatus !== undefined && o.transportStatus !== "OK") return "bad";
            if (o.targetMmS > 0) return "ok";
            // Zero while authorized means the robot is at its goal, not stopped by a fault.
            return o.reason === 0 ? "warn" : "bad";
          }),
        },
      ],
    });
    return groups;
  }, [run, graph]);

  const markers = useMemo(() => {
    const laneEnds: number[] = [];
    const items = run.events
      .filter((e) => e.type in MARKER_LABEL)
      .map((e) => {
        const text = `${MARKER_LABEL[e.type]}${e.type.startsWith("capability") || e.type.startsWith("fault") ? ` ${e.node}` : ""} · ${e.tick}`;
        const left = end > start ? ((e.tick - start) / (end - start)) * 100 : 0;
        const width = Math.min(30, Math.max(6, text.length * 0.52));
        let lane = laneEnds.findIndex((laneEnd) => laneEnd < left);
        if (lane === -1) {
          lane = laneEnds.length;
          laneEnds.push(0);
        }
        laneEnds[lane] = left + width;
        return { id: e.eventId, text, left, lane, type: e.type };
      });
    return { items, lanes: Math.max(1, laneEnds.length) };
  }, [run, start, end]);

  const anchor =
    findLatestEventOfType(run, ["controlled_stop", "transport_error"], tick) ??
    findLatestEventOfType(run, ["capability_revoked"], tick) ??
    findLatestEventOfType(run, ["component_unavailable"], tick);
  const chain = anchor ? causalChain(run, anchor.eventId) : [];

  // Host evidence for the anchored failure: the rule that fired and the inputs/outputs it read.
  const [causal, setCausal] = useState<{ key: string; graph: CausalGraph | null; error: string | null } | null>(null);
  const causalKey = anchor ? `${run.meta.runId}:${anchor.eventId}` : null;
  useEffect(() => {
    if (!causalKey || !anchor || client.mode !== "live") return;
    if (causal?.key === causalKey) return;
    let cancelled = false;
    client
      .getCausalGraph(run.meta.runId, anchor.eventId)
      .then((g) => !cancelled && setCausal({ key: causalKey, graph: g as CausalGraph, error: null }))
      .catch((err: unknown) => !cancelled && setCausal({ key: causalKey, graph: null, error: err instanceof Error ? err.message : String(err) }));
    return () => {
      cancelled = true;
    };
  }, [client, causalKey, anchor, causal, run.meta.runId]);
  const causalGraph = causal?.key === causalKey ? causal?.graph ?? null : null;
  const causalByEvent = new Map((causalGraph?.nodes ?? []).map((n) => [n.event.eventId, n]));

  const filteredEvents = run.events.filter((e) => {
    if (eventFilter === "all") return true;
    if (eventFilter === "capability") return e.type.startsWith("capability") || e.type.startsWith("command") || e.type === "controlled_stop";
    if (eventFilter === "components") return e.type.startsWith("component") || e.type.startsWith("fault");
    return e.type === "transport_error" || HW_EVENT_PREFIXES.some((p) => e.type.startsWith(p));
  });

  const nearestEvent = useMemo(() => {
    let best: TraceEvent | null = null;
    for (const e of run.events) {
      if (!best || Math.abs(e.tick - tick) < Math.abs(best.tick - tick)) best = e;
    }
    return best;
  }, [run, tick]);

  useEffect(() => {
    const container = logRef.current;
    if (!container || !nearestEvent) return;
    const row = container.querySelector<HTMLElement>(`[data-event-id="${nearestEvent.eventId}"]`);
    if (!row) return;
    const target = row.offsetTop - container.clientHeight / 2 + row.clientHeight / 2;
    container.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
  }, [nearestEvent]);

  // Replay: re-execute the recorded inputs and compare every tick's decision.
  const [replay, setReplay] = useState<{ runId: string; report: ReplayReport | null; busy: boolean; error: string | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const id = run.meta.runId;
    if (data.replay.runId === id) {
      setReplay({ runId: id, report: data.replay, busy: false, error: null });
      return;
    }
    setReplay(null);
    if (client.mode !== "live") return;
    client
      .getReplayStatus(id)
      .then((report) => !cancelled && setReplay({ runId: id, report, busy: false, error: null }))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [client, run.meta.runId, data.replay]);
  const replayHere = replay?.runId === run.meta.runId ? replay : null;
  const canReplay = run.meta.kind !== "replay" && run.meta.status !== "RUNNING" && run.meta.status !== "CREATED";
  const runReplay = async () => {
    const id = run.meta.runId;
    setReplay({ runId: id, report: replayHere?.report ?? null, busy: true, error: null });
    try {
      const report = await client.replay(id);
      setReplay({ runId: id, report, busy: false, error: null });
    } catch (err) {
      setReplay({ runId: id, report: null, busy: false, error: err instanceof Error ? err.message : String(err) });
    }
  };

  const exportRun = () => {
    const url = client.exportUrl(run.meta.runId);
    if (url) {
      window.location.assign(url);
      return;
    }
    // In-browser engine: the trace is already here, so export it as JSON.
    const { eventsByTick: _index, ...trace } = run;
    void _index;
    triggerDownload(`aion-run-${run.meta.runId}.json`, JSON.stringify(trace, null, 2));
  };

  // Compare the selected run with its counterfactual: a fork's parent, or this run's latest fork.
  const pair = useMemo(() => {
    if (run.meta.parentRunId && run.meta.kind !== "replay") {
      const parent = runs.find((r) => r.meta.runId === run.meta.parentRunId);
      return parent ? { original: parent, fork: run } : null;
    }
    const forks = runs.filter((r) => r.meta.parentRunId === run.meta.runId && r.meta.kind !== "replay");
    const fork = forks[forks.length - 1];
    return fork ? { original: run, fork } : null;
  }, [run, runs]);
  const compareEnd = pair ? Math.min(lastTick(pair.original), lastTick(pair.fork)) : 0;
  const originalState = pair ? stateAt(pair.original, compareEnd) : undefined;
  const forkState = pair ? stateAt(pair.fork, compareEnd) : undefined;

  const decodedNames = graph.nodes
    .filter((n) => ((mask >> BigInt(n.index)) & 1n) === 1n)
    .map((n) => n.id);
  const missingNames = graph.nodes
    .filter((n) => ((mask >> BigInt(n.index)) & 1n) === 0n)
    .map((n) => n.id);

  const failed = run.metrics.firstRevocationTick !== null || run.meta.status === "FAILED" || run.meta.status === "STOPPED";
  const transportStatus = output?.transportStatus ?? "OK";

  return (
    <div className="dbg-page">
      <span className="sr-only" aria-live="polite">
        Tick {tick}, {formatTick(tick)}
      </span>

      <PageHeader
        title="Time Debugger"
        description="Replay, rewind and explain one recorded run. The causal chain is derived from the compiler graph and the evaluator's own availability mask, not guessed."
        actions={
          <>
            <Chip
              tone={failed ? "danger" : "success"}
              icon={failed ? <AlertTriangle size={12} /> : <Flag size={12} />}
            >
              {run.meta.status === "FAILED"
                ? "Failed · trace incomplete"
                : run.metrics.firstRevocationTick !== null
                  ? "Failure · controlled stop"
                  : run.meta.status === "STOPPED"
                    ? "Stopped"
                    : "Completed"}
            </Chip>
            <Chip tone="neutral" icon={<Flag size={12} />}>
              {run.meta.kind === "replay" ? "Replay" : run.meta.parentRunId ? "Forked run" : "Recorded run"} · {run.meta.mode}
            </Chip>
            <select className="select dbg-run-select" value={run.meta.runId} onChange={(e) => setRunId(e.target.value)} aria-label="Select run to debug">
              {runs.map((r) => (
                <option key={r.meta.runId} value={r.meta.runId}>
                  #{shortRunId(r.meta.runId)} · {r.meta.label}
                </option>
              ))}
            </select>
            <button className="btn btn-sm" type="button" onClick={() => void runReplay()} disabled={!canReplay || replayHere?.busy === true} title="Re-execute the recorded inputs and compare every decision with the trace">
              <RotateCcw size={12} aria-hidden="true" className={replayHere?.busy ? "spin" : ""} /> {replayHere?.busy ? "Replaying…" : "Replay"}
            </button>
            <button className="btn btn-sm" type="button" onClick={exportRun} title={client.mode === "live" ? "Download the trace bundle (zip: trace, metrics, generated artifacts, experiments)" : "Download this run's trace as JSON"}>
              <Download size={12} aria-hidden="true" /> Export
            </button>
          </>
        }
      />

      {graphMismatch && (
        <p className="dbg-note" role="status">
          This run was recorded with specification {runHash.slice(0, 12)}, which the host could not provide; tracks are decoded
          against the current graph and may be wrong.
        </p>
      )}
      {(replayHere?.report || replayHere?.error) && (
        <p
          className={`dbg-note ${
            replayHere.error || (replayHere.report?.mismatches ?? 0) > 0
              ? "is-bad"
              : (replayHere.report?.comparedTicks ?? 0) > 0
                ? "is-ok"
                : ""
          }`}
          role="status"
        >
          {replayHere.error
            ? `Replay unavailable: ${replayHere.error}`
            : `Replay of #${shortRunId(run.meta.runId)}: ${replayHere.report!.comparedTicks} ticks compared, ${replayHere.report!.mismatches} mismatches${
                replayHere.report!.firstMismatchTick !== null ? ` (first at tick ${replayHere.report!.firstMismatchTick})` : ""
              }${replayHere.report!.note ? ` · ${replayHere.report!.note}` : ""}`}
        </p>
      )}

      <div className="dbg-kpis">
        <Metric label="Run" value={`#${shortRunId(run.meta.runId)}`} hint={`${run.meta.mode} · seed ${run.meta.seed}`} />
        <Metric label="Ticks" value={run.metrics.ticks} unit={`× ${run.meta.stepMs} ms`} hint={`${(run.metrics.durationMs / 1000).toFixed(1)} s recorded`} />
        <Metric label="Revoked" value={run.metrics.revokedTicks} unit="ticks" tone={run.metrics.revokedTicks ? "danger" : "success"} hint={`first at tick ${run.metrics.firstRevocationTick ?? "n/a"}`} />
        <Metric label="Stop window" value={run.metrics.stopDurationMs ?? 0} unit="ms" tone="warning" hint="controlled stop duration" />
        <Metric label="Goal" value={run.metrics.goalReached ? "reached" : "not reached"} tone={run.metrics.goalReached ? "success" : "warning"} hint={`${formatMm(run.metrics.finalDistanceMm)} remaining`} />
      </div>

      <Panel
        className="dbg-timeline"
        title="Timeline"
        subtitle={`Run #${shortRunId(run.meta.runId)} · arrow keys step, Shift+arrows jump 10, Space plays`}
        actions={
          <div className="dbg-transport">
            <button className="btn btn-icon" type="button" onClick={() => seek(tick - 1)} aria-label="Step back one tick" title="Step back one tick (Left arrow)">
              <ChevronLeft size={14} />
            </button>
            <button className="btn btn-primary dbg-play" type="button" onClick={() => setPlaying((p) => !p)} aria-label={playing ? "Pause playback" : "Play recorded run"} title={playing ? "Pause (Space)" : "Play (Space)"}>
              {playing ? <Pause size={13} /> : <Play size={13} />} {playing ? "Pause" : "Play"}
            </button>
            <button className="btn btn-icon" type="button" onClick={() => seek(tick + 1)} aria-label="Step forward one tick" title="Step forward one tick (Right arrow)">
              <ChevronRight size={14} />
            </button>
            <div className="dbg-speed">
              <Segmented
                value={speed}
                onChange={setSpeed}
                label="Playback speed"
                options={[
                  { id: "1", label: "1×" },
                  { id: "5", label: "5×" },
                  { id: "10", label: "10×" },
                ]}
              />
            </div>
            <button className="btn btn-sm" type="button" onClick={() => seek(run.metrics.firstRevocationTick ?? start)} disabled={run.metrics.firstRevocationTick === null} title={`Jump to the first revocation of ${requires}`}>
              <AlertTriangle size={12} aria-hidden="true" /> Jump to first revoke
            </button>
            <button className="btn btn-sm" type="button" onClick={() => seek(firstFaultTick ?? start)} disabled={firstFaultTick === null} title="Jump to the first injected or robot-reported fault">
              <Flag size={12} aria-hidden="true" /> Jump to fault
            </button>
          </div>
        }
        flush
      >
        <div className="track-list">
          <div className="track-marker-lane" style={{ height: markers.lanes * 18 + 8 }} aria-hidden="true">
            {markers.items.map((m) => (
              <span
                key={m.id}
                className={`track-marker marker-${m.type}`}
                style={{ left: `${m.left}%`, top: m.lane * 18 }}
              >
                <span className="track-marker-pin" />
                <span className="track-marker-text">{m.text}</span>
              </span>
            ))}
          </div>

          {tracks.map((group) => (
            <div className="track-group" key={group.group}>
              <div className="track-group-label">{group.group}</div>
              {group.rows.map((row) => (
                <div className="track-row" key={row.id}>
                  <span className={`track-label track-${row.kind}`}>{row.id}</span>
                  <div className="track-bar">
                    {row.segments.map((s) => {
                      const width = Math.max(0.25, pct(s.end) - pct(s.start));
                      const label =
                        row.kind === "control"
                          ? s.tone === "ok" ? "moving" : s.tone === "warn" ? "zero (authorized)" : "stopped"
                          : s.tone === "ok" ? "available" : s.tone === "warn" ? "near limit" : "unavailable";
                      return (
                        <span
                          key={s.start}
                          className={`track-seg seg-${s.tone}`}
                          style={{ left: `${pct(s.start)}%`, width: `${width}%` }}
                          title={`${row.id} · ${label} · ticks ${s.start}–${s.end}`}
                          tabIndex={0}
                          aria-label={`${row.id}, ${label}, ticks ${s.start} to ${s.end}`}
                          onClick={() => seek(s.start)}
                        >
                          {width >= 9 && <span className="track-seg-text">{label}</span>}
                        </span>
                      );
                    })}
                    <span className="track-playhead" style={{ left: `${pct(tick)}%` }} aria-hidden="true" />
                  </div>
                </div>
              ))}
            </div>
          ))}

          <div className="track-axis">
            {Array.from({ length: 7 }).map((_, i) => {
              const t = start + Math.round(((end - start) / 6) * i);
              return (
                <span key={i} style={{ left: `${pct(t)}%` }}>
                  {((t * run.meta.stepMs) / 1000).toFixed(1)}s
                </span>
              );
            })}
          </div>
        </div>

        <div className="dbg-scrub">
          <input
            type="range"
            min={start}
            max={end}
            value={tick}
            onChange={(e) => seek(Number(e.target.value))}
            aria-label="Seek tick"
          />
          <span className="dbg-tick-readout">
            <span className="mono">{formatTick(tick, run.meta.stepMs)}</span>
            <span className="hint">tick {tick}</span>
          </span>
        </div>

        <div className="track-legend">
          <span className="legend-item"><i className="legend-swatch seg-ok" /> available / moving</span>
          <span className="legend-item"><i className="legend-swatch seg-warn" /> near freshness limit / zero while authorized</span>
          <span className="legend-item"><i className="legend-swatch seg-bad" /> unavailable / stopped</span>
          <span className="legend-item"><i className="legend-pin" /> capability, fault or robot event</span>
          <span className="legend-item">Axis: seconds from run start · {run.meta.stepMs} ms per tick</span>
        </div>
      </Panel>

      <Panel
        className="dbg-chain-card"
        title="Causal failure chain"
        subtitle={
          causalGraph
            ? causalGraph.summary
            : "Derived from the dependency graph and the evaluator's availability mask; unknown evidence is shown as unknown"
        }
      >
        {chain.length === 0 ? (
          <EmptyState
            icon={<GitFork size={15} />}
            title="No failure to explain"
            body={
              run.metrics.firstRevocationTick !== null
                ? "Seek to or past a revocation to see the evidence chain the debugger reconstructs."
                : "This run recorded no revocation, controlled stop or transport error."
            }
          />
        ) : (
          <>
            <div className="chain-flow">
              {chain.map((e, i) => {
                const isStop = e.type === "controlled_stop" || e.type === "transport_error";
                const isBad = isStop || e.type.includes("revoked") || e.type.includes("unavailable") || FAULT_EVENTS.has(e.type);
                const isOk = e.type.includes("restored") || e.type === "goal_reached";
                const node = causalByEvent.get(e.eventId);
                const detail = evidenceText(node);
                return (
                  <Fragment key={e.eventId}>
                    <button
                      type="button"
                      className={`chain-node ${isStop ? "is-stop" : isBad ? "is-bad" : isOk ? "is-ok" : "is-neutral"}`}
                      onClick={() => seek(e.tick)}
                      aria-label={`Seek to tick ${e.tick}: ${e.node} ${TYPE_LABEL[e.type] ?? e.type}`}
                      title={node?.dependency_rule ?? undefined}
                    >
                      <span className="chain-node-head">
                        <span className="chain-node-icon" aria-hidden="true">
                          {isBad ? <AlertTriangle size={13} /> : <GitFork size={13} />}
                        </span>
                        <span className="chain-node-title">{e.node}</span>
                      </span>
                      <span className="chain-node-state">{TYPE_LABEL[e.type] ?? e.type}</span>
                      <span className="chain-node-time">{formatTick(e.tick, run.meta.stepMs)} · tick {e.tick}</span>
                      <span className="chain-node-evidence">{detail ?? evidenceTag(e)}</span>
                    </button>
                    {i < chain.length - 1 && <span className="chain-arrow" aria-hidden="true"><ArrowRight size={14} /></span>}
                  </Fragment>
                );
              })}
            </div>
            {causalGraph && (
              <table className="table dbg-rule-table">
                <thead>
                  <tr>
                    <th>Tick</th>
                    <th>Node</th>
                    <th>Rule</th>
                    <th>Input / output evidence</th>
                    <th>Evaluator vs reference</th>
                  </tr>
                </thead>
                <tbody>
                  {causalGraph.nodes.map((n) => (
                    <tr key={n.event.eventId} className="is-clickable" onClick={() => seek(n.event.tick)}>
                      <td className="dbg-ev-tick">{n.event.tick}</td>
                      <td className="dbg-ev-node">{n.event.node}</td>
                      <td className="mono">{n.dependency_rule ?? "n/a"}</td>
                      <td>{evidenceText(n) ?? "n/a"}</td>
                      <td>
                        {n.tick_evidence?.guest_matches_reference === true
                          ? "match"
                          : n.tick_evidence?.guest_matches_reference === false
                            ? "MISMATCH"
                            : "unknown"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {causalGraph && causalGraph.unknown_evidence.length > 0 && (
              <p className="dbg-note is-bad">
                Unknown evidence: {causalGraph.unknown_evidence.map((u) => u.reason).join("; ")}
              </p>
            )}
            {causal?.key === causalKey && causal?.error && <p className="dbg-note is-bad">Host evidence unavailable: {causal.error}</p>}
          </>
        )}
      </Panel>

      <div className="dbg-mid">
        <Panel className="dbg-inspector" title="State inspector" subtitle={`Tick ${tick} · ${formatTick(tick, run.meta.stepMs)}`}>
          <div className="dbg-kv-group">
            <div className="dbg-kv-title">Motion</div>
            <div className="kv"><dt>Position</dt><dd>{formatMm(state?.xMm ?? 0)}</dd></div>
            <div className="kv"><dt>Velocity</dt><dd>{formatSpeed(state?.vMmS ?? 0)}</dd></div>
            <div className="kv"><dt>Commanded target</dt><dd>{formatSpeed(output?.targetMmS ?? 0)}</dd></div>
            <div className="kv"><dt>Goal</dt><dd>{formatMm(run.meta.goalMm)}</dd></div>
          </div>
          <div className="dbg-kv-group">
            <div className="dbg-kv-title">Control</div>
            <div className="kv">
              <dt>Reason</dt>
              <dd>{transportStatus !== "OK" ? `TRANSPORT ${transportStatus}` : output?.reason === 1 ? "CAPABILITY_UNAVAILABLE" : output ? "AUTHORIZED" : "no output"}</dd>
            </div>
            <div className="kv"><dt>Fault</dt><dd>{state?.fault ?? "none"}</dd></div>
            <div className="kv"><dt>{requires}</dt><dd>{!maskKnown ? "unknown" : nodeAvailable(run, graph, tick, requires) ? "available" : "revoked"}</dd></div>
          </div>
          <div className="dbg-kv-group">
            <div className="dbg-kv-title">Available mask</div>
            {maskKnown ? (
              <>
                <div className="dbg-mask-names">
                  {decodedNames.map((n) => (
                    <span className="dbg-mask-chip is-up" key={n}>{n}</span>
                  ))}
                  {missingNames.map((n) => (
                    <span className="dbg-mask-chip is-down" key={n}>{n}</span>
                  ))}
                </div>
                <div className="kv"><dt>Raw bits</dt><dd className="mono">{mask.toString(2).padStart(graph.nodes.length, "0")}</dd></div>
              </>
            ) : (
              <div className="kv"><dt>Mask</dt><dd>unknown (no accepted reply at this tick)</dd></div>
            )}
          </div>
          <div className="dbg-kv-group">
            <div className="dbg-kv-title">Component health</div>
            {graph.componentOrder.map((id) => {
              const node = graph.nodes.find((n) => n.id === id);
              const age = state?.ages[id] ?? null;
              const maxAge = node?.maxAgeTicks ?? 0;
              const valid = state?.valid[id] ?? false;
              const available = valid && age !== null && age <= maxAge;
              return (
                <div className="kv" key={id}>
                  <dt>{id}</dt>
                  <dd>
                    {age ?? "unknown"} / {maxAge} ticks · {available ? "available" : "unavailable"}
                  </dd>
                </div>
              );
            })}
          </div>
        </Panel>

        <Panel
          className="dbg-events"
          title="Event log"
          subtitle={`${filteredEvents.length} events · host, guest and host-observed are labelled`}
          actions={
            <select className="select dbg-event-filter" value={eventFilter} onChange={(e) => setEventFilter(e.target.value)} aria-label="Filter events">
              <option value="all">All events</option>
              <option value="capability">Capability &amp; command</option>
              <option value="components">Components &amp; faults</option>
              <option value="robot">Robot &amp; transport</option>
            </select>
          }
          flush
        >
          <div className="dbg-event-scroll" ref={logRef}>
            {filteredEvents.length === 0 ? (
              <EmptyState icon={<Flag size={15} />} title="No events" body="No recorded events match this filter." />
            ) : (
              <table className="table dbg-event-table">
                <thead>
                  <tr>
                    <th>Tick</th>
                    <th>Event</th>
                    <th>Node</th>
                    <th>Source</th>
                    <th>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredEvents.map((e) => (
                    <tr
                      key={e.eventId}
                      data-event-id={e.eventId}
                      className={`is-clickable ${nearestEvent?.eventId === e.eventId ? "is-selected" : ""}`}
                      onClick={() => seek(e.tick)}
                      tabIndex={0}
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter" || ev.key === " ") {
                          ev.preventDefault();
                          seek(e.tick);
                        }
                      }}
                    >
                      <td className="dbg-ev-tick">{e.tick}</td>
                      <td>{TYPE_LABEL[e.type] ?? e.type}</td>
                      <td className="dbg-ev-node">{e.node}</td>
                      <td>
                        <span className={`src-tag src-${e.source === "guest_supervisor" || e.source === "hardware" ? "guest" : e.source === "host" ? "host" : "derived"}`}>
                          {e.source === "guest_supervisor" ? "guest" : e.source === "host" ? "host" : e.source === "hardware" ? "robot" : "host-observed"}
                        </span>
                      </td>
                      <td className="dbg-event-detail">
                        {typeof e.payload.reason === "string" ? e.payload.reason : ""}
                        {typeof e.payload.age_ticks === "number" ? ` · age ${e.payload.age_ticks}` : ""}
                        {typeof e.payload.error === "string" ? e.payload.error : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Panel>
      </div>

      <Panel
        className="dbg-compare"
        title="Comparison"
        subtitle={
          pair
            ? `Original #${shortRunId(pair.original.meta.runId)} vs fork #${shortRunId(pair.fork.meta.runId)} at common tick ${compareEnd}`
            : "Fork this run in the Experiment Lab to compare it with a counterfactual"
        }
        actions={
          <Link className="btn btn-sm" to="/experiments">
            Open in Experiment Lab <ArrowRight size={12} aria-hidden="true" />
          </Link>
        }
      >
        {!pair ? (
          <EmptyState
            icon={<GitFork size={15} />}
            title="No fork of this run yet"
            body="A fork restores a checkpoint of this run, changes one fault window and records a new run you can compare here."
          />
        ) : (
          <div className="dbg-compare-grid">
            <div className="dbg-compare-item">
              <span className="dbg-compare-label">Revoked ticks</span>
              <span className="dbg-compare-values"><b>{pair.original.metrics.revokedTicks}</b> → <b className="is-ok">{pair.fork.metrics.revokedTicks}</b></span>
            </div>
            <div className="dbg-compare-item">
              <span className="dbg-compare-label">Stop window</span>
              <span className="dbg-compare-values"><b>{pair.original.metrics.stopDurationMs ?? 0} ms</b> → <b className="is-ok">{pair.fork.metrics.stopDurationMs ?? 0} ms</b></span>
            </div>
            <div className="dbg-compare-item">
              <span className="dbg-compare-label">Progress at tick {compareEnd}</span>
              <span className="dbg-compare-values"><b>{formatMm(originalState?.xMm ?? 0)}</b> → <b className="is-ok">{formatMm(forkState?.xMm ?? 0)}</b></span>
            </div>
            <div className="dbg-compare-item">
              <span className="dbg-compare-label">Goal</span>
              <span className="dbg-compare-values">
                <StatusDot tone={pair.original.metrics.goalReached ? "ok" : "warn"} label={pair.original.metrics.goalReached ? "reached" : "stopped"} /> →{" "}
                <StatusDot tone={pair.fork.metrics.goalReached ? "ok" : "warn"} label={pair.fork.metrics.goalReached ? "reached" : "stopped"} />
              </span>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
