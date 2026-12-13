# Token audit

Source of truth: `DESIGN_new.md`. The light system lives in
`studio/src/styles/tokens.css`; page and component files reference tokens only.

## Status after the full migration

| File | Hardcoded colour values | Status |
|---|---:|---|
| `src/styles/tokens.css` | 70 | Token definitions (expected) |
| `src/styles/shell.css` | 0 | Migrated |
| `src/styles/components.css` | 0 | Migrated |
| `src/styles/views.css` | 0 | Migrated |
| `src/styles/studio.css` | 0 | Migrated |
| `src/styles/pages.css` | 0 | Migrated |
| `src/views/*.tsx` | 0 | Migrated (charts read tokens at runtime) |
| `src/components/RobotRender.tsx` | 23 | Authored illustration shading (see below) |

All six pages now render on `#f3f4f8` with no dark surfaces, and the
`.legacy-dark` scope and `legacy-ui.tsx` have been deleted.

## Remaining values

### Authored illustration (`RobotRender.tsx`)

One consistent robot render, reused in the Overview hero and the robot-status
panel. Its gradient stops and shading are illustration material, not interface
theme:

`#ffffff #eef1f7 #dde3ee #d3d9e5 #e4e8f0 #2a3a56 #151f31 #3d4d69 #2b3a55
#405577 #a9c2ea #c5cdda #3a4356 #222836 #4a5468 #c7d4ea #2f56a6`

If the render is ever replaced by a product asset, these disappear with it.

## Spacing, radii, type

Tokens carry the palette, the type scale, the 4-8-12-16-24-32 spacing scale, the
radii (`--radius-sm/control/panel/lg/pill`) and the two shadows. Component
geometry that is not spacing (graph node width, SVG coordinates, chart height)
stays local to its component by design.

## Known cleanup

A number of superseded selectors from the dark-era page styles still exist in
`views.css` (for example the old vertical chain and counterfactual panel rules).
They carry no dark colours and are not referenced by the current markup; they
are safe to delete in a dedicated cleanup pass.
