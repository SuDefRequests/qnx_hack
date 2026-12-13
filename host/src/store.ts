/**
 * RunStore persists every run as immutable artifacts (handbook p.18):
 *
 *   runs/<run_id>/meta.json          RunMeta (rewritten once at the end)
 *   runs/<run_id>/inputs.jsonl       one STEP input per tick
 *   runs/<run_id>/outputs.jsonl      one policy reply per tick
 *   runs/<run_id>/states.jsonl       plant + sample state per tick
 *   runs/<run_id>/events.jsonl       causal events (parent ids)
 *   runs/<run_id>/checkpoints.json   pre-step checkpoint ticks
 *   runs/<run_id>/metrics.json       computed summary
 *   runs/<run_id>/replays.jsonl      replay reports against this run
 *
 * Run ids are server-generated and validated; no request can name a path.
 */
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, type WriteStream } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { indexEvents, type MachineRun, type ReplayReport, type RunMeta, type RunMetrics, type TickUpdate } from "@aion/engine";

export const RUN_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface RunSummary {
  meta: RunMeta;
  metrics: RunMetrics | null;
}

export function newRunId(now = new Date()): string {
  const iso = now.toISOString(); // 2026-12-13T16:05:09.123Z
  const stamp = `${iso.slice(0, 10).replace(/-/g, "")}-${iso.slice(11, 19).replace(/:/g, "")}`;
  return `r${stamp}-${randomBytes(2).toString("hex")}`;
}

/** Streams one run's ticks to disk as they happen. */
export class RunWriter {
  private readonly streams: Record<"inputs" | "outputs" | "states" | "events", WriteStream>;
  private failed: Error | null = null;
  readonly dir: string;

  constructor(dir: string, meta: RunMeta) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "meta.json"), JSON.stringify(meta, null, 2));
    const open = (name: string) => {
      const s = createWriteStream(join(dir, `${name}.jsonl`), { flags: "w" });
      s.on("error", (err) => (this.failed ??= err));
      return s;
    };
    this.streams = { inputs: open("inputs"), outputs: open("outputs"), states: open("states"), events: open("events") };
  }

  get error(): Error | null {
    return this.failed;
  }

  writeStart(events: MachineRun["events"]): void {
    for (const e of events) this.streams.events.write(JSON.stringify(e) + "\n");
  }

  writeTick(update: TickUpdate): void {
    this.streams.inputs.write(JSON.stringify(update.input) + "\n");
    this.streams.outputs.write(JSON.stringify(update.output) + "\n");
    this.streams.states.write(JSON.stringify(update.state) + "\n");
    for (const e of update.events) this.streams.events.write(JSON.stringify(e) + "\n");
  }

  /** Rewrites every file from the final run (authoritative) and closes. */
  async finish(run: MachineRun): Promise<void> {
    await Promise.all(Object.values(this.streams).map((s) => new Promise<void>((r) => s.end(r))));
    const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
    writeFileSync(join(this.dir, "inputs.jsonl"), jsonl(run.inputs));
    writeFileSync(join(this.dir, "outputs.jsonl"), jsonl(run.outputs));
    writeFileSync(join(this.dir, "states.jsonl"), jsonl(run.states));
    writeFileSync(join(this.dir, "events.jsonl"), jsonl(run.events));
    writeFileSync(join(this.dir, "checkpoints.json"), JSON.stringify(run.checkpoints));
    writeFileSync(join(this.dir, "metrics.json"), JSON.stringify(run.metrics, null, 2));
    writeFileSync(join(this.dir, "meta.json"), JSON.stringify(run.meta, null, 2));
  }
}

export class RunStore {
  readonly root: string;
  private readonly summaries = new Map<string, RunSummary>();
  private readonly cache = new Map<string, MachineRun>();

  constructor(root: string) {
    this.root = root;
    mkdirSync(root, { recursive: true });
    for (const id of readdirSync(root)) {
      if (!RUN_ID_RE.test(id) || !existsSync(join(root, id, "meta.json"))) continue;
      try {
        const meta = JSON.parse(readFileSync(join(root, id, "meta.json"), "utf8")) as RunMeta;
        const metricsPath = join(root, id, "metrics.json");
        const metrics = existsSync(metricsPath) ? (JSON.parse(readFileSync(metricsPath, "utf8")) as RunMetrics) : null;
        // A run left RUNNING by a crashed host is incomplete, not live.
        if (meta.status === "RUNNING") meta.status = "FAILED";
        this.summaries.set(id, { meta, metrics });
      } catch {
        // Unreadable run directories are skipped, never guessed at.
      }
    }
  }

  list(): RunSummary[] {
    return [...this.summaries.values()].sort((a, b) => (a.meta.startedAt < b.meta.startedAt ? 1 : -1));
  }

  has(id: string): boolean {
    return RUN_ID_RE.test(id) && this.summaries.has(id);
  }

  summary(id: string): RunSummary | undefined {
    return RUN_ID_RE.test(id) ? this.summaries.get(id) : undefined;
  }

  begin(meta: RunMeta): RunWriter {
    if (!RUN_ID_RE.test(meta.runId)) throw new Error(`invalid run id ${meta.runId}`);
    this.summaries.set(meta.runId, { meta, metrics: null });
    return new RunWriter(join(this.root, meta.runId), meta);
  }

  complete(run: MachineRun): void {
    this.summaries.set(run.meta.runId, { meta: run.meta, metrics: run.metrics });
    this.cache.set(run.meta.runId, run);
    while (this.cache.size > 16) this.cache.delete(this.cache.keys().next().value as string);
  }

  /** Loads a completed run from disk (cached). */
  load(id: string): MachineRun | null {
    if (!this.has(id)) return null;
    const cached = this.cache.get(id);
    if (cached) return cached;
    const dir = join(this.root, id);
    const lines = <T>(name: string): T[] => {
      const path = join(dir, `${name}.jsonl`);
      if (!existsSync(path)) return [];
      return readFileSync(path, "utf8")
        .split("\n")
        .filter((l) => l.length > 0)
        .map((l) => JSON.parse(l) as T);
    };
    const summary = this.summaries.get(id)!;
    if (!summary.metrics) return null; // incomplete run
    const events = lines<MachineRun["events"][number]>("events");
    const run: MachineRun = {
      meta: summary.meta,
      metrics: summary.metrics,
      inputs: lines("inputs"),
      outputs: lines("outputs"),
      states: lines("states"),
      events,
      checkpoints: existsSync(join(dir, "checkpoints.json"))
        ? (JSON.parse(readFileSync(join(dir, "checkpoints.json"), "utf8")) as number[])
        : [],
      eventsByTick: indexEvents(events),
    };
    this.complete(run);
    return run;
  }

  saveReplay(id: string, report: ReplayReport & { replayed_at: string }): void {
    if (!this.has(id)) return;
    const path = join(this.root, id, "replays.jsonl");
    const prev = existsSync(path) ? readFileSync(path, "utf8") : "";
    writeFileSync(path, prev + JSON.stringify(report) + "\n");
  }

  replays(id: string): unknown[] {
    if (!this.has(id)) return [];
    const path = join(this.root, id, "replays.jsonl");
    if (!existsSync(path)) return [];
    return readFileSync(path, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  }
}
