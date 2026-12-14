import net from "node:net";
import { compileMachine, DEFAULT_SPEC_YAML, LocalPolicy, type MachineGraph, type MachineSpec } from "@aion/engine";

export async function compiled() {
  const r = await compileMachine(DEFAULT_SPEC_YAML);
  return { spec: r.spec!, graph: r.graph! };
}

export type Behaviour = (stepLine: string, defaultReply: string, tick: number) => string | null;

export interface FakeBridgeOptions {
  hash?: string;
  behaviour?: Behaviour;
  /** Answer SYS like a bridge built before SYS existed (ERR 0 6). */
  noSys?: boolean;
}

export interface FakeBridge {
  port: number;
  steps: number;
  /** Destroys every open connection (simulates the guest disappearing). */
  drop(): void;
  close(): void;
}

/**
 * A stand-in for aion_bridge that answers with the host model. Tests only:
 * it is never presented as QNX output (its build id is "test-bridge" and its
 * SYS identity is "FakeOS").
 */
export function fakeBridge(spec: MachineSpec, graph: MachineGraph, opts: FakeBridgeOptions = {}): Promise<FakeBridge> {
  const local = new LocalPolicy(spec, graph);
  const ncomp = graph.componentOrder.length;
  const sockets = new Set<net.Socket>();
  const state = { steps: 0, stalled: false };
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
    let buf = "";
    sock.setEncoding("ascii");
    sock.on("data", (chunk: string) => {
      buf += chunk;
      let k: number;
      while ((k = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, k);
        buf = buf.slice(k + 1);
        if (line === "HELLO") {
          sock.write(`HELLO 2 ${opts.hash ?? graph.specHash} test-bridge\n`);
        } else if (line === "SYS") {
          sock.write(opts.noSys ? "ERR 0 6 0\n" : "SYS FakeOS 0.0 x86_64 fake-node\n");
        } else if (line === "STALL" || line === "RESUME") {
          // Mirrors aion_bridge -F: the supervisor is stopped, so every STEP times out.
          state.stalled = line === "STALL";
          sock.write(`${state.stalled ? "STALLED" : "RESUMED"} 4242\n`);
        } else if (line === "QUIT") {
          sock.end();
        } else if (line.startsWith("STEP ")) {
          state.steps += 1;
          const t = line.split(" ").slice(1).map(Number);
          if (state.stalled) {
            sock.write(`ERR ${t[0]} 2 20000000\n`);
            continue;
          }
          const [id, tick, mask] = t;
          const reply = local.step({
            requestId: id,
            tick,
            validMask: BigInt(mask),
            lastTicks: t.slice(3, 3 + ncomp),
            proposedMmS: t[3 + ncomp],
          });
          const ok = `OK ${id} ${tick} ${reply.availableMask} ${reply.targetMmS} ${reply.reason} 40 3000\n`;
          const out = opts.behaviour ? opts.behaviour(line, ok, tick) : ok;
          if (out !== null) sock.write(out);
        }
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      resolve({
        port,
        get steps() {
          return state.steps;
        },
        drop: () => {
          for (const s of sockets) s.destroy();
        },
        close: () => {
          for (const s of sockets) s.destroy();
          server.close();
        },
      });
    }),
  );
}
