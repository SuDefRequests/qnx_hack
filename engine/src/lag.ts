import type { FaultWindow } from "./spec.ts";

export const DEFAULT_DELAY_TICKS = 3;
export const DEFAULT_JITTER_TICKS = 2;

/**
 * Delay of a lagged sample, k ticks into the fault: delay plus a deterministic
 * jitter in -jitter..+jitter (a fixed integer hash of k, so runs replay exactly).
 */
export function lagTicks(fault: Pick<FaultWindow, "delayTicks" | "jitterTicks">, k: number): number {
  const delay = fault.delayTicks ?? DEFAULT_DELAY_TICKS;
  const jitter = fault.jitterTicks ?? DEFAULT_JITTER_TICKS;
  if (jitter === 0) return delay;
  const h = (Math.imul(k + 1, 2654435761) ^ Math.imul(k + 7, 40503)) >>> 0;
  return Math.max(0, delay + (h % (2 * jitter + 1)) - jitter);
}
