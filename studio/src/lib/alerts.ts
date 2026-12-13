import type { CompileResult, HardwareStatus, MachineRun, RuntimeStatus } from "../engine/spec";
import { shortRunId } from "./run";

export type AlertLevel = "danger" | "warning" | "info";

export interface AppAlert {
  /** Stable across refreshes so read / dismissed state survives. Includes what the alert is about. */
  id: string;
  level: AlertLevel;
  title: string;
  detail: string;
  /** In-app path the alert is about. */
  to?: string;
  linkLabel?: string;
}

export interface AlertInput {
  mode: "live" | "mock";
  workspaceName: string;
  /** The compiled specification of the workspace, and the one currently in the editor. */
  savedCompile: CompileResult;
  editorCompile: CompileResult;
  runs: MachineRun[];
  runtime: RuntimeStatus;
  hardware: HardwareStatus | null;
  hardwareError: string | null;
}

const MAX_RUN_ALERTS = 4;
const RANK: Record<AlertLevel, number> = { danger: 0, warning: 1, info: 2 };

/**
 * Alerts are computed from what Studio actually knows (recorded runs, compiler output, host and robot
 * status). Nothing is invented: with no problems the list is empty.
 */
export function deriveAlerts(input: AlertInput): AppAlert[] {
  const out: AppAlert[] = [];
  const { runtime, hardware } = input;
  const live = input.mode === "live";

  // --- connectivity -------------------------------------------------
  if (live && runtime.lastError && /unreachable/i.test(runtime.lastError)) {
    out.push({
      id: "host:unreachable",
      level: "danger",
      title: "AION host is unreachable",
      detail: runtime.lastError,
    });
  } else if (live && !runtime.connected) {
    out.push({
      id: "qnx:offline",
      level: "info",
      title: "QNX guest is not connected",
      detail: "Runs execute in the SIMULATED mode and are labelled that way until a guest with the current spec is verified.",
      to: "/compiler",
      linkLabel: "Open Compiler",
    });
  }
  if (!live) {
    out.push({
      id: "engine:local",
      level: "info",
      title: "Running on the in-browser engine",
      detail: "No host API is configured, so compile and simulation results come from the deterministic browser engine.",
    });
  }

  // --- robot --------------------------------------------------------
  if (hardware?.connected) {
    const flags = hardware.robot?.flagNames ?? {};
    if (flags.estop === true) {
      out.push({ id: "robot:estop", level: "danger", title: "Robot e-stop engaged", detail: "Motors are off. Release the hardware e-stop before arming.", });
    }
    if (hardware.armed) {
      out.push({ id: "robot:armed", level: "warning", title: "Robot is armed", detail: "The motors can move. Use Stop robot or the hardware e-stop to make it safe." });
    }
    if (hardware.robot && hardware.robot.link !== 1) {
      out.push({ id: "robot:link", level: "danger", title: "Robot MCU link is down", detail: "The I/O controller is not answering; hardware runs will not start." });
    }
    if (!hardware.hashMatch && hardware.controller) {
      out.push({ id: "robot:build", level: "warning", title: "Robot build does not match the spec", detail: "The controller reports a different specification hash than the one compiled here." });
    }
  }
  const robotProblem = input.hardwareError ?? hardware?.lastError ?? null;
  if (live && robotProblem && !/not configured/i.test(robotProblem)) {
    out.push({ id: `robot:error:${robotProblem.slice(0, 40)}`, level: "warning", title: "Robot link problem", detail: robotProblem });
  }

  // --- specification ------------------------------------------------
  const errors = input.editorCompile.diagnostics.filter((d) => d.severity === "error");
  if (!input.editorCompile.ok && errors.length > 0) {
    out.push({
      id: `spec:errors:${errors.length}:${errors[0].message.slice(0, 40)}`,
      level: "danger",
      title: `Specification has ${errors.length} error${errors.length === 1 ? "" : "s"}`,
      detail: `${errors[0].path}: ${errors[0].message}`,
      to: "/machine",
      linkLabel: "Fix in Machine Builder",
    });
  }
  const saved = input.savedCompile.specHash;
  const older = saved ? input.runs.filter((r) => r.meta.specHash && r.meta.specHash !== saved && r.meta.kind !== "replay") : [];
  if (older.length > 0) {
    out.push({
      id: `spec:stale-runs:${saved?.slice(0, 8)}:${older.length}`,
      level: "warning",
      title: `${older.length} run${older.length === 1 ? " was" : "s were"} recorded from an older spec`,
      detail: "Their graph colours and causal chains describe the previous machine. Record a new baseline to compare against the current spec.",
      to: "/",
      linkLabel: "Open Overview",
    });
  }

  // --- recorded runs ------------------------------------------------
  const finished = input.runs.filter((r) => r.meta.kind !== "replay" && r.meta.status !== "CREATED" && r.meta.status !== "RUNNING");
  const recent = [...finished].sort((a, b) => b.meta.startedAt.localeCompare(a.meta.startedAt));
  let runAlerts = 0;
  for (const run of recent) {
    if (runAlerts >= MAX_RUN_ALERTS) break;
    const id = shortRunId(run.meta.runId);
    if (run.meta.status === "FAILED") {
      out.push({ id: `run:${run.meta.runId}:failed`, level: "danger", title: `Run #${id} failed`, detail: `${run.meta.label}: the trace is incomplete.`, to: "/debugger", linkLabel: "Open Time Debugger" });
      runAlerts++;
      continue;
    }
    if (run.metrics.policyViolations > 0) {
      out.push({
        id: `run:${run.meta.runId}:violations`,
        level: "danger",
        title: `Run #${id}: ${run.metrics.policyViolations} policy violation${run.metrics.policyViolations === 1 ? "" : "s"}`,
        detail: `${run.meta.label}. The commanded speed exceeded what the policy allowed.`,
        to: "/debugger",
        linkLabel: "Open Time Debugger",
      });
      runAlerts++;
      continue;
    }
    if (run.metrics.firstRevocationTick !== null) {
      const revoked = run.events.find((e) => e.type === "capability_revoked");
      const cause = run.events.find((e) => e.type === "component_unavailable");
      out.push({
        id: `run:${run.meta.runId}:revoked`,
        level: "warning",
        title: `Run #${id}: ${revoked?.node ?? "a capability"} revoked at tick ${run.metrics.firstRevocationTick}`,
        detail: `${run.meta.label}${cause ? ` · first failing input: ${cause.node}` : ""} · ${run.metrics.revokedTicks} ticks revoked${run.metrics.goalReached ? ", goal still reached" : ", goal not reached"}.`,
        to: "/debugger",
        linkLabel: "Investigate",
      });
      runAlerts++;
    }
  }

  return out.sort((a, b) => RANK[a.level] - RANK[b.level]);
}
