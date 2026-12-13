/**
 * Host side of the frozen AION TCP line protocol (handbook p.16).
 *
 *   host -> guest   HELLO
 *   guest -> host   HELLO 1 <spec_hash> <build_id>
 *   host -> guest   STEP <id> <tick> <valid_mask> <last_0> ... <last_n-1> <proposed_mm_s>
 *   guest -> host   OK <id> <tick> <available_mask> <target_mm_s> <reason> <eval_ns> <ipc_ns>
 *   guest -> host   ERR <id> <code> <ipc_ns>
 *   host -> guest   SYS
 *   guest -> host   SYS <sysname> <release> <machine> <nodename>
 *   host -> guest   QUIT
 *
 * ASCII, one request per line, '\n' terminated, decimal integers only, at
 * most MAX_LINE bytes. Parsers here are strict: wrong token counts,
 * non-decimal text or out-of-range values are rejected, never coerced.
 */
import type { PolicyReply, PolicyRequest } from "./policy.ts";
import { TICK_LIMIT } from "./policy.ts";

export const PROTOCOL_VERSION = 1;
export const MAX_LINE = 4096;

/** ERR codes shared with runtime/bridge.cpp (contracts/wire.md). */
export const ERR_CODES = {
  1: "BAD_REQUEST",
  2: "IPC_TIMEOUT",
  3: "IPC_ERROR",
  4: "SUPERVISOR_UNAVAILABLE",
  5: "BAD_SUPERVISOR_REPLY",
  6: "UNKNOWN_COMMAND",
  7: "SPEC_MISMATCH",
} as const;

export class WireError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WireError";
  }
}

const DEC = /^(0|-?[1-9][0-9]*)$/;
const HEX64 = /^[0-9a-f]{64}$/;
const BUILD_ID = /^[A-Za-z0-9._-]{1,64}$/;

function int(token: string, name: string, min: number, max: number): number {
  if (!DEC.test(token)) throw new WireError(`${name}: not a decimal integer`);
  const value = Number(token);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new WireError(`${name}: ${token} outside ${min}..${max}`);
  }
  return value;
}

function u64(token: string, name: string, bits: number): bigint {
  if (!/^(0|[1-9][0-9]*)$/.test(token)) throw new WireError(`${name}: not an unsigned decimal`);
  const value = BigInt(token);
  if (value >> BigInt(bits) !== 0n) throw new WireError(`${name}: bits above ${bits}`);
  return value;
}

function tokens(line: string): string[] {
  if (line.length > MAX_LINE) throw new WireError("line exceeds MAX_LINE");
  const trimmed = line.replace(/\r?\n$/, "");
  if (!/^[\x20-\x7e]*$/.test(trimmed)) throw new WireError("non-printable ASCII in line");
  if (trimmed.length === 0 || trimmed !== trimmed.trim() || / {2}/.test(trimmed)) {
    throw new WireError("malformed spacing");
  }
  return trimmed.split(" ");
}

export function encodeHello(): string {
  return "HELLO\n";
}

export function encodeQuit(): string {
  return "QUIT\n";
}

export function encodeSys(): string {
  return "SYS\n";
}

export interface SysReply {
  sysname: string;
  release: string;
  machine: string;
  nodename: string;
}

const SAFE_TOKEN = /^[A-Za-z0-9._-]{1,64}$/;

/** Parses `SYS <sysname> <release> <machine> <nodename>` (the guest's uname). */
export function parseSys(line: string): SysReply {
  const t = tokens(line);
  if (t.length !== 5 || t[0] !== "SYS") throw new WireError("expected SYS <sysname> <release> <machine> <nodename>");
  for (const v of t.slice(1)) if (!SAFE_TOKEN.test(v)) throw new WireError("unsafe SYS token");
  return { sysname: t[1], release: t[2], machine: t[3], nodename: t[4] };
}

export function encodeStep(request: PolicyRequest, componentCount: number, maxSpeedMmS: number): string {
  if (request.lastTicks.length !== componentCount) throw new WireError("lastTicks length != component count");
  if (request.tick < 0 || request.tick > TICK_LIMIT) throw new WireError("tick out of range");
  if (request.validMask >> BigInt(componentCount) !== 0n) throw new WireError("valid mask has high bits");
  if (request.proposedMmS < 0 || request.proposedMmS > maxSpeedMmS) throw new WireError("proposed speed out of range");
  for (const t of request.lastTicks) {
    if (!Number.isInteger(t) || t < -1 || t > TICK_LIMIT) throw new WireError("last tick out of range");
  }
  return `STEP ${request.requestId} ${request.tick} ${request.validMask} ${request.lastTicks.join(" ")} ${request.proposedMmS}\n`;
}

export interface HelloReply {
  version: number;
  specHash: string;
  buildId: string;
}

export function parseHello(line: string): HelloReply {
  const t = tokens(line);
  if (t.length !== 4 || t[0] !== "HELLO") throw new WireError("expected HELLO <version> <spec_hash> <build_id>");
  const version = int(t[1], "version", 1, 65535);
  if (version !== PROTOCOL_VERSION) throw new WireError(`unsupported protocol version ${version}`);
  if (!HEX64.test(t[2])) throw new WireError("spec_hash must be 64 lowercase hex characters");
  if (!BUILD_ID.test(t[3])) throw new WireError("build_id has unsafe characters");
  return { version, specHash: t[2], buildId: t[3] };
}

/** Parses an OK/ERR line for a STEP. Validation against the request happens in checkReply. */
export function parseStepReply(line: string, nodeCount: number, maxSpeedMmS: number): PolicyReply {
  const t = tokens(line);
  if (t[0] === "OK") {
    if (t.length !== 8) throw new WireError("OK needs 7 fields");
    const reason = int(t[5], "reason", 0, 1) as 0 | 1;
    return {
      requestId: int(t[1], "id", 0, Number.MAX_SAFE_INTEGER),
      tick: int(t[2], "tick", 0, TICK_LIMIT),
      status: "OK",
      availableMask: u64(t[3], "available_mask", nodeCount),
      targetMmS: int(t[4], "target_mm_s", 0, maxSpeedMmS),
      reason,
      evalNs: int(t[6], "eval_ns", 0, Number.MAX_SAFE_INTEGER),
      ipcNs: int(t[7], "ipc_ns", 0, Number.MAX_SAFE_INTEGER),
    };
  }
  if (t[0] === "ERR") {
    if (t.length !== 4) throw new WireError("ERR needs 3 fields");
    const code = int(t[2], "code", 1, 65535);
    const name = (ERR_CODES as Record<number, string>)[code] ?? `ERR_${code}`;
    return {
      requestId: int(t[1], "id", 0, Number.MAX_SAFE_INTEGER),
      tick: -1,
      status: code === 2 ? "TIMEOUT" : "GUEST_ERROR",
      availableMask: null,
      targetMmS: 0,
      reason: null,
      evalNs: null,
      ipcNs: int(t[3], "ipc_ns", 0, Number.MAX_SAFE_INTEGER),
      errorCode: name,
    };
  }
  throw new WireError(`unexpected reply "${t[0]}"`);
}
