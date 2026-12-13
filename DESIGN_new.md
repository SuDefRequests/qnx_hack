---
name: AION Studio
description: QNX robotics engineering workbench. Compile reality, debug time.
colors:
  bg: "#f3f4f8"
  sidebar: "#eceef4"
  panel: "#fbfbfd"
  raised: "#f0f2f7"
  line: "#e1e4ec"
  line-strong: "#cdd2de"
  text: "#1c2438"
  text-2: "#4f5a70"
  text-3: "#667085"
  accent: "#2f56a6"
  accent-soft: "#e3e9f6"
  success: "#23714f"
  success-soft: "#e2f1e9"
  warning: "#8f5b0a"
  warning-soft: "#fbeed6"
  danger: "#b3363b"
  danger-soft: "#fae5e5"
typography:
  display: "'Source Serif 4 Variable', Georgia, serif"
  ui: "'Inter Variable', system-ui, sans-serif"
  code: "'JetBrains Mono Variable', ui-monospace, monospace"
rounded: { control: "8px", panel: "12px", pill: "999px" }
spacing: [4, 8, 12, 16, 24, 32]
---

## Direction
A calm, light engineering console. The team lead's mockup is the visual reference for layout, colour and type. It is NOT a source of data.

## Type
- Page title: serif 36px/600. One per page.
- Panel title: serif 18px/600.
- Key metrics: serif 28px/600, tabular numerals.
- Body, controls, tables: Inter 13-14px. Nothing below 12px.
- Mono only for code, hashes, masks and the YAML editor. Not for labels or table numbers.
- Sentence case everywhere. No tracked uppercase labels.

## Layout
- Top bar 60px: AION wordmark, tagline, search, profile.
- Sidebar 232px: the six pages, then workspace and environment.
- Content: 12 columns, 16px gutters, 32px page padding.
- Overview: a WarehouseBot hero (name, description, four real metrics, robot render on the right), then three panels (robot status, capability graph, digital twin), then recent runs and experiment timeline.

## Surfaces
- Panels: `panel` fill, 1px `line`, 12px radius, soft shadow `0 1px 2px rgb(28 36 56 / 5%)`.
- No cards inside cards. Rows are separated by hairlines.
- No glow, neon, glass, gradient text or one-sided accent bars.

## Components
- Primary button: solid `accent`, white text. Secondary: `panel` fill, `line-strong` border.
- Active nav: `accent-soft` fill, `accent` text and icon.
- Status chips: soft fill, matching text, always icon plus words.
- "Simulated" and "QNX offline" stay visible in the top bar.
- Capability graph: light canvas, no dot grid, thin `line-strong` edges. Only broken dependencies are red and dashed. Hide the React Flow attribution only if its licence terms are acceptable to the team.
- Digital twin: light floor, pale shelving, blue path line. Labels must never overlap.
- Images: one consistent robot render, reused in hero and status panel. No stock art.

## Data honesty
- Every number comes from a recorded run or computed state.
- Do not copy the mockup's figures (96.7% health, 47 ms, 82% battery, +8.4% throughput). If there is no real value, show "Not measured" or drop the field.
- Distinguish simulated, historical and live in words.

## States
Design empty, loading, error and disconnected states. The offline QNX panel says what to start and how.

## All six pages
Overview, Machine Builder, Compiler, Digital Twin, Time Debugger and Experiment Lab share one shell, header, panel, table, chip and button component. Colours come only from the tokens above; no hex values in page files.
