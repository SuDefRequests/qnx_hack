/** Twin colours and status classes, kept free of three.js so 2D views can share them. */
export const TWIN_COLORS = {
  ok: "#23714f",
  warn: "#c98a1b",
  bad: "#c8363d",
  accent: "#2f56a6",
  shell: "#e9ecf2",
  shellDark: "#2b3346",
  metal: "#9aa3b5",
  rubber: "#1d222c",
  glass: "#0f1724",
} as const;

export type Status = "nominal" | "limited" | "stopped" | "offline";

export const statusColor = (s: Status) =>
  s === "nominal" ? TWIN_COLORS.ok : s === "limited" ? TWIN_COLORS.warn : s === "stopped" ? TWIN_COLORS.bad : TWIN_COLORS.metal;
