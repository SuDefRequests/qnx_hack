import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Flag,
  GitFork,
  Pause,
  Play,
  RotateCcw,
} from "lucide-react";
import { Link } from "react-router-dom";
import { useWorkspace } from "../app/WorkspaceProvider";
import { ChronosPanel } from "../components/ChronosPanel";
import {
  Chip,
  EmptyState,
  Metric,
  PageHeader,
  Panel,
  Segmented,
  StatusDot,
} from "../components/ui";
import type { MachineRun, TraceEvent } from "@aion/engine";
import type { ReplayView } from "../api/client";
import {
  causalChain,
  findLatestEventOfType,
  formatMm,
  formatSpeed,
  formatTick,
  nodeAvailable,
  outputAt,
  runStartTick,
  stateAt,
  runRef,
} from "../lib/run";

type Speed = "1" | "5" | "10";
type SegmentTone = "ok" | "warn" | "bad";

const TYPE_LABEL: Record<string, string> = {
  component_unavailable: "Component unavailable",
  component_available: "Component available",
  capability_revoked: "Capability revoked",
  capability_restored: "Capability restored",
  resource_lost: "Resource lost",
  resource_restored: "Resource restored",
  command_limited: "Speed limited",
  command_restored: "Nominal command",
  controlled_stop: "Controlled stop",
  goal_reached: "Goal reached",
  fault_injected: "Fault injected",
  fault_cleared: "Fault window end",
  run_started: "Run started",
  run_ended: "Run ended",
};

const MARKER_LABEL: Record<string, string> = {
  fault_injected: "Fault in",
  fault_cleared: "Fault out",
  capability_revoked: "revoked",
  capability_restored: "restored",
  command_limited: "Limit",
  controlled_stop: "Stop",
  goal_reached: "Goal",
};

function formatNs(ns: number | null | undefined): string {
  if (ns === null || ns === undefined) return "not measured";
  return ns >= 1000 ? `${(ns / 1000).toFixed(2)} µs` : `${ns} ns`;
}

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
  if (event.type === "capability_revoked" || event.type === "resource_lost") {
    const via = event.payload.via;
    return typeof via === "string" && via ? via : "dependency_unavailable";
  }
  if (event.type === "command_limited") return String(event.payload.action ?? "degraded");
  if (event.type === "component_unavailable") return String(event.payload.reason ?? "sample_unavailable");
  if (event.type === "goal_reached") return "goal";
  return event.type;
}

export function TimeDebugger() {
  const { data, compile, client, replay, runtime } = useWorkspace();
  const graph = compile.graph ?? data.compile.graph!;
  const spec = compile.spec ?? data.compile.spec!;
  const runs = data.runs;
  const [replays, setReplays] = useState<Record<string, ReplayView>>(() => ({ [data.replay.runId]: data.replay }));
  const [replaying, setReplaying] = useState(false);
  const [replayError, setReplayError] = useState<string | null>(null);
  const [runId, setRunId] = useState(data.faulty.meta.runId);
  const run = runs.find((r) => r.meta.runId === runId) ?? data.faulty;
  const start = runStartTick(run);
  const end = lastTick(run);
  const [tick, setTick] = useState(data.faulty.metrics.firstRevocationTick ?? start);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<Speed>("10");
  const [eventFilter, setEventFilter] = useState("all");
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setTick(run.metrics.firstRevocationTick ?? runStartTick(run));
    setPlaying(false);
    setReplayError(null);
  }, [run]);

  // Show the latest stored replay of the selected run, if the host has one.
  useEffect(() => {
    let cancelled = false;
    const id = run.meta.runId;
    if (replays[id]) return;
    client
      .getReplays(id)
      .then((list) => {
        const latest = list[list.length - 1];
        if (!cancelled && latest) setReplays((r) => ({ ...r, [id]: latest }));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [client, run.meta.runId, replays]);

  const runReplay = async () => {
    setReplaying(true);
    setReplayError(null);
    try {
      const report = await replay(run.meta.runId);
      setReplays((r) => ({ ...r, [report.runId]: report }));
    } catch (err) {
      setReplayError(err instanceof Error ? err.message : String(err));
    } finally {
      setReplaying(false);
    }
  };
  const replayReport = replays[run.meta.runId];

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

  const seek = (value: number) => {
    setTick(Math.max(start, Math.min(end, value)));
    setPlaying(false);
  };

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
  }, [tick, start, end]);

  const state = stateAt(run, tick);
  const output = outputAt(run, tick);
  const pct = (t: number) => (end > start ? ((t - start) / (end - start)) * 100 : 0);
  const mask = BigInt(output?.availableMask ?? "0");

  const tracks = useMemo(() => {
    const groups: { group: string; rows: { id: string; kind: string; segments: Segment[] }[] }[] = [];
    const componentRows = graph.componentOrder.map((id) => {
      const node = graph.nodes.find((n) => n.id === id)!;
      return {
        id,
        kind: "component",
        segments: buildSegments(run, (t) => {
          const s = stateAt(run, t);
          const age = s?.ages[id] ?? null;
          const valid = s?.valid[id] ?? false;
          const maxAge = node.maxAgeTicks ?? 0;
          if (!valid || age === null || age > maxAge) return "bad";
          // Fresh, but lost through a relation (motor consumes drive_power).
          if (!nodeAvailable(run, graph, t, id)) return "bad";
          if (age > maxAge * 0.7) return "warn";
          return "ok";
        }),
      };
    });
    groups.push({ group: "Components", rows: componentRows });
    const resourceRows = graph.nodes
      .filter((n) => n.kind === "resource")
      .map((node) => ({
        id: node.id,
        kind: "resource",
        segments: buildSegments(run, (t) => (nodeAvailable(run, graph, t, node.id) ? "ok" : "bad")),
      }));
    if (resourceRows.length) groups.push({ group: "Resources", rows: resourceRows });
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
          id: "target speed",
          kind: "control",
          segments: buildSegments(run, (t) => {
            const o = outputAt(run, t);
            if (!o) return "bad";
            if (o.targetMmS === 0) return "bad";
            // A degraded fallback (speed_limit) is in force.
            return o.reason !== null && o.reason !== graph.law.nominalReason ? "warn" : "ok";
          }),
        },
      ],
    });
    return groups;
  }, [run, graph]);

  const markers = useMemo(() => {
    const wanted = new Set(["fault_injected", "fault_cleared", "capability_revoked", "capability_restored", "command_limited", "controlled_stop", "goal_reached"]);
    const laneEnds: number[] = [];
    const items = run.events
      .filter((e) => wanted.has(e.type))
      .map((e) => {
        const text = `${MARKER_LABEL[e.type] ?? e.type}${e.type.startsWith("capability") ? ` ${e.node}` : e.type === "fault_injected" || e.type === "fault_cleared" ? ` ${e.node}` : ""} · ${e.tick}`;
        const left = pct(e.tick);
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
    findLatestEventOfType(run, ["controlled_stop"], tick) ??
    findLatestEventOfType(run, ["command_limited"], tick) ??
    findLatestEventOfType(run, ["capability_revoked"], tick) ??
    findLatestEventOfType(run, ["component_unavailable"], tick);
  const chain = anchor ? causalChain(run, anchor.eventId) : [];

  const filteredEvents = run.events.filter((e) => {
    if (eventFilter === "all") return true;
    if (eventFilter === "capability") return e.type.startsWith("capability") || e.type.startsWith("command") || e.type.startsWith("resource") || e.type === "controlled_stop";
    if (eventFilter === "components") return e.type.startsWith("component") || e.type.startsWith("fault");
    return e.type === "transport_error";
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

  const fork = data.fork;
  const faultedRun = data.faulty;
  const compareEnd = Math.min(lastTick(faultedRun), lastTick(fork));
  const faultedState = stateAt(faultedRun, compareEnd);
  const forkState = stateAt(fork, compareEnd);

  const decodedNames = graph.nodes
    .filter((n) => ((mask >> BigInt(n.index)) & 1n) === 1n)
    .map((n) => n.id);
  const missingNames = graph.nodes
    .filter((n) => ((mask >> BigInt(n.index)) & 1n) === 0n)
    .map((n) => n.id);

  return (
    <div className="dbg-page">
      <span className="sr-only" aria-live="polite">
        Tick {tick}, {formatTick(tick)}
      </span>

      <PageHeader
        title="Time Debugger"
        description="Replay, rewind and explain one recorded run. The causal chain is derived from the compiler graph and the guest's own availability mask, not guessed."
        actions={
          <>
            <Chip
              tone={run.metrics.revokedTicks > 0 ? "danger" : "success"}
              icon={run.metrics.revokedTicks > 0 ? <AlertTriangle size={12} /> : <Flag size={12} />}
            >
              {run.metrics.revokedTicks > 0 ? "Failure · controlled stop" : "Completed"}
            </Chip>
            <Chip tone="neutral" icon={<Flag size={12} />}>
              {run.meta.parentRunId ? "Forked run" : "Recorded run"}
            </Chip>
            {replayReport && (
              <Chip
                tone={replayReport.mismatches === 0 ? "success" : "danger"}
                icon={<RotateCcw size={12} />}
              >
                <span title={`${replayReport.note}${replayReport.replayedAt ? ` · ${new Date(replayReport.replayedAt).toLocaleString()}` : ""}`}>
                  Replay {replayReport.comparedTicks - replayReport.mismatches}/{replayReport.comparedTicks} match · {replayReport.mode === "LIVE_QNX" ? "QNX" : "host model"}
                </span>
              </Chip>
            )}
            <button
              className="btn btn-sm"
              type="button"
              onClick={runReplay}
              disabled={replaying || runtime.busy}
              title={run.meta.mode === "LIVE_QNX" ? "Send the recorded inputs to the QNX guest again and compare every tick" : "Re-run the recorded inputs through the host model and compare every tick"}
            >
              <RotateCcw size={12} aria-hidden="true" /> {replaying ? "Replaying…" : run.meta.mode === "LIVE_QNX" ? "Replay on QNX" : "Replay"}
            </button>
            <select className="select dbg-run-select" value={runId} onChange={(e) => setRunId(e.target.value)} aria-label="Select run to debug">
              {runs.map((r) => (
                <option key={r.meta.runId} value={r.meta.runId}>
                  #{runRef(r.meta.runId)} · {r.meta.label}
                </option>
              ))}
            </select>
          </>
        }
      />

      {replayError && <p className="hint exp-error" role="alert">Replay failed: {replayError}</p>}
      <div className="dbg-kpis">
        <Metric label="Run" value={`#${runRef(run.meta.runId)}`} hint={`${run.meta.mode === "LIVE_QNX" ? `QNX · ${run.meta.buildId}` : "SIMULATED"} · seed ${run.meta.seed}`} />
        <Metric label="Ticks" value={run.metrics.ticks} unit="× 20 ms" hint={`${(run.metrics.durationMs / 1000).toFixed(1)} s recorded`} />
        <Metric label="Revoked" value={run.metrics.revokedTicks} unit="ticks" tone={run.metrics.revokedTicks ? "danger" : "success"} hint={`first at tick ${run.metrics.firstRevocationTick ?? "n/a"}`} />
        <Metric label="Stop window" value={run.metrics.stopDurationMs ?? 0} unit="ms" tone="warning" hint="controlled stop duration" />
        <Metric label="Goal" value={run.metrics.goalReached ? "reached" : "not reached"} tone={run.metrics.goalReached ? "success" : "warning"} hint={`${formatMm(run.metrics.finalDistanceMm)} remaining`} />
      </div>

      <Panel
        className="dbg-timeline"
        title="Timeline"
        subtitle={`Run #${runRef(run.meta.runId)} · arrow keys step, Shift+arrows jump 10, Space plays`}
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
            <button className="btn btn-sm" type="button" onClick={() => seek(run.metrics.firstRevocationTick ?? start)} disabled={run.metrics.firstRevocationTick === null} title={`Jump to the first ${graph.law.gate} revocation`}>
              <AlertTriangle size={12} aria-hidden="true" /> Jump to first revoke
            </button>
            <button className="btn btn-sm" type="button" onClick={() => seek(run.meta.faults[0]?.startTick ?? start)} disabled={run.meta.faults.length === 0} title="Jump to the first fault injection">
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
                className={`track-marker marker-${m.type} ${m.left > 80 ? "is-end" : ""}`}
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
                        s.tone === "ok" ? "available" : s.tone === "warn" ? "near limit" : "unavailable";
                      return (
                        <span
                          key={s.start}
                          className={`track-seg seg-${s.tone}`}
                          style={{ left: `${pct(s.start)}%`, width: `${width}%` }}
                          title={`${row.id} · ${label} · ticks ${s.start}–${s.end}`}
                          tabIndex={0}
                          aria-label={`${row.id}, ${label}, ticks ${s.start} to ${s.end}`}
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
                  {(t * 0.02).toFixed(1)}s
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
            <span className="mono">{formatTick(tick)}</span>
            <span className="hint">tick {tick}</span>
          </span>
        </div>

        <div className="track-legend">
          <span className="legend-item"><i className="legend-swatch seg-ok" /> available / moving</span>
          <span className="legend-item"><i className="legend-swatch seg-warn" /> near freshness limit / speed limited</span>
          <span className="legend-item"><i className="legend-swatch seg-bad" /> unavailable / stopped</span>
          <span className="legend-item"><i className="legend-pin" /> capability or fault event</span>
          <span className="legend-item">Axis: seconds from run start · 20 ms per tick</span>
        </div>
      </Panel>

      <Panel
        className="dbg-chain-card"
        title="Causal failure chain"
        subtitle="Recorded evidence links between events (from the compiled plan and the guest's availability mask); unknown evidence is shown as unknown"
      >
        {chain.length === 0 ? (
          <EmptyState
            icon={<GitFork size={15} />}
            title="No failure to explain"
            body="Seek to or past a revocation to see the evidence chain the debugger reconstructs."
          />
        ) : (
          <div className="chain-flow">
            {chain.map((e, i) => {
              const isStop = e.type === "controlled_stop";
              const isBad = isStop || e.type.includes("revoked") || e.type.includes("unavailable");
              const isOk = e.type.includes("restored") || e.type === "goal_reached";
              return (
                <Fragment key={e.eventId}>
                  <button
                    type="button"
                    className={`chain-node ${isStop ? "is-stop" : isBad ? "is-bad" : isOk ? "is-ok" : "is-neutral"}`}
                    onClick={() => seek(e.tick)}
                    aria-label={`Seek to tick ${e.tick}: ${e.node} ${TYPE_LABEL[e.type] ?? e.type}`}
                  >
                    <span className="chain-node-head">
                      <span className="chain-node-icon" aria-hidden="true">
                        {isStop ? <AlertTriangle size={13} /> : isBad ? <AlertTriangle size={13} /> : <GitFork size={13} />}
                      </span>
                      <span className="chain-node-title">{e.node}</span>
                    </span>
                    <span className="chain-node-state">{TYPE_LABEL[e.type] ?? e.type}</span>
                    <span className="chain-node-time">{formatTick(e.tick)} · tick {e.tick}</span>
                    <span className="chain-node-evidence">{evidenceTag(e)}</span>
                  </button>
                  {i < chain.length - 1 && <span className="chain-arrow" aria-hidden="true"><ArrowRight size={14} /></span>}
                </Fragment>
              );
            })}
          </div>
        )}
      </Panel>

      <ChronosPanel run={run} spec={spec} graph={graph} tick={tick} onSeek={seek} onOpenRun={setRunId} />

      <div className="dbg-mid">
        <Panel className="dbg-inspector" title="State inspector" subtitle={`Tick ${tick} · ${formatTick(tick)}`}>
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
              <dt>Command law</dt>
              <dd>{output?.reason === null || output?.reason === undefined ? "no reply" : `${graph.law.reasons[output.reason] ?? "unknown"} (reason ${output.reason})`}</dd>
            </div>
            <div className="kv"><dt>Fault</dt><dd>{state?.fault ?? "none"}</dd></div>
            <div className="kv"><dt>{graph.law.gate}</dt><dd>{nodeAvailable(run, graph, tick, graph.law.gate) ? "granted" : "revoked"}</dd></div>
          </div>
          <div className="dbg-kv-group">
            <div className="dbg-kv-title">Policy reply</div>
            <div className="kv"><dt>Evaluated by</dt><dd>{run.meta.mode === "LIVE_QNX" ? "aion_supervisor (QNX guest)" : "host model"}</dd></div>
            <div className="kv"><dt>Transport</dt><dd>{output?.transportStatus ?? "unknown"}{output?.errorCode ? ` · ${output.errorCode}` : ""}</dd></div>
            <div className="kv"><dt>Guest eval</dt><dd className="mono">{run.meta.mode === "LIVE_QNX" ? formatNs(output?.evalNs) : "not measured"}</dd></div>
            <div className="kv"><dt>MsgSend round trip</dt><dd className="mono">{formatNs(output?.ipcNs)}</dd></div>
            <div className="kv"><dt>Shadow check</dt><dd>{output?.shadowMatch === true ? "guest = host model" : output?.shadowMatch === false ? "MISMATCH" : run.meta.mode === "LIVE_QNX" ? "no guest reply" : "n/a (host model)"}</dd></div>
          </div>
          <div className="dbg-kv-group">
            <div className="dbg-kv-title">Available mask</div>
            <div className="dbg-mask-names">
              {decodedNames.map((n) => (
                <span className="dbg-mask-chip is-up" key={n}>{n}</span>
              ))}
              {missingNames.map((n) => (
                <span className="dbg-mask-chip is-down" key={n}>{n}</span>
              ))}
            </div>
            <div className="kv"><dt>Raw bits</dt><dd className="mono">{mask.toString(2).padStart(graph.nodes.length, "0")}</dd></div>
          </div>
          <div className="dbg-kv-group">
            <div className="dbg-kv-title">Component health</div>
            {graph.componentOrder.map((id) => {
              const node = graph.nodes.find((n) => n.id === id)!;
              const age = state?.ages[id] ?? null;
              const maxAge = node.maxAgeTicks ?? 0;
              const valid = state?.valid[id] ?? false;
              const available = nodeAvailable(run, graph, tick, id);
              return (
                <div className="kv" key={id}>
                  <dt>{id}</dt>
                  <dd>
                    {valid ? `${age ?? "unknown"} / ${maxAge} ticks` : "invalid sample"} · {available ? "available" : "unavailable"}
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
              <option value="capability">Capability</option>
              <option value="components">Components</option>
            </select>
          }
          flush
        >
          <div className="dbg-event-scroll" ref={logRef}>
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
                      <span className={`src-tag src-${e.source === "guest_supervisor" ? "guest" : e.source === "host" ? "host" : "derived"}`}>
                        {e.source === "guest_supervisor" ? "guest" : e.source === "host" ? "host" : "host-observed"}
                      </span>
                    </td>
                    <td className="dbg-event-detail">
                      {typeof e.payload.reason === "string" ? e.payload.reason : ""}
                      {typeof e.payload.age_ticks === "number" ? ` · age ${e.payload.age_ticks}` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>

      <Panel
        className="dbg-compare"
        title="Comparison"
        subtitle={`Faulted run #${runRef(faultedRun.meta.runId)} vs mitigated fork #${runRef(fork.meta.runId)} at common tick ${compareEnd}`}
        actions={
          <Link className="btn btn-sm" to="/experiments">
            Open in Experiment Lab <ArrowRight size={12} aria-hidden="true" />
          </Link>
        }
      >
        <div className="dbg-compare-grid">
          <div className="dbg-compare-item">
            <span className="dbg-compare-label">Revoked ticks</span>
            <span className="dbg-compare-values"><b>{faultedRun.metrics.revokedTicks}</b> → <b className="is-ok">{fork.metrics.revokedTicks}</b></span>
          </div>
          <div className="dbg-compare-item">
            <span className="dbg-compare-label">Stop window</span>
            <span className="dbg-compare-values"><b>{faultedRun.metrics.stopDurationMs ?? 0} ms</b> → <b className="is-ok">{fork.metrics.stopDurationMs ?? 0} ms</b></span>
          </div>
          <div className="dbg-compare-item">
            <span className="dbg-compare-label">Progress at tick {compareEnd}</span>
            <span className="dbg-compare-values"><b>{formatMm(faultedState?.xMm ?? 0)}</b> → <b className="is-ok">{formatMm(forkState?.xMm ?? 0)}</b></span>
          </div>
          <div className="dbg-compare-item">
            <span className="dbg-compare-label">Goal</span>
            <span className="dbg-compare-values">
              <StatusDot tone={faultedRun.metrics.goalReached ? "ok" : "warn"} label={faultedRun.metrics.goalReached ? "reached" : "stopped"} /> →{" "}
              <StatusDot tone={fork.metrics.goalReached ? "ok" : "warn"} label={fork.metrics.goalReached ? "reached" : "stopped"} />
            </span>
          </div>
        </div>
      </Panel>
    </div>
  );
}
