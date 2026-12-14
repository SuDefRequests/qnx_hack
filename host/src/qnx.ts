/**
 * Host side of the QNX link: a strict, one-request-at-a-time TCP client for
 * aion_bridge, and a PolicyBackend that sends every simulation tick to the
 * guest. A read timeout, socket error or stray line closes the link; the
 * engine then records DISCONNECTED and stops the run (no silent fallback to
 * host-side evaluation).
 */
import net from "node:net";
import {
  encodeHello,
  encodeQuit,
  encodeStep,
  encodeSys,
  parseHello,
  parseSys,
  parseStepReply,
  WireError,
  type MachineGraph,
  type MachineSpec,
  type PolicyBackend,
  type PolicyReply,
  type PolicyRequest,
  type SysReply,
} from "@aion/engine";

export class QnxLinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QnxLinkError";
  }
}

export class SpecMismatchError extends Error {
  readonly guestHash: string;
  readonly hostHash: string;
  constructor(guestHash: string, hostHash: string) {
    super(`guest runs spec ${guestHash.slice(0, 12)}, host compiled ${hostHash.slice(0, 12)}: rebuild and redeploy`);
    this.name = "SpecMismatchError";
    this.guestHash = guestHash;
    this.hostHash = hostHash;
  }
}

interface Waiter {
  resolve: (line: string) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class BridgeClient {
  private readonly socket: net.Socket;
  private buffer = "";
  private waiter: Waiter | null = null;
  private closedReason: string | null = null;

  private constructor(socket: net.Socket) {
    this.socket = socket;
    socket.setNoDelay(true);
    socket.setEncoding("ascii");
    socket.on("data", (chunk: string) => this.onData(chunk));
    socket.on("error", (err) => this.fail(`socket error: ${err.message}`));
    socket.on("close", () => this.fail("connection closed by guest"));
  }

  static connect(host: string, port: number, timeoutMs = 1000): Promise<BridgeClient> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host, port });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new QnxLinkError(`connect to ${host}:${port} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      socket.once("connect", () => {
        clearTimeout(timer);
        resolve(new BridgeClient(socket));
      });
      socket.once("error", (err) => {
        clearTimeout(timer);
        reject(new QnxLinkError(`connect to ${host}:${port} failed: ${err.message}`));
      });
    });
  }

  get closed(): string | null {
    return this.closedReason;
  }

  /** Sends one line and resolves with the next line from the guest. */
  request(line: string, timeoutMs = 500): Promise<string> {
    if (this.closedReason) return Promise.reject(new QnxLinkError(this.closedReason));
    if (this.waiter) return Promise.reject(new QnxLinkError("request already outstanding"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(`no reply within ${timeoutMs} ms`), timeoutMs);
      this.waiter = { resolve, reject, timer };
      this.socket.write(line);
    });
  }

  close(): void {
    if (this.closedReason) return;
    try {
      this.socket.write(encodeQuit());
    } catch {
      // already gone
    }
    this.closedReason = "closed by host";
    this.socket.end();
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > 8192) return this.fail("guest line exceeds protocol limit");
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      const waiter = this.waiter;
      if (!waiter) return this.fail(`unsolicited line from guest: ${line.slice(0, 60)}`);
      this.waiter = null;
      clearTimeout(waiter.timer);
      waiter.resolve(line);
    }
  }

  private fail(reason: string): void {
    if (!this.closedReason) this.closedReason = reason;
    const waiter = this.waiter;
    this.waiter = null;
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.reject(new QnxLinkError(reason));
    }
    this.socket.destroy();
  }
}

export interface QnxIdentity {
  host: string;
  port: number;
  specHash: string;
  buildId: string;
  /** The guest's uname(), or null if the bridge predates the SYS command. */
  sys: SysReply | null;
}

/** Evaluates every policy step inside the QNX guest (aion_bridge -> aion_supervisor). */
export class QnxPolicy implements PolicyBackend {
  readonly mode = "LIVE_QNX" as const;
  readonly buildId: string;
  readonly identity: QnxIdentity;
  /** Host-measured TCP request/response time per step (ns), for link diagnostics. */
  readonly linkNs: number[] = [];
  private readonly client: BridgeClient;
  private readonly spec: MachineSpec;
  private readonly graph: MachineGraph;
  private readonly replyTimeoutMs: number;

  private constructor(client: BridgeClient, spec: MachineSpec, graph: MachineGraph, identity: QnxIdentity, replyTimeoutMs: number) {
    this.client = client;
    this.spec = spec;
    this.graph = graph;
    this.identity = identity;
    this.buildId = identity.buildId;
    this.replyTimeoutMs = replyTimeoutMs;
  }

  /** Connects, performs HELLO and refuses a guest built from a different spec. */
  static async connect(
    spec: MachineSpec,
    graph: MachineGraph,
    host: string,
    port = 7070,
    options: { connectTimeoutMs?: number; replyTimeoutMs?: number } = {},
  ): Promise<QnxPolicy> {
    const client = await BridgeClient.connect(host, port, options.connectTimeoutMs ?? 1000);
    let hello;
    try {
      const line = await client.request(encodeHello(), options.replyTimeoutMs ?? 500);
      if (line.startsWith("ERR")) throw new QnxLinkError(`guest refused HELLO: ${line}`);
      hello = parseHello(line);
    } catch (err) {
      client.close();
      throw err;
    }
    if (hello.specHash !== graph.specHash) {
      client.close();
      throw new SpecMismatchError(hello.specHash, graph.specHash);
    }
    let sys: SysReply | null = null;
    try {
      const line = await client.request(encodeSys(), options.replyTimeoutMs ?? 500);
      if (!line.startsWith("ERR")) sys = parseSys(line);
    } catch (err) {
      if (!(err instanceof WireError)) {
        client.close();
        throw err;
      }
    }
    return new QnxPolicy(
      client,
      spec,
      graph,
      { host, port, specHash: hello.specHash, buildId: hello.buildId, sys },
      options.replyTimeoutMs ?? 500,
    );
  }

  get connected(): boolean {
    return this.client.closed === null;
  }

  /** Liveness check while idle (SYS round trip). Throws and closes the link on failure. */
  async ping(): Promise<void> {
    const line = await this.client.request(encodeSys(), this.replyTimeoutMs);
    if (!line.startsWith("SYS ") && !line.startsWith("ERR ")) {
      this.client.close();
      throw new QnxLinkError(`unexpected heartbeat reply: ${line.slice(0, 60)}`);
    }
  }

  /**
   * Fault injection (bridge started with -F): the supervisor withholds its replies until
   * RESUME, so the bridge's MsgSend runs into its TimerTimeout bound. Returns its pid.
   */
  async stall(): Promise<number> {
    return this.faultCommand("STALL", "STALLED");
  }

  async resume(): Promise<number> {
    return this.faultCommand("RESUME", "RESUMED");
  }

  private async faultCommand(verb: string, answer: string): Promise<number> {
    const line = await this.client.request(`${verb}\n`, this.replyTimeoutMs);
    const m = new RegExp(`^${answer} (\\d{1,10})$`).exec(line.trim());
    if (!m) throw new QnxLinkError(`${verb} refused by the bridge: ${line.trim().slice(0, 60)} (start aion_bridge with -F)`);
    return Number(m[1]);
  }

  async step(request: PolicyRequest): Promise<PolicyReply> {
    const line = encodeStep(request, this.graph.componentOrder.length, this.spec.control.max_speed_mm_s);
    const t0 = process.hrtime.bigint();
    const response = await this.client.request(line, this.replyTimeoutMs); // throws -> DISCONNECTED
    this.linkNs.push(Number(process.hrtime.bigint() - t0));
    try {
      const reply = parseStepReply(response, this.graph.nodes.length, this.spec.control.max_speed_mm_s);
      if (reply.status !== "OK" && reply.requestId !== request.requestId) {
        return { ...reply, status: "MALFORMED", errorCode: "err_request_id_mismatch" };
      }
      return reply;
    } catch (err) {
      if (!(err instanceof WireError)) throw err;
      return {
        requestId: request.requestId,
        tick: request.tick,
        status: "MALFORMED",
        availableMask: null,
        targetMmS: 0,
        reason: null,
        evalNs: null,
        ipcNs: null,
        errorCode: `wire: ${err.message}`.slice(0, 120),
      };
    }
  }

  close(): void {
    this.client.close();
  }
}
