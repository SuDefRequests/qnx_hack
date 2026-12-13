import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from "lucide-react";
import { useWorkspace } from "../app/WorkspaceProvider";
import { AisleView } from "../components/AisleView";
import { Badge, PageHeader, Panel, Segmented, StatusDot, KeyValue } from "../components/ui";
import type { MachineRun } from "../engine/spec";
import {
  componentHealth,
  eventsUpTo,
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

const EVENT_LABEL: Record<string, string> = {
  run_started: "Run started",
  component_unavailable: "Component unavailable",
  component_available: "Component available",
  capability_revoked: "Capability revoked",
  capability_restored: "Capability restored",
  controlled_stop: "Controlled stop",
  goal_reached: "Goal reached",
  run_ended: "Run ended",
  fault_injected: "Fault injected",
  fault_cleared: "Fault cleared",
};

function lastTick(run: MachineRun): number {
  return run.states[run.states.length - 1]?.tick ?? 0;
}

export function DigitalTwin() {
  const { data, compile } = useWorkspace();
  const requires = compile.spec?.control.requires ?? data.compile.spec?.control.requires ?? "navigation";
  const graph = compile.graph ?? data.compile.graph!;
  const [runId, setRunId] = useState(data.faulty.meta.runId);
  const run = data.runs.find((r) => r.meta.runId === runId) ?? data.faulty;
  const [tick, setTick] = useState(runStartTick(run));
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<Speed>("5");

  useEffect(() => {
    setTick(runStartTick(run));
    setPlaying(false);
  }, [run]);

  useEffect(() => {
    if (!playing) return;
    const end = lastTick(run);
    const id = window.setInterval(() => {
      setTick((t) => {
        const next = t + Number(speed);
        if (next >= end) {
          setPlaying(false);
          return end;
        }
        return next;
      });
    }, 120);
    return () => window.clearInterval(id);
  }, [playing, speed, run]);

  const state = stateAt(run, tick);
  const output = outputAt(run, tick);
  const start = runStartTick(run);
  const end = lastTick(run);
  const progress = end > start ? ((tick - start) / (end - start)) * 100 : 0;

  const trail = useMemo(
    () => run.states.filter((s) => s.tick <= tick && s.tick % 4 === 0).map((s) => s.xMm),
    [run, tick],
  );

  const components = graph.componentOrder.map((id) => {
    const node = graph.nodes.find((n) => n.id === id)!;
    const h = componentHealth(run, tick, id, node.maxAgeTicks ?? 0);
    return { id, maxAge: node.maxAgeTicks ?? 0, kind: node.componentKind, ...h };
  });
  const capabilities = graph.nodes.filter((n) => n.kind === "capability");
  // Sensor cone: lit while any declared sensor is fresh (the LiDAR on the warehouse robot).
  const sensors = components.filter((c) => c.kind === "sensor");
  const sensorsOk = sensors.some((c) => c.available);
  const recentEvents = eventsUpTo(run, tick).slice(-9).reverse();
  const transitions = eventsUpTo(run, tick)
    .filter((e) => e.type === "capability_revoked" || e.type === "capability_restored")
    .slice(-8)
    .reverse();

  return (
    <>
      <PageHeader
        title="Digital Twin"
        description="Drive the robot through a recorded run. The plant is deterministic; every readout comes from the run's recorded states."
        actions={<Badge tone="info">Simulated plant · recorded run</Badge>}
      />

      <div className="twin-toolbar">
        <select className="select twin-run-select" value={runId} onChange={(e) => setRunId(e.target.value)} aria-label="Select run">
          {data.runs.map((r) => (
            <option key={r.meta.runId} value={r.meta.runId}>
              #{shortRunId(r.meta.runId)} · {r.meta.label}
            </option>
          ))}
        </select>
        <div className="twin-transport">
          <button className="btn btn-icon" type="button" onClick={() => { setTick(start); setPlaying(false); }} aria-label="Reset to start" title="Reset to start">
            <RotateCcw size={13} />
          </button>
          <button className="btn btn-icon" type="button" onClick={() => setTick((t) => Math.max(start, t - 1))} aria-label="Step back one tick" title="Step back one tick">
            <ChevronLeft size={14} />
          </button>
          <button className="btn btn-primary twin-play" type="button" onClick={() => setPlaying((p) => !p)}>
            {playing ? <Pause size={13} /> : <Play size={13} />}
            {playing ? "Pause" : "Play"}
          </button>
          <button className="btn btn-icon" type="button" onClick={() => setTick((t) => Math.min(end, t + 1))} aria-label="Step forward one tick" title="Step forward one tick">
            <ChevronRight size={14} />
          </button>
        </div>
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
        <div className="twin-time mono">
          {formatTick(tick)} <span className="twin-time-sep">/</span> {formatTick(end)}
        </div>
        <div className="twin-scrub">
          <input
            type="range"
            min={start}
            max={end}
            step={1}
            value={tick}
            aria-label="Timeline position"
            onChange={(e) => { setTick(Number(e.target.value)); setPlaying(false); }}
          />
          <div className="twin-scrub-fill" style={{ width: `${progress}%` }} />
        </div>
      </div>

      <div className="twin-grid">
        <Panel
          className="twin-stage"
          title={`${data.workspace.name} · ${compile.spec?.machine ?? data.compile.spec?.machine ?? "robot"}`}
          meta={`run #${shortRunId(run.meta.runId)} · ${run.meta.label} · ${run.meta.stepMs} ms logical steps`}
          actions={<StatusDot tone={output?.reason === 1 ? "bad" : "ok"} label={output?.reason === 1 ? "Navigation revoked" : "Navigating"} />}
          flush
        >
          <AisleView
            xMm={state?.xMm ?? 0}
            goalMm={run.meta.goalMm}
            vMmS={state?.vMmS ?? 0}
            lidarOk={sensorsOk}
            trail={trail}
          />
          <div className="twin-readouts">
            <div><span className="ro-label">Position</span><span className="ro-value mono">{formatMm(state?.xMm ?? 0)}</span></div>
            <div><span className="ro-label">Velocity</span><span className="ro-value mono">{formatSpeed(state?.vMmS ?? 0)}</span></div>
            <div><span className="ro-label">Guest target</span><span className="ro-value mono">{formatSpeed(output?.targetMmS ?? 0)}</span></div>
            <div><span className="ro-label">Available mask</span><span className="ro-value mono">{BigInt(output?.availableMask ?? "0").toString(2).padStart(graph.nodes.length, "0")}</span></div>
            <div><span className="ro-label">Tick</span><span className="ro-value mono">{tick}</span></div>
          </div>
        </Panel>

        <div className="twin-side">
          <Panel title="Robot state" meta="derived from the recorded plant state">
            <div className="twin-state-list">
              <div className="twin-state-row">
                <span className="ro-label">Operating</span>
                <StatusDot tone="ok" label="Online" />
              </div>
              <div className="twin-state-row">
                <span className="ro-label">{requires}</span>
                <StatusDot tone={nodeAvailable(run, graph, tick, requires) ? "ok" : "bad"} label={nodeAvailable(run, graph, tick, requires) ? "Available" : "Revoked"} />
              </div>
              <div className="twin-state-row">
                <span className="ro-label">Mission</span>
                <span className="twin-mission">
                  {run.meta.label} · {formatMm(state?.xMm ?? 0)} of {formatMm(run.meta.goalMm)}
                </span>
              </div>
              <div className="twin-state-row">
                <span className="ro-label">Progress</span>
                <span className="twin-progress">
                  <span className="twin-progress-fill" style={{ width: `${run.meta.goalMm > 0 ? Math.min(100, ((state?.xMm ?? 0) / run.meta.goalMm) * 100) : 0}%` }} />
                </span>
              </div>
            </div>
          </Panel>

          <Panel title="Component health" meta="validity and sample age">
            <div className="health-list">
              {components.map((c) => (
                <div className="health-row" key={c.id}>
                  <span className="health-name">{c.id}</span>
                  <span className="health-kind">{c.kind}</span>
                  <span className="health-bar" aria-hidden="true">
                    <span
                      className={`health-bar-fill ${c.available ? "is-ok" : "is-bad"}`}
                      style={{ width: `${c.age === null ? 0 : Math.min(100, ((c.age ?? 0) / Math.max(1, c.maxAge)) * 100)}%` }}
                    />
                  </span>
                  <span className="health-age mono">
                    {c.age === null ? "unknown" : `${c.age}/${c.maxAge}t`}
                  </span>
                  <StatusDot tone={c.available ? "ok" : "bad"} label="" />
                </div>
              ))}
            </div>
            <p className="hint health-foot">Age is measured in logical ticks; a sample older than its maximum is unavailable.</p>
          </Panel>

          <Panel title="Active capabilities" meta="evaluated at this tick">
            <div className="cap-chips">
              {capabilities.map((cap) => {
                const up = nodeAvailable(run, graph, tick, cap.id);
                return (
                  <span className={`cap-chip ${up ? "is-ok" : "is-bad"}`} key={cap.id}>
                    <span className="cap-chip-dot" aria-hidden="true" />
                    {cap.id}
                  </span>
                );
              })}
            </div>
          </Panel>
        </div>

        <Panel className="twin-events" title="Event feed" meta={`${recentEvents.length} most recent at or before tick ${tick}`} flush>
          <ul className="event-feed">
            {recentEvents.length === 0 ? (
              <li className="event-empty hint">No events yet.</li>
            ) : (
              recentEvents.map((e) => (
                <li key={e.eventId} className={`event-item ev-${e.type.includes("revoked") || e.type.includes("unavailable") || e.type === "controlled_stop" ? "bad" : e.type.includes("restored") || e.type.includes("available") || e.type === "goal_reached" ? "ok" : "neutral"}`}>
                  <span className="event-tick mono">{formatTick(e.tick)}</span>
                  <span className="event-body">
                    <span className="event-title">{EVENT_LABEL[e.type] ?? e.type}</span>
                    <span className="event-node mono">{e.node}</span>
                  </span>
                  <span className="event-id mono">#{e.eventId}</span>
                </li>
              ))
            )}
          </ul>
        </Panel>

        <Panel className="twin-transitions" title="Capability transitions" meta="guest-generated events only" flush>
          <ul className="transition-list">
            {transitions.length === 0 ? (
              <li className="event-empty hint">No capability changes yet.</li>
            ) : (
              transitions.map((e) => (
                <li key={e.eventId}>
                  <span className="mono transition-tick">{e.tick}</span>
                  <span className={`transition-name ${e.type === "capability_revoked" ? "is-bad" : "is-ok"}`}>{e.node}</span>
                  <span className="transition-type">{e.type === "capability_revoked" ? "revoked" : "restored"}</span>
                  <span className="transition-parents mono">
                    {e.parentEventIds.length ? e.parentEventIds.map((p) => `#${p}`).join(" ") : "no evidence link"}
                  </span>
                </li>
              ))
            )}
          </ul>
          <div className="twin-transitions-foot">
            <KeyValue label="Checkpoints">
              <span className="mono">{run.checkpoints.length}</span>
            </KeyValue>
            <KeyValue label="Events">
              <span className="mono">{run.events.length}</span>
            </KeyValue>
          </div>
        </Panel>
      </div>
    </>
  );
}
