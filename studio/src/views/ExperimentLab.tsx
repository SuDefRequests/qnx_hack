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
import { BatteryLow, CircuitBoard, FlaskConical, GitFork, Play, ShieldAlert, Timer, Unplug } from "lucide-react";
import type { ReactNode } from "react";
import { useWorkspace } from "../app/WorkspaceProvider";
import { Badge, Chip, KeyValue, Metric, PageHeader, Panel, StatusDot } from "../components/ui";
import { CORE_ONTOLOGY, effectOf, failureModesFor } from "@aion/engine";
import type { FaultWindow, MachineGraph, MachineRun } from "@aion/engine";
import { readThemeTokens } from "../lib/theme";
import { formatMm, runStartTick, shortHash, stateAt, runRef } from "../lib/run";

function lastTick(run: MachineRun): number {
  return run.states[run.states.length - 1]?.tick ?? 0;
}

type FaultType = "component" | "latency" | "battery" | "safety" | "ipc";

/**
 * The fault families the lab offers. Each maps onto ontology failure modes and the class a
 * component must belong to; a family the machine has no component for is disabled.
 */
const FAULT_TYPES: { id: FaultType; label: string; icon: ReactNode; modes: string[]; cls?: string; hint: string }[] = [
  { id: "component", label: "Component failure", icon: <CircuitBoard size={14} />, modes: ["dropout", "stale", "invalid", "unavailable", "delay"], hint: "A sensor, actuator or service stops, freezes or flags itself invalid." },
  { id: "latency", label: "Delayed messages", icon: <Timer size={14} />, modes: ["latency"], hint: "Samples arrive late by a delay plus deterministic jitter." },
  { id: "battery", label: "Battery low", icon: <BatteryLow size={14} />, modes: ["depleted"], cls: "PowerSource", hint: "The battery management system cuts the supply." },
  { id: "safety", label: "Obstacle / safety trip", icon: <ShieldAlert size={14} />, modes: ["triggered"], cls: "SafetyDevice", hint: "A bumper, e-stop or light curtain trips." },
  { id: "ipc", label: "IPC timeout (QNX)", icon: <Unplug size={14} />, modes: ["ipc_stall"], hint: "The QNX supervisor stops replying; every MsgSend times out." },
];

/** Components that can take a fault of this family, with the modes each admits. */
function candidatesFor(graph: MachineGraph, type: FaultType, modesFor: (node: string) => string[]): { node: string; modes: string[] }[] {
  const def = FAULT_TYPES.find((t) => t.id === type)!;
  if (type === "ipc") return [{ node: "runtime", modes: ["ipc_stall"] }];
  return graph.componentOrder
    .filter((id) => !def.cls || graph.nodes.find((n) => n.id === id)?.classes.includes(def.cls))
    .map((id) => ({ node: id, modes: modesFor(id).filter((m) => def.modes.includes(m)) }))
    .filter((c) => c.modes.length > 0);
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
  const machine = data.machine;
  const maxTicks = machine.mission.maxTicks;
  const gate = graph.law.gate;
  const firstFault = data.faulty.meta.faults.find((f) => f.node !== "runtime") ?? { node: graph.componentOrder[0], kind: "dropout" };
  const [form, setForm] = useState({ type: "component" as FaultType, node: firstFault.node, kind: firstFault.kind, start: 200, end: 300, delay: 3, jitter: 2 });
  const candidates = candidatesFor(graph, form.type, modesFor);
  const typeState = (type: FaultType): { enabled: boolean; why?: string } => {
    if (type === "ipc")
      return qnxUsable
        ? { enabled: true }
        : { enabled: false, why: "IPC timeout stalls the QNX supervisor itself: it needs a live QNX guest running this specification." };
    if (candidatesFor(graph, type, modesFor).length > 0) return { enabled: true };
    const cls = FAULT_TYPES.find((t) => t.id === type)?.cls;
    return { enabled: false, why: `${machine.name} has no ${cls ?? "component"} that admits this failure mode in its specification.` };
  };
  const chooseType = (type: FaultType) => {
    const list = candidatesFor(graph, type, modesFor);
    const keep = list.find((c) => c.node === form.node);
    const pick = keep ?? list[0];
    if (!pick) return;
    setForm((f) => ({ ...f, type, node: pick.node, kind: pick.modes.includes(f.kind) ? f.kind : pick.modes[0] }));
  };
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
  // End labels: spread them at least 14 px apart so converging lines stay readable.
  const CHART_H = 300;
  const plotH = CHART_H - 10 - 30;
  const labelDy = useMemo(() => {
    const ys = SERIES.map((s, i) => ({ i, y: lastRow?.[s.key] === undefined ? null : plotH * (1 - (lastRow[s.key] as number) / yMax) }));
    const placed = ys.filter((p): p is { i: number; y: number } => p.y !== null).sort((a, b) => a.y - b.y);
    const dy: number[] = SERIES.map(() => 0);
    let prev = -Infinity;
    for (const p of placed) {
      const at = Math.max(p.y, prev + 14);
      dy[p.i] = at - p.y;
      prev = at;
    }
    return dy;
  }, [lastRow, yMax, plotH]);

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
        `Detection delay is ${faulted.metrics.detectionDelayMs} ms in the faulted run: ${faulted.meta.mode === "LIVE_QNX" ? "the QNX guest" : "the host model"} revokes ${gate} ${ticks} tick${ticks === 1 ? "" : "s"} (${faulted.meta.stepMs} ms each) after the ${firstFault ? `${firstFault.node} ${firstFault.kind}` : "fault"} starts.`,
      );
    }
    list.push(
      `${faulted.metrics.revokedTicks} ticks with ${gate} revoked in the faulted run vs ${mitigated.metrics.revokedTicks} in the fork.`,
    );
    return list;
  }, [mitigated, faulted, commonEnd, gate]);

  const runExperiment = async () => {
    const start = Math.max(1, Math.min(form.start, form.end - 1));
    const end = Math.max(start + 1, Math.min(form.end, maxTicks));
    const shortEnd = Math.max(start + 10, Math.min(end, start + 30));
    const window = (endTick: number): FaultWindow => ({
      node: form.node,
      kind: form.kind,
      startTick: start,
      endTick,
      ...(form.kind === "latency" ? { delayTicks: Math.max(0, form.delay), jitterTicks: Math.max(0, form.jitter) } : {}),
    });
    const backend = client.mode === "live" && !qnxUsable ? ("simulated" as const) : undefined;
    setError(null);
    try {
      setRunning(`Running the fault on ${backend ? "the host model" : client.mode === "live" ? "the QNX guest" : "the local engine"}…`);
      const faultRun = await runToCompletion(() =>
        client.startRun({
          label: `${form.node} ${form.kind} ${start}–${end}`,
          faults: [window(end)],
          pace: "fast",
          backend,
        }),
      );
      // Fork from the last checkpoint strictly before the fault, with an earlier repair.
      setRunning(`Forking #${runRef(faultRun.meta.runId)} with the repair at tick ${shortEnd}…`);
      const forkRun = await runToCompletion(() =>
        client.fork(faultRun.meta.runId, Math.max(runStartTick(faultRun), start - 1), [window(shortEnd)], { pace: "fast", backend }),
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
                <span className="field-label" id="exp-type-label">Fault type</span>
                <div className="exp-faulttypes" role="radiogroup" aria-labelledby="exp-type-label">
                  {FAULT_TYPES.map((t) => {
                    const st = typeState(t.id);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        role="radio"
                        aria-checked={form.type === t.id}
                        className={`exp-faulttype ${form.type === t.id ? "is-active" : ""}`}
                        disabled={!st.enabled}
                        title={st.enabled ? t.hint : st.why}
                        onClick={() => chooseType(t.id)}
                      >
                        <span className="exp-faulttype-icon" aria-hidden="true">{t.icon}</span>
                        <span className="exp-faulttype-label">{t.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="field">
                <label htmlFor="exp-node">{form.type === "ipc" ? "Target" : "Component"}</label>
                <select
                  id="exp-node"
                  className="select"
                  value={form.node}
                  disabled={form.type === "ipc"}
                  onChange={(e) => {
                    const node = e.target.value;
                    const modes = candidates.find((c) => c.node === node)?.modes ?? [];
                    setForm((f) => ({ ...f, node, kind: modes.includes(f.kind) ? f.kind : modes[0] ?? f.kind }));
                  }}
                >
                  {candidates.map((c) => (
                    <option key={c.node} value={c.node}>
                      {c.node === "runtime" ? `QNX supervisor (${machine.supervisorName})` : c.node}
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
                  disabled={form.type === "ipc"}
                  onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value }))}
                >
                  {(candidates.find((c) => c.node === form.node)?.modes ?? []).map((m) => {
                    const effect = effectOf(CORE_ONTOLOGY, m);
                    const how =
                      m === "ipc_stall"
                        ? "supervisor withholds replies (bridge STALL/RESUME)"
                        : effect?.sample === "invalid"
                          ? "invalid sample (detected now)"
                          : effect?.sample === "lagged"
                            ? "lagged sample (detected once older than max age)"
                            : "frozen sample (detected after max age)";
                    return (
                      <option key={m} value={m}>
                        {m} · {how}
                      </option>
                    );
                  })}
                </select>
              </div>
              {form.kind === "latency" && (
                <div className="field-row">
                  <div className="field">
                    <label htmlFor="exp-delay">Delay (ticks)</label>
                    <input id="exp-delay" className="input" type="number" min={0} max={50} value={form.delay} onChange={(e) => setForm((f) => ({ ...f, delay: Number(e.target.value) }))} />
                  </div>
                  <div className="field">
                    <label htmlFor="exp-jitter">Jitter ± (ticks)</label>
                    <input id="exp-jitter" className="input" type="number" min={0} max={20} value={form.jitter} onChange={(e) => setForm((f) => ({ ...f, jitter: Number(e.target.value) }))} />
                  </div>
                </div>
              )}
              <div className="field-row">
                <div className="field">
                  <label htmlFor="exp-start">Start tick</label>
                  <input
                    id="exp-start"
                    className="input"
                    type="number"
                    min={1}
                    max={maxTicks - 1}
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
                    max={maxTicks}
                    value={form.end}
                    onChange={(e) => setForm((f) => ({ ...f, end: Number(e.target.value) }))}
                  />
                </div>
              </div>
              <button className="btn btn-primary exp-run-btn" type="button" onClick={runExperiment} disabled={running !== null || runtime.busy || !typeState(form.type).enabled}>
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
            subtitle={`Distance travelled along ${machine.mission.name}, sampled every 5 ticks`}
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
              <ResponsiveContainer width="100%" height={CHART_H}>
                <LineChart data={chartData} margin={{ top: 10, right: 120, bottom: 0, left: -8 }}>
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
                            dy: labelDy[i],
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
              <KeyValue label="Environment">{machine.workspace} · {machine.environment} · simulated plant</KeyValue>
              <KeyValue label="Policy">{allQnx ? `QNX guest · ${faulted.meta.buildId}` : chosen.map((r) => (r.meta.mode === "LIVE_QNX" ? "QNX" : "sim")).join(" / ")}</KeyValue>
              <KeyValue label="Machine">{machine.name}</KeyValue>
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
