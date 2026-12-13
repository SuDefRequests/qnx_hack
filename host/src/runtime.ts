/**
 * RuntimeLink owns the single connection to the QNX guest. It reports
 * connection state only from what actually happened (HELLO/SYS replies,
 * socket errors), never inferred. While idle it sends a SYS heartbeat so a
 * vanished guest is noticed; it never probes while a run owns the link.
 */
import type { MachineGraph, MachineSpec, SysReply } from "@aion/engine";
import { QnxPolicy, SpecMismatchError } from "./qnx.ts";

export interface RuntimeStatus {
  connected: boolean;
  os: string | null;
  spec_hash: string | null;
  spec_match: boolean | null;
  build_id: string | null;
  last_error: string | null;
  host: string;
  port: number;
  host_spec_hash: string;
  sys: SysReply | null;
  checked_at: string | null;
}

export class RuntimeLink {
  private policy: QnxPolicy | null = null;
  private lastError: string | null = null;
  private mismatchHash: string | null = null;
  private checkedAt: string | null = null;
  private connecting: Promise<QnxPolicy> | null = null;
  private readonly spec: MachineSpec;
  private readonly graph: MachineGraph;
  readonly host: string;
  readonly port: number;

  constructor(spec: MachineSpec, graph: MachineGraph, host: string, port: number) {
    this.spec = spec;
    this.graph = graph;
    this.host = host;
    this.port = port;
  }

  get connected(): boolean {
    return this.policy !== null && this.policy.connected;
  }

  /** Returns a connected, spec-verified QNX policy or throws with the reason. */
  async ensure(): Promise<QnxPolicy> {
    if (this.policy && this.policy.connected) return this.policy;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      try {
        this.policy?.close();
        this.policy = await QnxPolicy.connect(this.spec, this.graph, this.host, this.port, {
          connectTimeoutMs: 1000,
          replyTimeoutMs: 500,
        });
        this.lastError = null;
        this.mismatchHash = null;
        return this.policy;
      } catch (err) {
        this.policy = null;
        this.lastError = err instanceof Error ? err.message : String(err);
        this.mismatchHash = err instanceof SpecMismatchError ? err.guestHash : null;
        throw err;
      } finally {
        this.checkedAt = new Date().toISOString();
        this.connecting = null;
      }
    })();
    return this.connecting;
  }

  /** Heartbeat while idle: reconnect if needed, otherwise check the link is alive. */
  async probe(): Promise<void> {
    try {
      if (!this.connected) {
        await this.ensure();
        return;
      }
      await this.policy!.ping();
      this.checkedAt = new Date().toISOString();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.checkedAt = new Date().toISOString();
    }
  }

  /** Records a link failure observed during a run (the policy is already closed). */
  noteFailure(reason: string): void {
    this.lastError = reason;
    this.checkedAt = new Date().toISOString();
  }

  isSpecMismatch(err: unknown): err is SpecMismatchError {
    return err instanceof SpecMismatchError;
  }

  status(): RuntimeStatus {
    const id = this.connected ? this.policy!.identity : null;
    const sys = id?.sys ?? null;
    const guestHash = id?.specHash ?? this.mismatchHash;
    return {
      connected: this.connected,
      os: sys ? `${sys.sysname} ${sys.release} ${sys.machine}` : null,
      spec_hash: guestHash,
      spec_match: guestHash === null ? null : guestHash === this.graph.specHash,
      build_id: id?.buildId ?? null,
      last_error: this.connected ? null : this.lastError,
      host: this.host,
      port: this.port,
      host_spec_hash: this.graph.specHash,
      sys,
      checked_at: this.checkedAt,
    };
  }

  close(): void {
    this.policy?.close();
    this.policy = null;
  }
}
