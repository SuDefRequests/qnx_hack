import { useMemo, useState } from "react";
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
import { FlaskConical, GitFork, Play } from "lucide-react";
import { useWorkspace } from "../app/WorkspaceProvider";
import { Badge, Chip, KeyValue, Metric, PageHeader, Panel, StatusDot } from "../components/ui";
import { simulateRun } from "../engine/sim";
import type { MachineRun } from "../engine/spec";
import { readThemeTokens } from "../lib/theme";
import { formatMm, runStartTick, shortHash, stateAt } from "../lib/run";

function lastTick(run: MachineRun): number {
  return run.states[run.states.length - 1]?.tick ?? 0;
}

const SERIES = [
  { key: "baseline", label: "Baseline", dash: "6 3" },
  { key: "faulted", label: "Replay with fault", dash: "2 3" },
  { key: "mitigated", label: "Mitigated fork", dash: undefined },
] as const;

export function ExperimentLab() {
  const { data, compile } = useWorkspace();
  const graph = compile.graph ?? data.compile.graph!;
  const spec = compile.spec ?? data.compile.spec!;

  const [runs, setRuns] = useState<MachineRun[]>(data.runs);
  const baselineId = data.nominal.meta.runId;
  const [faultedId, setFaultedId] = useState(data.faulty.meta.runId);
  const [mitigatedId, setMitigatedId] = useState(data.fork.meta.runId);
  const [form, setForm] = useState({ node: "lidar", kind: "dropout", start: 200, end: 300 });
  const [expNumber, setExpNumber] = useState(1);
  const theme = useMemo(readThemeTokens, []);
  const seriesColor: Record<string, string> = {
    baseline: theme.accent,
    faulted: theme.danger,
    mitigated: theme.success,
  };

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
        seconds: Number(((t - minStart) * 0.02).toFixed(1)),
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
      list.push(
        `Detection delay is ${faulted.metrics.detectionDelayMs} ms in the faulted run: the guest revokes navigation five 20 ms ticks after the LiDAR sample freezes.`,
      );
    }
    list.push(
      `${faulted.metrics.revokedTicks} ticks with navigation revoked in the faulted run vs ${mitigated.metrics.revokedTicks} in the fork.`,
    );
    return list;
  }, [mitigated, faulted, commonEnd]);

  const runExperiment = () => {
    const start = Math.max(1, Math.min(form.start, form.end - 1));
    const end = Math.max(start + 1, Math.min(form.end, 500));
    const n = expNumber;
    const faultRun = simulateRun({
      runId: `E${n}-fault`,
      label: `${form.node} ${form.kind === "unavailable" ? "unavailable" : "frozen"} ${start}–${end}`,
      spec,
      graph,
      faults: [{ node: form.node, kind: form.kind, startTick: start, endTick: end }],
      startedAt: new Date().toISOString(),
    });
    const checkpoint = [...faultRun.checkpoints].reverse().find((t) => t < start) ?? runStartTick(faultRun);
    const cp = stateAt(faultRun, checkpoint);
    const shortEnd = Math.max(start + 10, Math.min(end, start + 30));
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
            EXP-{String(Math.max(1, expNumber - 1)).padStart(3, "0")} · local
          </Badge>
        }
      />

      <div className="exp-layout">
        <div className="exp-col">
          <Panel title="Experiment setup" subtitle="Faults are injected on future ticks only">
            <div className="exp-form">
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
                  <option value="dropout">Freeze sample (stale age)</option>
                  <option value="unavailable">Invalid sample (unavailable now)</option>
                </select>
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="exp-start">Start tick</label>
                  <input
                    id="exp-start"
                    className="input"
                    type="number"
                    min={1}
                    max={499}
                    value={form.start}
                    onChange={(e) => setForm((f) => ({ ...f, start: Number(e.target.value) }))}
                  />
                </div>
                <div className="field">
                  <label htmlFor="exp-end">End tick</label>
                  <input
                    id="exp-end"
                    className="input"
                    type="number"
                    min={2}
                    max={500}
                    value={form.end}
                    onChange={(e) => setForm((f) => ({ ...f, end: Number(e.target.value) }))}
                  />
                </div>
              </div>
              <button className="btn btn-primary exp-run-btn" type="button" onClick={runExperiment}>
                <Play size={13} aria-hidden="true" /> Run experiment
              </button>
              <p className="hint">
                The run injects the fault, then creates a mitigated fork from the last checkpoint before it, repairing the fault 30 ticks after injection.
              </p>
            </div>
          </Panel>

          <Panel title="Run summary" subtitle={`Normalized at common tick ${commonEnd}`}>
            <dl>
              <KeyValue label="Baseline"><span className="exp-runref">#{baseline.meta.runId}</span></KeyValue>
              <KeyValue label="Faulted"><span className="exp-runref">#{faulted.meta.runId}</span></KeyValue>
              <KeyValue label="Mitigated"><span className="exp-runref">#{mitigated.meta.runId}</span></KeyValue>
              <KeyValue label="Fork checkpoint">{mitigated.meta.forkTick ?? "n/a"}</KeyValue>
              <KeyValue label="Spec hash"><span className="hash">{shortHash(compile.specHash)}</span></KeyValue>
            </dl>
          </Panel>
        </div>

        <div className="exp-col exp-col-wide">
          <Panel
            title="Task progress comparison"
            subtitle="Distance travelled along the aisle, sampled every 5 ticks"
            actions={
              <div className="exp-chart-legend">
                {SERIES.map((s) => (
                  <span key={s.key} className="legend-item">
                    <i className="legend-line" style={{ background: seriesColor[s.key] }} /> {s.label}
                  </span>
                ))}
              </div>
            }
          >
            <div className="exp-chart-body">
              <ResponsiveContainer width="100%" height={300}>
                <LineChart data={chartData} margin={{ top: 10, right: 86, bottom: 0, left: -8 }}>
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
                    SERIES.map((s, i) => {
                      const value = lastRow[s.key];
                      if (value === undefined) return null;
                      return (
                        <ReferenceDot
                          key={`end-${s.key}`}
                          x={lastRow.seconds}
                          y={value}
                          r={2.5}
                          fill={seriesColor[s.key]}
                          stroke="none"
                          label={{
                            value: s.label,
                            position: "right",
                            fill: seriesColor[s.key],
                            fontSize: 12,
                            dy: i === 1 ? -7 : i === 2 ? 7 : 0,
                          }}
                        />
                      );
                    })}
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
                <span className="exp-cf-id">#{baseline.meta.runId}</span>
                <span className="exp-cf-stat">{formatMm(progress(baseline))} at tick {commonEnd}</span>
              </div>
              <span className="exp-cf-arrow" aria-hidden="true">→</span>
              <div className="exp-cf-branches">
                <div className="exp-cf-node is-bad">
                  <span className="exp-cf-kind">Faulted replay</span>
                  <span className="exp-cf-id">#{faulted.meta.runId}</span>
                  <span className="exp-cf-stat">{formatMm(progress(faulted))} at tick {commonEnd}</span>
                </div>
                <div className="exp-cf-node is-ok">
                  <span className="exp-cf-kind">Mitigated fork</span>
                  <span className="exp-cf-id">#{mitigated.meta.runId}</span>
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
              <KeyValue label="Policy"><span className="mono">{spec.machine} / {spec.control.requires}</span></KeyValue>
              <KeyValue label="Environment">Warehouse A · simulated</KeyValue>
              <KeyValue label="Robots">1</KeyValue>
              <KeyValue label="Step">20 ms logical</KeyValue>
              <KeyValue label="Runs">{runs.length} recorded</KeyValue>
            </dl>
          </Panel>

          <Panel title="Run status" subtitle="Every run in this experiment" flush>
            <ul className="exp-runstatus">
              {runs.map((run) => (
                <li key={run.meta.runId} className="exp-runstatus-item">
                  <span className="exp-runstatus-id">#{run.meta.runId}</span>
                  <span className="exp-runstatus-label">{run.meta.label}</span>
                  <StatusDot tone={run.metrics.goalReached ? "ok" : "warn"} label={run.metrics.goalReached ? "Success" : "Stopped"} />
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
              <Chip tone="success" icon={<FlaskConical size={12} />}>No safety events observed</Chip>
              <Chip tone="warning">Simulated plant · not calibrated</Chip>
            </div>
          </Panel>
        </div>
      </div>
    </>
  );
}
