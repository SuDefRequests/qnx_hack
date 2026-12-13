import { useState } from "react";
import { Link } from "react-router-dom";
import type { ReactNode } from "react";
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
  Play,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { useWorkspace } from "../app/WorkspaceProvider";
import { AisleView } from "../components/AisleView";
import { CapabilityPreview } from "../components/CapabilityPreview";
import type { NodeStatus } from "../components/CapabilityGraph";
import { RobotRender } from "../components/RobotRender";
import { Chip, DataTable, PageHeader, Panel } from "../components/ui";
import type { Column, ChipTone } from "../components/ui";
import type { MachineRun } from "../engine/spec";
import {
  componentHealth,
  formatMm,
  formatSpeed,
  formatTick,
  nodeAvailable,
  outputAt,
  runMatchesGraph,
  shortRunId,
  stateAt,
} from "../lib/run";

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

function revokedSpans(run: MachineRun): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  let open: number | null = null;
  for (const o of run.outputs) {
    const revoked = o.reason === 1;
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
  const { data, compile, client, reloadWorkspace } = useWorkspace();
  const graph = compile.graph ?? data.compile.graph!;
  const run = data.faulty;
  const requires = compile.spec?.control.requires ?? data.compile.spec?.control.requires ?? "navigation";
  const machineName = compile.spec?.machine ?? data.compile.spec?.machine ?? "robot";
  const [baselineBusy, setBaselineBusy] = useState(false);
  const [baselineError, setBaselineError] = useState<string | null>(null);
  // A clean, no-fault run of the current spec. It uses the native QNX evaluator
  // when one is verified, otherwise the labelled simulation; never the robot.
  const runBaseline = async () => {
    setBaselineBusy(true);
    setBaselineError(null);
    try {
      await client.startRun({
        scenario: "E01",
        mode: data.runtime.liveExecutionAvailable ? "LIVE_QNX" : "SIMULATED",
        label: "Baseline (no faults)",
        wait: true,
      });
      await reloadWorkspace();
    } catch (err) {
      setBaselineError(err instanceof Error ? err.message : String(err));
      setBaselineBusy(false);
    }
  };
  const focusTick = run.metrics.firstRevocationTick ?? 0;
  const state = stateAt(run, focusTick);
  const output = outputAt(run, focusTick);
  const capabilities = graph.nodes.filter((n) => n.kind === "capability");
  const activeCaps = capabilities.filter((n) => nodeAvailable(run, graph, focusTick, n.id)).length;
  const navigationUp = nodeAvailable(run, graph, focusTick, requires);

  // The twin's sensor cone: lit while any declared sensor is fresh at the focus tick.
  const sensorsOk = graph.nodes
    .filter((n) => n.kind === "component" && n.componentKind === "sensor")
    .some((n) => componentHealth(run, focusTick, n.id, n.maxAgeTicks ?? 0).available);

  const statusOf = (nodeId: string): NodeStatus => {
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node || !runMatchesGraph(run, graph)) return "neutral";
    if (node.kind === "component") {
      const h = componentHealth(run, focusTick, nodeId, node.maxAgeTicks ?? 0);
      return h.available ? "ok" : h.valid ? "warn" : "bad";
    }
    return nodeAvailable(run, graph, focusTick, nodeId) ? "ok" : "bad";
  };

  const runColumns: Column<MachineRun>[] = [
    {
      key: "run",
      header: "Run",
      render: (r) => (
        <span>
          <span className="home-run-id">#{shortRunId(r.meta.runId)}</span>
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
        description={`One robot, one graph, one event stream. Every figure below is computed from the recorded runs of workspace "${data.workspace.name}".`}
        actions={
          <>
            <button
              className="btn btn-primary"
              type="button"
              onClick={() => void runBaseline()}
              disabled={baselineBusy || client.mode !== "live"}
              title={client.mode === "live" ? "Record a clean no-fault run of the current specification" : "Needs the host API (VITE_AION_API)"}
            >
              <Play size={14} aria-hidden="true" /> {baselineBusy ? "Running baseline…" : "Run baseline"}
            </button>
            <Chip tone="neutral" icon={<Clock3 size={12} />}>
              Recorded runs
            </Chip>
            <Link className="btn" to="/experiments">
              Open experiment lab <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
          </>
        }
      />

      {baselineError && <p className="dbg-note is-bad" role="alert">Baseline run failed: {baselineError}</p>}

      <section className="home-hero" aria-label={`${machineName} summary`}>
        <div className="home-hero-main">
          <div className="home-hero-title-row">
            <span className="home-hero-icon" aria-hidden="true">
              <Bot size={22} />
            </span>
            <div>
              <h2 className="home-hero-name">{machineName}</h2>
              <p className="home-hero-desc">
                Workspace {data.workspace.name} · motion requires <span className="mono">{requires}</span>
              </p>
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
              <div className="home-hero-metric-value">{data.replay.comparedTicks}</div>
              <div className="home-hero-metric-label">Replay ticks matched</div>
            </div>
          </div>
        </div>
        <div className="home-hero-art">
          <RobotRender />
        </div>
      </section>

      <div className="home-triad">
        <Panel
          title="Robot status"
          subtitle={`Run #${shortRunId(run.meta.runId)} · recorded at tick ${focusTick}`}
          actions={<Chip tone={navigationUp ? "success" : "danger"} icon={navigationUp ? <CheckCircle2 size={12} /> : <ShieldAlert size={12} />}>{navigationUp ? `${requires} available` : `${requires} revoked`}</Chip>}
        >
          <div className="home-robot-status">
            <div className="home-robot-status-art">
              <RobotRender />
            </div>
            <dl className="home-facts">
              <div className="home-fact">
                <span className="home-fact-icon"><MapPin size={14} /></span>
                <dt>Position</dt>
                <dd>{formatMm(state?.xMm ?? 0)} of {formatMm(run.meta.goalMm)}</dd>
              </div>
              <div className="home-fact">
                <span className="home-fact-icon"><ListChecks size={14} /></span>
                <dt>Task</dt>
                <dd title={run.meta.runId}>{run.meta.label}</dd>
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
          subtitle="Deterministic 1-D plant · simulated"
          actions={
            <Link className="btn btn-ghost btn-sm" to="/twin">
              Open twin <ArrowUpRight size={12} aria-hidden="true" />
            </Link>
          }
        >
          <div className="home-twin">
            <AisleView
              xMm={state?.xMm ?? 0}
              goalMm={run.meta.goalMm}
              vMmS={state?.vMmS ?? 0}
              lidarOk={sensorsOk}
              compact
            />
            <div className="home-twin-meta">
              <span>{run.meta.stepMs} ms steps</span>
              <span>Recorded run</span>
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
              const spans = revokedSpans(r);
              const result = runResult(r);
              return (
                <div className="home-step" key={r.meta.runId}>
                  <div className="home-step-rail" aria-hidden="true">
                    <span className={`home-step-dot is-${result.tone}`}>{result.icon}</span>
                    {i < data.runs.length - 1 && <span className="home-step-line" />}
                  </div>
                  <div className="home-step-body">
                    <div className="home-step-top">
                      <span className="home-step-id">#{shortRunId(r.meta.runId)}</span>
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
                            title={`Navigation revoked from tick ${s.start} to ${s.end}`}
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
        <Chip tone="accent" icon={<FlaskConical size={12} />}>
          All values are computed locally from the recorded runs
        </Chip>
        <Chip tone="neutral" icon={<GitFork size={12} />}>
          Fork keeps the same build and specification
        </Chip>
      </div>
    </div>
  );
}
