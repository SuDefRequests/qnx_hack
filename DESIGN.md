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
  control-border: "#828c9f"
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
  display:
    fontFamily: "Source Serif 4 Variable, Georgia, serif"
    fontSize: "36px"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-0.01em"
  ui:
    fontFamily: "Inter Variable, system-ui, sans-serif"
    fontSize: "13.5px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  metric:
    fontFamily: "Source Serif 4 Variable, Georgia, serif"
    fontSize: "28px"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "-0.01em"
  code:
    fontFamily: "JetBrains Mono Variable, ui-monospace, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.65
    letterSpacing: "0em"
rounded:
  sm: "6px"
  control: "8px"
  panel: "12px"
  lg: "16px"
  pill: "999px"
spacing:
  1: "4px"
  2: "8px"
  3: "12px"
  4: "16px"
  5: "24px"
  6: "32px"
components:
  panel:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.panel}"
    padding: "0 20px 20px"
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "#ffffff"
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "34px"
  button-secondary:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "34px"
  chip-success:
    backgroundColor: "{colors.success-soft}"
    textColor: "{colors.success}"
    rounded: "{rounded.pill}"
    padding: "0 9px"
    height: "24px"
  chip-danger:
    backgroundColor: "{colors.danger-soft}"
    textColor: "{colors.danger}"
    rounded: "{rounded.pill}"
    padding: "0 9px"
    height: "24px"
  input:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "0 10px"
    height: "34px"
---

## Overview

A calm, light engineering console for a robotics team: a pale blue-grey room, white instrument cards, deep navy type, and one blue accent that carries action and selection. Serif display type gives the workbench an editorial, considered voice; Inter runs the dense controls and tables; JetBrains Mono is reserved for code, hashes, masks and the YAML editor.

Status colour is semantic and always paired with a word or icon: blue = action/active, green = OK, amber = warning only, red = fault/revoked, grey = neutral/offline. The same shell, page header, panel, table, chip and button components are used on all six screens.

## Colors

- **Accent** `#2f56a6` on `#e3e9f6`: primary actions, active navigation, selected rows, guest-sourced events.
- **Success** `#23714f` on `#e2f1e9`: available capabilities, healthy components, pass states.
- **Warning** `#8f5b0a` on `#fbeed6`: near-freshness-limit samples and honest cautions.
- **Danger** `#b3363b` on `#fae5e5`: revoked capabilities, unavailable samples, controlled stops.
- **Neutrals**: page `#f3f4f8`, sidebar `#eceef4`, panel `#fbfbfd`, raised `#f0f2f7`; text `#1c2438` / `#4f5a70` / `#667085`.

No gradients, glow, glass or one-sided accent bars. No dark surfaces remain.

## Typography

One page title per page (serif 36/600), panel titles serif 18/600, key metrics serif 28/600 with tabular numerals, body and controls Inter 12.5–14, table text 13.5. Nothing renders below 12px. Sentence case everywhere; no tracked uppercase labels. Mono is used only for code, hashes, masks and the YAML editor.

## Layout

60px top bar, 232px sidebar, content in a 12-column grid with 16px gutters and 32px padding. Studio pages use full-width cards with 12px radius; dense lists sit flush in panels with hairline separators. Breakpoints at 1200, 1024, 900 and 640 collapse multi-column work areas without horizontal scrolling.

## Elevation & Depth

Two shadows only: `0 1px 2px rgb(28 36 56 / 5%)` for resting panels and `0 12px 32px rgb(28 36 56 / 14%)` for floating menus. Depth otherwise comes from the ground ladder (`bg` → `sidebar` → `panel` → `raised`) and 1px hairlines.

## Shapes

Controls 8px, panels 12px, pills 999px. No blobs, no clipping paths, no hard offset shadows.

## Components

- **Button**: 34px (28px compact), 8px radius; primary solid accent with white text, secondary panel fill with a strong hairline; icon-only buttons are square and always carry `aria-label` and `title`.
- **Chip**: 24px pill, soft fill with matching text, icon plus words for status.
- **Panel**: white card, 1px line, 12px radius, serif title, optional subtitle and right-aligned actions.
- **Table**: hairline rows, sentence-case 12px headers, right-aligned tabular numerics.
- **Input/Select**: 34px, panel fill, `control-border` boundary meeting 3:1, accent focus ring.
- **Navigation**: accent-soft pill for the active item, icon plus label.

## Do's and Don'ts

### Do:
- Trace every value to a recorded run, a guest reply or a computed state.
- Distinguish simulated, recorded, generated and deployed in words.
- Pair colour with an icon or label for every state.
- Use hatching or a text label in addition to fill for timeline states.
- Keep empty, loading, error and disconnected states designed.

### Don't:
- Invent health scores, latencies, battery levels, dates or benchmark deltas.
- Add controls for features the app does not implement.
- Copy figures or labels from the generated mockup.
- Present generated artifacts as a compiled binary.
