import { useId } from "react";

export function AisleView({
  xMm,
  goalMm,
  vMmS,
  lidarOk,
  trail,
  compact = false,
}: {
  xMm: number;
  goalMm: number;
  vMmS: number;
  lidarOk: boolean;
  trail?: number[];
  compact?: boolean;
}) {
  const clipId = useId();
  const width = 640;
  const aisleX = 28;
  const aisleW = width - 56;
  const scale = goalMm > 0 ? Math.min(1, Math.max(0, xMm / goalMm)) : 0;
  // Keep 56 user units on each side so the LiDAR fan never touches the frame.
  const trackMargin = 56;
  const robotX = aisleX + trackMargin + scale * (aisleW - trackMargin * 2);
  const goalX = aisleX + aisleW - trackMargin;
  const y = compact ? 112 : 118;
  const trailPath =
    trail && trail.length > 1
      ? trail
          .map((t, i) => {
            const s = goalMm > 0 ? Math.min(1, Math.max(0, t / goalMm)) : 0;
            const px = aisleX + trackMargin + s * (aisleW - trackMargin * 2);
            return `${i === 0 ? "M" : "L"}${px.toFixed(1)},${y}`;
          })
          .join(" ")
      : null;

  return (
    <svg
      className={`aisle ${compact ? "aisle-compact" : ""}`}
      viewBox={`0 0 ${width} ${compact ? 200 : 236}`}
      role="img"
      aria-label={`Simulated warehouse aisle. Robot at ${Math.round(xMm)} millimetres of ${goalMm}. Speed ${Math.round(vMmS)} millimetres per second. LiDAR ${lidarOk ? "available" : "unavailable"}.`}
    >
      <defs>
        <clipPath id={clipId}>
          <rect x={aisleX} y={compact ? 54 : 58} width={aisleW} height={compact ? 96 : 112} rx="8" />
        </clipPath>
      </defs>

      {/* shelving, top and bottom */}
      {[0, 1].map((row) =>
        Array.from({ length: 6 }).map((_, i) => {
          const w = 78;
          const gap = 12;
          const total = 6 * w + 5 * gap;
          const start = aisleX + (aisleW - total) / 2;
          const xx = start + i * (w + gap);
          return (
            <g key={`${row}-${i}`}>
              <rect
                x={xx}
                y={row === 0 ? (compact ? 24 : 26) : compact ? 162 : 182}
                width={w}
                height={compact ? 18 : 22}
                rx="3"
                className="aisle-shelf"
              />
              {Array.from({ length: 4 }).map((__, k) => (
                <line
                  key={k}
                  x1={xx + 8 + k * 20}
                  x2={xx + 8 + k * 20}
                  y1={row === 0 ? (compact ? 26 : 28) : compact ? 164 : 184}
                  y2={row === 0 ? (compact ? 40 : 44) : compact ? 178 : 202}
                  className="aisle-slat"
                />
              ))}
            </g>
          );
        }),
      )}

      {/* aisle floor */}
      <rect
        x={aisleX}
        y={compact ? 54 : 58}
        width={aisleW}
        height={compact ? 96 : 112}
        rx="8"
        className="aisle-floor"
      />
      <g clipPath={`url(#${clipId})`} className="aisle-grid">
        {Array.from({ length: 15 }).map((_, i) => (
          <line key={i} x1={aisleX + 24 + i * 40} x2={aisleX + 24 + i * 40} y1={compact ? 54 : 58} y2={compact ? 150 : 170} />
        ))}
        <line x1={aisleX} x2={aisleX + aisleW} y1={y} y2={y} className="aisle-centerline" />
      </g>

      {/* goal */}
      <g className="aisle-goal">
        <line x1={goalX} x2={goalX} y1={y - 20} y2={y + 20} />
        <circle cx={goalX} cy={y} r="7" />
        <circle cx={goalX} cy={y} r="2.4" className="aisle-goal-dot" />
        <text x={goalX} y={y - 36} textAnchor="middle" className="aisle-label">
          Goal
        </text>
      </g>

      {trailPath && <path d={trailPath} className="aisle-trail" />}

      {/* LiDAR fan */}
      <g className={lidarOk ? "aisle-lidar" : "aisle-lidar is-down"} transform={`translate(${robotX}, ${y})`}>
        <path d="M0,0 L-46,-34 A58,58 0 0 1 46,-34 Z" />
        <path d="M0,0 L-30,26 A40,40 0 0 0 30,26 Z" />
      </g>

      {/* robot */}
      <g transform={`translate(${robotX}, ${y})`} className={`aisle-robot ${vMmS > 0 ? "is-moving" : ""}`}>
        <rect x="-18" y="-12" width="36" height="24" rx="6" />
        <rect x="-12" y="-15" width="7" height="3" rx="1.5" className="aisle-wheel" />
        <rect x="5" y="-15" width="7" height="3" rx="1.5" className="aisle-wheel" />
        <rect x="-12" y="12" width="7" height="3" rx="1.5" className="aisle-wheel" />
        <rect x="5" y="12" width="7" height="3" rx="1.5" className="aisle-wheel" />
        <path d="M-2,-4 L7,0 L-2,4 Z" className="aisle-arrow" />
        {vMmS > 0 && <circle r="24" className="aisle-speed-ring" />}
      </g>

      {!compact && (
        <>
          <text x={aisleX + 8} y={16} className="aisle-label">
            Aisle C-4
          </text>
          <text x={aisleX + aisleW - 8} y={16} textAnchor="end" className="aisle-label">
            {Math.round(xMm)} / {goalMm} mm
          </text>
        </>
      )}
    </svg>
  );
}
