import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Crosshair, Pause, Play, Radio, RotateCcw, Square, Zap } from "lucide-react";
import { CORE_ONTOLOGY, failureModesFor, SCENARIOS } from "@aion/engine";
import { useWorkspace } from "../app/WorkspaceProvider";
import type { LiveRun } from "../app/WorkspaceProvider";
import { AisleView } from "../components/AisleView";
import { Badge, PageHeader, Panel, Segmented, StatusDot, KeyValue } from "../components/ui";
import type { MachineRun } from "@aion/engine";
import type { RunLike } from "../lib/run";
import {
  componentHealth,
  eventsUpTo,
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

const EVENT_LABEL: Record<string, string> = {
  run_started: "Run started",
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
  run_ended: "Run ended",
  fault_injected: "Fault injected",
  fault_cleared: "Fault cleared",
};

function lastTick(run: RunLike): number {
  return run.states[run.states.length - 1]?.tick ?? 0;
}

type TwinRun = (MachineRun | LiveRun) & { meta: MachineRun["meta"] };

function formatUs(ns: number | null | undefined): string {
  if (ns === null || ns === undefined) return "not measured";
  return ns >= 1000 ? `${(ns / 1000).toFixed(1)} µs` : `${ns} ns`;
}

export function DigitalTwin() {
  const { data, compile, client, runtime, live, telemetryOpen, startRun, stopRun, injectFault } = useWorkspace();
  const graph = compile.graph ?? data.compile.graph!;
  const [runId, setRunId] = useState(live?.meta.runId ?? data.faulty.meta.runId);
  const isLive = !!live && live.meta.runId === runId;
  const run: TwinRun =
    (isLive ? live : undefined) ??
    data.runs.find((r) => r.meta.runId === runId) ??
    data.faulty;
  const [tick, setTick] = useState(runStartTick(run));
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<Speed>("5");
  const [follow, setFollow] = useState(true);
  const [scenario, setScenario] = useState("lidar_dropout");
  const [faultNode, setFaultNode] = useState("lidar");
  const [faultKind, setFaultKind] = useState("dropout");
  const [action, setAction] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const qnxUsable = client.mode === "live" && telemetryOpen && runtime.connected && runtime.specMatch !== false;

  // A new live run takes over the stage and is followed tick by tick.
  const liveId = live?.meta.runId ?? null;
  useEffect(() => {
    if (!liveId) return;
    setRunId(liveId);
    setFollow(true);
    setPlaying(false);
  }, [liveId]);

  useEffect(() => {
    setTick(runStartTick(run));
    setPlaying(false);
    // Only when the selected run changes, not on every streamed tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.meta.runId]);

  const liveEnd = isLive ? lastTick(run) : null;
  useEffect(() => {
    if (isLive && follow && liveEnd !== null) setTick(liveEnd);
  }, [isLive, follow, liveEnd]);

  const act = async (fn: () => Promise<unknown>) => {
    setAction({ busy: true, error: null });
    try {
      await fn();
      setAction({ busy: false, error: null });
    } catch (err) {
      setAction({ busy: false, error: err instanceof Error ? err.message : String(err) });
    }
  };
  const launch = () =>
    act(() => startRun({ scenario, pace: "realtime", max_ticks: 600, backend: qnxUsable ? "qnx" : "simulated" }));
  const inject = () => {
    if (!live) return;
    const now = lastTick(live);
    return act(() => injectFault(live.meta.runId, { node: faultNode, kind: faultKind, startTick: now + 10, endTick: now + 60 }));
  };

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
  const linkOk = !output || output.transportStatus === "OK";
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
    // Health bar: sample freshness. Dot: the node's bit in the policy mask (a fresh motor is
    // still unavailable when drive_power is lost).
    return { id, maxAge: node.maxAgeTicks ?? 0, kind: node.classes[0], ...h, inMask: nodeAvailable(run, graph, tick, id) };
  });
  const resources = graph.nodes.filter((n) => n.kind === "resource");
  // Faults offered for the selected component come from its ontology class.
  const faultClass = graph.nodes.find((n) => n.id === faultNode)?.classes[0] ?? "Component";
  const faultModes = failureModesFor(CORE_ONTOLOGY, faultClass);
  const commandAction = output?.reason === null || output?.reason === undefined ? null : graph.law.reasons[output.reason] ?? null;
  const gateLost = commandAction === graph.law.onLoss.action;
  const limited = commandAction !== null && graph.law.degraded.some((d) => d.action === commandAction);
  const capabilities = graph.nodes.filter((n) => n.kind === "capability");
  const lidar = components.find((c) => c.id === "lidar");
  const recentEvents = eventsUpTo(run, tick).slice(-9).reverse();
  const transitions = eventsUpTo(run, tick)
    .filter((e) => e.type === "capability_revoked" || e.type === "capability_restored")
    .slice(-8)
    .reverse();

  return (
    <>
      <PageHeader
        title="Digital Twin"
        description="Drive the simulated warehouse robot through a recorded run, or start a live run and watch every control decision arrive from the QNX guest. The plant is deterministic and simulated on the host; every readout comes from recorded or streamed states."
        actions={
          run.meta.mode === "LIVE_QNX" ? (
            <Badge tone="success">QNX guest policy · {isLive ? "live" : "recorded"} run</Badge>
          ) : (
            <Badge tone="info">Simulated plant · {isLive ? "live" : "recorded"} run</Badge>
          )
        }
      />

      {client.mode === "live" && (
        <div className="twin-toolbar twin-live">
          {live ? (
            <>
              <span className="twin-live-tag">
                <Radio size={13} aria-hidden="true" /> Live run #{runRef(live.meta.runId)} · tick {lastTick(live)} · {live.meta.mode === "LIVE_QNX" ? "QNX guest" : "host model"}
              </span>
              {(!isLive || !follow) && (
                <button className="btn btn-sm" type="button" onClick={() => { setRunId(live.meta.runId); setFollow(true); }}>
                  <Crosshair size={12} aria-hidden="true" /> Follow live
                </button>
              )}
              <select
                className="select twin-live-select"
                value={faultNode}
                onChange={(e) => {
                  setFaultNode(e.target.value);
                  const cls = graph.nodes.find((n) => n.id === e.target.value)?.classes[0] ?? "Component";
                  if (!failureModesFor(CORE_ONTOLOGY, cls).includes(faultKind)) setFaultKind("dropout");
                }}
                aria-label="Component to fault"
              >
                {graph.componentOrder.map((id) => (
                  <option key={id} value={id}>{id}</option>
                ))}
              </select>
              <select className="select twin-live-select" value={faultKind} onChange={(e) => setFaultKind(e.target.value)} aria-label="Failure mode (from the component's ontology class)">
                {faultModes.map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
              <button className="btn btn-sm" type="button" onClick={inject} disabled={action.busy} title={`Inject ${faultKind} into ${faultNode} from 10 ticks from now for 50 ticks (failure modes allowed by class ${faultClass})`}>
                <Zap size={12} aria-hidden="true" /> Inject {faultKind}
              </button>
              <button className="btn btn-sm" type="button" onClick={() => act(() => stopRun(live.meta.runId))} disabled={action.busy}>
                <Square size={12} aria-hidden="true" /> Stop
              </button>
            </>
          ) : (
            <>
              <select className="select twin-live-select" value={scenario} onChange={(e) => setScenario(e.target.value)} aria-label="Scenario">
                {SCENARIOS.map((s) => (
                  <option key={s.id} value={s.id}>{s.label}</option>
                ))}
              </select>
              <button className="btn btn-primary btn-sm" type="button" onClick={launch} disabled={action.busy || !telemetryOpen || runtime.busy}>
                <Radio size={12} aria-hidden="true" /> {qnxUsable ? "Run live on QNX" : "Run live (host model)"}
              </button>
              <span className="hint">
                {qnxUsable
                  ? `Real time, 20 ms per tick · ${runtime.os ?? "QNX"} · build ${runtime.buildId ?? "unknown"}`
                  : "QNX guest offline: a live run uses the host model and is labelled SIMULATED."}
              </span>
            </>
          )}
          {action.error && <span className="twin-live-error" role="alert">{action.error}</span>}
        </div>
      )}

      <div className="twin-toolbar">
        <select className="select twin-run-select" value={runId} onChange={(e) => { setRunId(e.target.value); setFollow(false); }} aria-label="Select run">
          {live && !data.runs.some((r) => r.meta.runId === live.meta.runId) && (
            <option value={live.meta.runId}>● live #{runRef(live.meta.runId)} · {live.meta.label}</option>
          )}
          {data.runs.map((r) => (
            <option key={r.meta.runId} value={r.meta.runId}>
              #{runRef(r.meta.runId)} · {r.meta.label} · {r.meta.mode === "LIVE_QNX" ? "QNX" : "simulated"}
            </option>
          ))}
        </select>
        <div className="twin-transport">
          <button className="btn btn-icon" type="button" onClick={() => { setTick(start); setPlaying(false); setFollow(false); }} aria-label="Reset to start" title="Reset to start">
            <RotateCcw size={13} />
          </button>
          <button className="btn btn-icon" type="button" onClick={() => { setFollow(false); setTick((t) => Math.max(start, t - 1)); }} aria-label="Step back one tick" title="Step back one tick">
            <ChevronLeft size={14} />
          </button>
          <button className="btn btn-primary twin-play" type="button" onClick={() => { setFollow(false); setPlaying((p) => !p); }}>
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
            onChange={(e) => { setTick(Number(e.target.value)); setPlaying(false); setFollow(false); }}
          />
          <div className="twin-scrub-fill" style={{ width: `${progress}%` }} />
        </div>
      </div>

      <div className="twin-grid">
        <Panel
          className="twin-stage"
          title="Warehouse A · Aisle C-4"
          meta={`run #${runRef(run.meta.runId)} · ${run.meta.label} · 20 ms logical steps`}
          actions={
            <StatusDot
              tone={!linkOk || gateLost ? "bad" : limited ? "warn" : "ok"}
              label={
                !linkOk
                  ? `Link ${output?.transportStatus.toLowerCase()}`
                  : gateLost
                    ? `${graph.law.gate} revoked`
                    : limited
                      ? `Speed limited · ${commandAction}`
                      : "Navigating"
              }
            />
          }
          flush
        >
          <AisleView
            xMm={state?.xMm ?? 0}
            goalMm={run.meta.goalMm}
            vMmS={state?.vMmS ?? 0}
            lidarOk={lidar?.available ?? false}
            trail={trail}
          />
          <div className="twin-readouts">
            <div><span className="ro-label">Position</span><span className="ro-value mono">{formatMm(state?.xMm ?? 0)}</span></div>
            <div><span className="ro-label">Velocity</span><span className="ro-value mono">{formatSpeed(state?.vMmS ?? 0)}</span></div>
            <div><span className="ro-label">Guest target</span><span className="ro-value mono">{formatSpeed(output?.targetMmS ?? 0)}</span></div>
            <div><span className="ro-label">Available mask</span><span className="ro-value mono">{output?.availableMask === null ? "no reply" : BigInt(output?.availableMask ?? "0").toString(2).padStart(graph.nodes.length, "0")}</span></div>
            <div><span className="ro-label">Tick</span><span className="ro-value mono">{tick}</span></div>
          </div>
        </Panel>

        <div className="twin-side">
          <Panel title="Robot state" meta="derived from the recorded plant state">
            <div className="twin-state-list">
              <div className="twin-state-row">
                <span className="ro-label">Operating</span>
                <StatusDot tone={linkOk ? "ok" : "bad"} label={linkOk ? "Online" : `Zero command · ${output?.transportStatus}`} />
              </div>
              <div className="twin-state-row">
                <span className="ro-label">Policy</span>
                <span className="twin-mission">
                  {run.meta.mode === "LIVE_QNX" ? `QNX guest · ${run.meta.buildId}` : "Host model (SIMULATED)"}
                </span>
              </div>
              <div className="twin-state-row">
                <span className="ro-label">Guest timing</span>
                <span className="twin-mission mono">
                  {run.meta.mode === "LIVE_QNX" ? `eval ${formatUs(output?.evalNs)} · MsgSend ${formatUs(output?.ipcNs)}` : "not measured (no guest)"}
                </span>
              </div>
              <div className="twin-state-row">
                <span className="ro-label">Command law</span>
                <span className="twin-mission mono">
                  {commandAction === null ? "no reply" : `${commandAction} (reason ${output?.reason})`}
                </span>
              </div>
              <div className="twin-state-row">
                <span className="ro-label">Navigation</span>
                <StatusDot tone={nodeAvailable(run, graph, tick, "navigation") ? "ok" : "bad"} label={nodeAvailable(run, graph, tick, "navigation") ? "Available" : "Revoked"} />
              </div>
              <div className="twin-state-row">
                <span className="ro-label">Mission</span>
                <span className="twin-mission">
                  Aisle transport · {formatMm(state?.xMm ?? 0)} of {formatMm(run.meta.goalMm)}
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
                  <StatusDot tone={c.inMask ? "ok" : c.available ? "warn" : "bad"} label="" />
                </div>
              ))}
            </div>
            {resources.map((r) => (
              <div className="health-row" key={r.id}>
                <span className="health-name">{r.id}</span>
                <span className="health-kind">{r.classes[0]}</span>
                <span className="health-note mono">provided by {graph.edges.filter((e) => e.target === r.id).map((e) => e.source).join(", ")}</span>
                <StatusDot tone={nodeAvailable(run, graph, tick, r.id) ? "ok" : "bad"} label="" />
              </div>
            ))}
            <p className="hint health-foot">Age is measured in logical ticks; a sample older than its maximum is unavailable. A fresh component is still unavailable when a resource it consumes is lost.</p>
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
                <li key={e.eventId} className={`event-item ev-${e.type.includes("revoked") || e.type.includes("unavailable") || e.type.includes("lost") || e.type === "controlled_stop" ? "bad" : e.type.includes("restored") || e.type.includes("available") || e.type === "goal_reached" ? "ok" : "neutral"}`}>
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
              <span className="mono">{"checkpoints" in run ? run.checkpoints.length : "on finish"}</span>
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
