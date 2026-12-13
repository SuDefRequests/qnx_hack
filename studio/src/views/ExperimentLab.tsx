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
import { CORE_ONTOLOGY, effectOf, failureModesFor } from "@aion/engine";
import type { MachineRun } from "@aion/engine";
import { readThemeTokens } from "../lib/theme";
import { formatMm, runStartTick, shortHash, stateAt, runRef } from "../lib/run";

function lastTick(run: MachineRun): number {
  return run.states[run.states.length - 1]?.tick ?? 0;
}

const SERIES = [
  { key: "baseline", label: "Baseline", dash: "6 3" },
  { key: "faulted", label: "Replay with fault", dash: "2 3" },
  { key: "mitigated", label: "Mitigated fork", dash: undefined },
] as const;

export function ExperimentLab() {
  const { data, compile, client, runtime, telemetryOpen, runToCompletion } = useWorkspace();
  const graph = compile.graph ?? data.compile.graph!;
  // Failure modes a component admits come from its ontology class (delay only for services, ...).
  const modesFor = (node: string) => failureModesFor(CORE_ONTOLOGY, graph.nodes.find((n) => n.id === node)?.classes[0] ?? "Component");
  const spec = compile.spec ?? data.compile.spec!;

  const runs = data.runs;
  const baselineId = data.nominal.meta.runId;
  const [running, setRunning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const qnxUsable = client.mode === "live" && telemetryOpen && runtime.connected && runtime.specMatch !== false;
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
      const ticks = Math.round(faulted.metrics.detectionDelayMs / faulted.meta.stepMs);
      const firstFault = faulted.meta.faults[0];
      list.push(
        `Detection delay is ${faulted.metrics.detectionDelayMs} ms in the faulted run: ${faulted.meta.mode === "LIVE_QNX" ? "the QNX guest" : "the host model"} revokes navigation ${ticks} tick${ticks === 1 ? "" : "s"} (${faulted.meta.stepMs} ms each) after the ${firstFault ? `${firstFault.node} ${firstFault.kind}` : "fault"} starts.`,
      );
    }
    list.push(
      `${faulted.metrics.revokedTicks} ticks with navigation revoked in the faulted run vs ${mitigated.metrics.revokedTicks} in the fork.`,
    );
    return list;
  }, [mitigated, faulted, commonEnd]);

  const runExperiment = async () => {
    const start = Math.max(1, Math.min(form.start, form.end - 1));
    const end = Math.max(start + 1, Math.min(form.end, 500));
    const shortEnd = Math.max(start + 10, Math.min(end, start + 30));
    const backend = client.mode === "live" && !qnxUsable ? ("simulated" as const) : undefined;
    setError(null);
    try {
      setRunning(`Running the fault on ${backend ? "the host model" : client.mode === "live" ? "the QNX guest" : "the local engine"}…`);
      const faultRun = await runToCompletion(() =>
        client.startRun({
          label: `${form.node} ${form.kind} ${start}–${end}`,
          faults: [{ node: form.node, kind: form.kind, startTick: start, endTick: end }],
          pace: "fast",
          backend,
        }),
      );
      // Fork from the last checkpoint strictly before the fault, with an earlier repair.
      setRunning(`Forking #${runRef(faultRun.meta.runId)} with the repair at tick ${shortEnd}…`);
      const forkRun = await runToCompletion(() =>
        client.fork(faultRun.meta.runId, Math.max(runStartTick(faultRun), start - 1), [
          { node: form.node, kind: form.kind, startTick: start, endTick: shortEnd },
        ], { pace: "fast", backend }),
      );
      setFaultedId(faultRun.meta.runId);
      setMitigatedId(forkRun.meta.runId);
      setExpNumber((v) => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(null);
    }
  };

  const chosen = [baseline, faulted, mitigated];
  const integrity = chosen.reduce(
    (n, r) => ({
      violations: n.violations + r.metrics.policyViolations,
      shadow: n.shadow + r.metrics.shadowMismatches,
      transport: n.transport + r.metrics.transportErrors,
    }),
    { violations: 0, shadow: 0, transport: 0 },
  );
  const allQnx = chosen.every((r) => r.meta.mode === "LIVE_QNX");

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
            EXP-{String(Math.max(1, expNumber - 1)).padStart(3, "0")} · {allQnx ? "QNX guest" : "simulated"}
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
                  onChange={(e) => {
                    const node = e.target.value;
                    setForm((f) => ({ ...f, node, kind: modesFor(node).includes(f.kind) ? f.kind : modesFor(node)[0] ?? "dropout" }));
                  }}
                >
                  {graph.componentOrder.map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="exp-kind">Failure mode</label>
                <select
                  id="exp-kind"
                  className="select"
                  value={form.kind}
                  onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value }))}
                >
                  {modesFor(form.node).map((m) => {
                    const effect = effectOf(CORE_ONTOLOGY, m);
                    return (
                      <option key={m} value={m}>
                        {m} · {effect?.sample === "invalid" ? "invalid sample (detected now)" : "frozen sample (detected after max age)"}
                      </option>
                    );
                  })}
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
              <button className="btn btn-primary exp-run-btn" type="button" onClick={runExperiment} disabled={running !== null || runtime.busy}>
                <Play size={13} aria-hidden="true" /> {running ? "Running…" : qnxUsable ? "Run experiment on QNX" : "Run experiment"}
              </button>
              {running && <p className="hint" role="status">{running}</p>}
              {error && <p className="hint exp-error" role="alert">{error}</p>}
              <p className="hint">
                The run injects the fault, then creates a mitigated fork from the last checkpoint before it, repairing the fault 30 ticks after injection.
                {client.mode === "live"
                  ? qnxUsable
                    ? " Both runs send every policy step to the QNX guest."
                    : " The QNX guest is offline, so both runs use the host model and are labelled SIMULATED."
                  : " No host API is configured, so both runs are computed in the browser (SIMULATED)."}
              </p>
            </div>
          </Panel>

          <Panel title="Run summary" subtitle={`Normalized at common tick ${commonEnd}`}>
            <dl>
              <KeyValue label="Baseline"><span className="exp-runref">#{runRef(baseline.meta.runId)}</span></KeyValue>
              <KeyValue label="Faulted"><span className="exp-runref">#{runRef(faulted.meta.runId)}</span></KeyValue>
              <KeyValue label="Mitigated"><span className="exp-runref">#{runRef(mitigated.meta.runId)}</span></KeyValue>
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
                <span className="exp-cf-id">#{runRef(baseline.meta.runId)}</span>
                <span className="exp-cf-stat">{formatMm(progress(baseline))} at tick {commonEnd}</span>
              </div>
              <span className="exp-cf-arrow" aria-hidden="true">→</span>
              <div className="exp-cf-branches">
                <div className="exp-cf-node is-bad">
                  <span className="exp-cf-kind">Faulted replay</span>
                  <span className="exp-cf-id">#{runRef(faulted.meta.runId)}</span>
                  <span className="exp-cf-stat">{formatMm(progress(faulted))} at tick {commonEnd}</span>
                </div>
                <div className="exp-cf-node is-ok">
                  <span className="exp-cf-kind">Mitigated fork</span>
                  <span className="exp-cf-id">#{runRef(mitigated.meta.runId)}</span>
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
              <KeyValue label="Environment">Warehouse A · simulated plant</KeyValue>
              <KeyValue label="Policy">{allQnx ? `QNX guest · ${faulted.meta.buildId}` : chosen.map((r) => (r.meta.mode === "LIVE_QNX" ? "QNX" : "sim")).join(" / ")}</KeyValue>
              <KeyValue label="Robots">1</KeyValue>
              <KeyValue label="Step">20 ms logical</KeyValue>
              <KeyValue label="Runs">{runs.length} recorded</KeyValue>
            </dl>
          </Panel>

          <Panel title="Run status" subtitle="Every run in this experiment" flush>
            <ul className="exp-runstatus">
              {runs.map((run) => (
                <li key={run.meta.runId} className="exp-runstatus-item">
                  <span className="exp-runstatus-id">#{runRef(run.meta.runId)}</span>
                  <span className="exp-runstatus-label">{run.meta.label}</span>
                  <StatusDot tone={run.metrics.goalReached ? "ok" : "warn"} label={`${run.metrics.goalReached ? "Success" : "Stopped"} · ${run.meta.mode === "LIVE_QNX" ? "QNX" : "sim"}`} />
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
              {integrity.violations + integrity.shadow + integrity.transport === 0 ? (
                <Chip tone="success" icon={<FlaskConical size={12} />}>No policy violations, shadow mismatches or link errors</Chip>
              ) : (
                <Chip tone="danger" icon={<FlaskConical size={12} />}>
                  {integrity.violations} violations · {integrity.shadow} shadow mismatches · {integrity.transport} link errors
                </Chip>
              )}
              <Chip tone="warning">Simulated plant · not calibrated</Chip>
            </div>
          </Panel>
        </div>
      </div>
    </>
  );
}
