# Design System: Understory

**Direction:** Night Drive. A flat, black-canvas reading tool for engineering explainers: dense index, generous article, left-aligned, no marketing hero. The rules are here; the values are the custom properties in `public/assets/styles.css` (`:root` and `:root[data-theme="light"]`).

## Palette (one accent)

| Role | Dark (default) | Light (opt-in toggle) | Token |
|---|---|---|---|
| Canvas | `#000000` | `#f8f8f8` | `--canvas` |
| Recessed pane | `#0e0e0e` | `#f0f0f0` | `--canvas-soft` |
| Card, panel, code block | `#141414` | `#ffffff` | `--surface-card` |
| Strong surface (count chips, draft tag) | `#202020` | `#e6e6e6` | `--surface-strong` |
| Hairline border | `#262626` | `#e0e0e0` | `--hairline` |
| Strong border (ghost buttons) | `#494949` | `#b4b4b4` | `--hairline-strong` |
| Ink / body / muted text | `#ffffff` / `#d0d0d0` / `#a3a3a3` | `#000000` / `#494949` / `#5c5c5c` | `--ink` / `--body` / `--muted` |
| Accent (gold) | `#ffc000` | fill `#ffc000`, text `#6e5600` | `--primary`, `--primary-ink` |

- Gold marks the primary action, the active nav item, focus rings, the brand mark, and published status. Smaller gold text is limited to link hover, citation markers, the saved-bookmark state, and the error code. Do not add other uses.
- Cyan (`--signal`) appears only on the pipeline "running" state. Neutrals are untinted grays. Success and error use `--semantic-success` and `--semantic-error`.
- Dark is the default for every visitor; there is no `prefers-color-scheme` switch.

## Typography

- **Display (`--display`):** Archivo, 75% width, weight 500, uppercase, `line-height` 0.92 to 1.05. Wordmark, page and article titles, and section headings only.
- **Text (`--sans`):** Inter, 16px, `line-height` 1.6, prose capped at `66ch`. Index titles stay mixed case for scanning.
- **Mono (`--mono`):** JetBrains Mono for timestamps, counts, status tags, citation ids, code, and diagram labels. Labels are 11px uppercase.

## Surfaces, borders, layout

- Depth comes from stepping surfaces (canvas, pane, card, strong) and 1px hairlines. No `box-shadow` anywhere.
- Corners are square: radius `0` on buttons, cards, chips, inputs, and diagram nodes. `2px` only on micro badges and diagram edge labels.
- Layout is left-aligned in a `1200px` container with `24px` gutters. Articles use a `66ch` column with a contents rail at `960px` and up.
- Buttons, save buttons, and topic filters are at least `44px` tall. Focus is a `2px` `--focus` outline.
- Hover changes color, border, or background. The only movement is a 2px arrow nudge on text links and a short page fade-in; `prefers-reduced-motion` removes the fade-in and the transition.
- Every page, menu, and theme works without client JavaScript. JavaScript only adds the theme toggle, bookmarks, and copy-link.

## Copy

State what a control or panel does ("Read original", "Approve and publish"). Name the mechanism, not the benefit. No superlatives, no second-person hype.

## Explicit bans

- No `linear-gradient`, `radial-gradient`, or `conic-gradient` backgrounds. No purple or indigo hues.
- No glowing or drop `box-shadow`, no `filter: blur`.
- No `backdrop-filter` glassmorphism.
- No gradient heading text (`background-clip: text`).
- No centered hero over a 3-column icon-in-tinted-circle feature grid.
- No uniform rounded marketing cards, pills, or circles in UI chrome.
- No decorative emoji in buttons, headings, or navigation. Use monochrome SVG only where it aids scanning.
- No thick colored `border-left` or `border-right` stripes on cards or callouts.
- No second accent color, and no gold fills on large surfaces.
- No buzzword copy. See `styles/AntiSlop/Buzzwords.yml` for the banned word list.
