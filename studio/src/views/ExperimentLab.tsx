import { useEffect, useMemo, useRef, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceDot,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { FlaskConical, GitFork, Play, RotateCcw } from "lucide-react";
import { useWorkspace } from "../app/WorkspaceProvider";
import { Badge, Chip, KeyValue, Metric, PageHeader, Panel, StatusDot } from "../components/ui";
import { simulateRun } from "../engine/sim";
import type { MachineRun, ReplayReport } from "../engine/spec";
import { readThemeTokens } from "../lib/theme";
import { formatMm, runStartTick, shortHash, stateAt, shortRunId } from "../lib/run";

function lastTick(run: MachineRun): number {
  return run.states[run.states.length - 1]?.tick ?? 0;
}

/** Tracks an element's width so the chart can drop direct labels when there is no room for them. */
function useElementWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

const INJECTION_HINT: Record<string, string> = {
  dropout: "No new samples arrive, so the last one ages out.",
  stale: "Samples keep an old timestamp.",
  unavailable: "The sample is marked invalid immediately.",
  delay: "Samples arrive late.",
};

const tickSeconds = (tick: number, stepMs: number) => Number(((tick * stepMs) / 1000).toFixed(2));

/** Outcome of a recorded run, from what the trace shows (a run that simply ran out of ticks was not "stopped"). */
function runOutcome(run: MachineRun): { tone: "ok" | "warn" | "bad" | "neutral"; label: string } {
  if (run.meta.status === "FAILED") return { tone: "bad", label: "Failed" };
  if (run.metrics.goalReached) return { tone: run.metrics.revokedTicks > 0 ? "warn" : "ok", label: run.metrics.revokedTicks > 0 ? "Goal reached · recovered" : "Success" };
  if (run.meta.status === "STOPPED") return { tone: "warn", label: "Stopped" };
  if (run.metrics.revokedTicks > 0) return { tone: "warn", label: "Controlled stop" };
  return { tone: "neutral", label: "Goal not reached" };
}

const SERIES = [
  { key: "baseline", label: "Baseline", dash: "6 3" },
  { key: "faulted", label: "Replay with fault", dash: "2 3" },
  { key: "mitigated", label: "Mitigated fork", dash: undefined },
] as const;

export function ExperimentLab() {
  const { data, compile, client, registerRuns, hardware } = useWorkspace();
  const graph = compile.graph ?? data.compile.graph!;
  const spec = compile.spec ?? data.compile.spec!;

  const [runs, setRuns] = useState<MachineRun[]>(data.runs);
  const [baselineId, setBaselineId] = useState(data.nominal.meta.runId);
  const [faultedId, setFaultedId] = useState(data.faulty.meta.runId);
  const [mitigatedId, setMitigatedId] = useState(data.fork.meta.runId);
  const [form, setForm] = useState(() => {
    // Default fault window sits inside the recorded baseline (40% in, 100 ticks long) so it always
    // lands on a tick that exists, whatever the machine or run length.
    const span = Math.max(1, lastTick(data.nominal) - runStartTick(data.nominal));
    const start = Math.max(1, Math.min(span - 1, Math.round((span * 0.4) / 5) * 5));
    const end = Math.max(start + 1, Math.min(start + 100, span));
    return {
      node: graph.componentOrder.includes("lidar") ? "lidar" : graph.componentOrder[0] ?? "",
      kind: "dropout",
      start,
      end,
      repair: Math.min(start + 30, end - 1) > start ? Math.min(start + 30, end - 1) : start,
    };
  });
  // Execution target. The robot is offered only once the operator has connected and armed it.
  type ExecMode = "SIMULATED" | "LIVE_QNX" | "HARDWARE";
  const liveAvailable = data.runtime.liveExecutionAvailable === true;
  const robotReady = hardware?.readyToRun === true;
  const [modeChoice, setModeChoice] = useState<ExecMode>(robotReady ? "HARDWARE" : liveAvailable ? "LIVE_QNX" : "SIMULATED");
  const execMode: ExecMode =
    modeChoice === "HARDWARE" && !robotReady ? "SIMULATED" : modeChoice === "LIVE_QNX" && !liveAvailable ? "SIMULATED" : modeChoice;
  const [replayTarget, setReplayTarget] = useState<"faulted" | "mitigated" | "baseline">("faulted");
  const [replayResult, setReplayResult] = useState<{ runId: string; report: ReplayReport | null; error: string | null } | null>(null);
  const [expNumber, setExpNumber] = useState(1);
  const [busy, setBusy] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const hostMode = client.mode === "live";
  const theme = useMemo(readThemeTokens, []);
  const seriesColor = useMemo<Record<string, string>>(
    () => ({ baseline: theme.accent, faulted: theme.danger, mitigated: theme.success }),
    [theme],
  );

  const baseline = runs.find((r) => r.meta.runId === baselineId) ?? data.nominal;
  const faulted = runs.find((r) => r.meta.runId === faultedId) ?? data.faulty;
  const mitigated = runs.find((r) => r.meta.runId === mitigatedId) ?? data.fork;

  const chartData = useMemo(() => {
    const chosen = [baseline, faulted, mitigated];
    const minStart = Math.min(...chosen.map(runStartTick));
    const maxEnd = Math.min(...chosen.map(lastTick));
    const rows: Record<string, number | undefined>[] = [];
    for (let t = minStart; t <= maxEnd; t += 5) {
      rows.push({
        tick: t,
        seconds: Number((((t - minStart) * baseline.meta.stepMs) / 1000).toFixed(1)),
        baseline: stateAt(baseline, t)?.xMm,
        faulted: stateAt(faulted, t)?.xMm,
        mitigated: stateAt(mitigated, t)?.xMm,
      });
    }
    return rows;
  }, [baseline, faulted, mitigated]);

  const commonEnd = Math.min(lastTick(baseline), lastTick(faulted), lastTick(mitigated));
  const progress = (run: MachineRun) => stateAt(run, commonEnd)?.xMm ?? 0;

  const maxProgress = Math.max(
    0,
    ...chartData.flatMap((row) => [row.baseline ?? 0, row.faulted ?? 0, row.mitigated ?? 0]),
  );
  const yStep = maxProgress > 5000 ? 2000 : 1000;
  const yMax = Math.max(yStep, Math.ceil(maxProgress / yStep) * yStep);
  const yTicks = Array.from({ length: 5 }, (_, i) => (yMax / 4) * i);
  const maxSeconds = Math.ceil((chartData[chartData.length - 1]?.seconds ?? 0));
  const xTicks = Array.from({ length: maxSeconds + 1 }, (_, i) => i);
  const lastRow = chartData[chartData.length - 1];
  const [chartRef, chartWidth] = useElementWidth<HTMLDivElement>();
  const roomForLabels = chartWidth >= 520;
  // End-of-line labels: series that finish within ~7% of the axis range share one label instead of
  // overprinting each other (the legend above the chart names every series).
  const endLabels = useMemo(() => {
    if (!lastRow) return [] as { keys: string[]; y: number; text: string; color: string }[];
    const items = SERIES.map((s) => ({ s, v: lastRow[s.key] })).filter(
      (x): x is { s: (typeof SERIES)[number]; v: number } => x.v !== undefined,
    );
    items.sort((a, b) => a.v - b.v);
    const groups: (typeof items)[] = [];
    for (const item of items) {
      const g = groups[groups.length - 1];
      if (g && item.v - g[g.length - 1].v < yMax * 0.07) g.push(item);
      else groups.push([item]);
    }
    return groups.map((g) => ({
      keys: g.map((x) => x.s.key),
      y: g[g.length - 1].v,
      text: g.length === 1 ? g[0].s.label : `${g.length} runs overlap`,
      color: g.length === 1 ? seriesColor[g[0].s.key] : theme.text3,
    }));
  }, [lastRow, yMax, seriesColor, theme.text3]);

  const findings = useMemo(() => {
    const list: string[] = [];
    const progressAt = (run: MachineRun) => stateAt(run, commonEnd)?.xMm ?? 0;
    const delta = progressAt(mitigated) - progressAt(faulted);
    if (delta !== 0)
      list.push(
        `At tick ${commonEnd}, the mitigated fork is ${formatMm(Math.abs(delta))} ${delta > 0 ? "ahead of" : "behind"} the faulted replay.`,
      );
    if (faulted.metrics.stopDurationMs !== null && mitigated.metrics.stopDurationMs !== null) {
      const saved = (faulted.metrics.stopDurationMs ?? 0) - (mitigated.metrics.stopDurationMs ?? 0);
      list.push(
        saved > 0
          ? `Shorter fault window cuts the controlled-stop time by ${saved} ms (${faulted.metrics.stopDurationMs} → ${mitigated.metrics.stopDurationMs} ms).`
          : `Both runs spend ${mitigated.metrics.stopDurationMs} ms stopped; the fork does not change the stop window.`,
      );
    }
    if (faulted.metrics.detectionDelayMs !== null) {
      const ticks = Math.round(faulted.metrics.detectionDelayMs / faulted.meta.stepMs);
      const node = faulted.meta.faults[0]?.node ?? "faulted component";
      const evaluator = faulted.meta.mode === "LIVE_QNX" ? "the QNX guest" : "the simulated policy";
      list.push(
        `Detection delay is ${faulted.metrics.detectionDelayMs} ms in the faulted run: ${evaluator} revokes ${spec.control.requires} ${ticks} × ${faulted.meta.stepMs} ms ticks after the ${node} fault starts.`,
      );
    }
    list.push(
      `${faulted.metrics.revokedTicks} ticks with ${spec.control.requires} revoked in the faulted run vs ${mitigated.metrics.revokedTicks} in the fork.`,
    );
    return list;
  }, [mitigated, faulted, commonEnd, spec.control.requires]);

  // The fault window must lie inside the recorded run; reject bad input instead of silently clamping it.
  const runMax = Math.max(3, baseline.meta.maxTicks || lastTick(baseline) + 1);
  const formIssue = useMemo((): string | null => {
    const { start, end, repair } = form;
    if (![start, end, repair].every((n) => Number.isInteger(n))) return "Ticks must be whole numbers.";
    if (start < 1) return "Start tick must be at least 1.";
    if (end <= start) return "End tick must be after the start tick.";
    if (end > runMax) return `End tick cannot exceed the run length (${runMax} ticks).`;
    if (end - start < 2) return "The fault window needs at least 2 ticks so the fork can repair it earlier.";
    if (repair <= start || repair >= end) return `Repair tick must be between ${start + 1} and ${end - 1}.`;
    return null;
  }, [form, runMax]);

  const repairTick = (start: number, end: number) => Math.max(start + 1, Math.min(form.repair, end - 1));

  const runBaseline = async () => {
    setBusy(true);
    setRunError(null);
    try {
      let run: MachineRun | null;
      if (hostMode) {
        const started = await client.startRun({ scenario: "E01", mode: execMode, label: "Baseline (no faults)", wait: true });
        run = await client.getRun(started.run_id);
        if (!run) throw new Error(`run ${started.run_id} was not recorded`);
      } else {
        run = simulateRun({ runId: `B${expNumber}`, label: "Baseline (no faults)", spec, graph, faults: [], startedAt: new Date().toISOString() });
      }
      setRuns((prev) => [...prev, run]);
      registerRuns([run]);
      setBaselineId(run.meta.runId);
    } catch (err) {
      setRunError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const replaySelected = async () => {
    const target = replayTarget === "faulted" ? faulted : replayTarget === "mitigated" ? mitigated : baseline;
    setBusy(true);
    setReplayResult(null);
    try {
      setReplayResult({ runId: target.meta.runId, report: await client.replay(target.meta.runId), error: null });
    } catch (err) {
      setReplayResult({ runId: target.meta.runId, report: null, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const runOnHost = async (start: number, end: number) => {
    // Faulted run, then a fork from the last checkpoint before the fault that
    // repairs it earlier; both are executed and recorded by the host.
    const shortEnd = repairTick(start, end);
    const started = await client.startRun({
      scenario: "CUSTOM",
      mode: execMode,
      label: `${form.node} ${form.kind} ${start}–${end}`,
      faults: [{ node: form.node, kind: form.kind, start_tick: start, end_tick: end }],
      wait: true,
    });
    const faultRun = await client.getRun(started.run_id);
    if (!faultRun) throw new Error(`run ${started.run_id} was not recorded`);
    const forked = await client.fork(faultRun.meta.runId, null, {
      op: "modify",
      fault_id: faultRun.meta.faults[0]?.faultId,
      end_tick: shortEnd,
    });
    const forkRun = await client.getRun(forked.run_id);
    if (!forkRun) throw new Error(`fork ${forked.run_id} was not recorded`);
    return [faultRun, forkRun] as const;
  };

  const runExperiment = async () => {
    const start = Math.max(1, Math.min(form.start, form.end - 1));
    const end = Math.max(start + 1, Math.min(form.end, runMax));
    const n = expNumber;
    if (hostMode) {
      setBusy(true);
      setRunError(null);
      try {
        const [faultRun, forkRun] = await runOnHost(start, end);
        setRuns((prev) => [...prev, faultRun, forkRun]);
        registerRuns([faultRun, forkRun]);
        setFaultedId(faultRun.meta.runId);
        setMitigatedId(forkRun.meta.runId);
        setExpNumber((v) => v + 1);
      } catch (err) {
        setRunError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
      return;
    }
    const faultRun = simulateRun({
      runId: `E${n}-fault`,
      label: `${form.node} ${form.kind} ${start}–${end}`,
      spec,
      graph,
      faults: [{ node: form.node, kind: form.kind, startTick: start, endTick: end }],
      startedAt: new Date().toISOString(),
    });
    const checkpoint = [...faultRun.checkpoints].reverse().find((t) => t < start) ?? runStartTick(faultRun);
    const cp = stateAt(faultRun, checkpoint);
    const shortEnd = repairTick(start, end);
    const forkRun = simulateRun({
      runId: `E${n}-fork`,
      label: `${form.node} repaired at ${shortEnd}`,
      spec,
      graph,
      faults: [{ node: form.node, kind: form.kind, startTick: start, endTick: shortEnd }],
      startTick: checkpoint,
      startXmm: cp?.xMm ?? 0,
      startVMmS: cp?.vMmS ?? 0,
      parentRunId: faultRun.meta.runId,
      forkTick: checkpoint,
      startedAt: new Date().toISOString(),
    });
    setRuns((prev) => [...prev, faultRun, forkRun]);
    registerRuns([faultRun, forkRun]);
    setFaultedId(faultRun.meta.runId);
    setMitigatedId(forkRun.meta.runId);
    setExpNumber((v) => v + 1);
  };

  const deltaHint = (faultedValue: number, baselineValue: number, unit: string) => {
    const delta = faultedValue - baselineValue;
    return `${delta >= 0 ? "+" : ""}${delta} ${unit} vs baseline`;
  };

  return (
    <>
      <PageHeader
        title="Experiment Lab"
        description="Inject a fault, replay it, and fork a mitigation. Every outcome below is produced by running the deterministic plant and policy evaluator on this machine."
        actions={
          <Badge tone="info" icon={<FlaskConical size={11} />}>
            EXP-{String(Math.max(1, expNumber - 1)).padStart(3, "0")} · {hostMode ? "host" : "local"}
          </Badge>
        }
      />

      <div className="exp-layout">
        <div className="exp-col">
          <Panel title="Experiment setup" subtitle="Faults are injected on future ticks only">
            <div className="exp-form">
              <div className="exp-section">
                <div className="exp-section-title">Run mode</div>
                <div className="field">
                  <label htmlFor="exp-mode">Execution mode</label>
                  <select id="exp-mode" className="select" value={execMode} onChange={(e) => setModeChoice(e.target.value as ExecMode)} disabled={!hostMode}>
                    <option value="SIMULATED">Simulated</option>
                    <option value="LIVE_QNX" disabled={!liveAvailable}>
                      Live QNX{liveAvailable ? "" : " (unavailable)"}
                    </option>
                    {hostMode && (
                      <option value="HARDWARE" disabled={!robotReady}>
                        Hardware{robotReady ? "" : " (unavailable)"}
                      </option>
                    )}
                  </select>
                  <span className="field-hint">
                    {execMode === "LIVE_QNX"
                      ? "Native QNX evaluator with a simulated plant."
                      : execMode === "HARDWARE"
                        ? "Physical robot, driven by its controller."
                        : "Host plant and reference policy."}
                    {!liveAvailable && " Live QNX needs a verified guest."}
                    {hostMode && !robotReady && " Hardware needs a connected, armed robot."}
                  </span>
                </div>
                <button className="btn exp-run-btn" type="button" onClick={() => void runBaseline()} disabled={busy} title="Record a clean no-fault run in the selected mode">
                  <Play size={13} aria-hidden="true" /> Run baseline
                </button>
              </div>

              <div className="exp-section">
                <div className="exp-section-title">Fault</div>
                <div className="field">
                  <label htmlFor="exp-node">Component</label>
                  <select
                    id="exp-node"
                    className="select"
                    value={form.node}
                    onChange={(e) => setForm((f) => ({ ...f, node: e.target.value }))}
                  >
                    {graph.componentOrder.map((id) => (
                      <option key={id} value={id}>
                        {id}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="exp-kind">Injection</label>
                  <select
                    id="exp-kind"
                    className="select"
                    value={form.kind}
                    onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value }))}
                  >
                    <option value="dropout">Dropout</option>
                    {hostMode && <option value="stale">Stale</option>}
                    <option value="unavailable">Unavailable</option>
                    {hostMode && <option value="delay">Delay</option>}
                  </select>
                  <span className="field-hint">{INJECTION_HINT[form.kind] ?? ""}</span>
                </div>
              </div>

              <div className="exp-section">
                <div className="exp-section-title">Window <span className="exp-section-meta">ticks · 1 tick = {spec.step_ms} ms</span></div>
                <div className="exp-ticks">
                  <div className="field">
                    <label htmlFor="exp-start">Start</label>
                    <input
                      id="exp-start"
                      className="input"
                      type="number"
                      min={1}
                      max={runMax - 1}
                      value={form.start}
                      onChange={(e) => setForm((f) => ({ ...f, start: Number(e.target.value) }))}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="exp-end">End</label>
                    <input
                      id="exp-end"
                      className="input"
                      type="number"
                      min={2}
                      max={runMax}
                      value={form.end}
                      onChange={(e) => setForm((f) => ({ ...f, end: Number(e.target.value) }))}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="exp-repair">Repair</label>
                    <input
                      id="exp-repair"
                      className="input"
                      type="number"
                      min={form.start + 1}
                      max={Math.max(form.start + 1, form.end - 1)}
                      value={form.repair}
                      onChange={(e) => setForm((f) => ({ ...f, repair: Number(e.target.value) }))}
                    />
                  </div>
                </div>
                {formIssue === null && (
                  <span className="field-hint">
                    Fault {tickSeconds(form.start, spec.step_ms)}–{tickSeconds(form.end, spec.step_ms)} s · the fork repairs it at {tickSeconds(form.repair, spec.step_ms)} s. Run length {tickSeconds(runMax, spec.step_ms)} s.
                  </span>
                )}
              </div>
              <button className="btn btn-primary exp-run-btn" type="button" onClick={() => void runExperiment()} disabled={busy || !form.node || formIssue !== null}>
                <GitFork size={13} aria-hidden="true" /> {busy ? (hostMode ? "Running on host…" : "Running…") : "Run & fork experiment"}
              </button>
              {formIssue && (
                <p className="hint" role="alert">
                  {formIssue}
                </p>
              )}
              {runError && (
                <p className="hint" role="alert">
                  Experiment failed: {runError}
                </p>
              )}
              <details className="exp-howto">
                <summary>How this works</summary>
                <p>
                  The run injects the fault, then forks it from the last checkpoint before the fault and ends the fault window at the
                  repair tick instead. Faults on the robot are delivered by its controller; a fork of a robot run is a simulated counterfactual.
                </p>
              </details>
              <div className="exp-section">
                <div className="exp-section-title">Replay</div>
                <div className="field">
                  <label htmlFor="exp-replay">Run to replay</label>
                  <select id="exp-replay" className="select" value={replayTarget} onChange={(e) => setReplayTarget(e.target.value as typeof replayTarget)}>
                    <option value="faulted">Faulted run</option>
                    <option value="mitigated">Mitigated fork</option>
                    <option value="baseline">Baseline</option>
                  </select>
                </div>
                <button className="btn exp-run-btn" type="button" onClick={() => void replaySelected()} disabled={busy}>
                  <RotateCcw size={13} aria-hidden="true" /> Replay selected run
                </button>
              </div>
              {replayResult && (
                <p className={`dbg-note ${replayResult.error || (replayResult.report?.mismatches ?? 0) > 0 ? "is-bad" : "is-ok"}`} role="status">
                  {replayResult.error
                    ? `Replay of #${shortRunId(replayResult.runId)} unavailable: ${replayResult.error}`
                    : `Replay of #${shortRunId(replayResult.runId)}: ${replayResult.report?.comparedTicks ?? 0} ticks, ${replayResult.report?.mismatches ?? 0} mismatches${replayResult.report?.note ? ` · ${replayResult.report.note}` : ""}`}
                </p>
              )}
            </div>
          </Panel>

          <Panel title="Run summary" subtitle={`Normalized at common tick ${commonEnd}`}>
            <dl>
              <KeyValue label="Baseline"><span className="exp-runref">#{shortRunId(baseline.meta.runId)}</span></KeyValue>
              <KeyValue label="Faulted"><span className="exp-runref">#{shortRunId(faulted.meta.runId)}</span></KeyValue>
              <KeyValue label="Mitigated"><span className="exp-runref">#{shortRunId(mitigated.meta.runId)}</span></KeyValue>
              <KeyValue label="Fork checkpoint">{mitigated.meta.forkTick ?? "n/a"}</KeyValue>
              <KeyValue label="Spec hash"><span className="hash">{shortHash(compile.specHash)}</span></KeyValue>
            </dl>
          </Panel>
        </div>

        <div className="exp-col exp-col-wide">
          <Panel
            title="Task progress comparison"
            subtitle="Distance travelled along the path, sampled every 5 ticks"
          >
            <div className="exp-chart-legend">
              {SERIES.map((s) => (
                <span key={s.key} className="legend-item">
                  <i className="legend-line" style={{ background: seriesColor[s.key] }} /> {s.label}
                </span>
              ))}
            </div>
            <div className="exp-chart-body" ref={chartRef}>
              <ResponsiveContainer width="100%" height={300}>
                <LineChart data={chartData} margin={{ top: 10, right: roomForLabels ? 116 : 16, bottom: 0, left: -8 }}>
                  <CartesianGrid stroke={theme.line} strokeDasharray="3 4" vertical={false} />
                  <XAxis
                    dataKey="seconds"
                    ticks={xTicks}
                    tick={{ fill: theme.text3, fontSize: 12 }}
                    tickLine={false}
                    axisLine={{ stroke: theme.line }}
                    tickFormatter={(v: number) => `${v}s`}
                    minTickGap={12}
                  />
                  <YAxis
                    tick={{ fill: theme.text3, fontSize: 12 }}
                    tickLine={false}
                    axisLine={false}
                    width={58}
                    domain={[0, yMax]}
                    ticks={yTicks}
                    tickFormatter={(v: number) => (v === 0 ? "0" : `${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}m`)}
                  />
                  <Tooltip
                    contentStyle={{
                      background: theme.panel,
                      border: `1px solid ${theme.line}`,
                      borderRadius: 10,
                      fontSize: 12,
                      color: theme.text,
                    }}
                    labelFormatter={(v) => `t = ${v}s`}
                    formatter={(value, name) => [
                      formatMm(Number(value)),
                      SERIES.find((s) => s.key === name)?.label ?? String(name),
                    ]}
                  />
                  {SERIES.map((s) => (
                    <Line
                      key={s.key}
                      type="monotone"
                      dataKey={s.key}
                      stroke={seriesColor[s.key]}
                      strokeWidth={1.8}
                      strokeDasharray={s.dash}
                      dot={false}
                      activeDot={{ r: 3 }}
                      isAnimationActive={false}
                    />
                  ))}
                  {lastRow &&
                    endLabels.map((l) => (
                      <ReferenceDot
                        key={`end-${l.keys.join("-")}`}
                        x={lastRow.seconds}
                        y={l.y}
                        r={2.5}
                        fill={l.color}
                        stroke="none"
                        label={
                          roomForLabels
                            ? { value: l.text, position: "right", fill: l.color, fontSize: 12 }
                            : undefined
                        }
                      />
                    ))}
                </LineChart>
              </ResponsiveContainer>
            </div>
          </Panel>

          <div className="exp-kpis">
            <Metric
              label="Goal reached"
              value={faulted.metrics.goalReached ? "yes" : "no"}
              tone={faulted.metrics.goalReached ? "success" : "danger"}
              hint={`baseline ${baseline.metrics.goalReached ? "yes" : "no"} · fork ${mitigated.metrics.goalReached ? "yes" : "no"}`}
            />
            <Metric
              label="Revoked ticks"
              value={faulted.metrics.revokedTicks}
              tone={faulted.metrics.revokedTicks > baseline.metrics.revokedTicks ? "danger" : "ok"}
              hint={deltaHint(faulted.metrics.revokedTicks, baseline.metrics.revokedTicks, "ticks")}
            />
            <Metric
              label="Stop window"
              value={faulted.metrics.stopDurationMs ?? 0}
              unit="ms"
              tone={(faulted.metrics.stopDurationMs ?? 0) > (baseline.metrics.stopDurationMs ?? 0) ? "warning" : "ok"}
              hint={deltaHint(faulted.metrics.stopDurationMs ?? 0, baseline.metrics.stopDurationMs ?? 0, "ms")}
            />
            <Metric
              label="Detection delay"
              value={faulted.metrics.detectionDelayMs ?? "n/a"}
              unit={faulted.metrics.detectionDelayMs === null ? undefined : "ms"}
              tone={faulted.metrics.detectionDelayMs === null ? "neutral" : "warning"}
              hint={`baseline ${baseline.metrics.detectionDelayMs ?? "n/a"} ms`}
            />
          </div>

          <Panel title="Counterfactual" subtitle="Same specification and build; one fault parameter changes">
            <div className="exp-cf">
              <div className="exp-cf-node">
                <span className="exp-cf-kind">Baseline</span>
                <span className="exp-cf-id">#{shortRunId(baseline.meta.runId)}</span>
                <span className="exp-cf-stat">{formatMm(progress(baseline))} at tick {commonEnd}</span>
              </div>
              <span className="exp-cf-arrow" aria-hidden="true">→</span>
              <div className="exp-cf-branches">
                <div className="exp-cf-node is-bad">
                  <span className="exp-cf-kind">Faulted replay</span>
                  <span className="exp-cf-id">#{shortRunId(faulted.meta.runId)}</span>
                  <span className="exp-cf-stat">{formatMm(progress(faulted))} at tick {commonEnd}</span>
                </div>
                <div className="exp-cf-node is-ok">
                  <span className="exp-cf-kind">Mitigated fork</span>
                  <span className="exp-cf-id">#{shortRunId(mitigated.meta.runId)}</span>
                  <span className="exp-cf-stat">{formatMm(progress(mitigated))} at tick {commonEnd}</span>
                </div>
              </div>
            </div>
            <p className="hint exp-cf-note">
              <GitFork size={12} aria-hidden="true" /> Fork restores the checkpoint at tick {mitigated.meta.forkTick ?? "n/a"} and shortens the fault window; no other input changes.
            </p>
          </Panel>
        </div>

        <div className="exp-col">
          <Panel title="Experiment metadata">
            <dl>
              <KeyValue label="ID"><span className="mono">EXP-{String(Math.max(1, expNumber - 1)).padStart(3, "0")}</span></KeyValue>
              <KeyValue label="Policy" stack><span className="mono">{spec.machine} / {spec.control.requires}</span></KeyValue>
              <KeyValue label="Environment" stack>
                {data.workspace.name} ·{" "}
                {faulted.meta.mode === "HARDWARE"
                  ? "physical robot (QNX supervisor); fork simulated from its checkpoint"
                  : faulted.meta.mode === "HARDWARE_EMULATED"
                    ? "bench emulator; fork simulated"
                    : faulted.meta.mode === "LIVE_QNX"
                      ? "QNX guest policy, simulated plant"
                      : "simulated"}
              </KeyValue>
              <KeyValue label="Robots">1</KeyValue>
              <KeyValue label="Step">{spec.step_ms} ms logical</KeyValue>
              <KeyValue label="Runs">{runs.length} recorded</KeyValue>
            </dl>
          </Panel>

          <Panel title="Run status" subtitle="Every run in this experiment" flush>
            <ul className="exp-runstatus">
              {runs.map((run) => (
                <li key={run.meta.runId} className="exp-runstatus-item">
                  <span className="exp-runstatus-id">#{shortRunId(run.meta.runId)}</span>
                  <StatusDot {...runOutcome(run)} />
                  <span className="exp-runstatus-label">{run.meta.label}</span>
                </li>
              ))}
            </ul>
          </Panel>

          <Panel title="Key findings" subtitle="Computed from the three runs">
            <ul className="finding-list">
              {findings.map((f, i) => (
                <li key={i}>
                  <span className="finding-index">{i + 1}</span>
                  <span>{f}</span>
                </li>
              ))}
            </ul>
            <div className="exp-findings-foot">
              {(() => {
                const violations = baseline.metrics.policyViolations + faulted.metrics.policyViolations + mitigated.metrics.policyViolations;
                return (
                  <Chip tone={violations === 0 ? "success" : "danger"} icon={<FlaskConical size={12} />}>
                    {violations === 0 ? "No policy violations recorded" : `${violations} policy violations recorded`}
                  </Chip>
                );
              })()}
              <Chip tone="warning">Simulated plant · not calibrated</Chip>
            </div>
          </Panel>
        </div>
      </div>
    </>
  );
}
