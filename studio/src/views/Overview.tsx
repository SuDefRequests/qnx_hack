import { Link } from "react-router-dom";
import { lazy, Suspense, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Clock3,
  FlaskConical,
  Gauge,
  GitFork,
  ListChecks,
  MapPin,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { useWorkspace } from "../app/WorkspaceProvider";
import { CapabilityPreview } from "../components/CapabilityPreview";
import type { NodeStatus } from "../components/CapabilityGraph";
import { MissionMap } from "../components/twin/MissionMap";
import { twinFrame } from "../components/twin/frame";
import { KIND_COPY } from "../data/workspace";
import { Chip, DataTable, PageHeader, Panel } from "../components/ui";
import type { Column, ChipTone } from "../components/ui";
import { poseAt, type MachineRun } from "@aion/engine";
import {
  componentHealth,
  formatMm,
  formatSpeed,
  formatTick,
  nodeAvailable,
  outputAt,
  stateAt,
  runRef,
} from "../lib/run";

const TwinStage = lazy(() => import("../components/twin/TwinStage").then((m) => ({ default: m.TwinStage })));

function runResult(run: MachineRun): { tone: ChipTone; label: string; icon: ReactNode } {
  if (run.metrics.goalReached && run.metrics.revokedTicks > 0)
    return {
      tone: "warning",
      label: "Goal reached · recovered",
      icon: <AlertTriangle size={12} />,
    };
  if (run.metrics.goalReached)
    return { tone: "success", label: "Goal reached", icon: <CheckCircle2 size={12} /> };
  if (run.metrics.revokedTicks > 0)
    return { tone: "warning", label: "Stopped", icon: <AlertTriangle size={12} /> };
  return { tone: "neutral", label: "Completed", icon: <XCircle size={12} /> };
}

/** Spans where the compiled law commanded its on-loss action (the control gate was lost). */
function revokedSpans(run: MachineRun, stopReason: number): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  let open: number | null = null;
  for (const o of run.outputs) {
    const revoked = o.reason === stopReason;
    if (revoked && open === null) open = o.tick;
    if (!revoked && open !== null) {
      spans.push({ start: open, end: o.tick });
      open = null;
    }
  }
  if (open !== null) spans.push({ start: open, end: run.outputs[run.outputs.length - 1].tick + 1 });
  return spans;
}

export function Overview() {
  const { data, compile, runtime } = useWorkspace();
  const graph = compile.graph ?? data.compile.graph!;
  const run = data.faulty;
  const onQnx = run.meta.mode === "LIVE_QNX";
  const qnxRuns = data.runs.filter((r) => r.meta.mode === "LIVE_QNX").length;
  const focusTick = run.metrics.firstRevocationTick ?? 0;
  const state = stateAt(run, focusTick);
  const output = outputAt(run, focusTick);
  const capabilities = graph.nodes.filter((n) => n.kind === "capability");
  const activeCaps = capabilities.filter((n) => nodeAvailable(run, graph, focusTick, n.id)).length;
  const machine = data.machine;
  const gate = graph.law.gate;
  const gateUp = nodeAvailable(run, graph, focusTick, gate);
  const frame = twinFrame(run, graph, focusTick);
  const pose = poseAt(machine.mission, state?.xMm ?? 0);
  const segments = machine.mission.waypoints.length - 1;

  const statusOf = (nodeId: string): NodeStatus => {
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node) return "neutral";
    const up = nodeAvailable(run, graph, focusTick, nodeId);
    if (node.kind === "component") {
      const h = componentHealth(run, focusTick, nodeId, node.maxAgeTicks ?? 0);
      return up ? "ok" : h.valid ? "warn" : "bad";
    }
    return up ? "ok" : "bad";
  };

  const runColumns: Column<MachineRun>[] = [
    {
      key: "run",
      header: "Run",
      render: (r) => (
        <span>
          <span className="home-run-id">#{runRef(r.meta.runId)}</span>
          {r.meta.parentRunId && <span className="home-fork-tag">fork</span>}
        </span>
      ),
    },
    { key: "scenario", header: "Scenario", render: (r) => r.meta.label },
    { key: "ticks", header: "Ticks", align: "right", render: (r) => r.metrics.ticks },
    {
      key: "speed",
      header: "Max speed",
      align: "right",
      render: (r) => `${r.metrics.maxSpeedMmS} mm/s`,
    },
    {
      key: "result",
      header: "Result",
      render: (r) => {
        const result = runResult(r);
        return (
          <Chip tone={result.tone} icon={result.icon}>
            {result.label}
          </Chip>
        );
      },
    },
  ];

  return (
    <div className="home">
      <PageHeader
        title="System Overview"
        description={`One machine, one graph, one event stream. Every figure below is computed from the recorded demo runs of ${data.machine.name}${onQnx ? ", whose policy decisions came from the QNX guest" : ""}.`}
        actions={
          <>
            <Chip tone={qnxRuns > 0 ? "success" : "neutral"} icon={<Clock3 size={12} />}>
              {qnxRuns > 0 ? `${qnxRuns} of ${data.runs.length} runs recorded on QNX` : "Recorded runs · simulated"}
            </Chip>
            <Link className="btn" to="/experiments">
              Open experiment lab <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
          </>
        }
      />

      <section className="home-hero" aria-label={`${machine.name} summary`}>
        <div className="home-hero-main">
          <div className="home-hero-title-row">
            <span className="home-hero-icon" aria-hidden="true">
              <Bot size={22} />
            </span>
            <div>
              <h2 className="home-hero-name">{machine.name}</h2>
              <p className="home-hero-desc">{KIND_COPY[machine.kind].description}</p>
            </div>
          </div>
          <div className="home-hero-metrics">
            <div className="home-hero-metric">
              <div className={`home-hero-metric-value ${activeCaps === capabilities.length ? "is-success" : "is-danger"}`}>
                {activeCaps}/{capabilities.length}
              </div>
              <div className="home-hero-metric-label">Active capabilities</div>
            </div>
            <div className="home-hero-metric">
              <div className="home-hero-metric-value">{run.metrics.detectionDelayMs ?? "n/a"}<span className="home-hero-metric-unit"> ms</span></div>
              <div className="home-hero-metric-label">Detection delay</div>
            </div>
            <div className="home-hero-metric">
              <div className="home-hero-metric-value">{((run.metrics.stopDurationMs ?? 0) / 1000).toFixed(1)}<span className="home-hero-metric-unit"> s</span></div>
              <div className="home-hero-metric-label">Controlled stop</div>
            </div>
            <div className="home-hero-metric">
              <div className={`home-hero-metric-value ${data.replay.mismatches > 0 ? "is-danger" : ""}`}>
                {data.replay.comparedTicks - data.replay.mismatches}
                <span className="home-hero-metric-unit"> / {data.replay.comparedTicks}</span>
              </div>
              <div className="home-hero-metric-label">Replay ticks matched{data.replay.mode === "LIVE_QNX" ? " on QNX" : ""}</div>
            </div>
          </div>
        </div>
        <div className="home-hero-art">
          <Suspense fallback={<div className="twin3d twin3d-loading home-hero-twin">Loading 3D twin…</div>}>
            <TwinStage
              machine={machine}
              xMm={frame.xMm}
              vMmS={frame.vMmS}
              ok={frame.ok}
              status={frame.status}
              showScan={false}
              compact
              className="home-hero-twin"
              ariaLabel={`3D twin of ${machine.name} at tick ${focusTick} of run #${runRef(run.meta.runId)}: ${frame.action ?? "no reply"}`}
            />
          </Suspense>
        </div>
      </section>

      <div className="home-triad">
        <Panel
          title="Robot status"
          subtitle={`Run #${runRef(run.meta.runId)} · recorded at tick ${focusTick}`}
          actions={<Chip tone={gateUp ? "success" : "danger"} icon={gateUp ? <CheckCircle2 size={12} /> : <ShieldAlert size={12} />}>{gateUp ? `${gate} granted` : `${gate} revoked`}</Chip>}
        >
          <div className="home-robot-status">
            <dl className="home-facts">
              <div className="home-fact">
                <span className="home-fact-icon"><MapPin size={14} /></span>
                <dt>Location</dt>
                <dd>Leg {pose.segment + 1}/{segments} · {formatMm(state?.xMm ?? 0)} along path</dd>
              </div>
              <div className="home-fact">
                <span className="home-fact-icon"><ListChecks size={14} /></span>
                <dt>Task</dt>
                <dd>{machine.mission.name} · #{runRef(run.meta.runId)}</dd>
              </div>
              <div className="home-fact">
                <span className="home-fact-icon"><ShieldAlert size={14} /></span>
                <dt>Law</dt>
                <dd>{frame.action ?? "no reply"}</dd>
              </div>
              <div className="home-fact">
                <span className="home-fact-icon"><Gauge size={14} /></span>
                <dt>Speed</dt>
                <dd>{formatSpeed(state?.vMmS ?? 0)}</dd>
              </div>
              <div className="home-fact">
                <span className="home-fact-icon"><ShieldAlert size={14} /></span>
                <dt>Target</dt>
                <dd>{formatSpeed(output?.targetMmS ?? 0)}</dd>
              </div>
              <div className="home-fact">
                <span className="home-fact-icon"><Clock3 size={14} /></span>
                <dt>Clock</dt>
                <dd>{formatTick(focusTick)}</dd>
              </div>
            </dl>
          </div>
        </Panel>

        <Panel
          title="Capability graph"
          subtitle={`${graph.nodes.length} nodes · ${graph.edges.length} dependencies`}
          actions={
            <Link className="btn btn-ghost btn-sm" to="/machine">
              Open builder <ArrowUpRight size={12} aria-hidden="true" />
            </Link>
          }
        >
          <div className="home-graph">
            <CapabilityPreview graph={graph} statusOf={statusOf} />
          </div>
        </Panel>

        <Panel
          title="Digital twin"
          subtitle={`${machine.mission.name} · path ${formatMm(machine.mission.goalMm)}`}
          actions={
            <Link className="btn btn-ghost btn-sm" to="/twin">
              Open twin <ArrowUpRight size={12} aria-hidden="true" />
            </Link>
          }
        >
          <div className="home-twin">
            <MissionMap machine={machine} run={run} graph={graph} tick={focusTick} />
            <div className="home-twin-meta">
              <span>20 ms steps · 1-D plant along the path</span>
              <span>{onQnx ? "Recorded on QNX" : "Recorded run"}</span>
              <span>{formatMm(state?.xMm ?? 0)} / {formatMm(run.meta.goalMm)}</span>
            </div>
          </div>
        </Panel>
      </div>

      <div className="home-bottom">
        <Panel
          title="Recent runs"
          subtitle="Recorded against the current machine specification"
          flush
        >
          <DataTable columns={runColumns} rows={data.runs} rowKey={(r) => r.meta.runId} />
        </Panel>

        <Panel
          title="Experiment timeline"
          subtitle="Revoked windows are measured from the run outputs"
          actions={
            <Link className="btn btn-ghost btn-sm" to="/experiments">
              View experiments <ArrowUpRight size={12} aria-hidden="true" />
            </Link>
          }
        >
          <div className="home-stepper">
            {data.runs.map((r, i) => {
              const spans = revokedSpans(r, graph.law.onLoss.reason);
              const result = runResult(r);
              return (
                <div className="home-step" key={r.meta.runId}>
                  <div className="home-step-rail" aria-hidden="true">
                    <span className={`home-step-dot is-${result.tone}`}>{result.icon}</span>
                    {i < data.runs.length - 1 && <span className="home-step-line" />}
                  </div>
                  <div className="home-step-body">
                    <div className="home-step-top">
                      <span className="home-step-id">#{runRef(r.meta.runId)}</span>
                      <span className="home-step-label">{r.meta.label}</span>
                      <Chip tone={result.tone} icon={result.icon}>
                        {result.label}
                      </Chip>
                    </div>
                    <div className="home-step-meta">
                      {r.metrics.ticks} ticks · {r.metrics.revokedTicks} revoked · {r.metrics.maxSpeedMmS} mm/s
                    </div>
                    {spans.length > 0 && (
                      <div className="home-step-track" aria-hidden="true">
                        {spans.map((s) => (
                          <span
                            key={s.start}
                            className="home-step-span"
                            style={{
                              left: `${((s.start - r.inputs[0].tick) / r.metrics.ticks) * 100}%`,
                              width: `${((s.end - s.start) / r.metrics.ticks) * 100}%`,
                            }}
                            title={`${gate} revoked from tick ${s.start} to ${s.end}`}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="home-stepper-foot">
            <span><b>{data.runs.filter((r) => r.metrics.goalReached).length}</b> of {data.runs.length} runs reached goal</span>
            <span><b>{data.runs.reduce((n, r) => n + r.metrics.revokedTicks, 0)}</b> revoked ticks</span>
            <span><b>{data.runs.filter((r) => r.meta.parentRunId).length}</b> fork</span>
          </div>
        </Panel>
      </div>

      <div className="home-footnotes">
        {onQnx ? (
          <Chip tone="accent" icon={<FlaskConical size={12} />}>
            Policy on QNX guest · build {run.meta.buildId}
            {run.metrics.p50IpcUs !== null ? ` · MsgSend p50 ${run.metrics.p50IpcUs} µs, p99 ${run.metrics.p99IpcUs} µs (VM, not hard real-time)` : ""}
          </Chip>
        ) : (
          <Chip tone="accent" icon={<FlaskConical size={12} />}>
            {data.source === "live" ? "Runs computed by the host model (QNX offline when recorded)" : "All values are computed locally from the recorded runs"}
          </Chip>
        )}
        {data.source === "live" && (
          <Chip tone={runtime.connected ? "success" : "neutral"} icon={<Bot size={12} />}>
            {runtime.connected ? `Guest online: ${runtime.os ?? "QNX"}` : "QNX guest offline now"}
          </Chip>
        )}
        <Chip tone="neutral" icon={<GitFork size={12} />}>
          Fork keeps the same build and specification
        </Chip>
      </div>
    </div>
  );
}
