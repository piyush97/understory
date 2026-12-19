---
name: Understory
description: "Night Drive" — an absolute-black editorial stage for engineering explainers. White type, one scarce gold accent, sharp corners, depth from surface steps. Inspired by the Lamborghini design system and adapted for long-form reading.
colors:
  primary: "#ffc000"
  primary-active: "#917300"
  primary-ink: "#ffce3e"
  on-primary: "#000000"
  focus: "#ffc000"
  signal: "#29abe2"
  on-signal: "#000000"
  canvas: "#000000"
  canvas-soft: "#0e0e0e"
  surface-card: "#141414"
  surface-strong: "#202020"
  hairline: "#262626"
  hairline-soft: "#1a1a1a"
  hairline-strong: "#494949"
  ink: "#ffffff"
  body: "#d0d0d0"
  body-strong: "#ffffff"
  muted: "#a3a3a3"
  muted-soft: "#969696"
  disabled: "#5f5f5f"
  semantic-success: "#3ddc97"
  semantic-error: "#ff5c5c"
  overlay: "rgba(0, 0, 0, 0.72)"
  selection: "rgba(255, 192, 0, 0.32)"
  light-canvas: "#f8f8f8"
  light-canvas-soft: "#f0f0f0"
  light-surface-card: "#ffffff"
  light-surface-strong: "#e6e6e6"
  light-hairline: "#e0e0e0"
  light-hairline-soft: "#ebebeb"
  light-hairline-strong: "#b4b4b4"
  light-ink: "#000000"
  light-body: "#494949"
  light-muted: "#5c5c5c"
  light-muted-soft: "#666666"
  light-disabled: "#969696"
  light-primary-ink: "#6e5600"
  light-focus: "#000000"
  light-signal: "#0a6f9c"
  light-on-signal: "#ffffff"
  light-semantic-success: "#1a7f52"
  light-semantic-error: "#b3261e"
typography:
  display:
    fontFamily: "Archivo, Inter, system-ui, sans-serif"
    fontSize: "clamp(3rem, 8vw, 6rem)"
    fontWeight: 500
    fontStretch: "75%"
    lineHeight: 0.92
    letterSpacing: "0em"
    textTransform: "uppercase"
  title-xl:
    fontFamily: "Archivo, Inter, system-ui, sans-serif"
    fontSize: "clamp(2.4rem, 5.2vw, 4.25rem)"
    fontWeight: 500
    fontStretch: "75%"
    lineHeight: 0.96
    letterSpacing: "0em"
    textTransform: "uppercase"
  headline:
    fontFamily: "Archivo, Inter, system-ui, sans-serif"
    fontSize: "30px"
    fontWeight: 500
    fontStretch: "75%"
    lineHeight: 1.05
    letterSpacing: "0.01em"
    textTransform: "uppercase"
  title:
    fontFamily: "Inter, system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif"
    fontSize: "19px"
    fontWeight: 500
    lineHeight: 1.3
    letterSpacing: "-0.015em"
  body:
    fontFamily: "Inter, system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: "0em"
  body-sm:
    fontFamily: "Inter, system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  button:
    fontFamily: "Inter, system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif"
    fontSize: "12.5px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "0.08em"
    textTransform: "uppercase"
  nav-link:
    fontFamily: "Inter, system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "0.08em"
    textTransform: "uppercase"
  label:
    fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "11px"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "0.06em"
    textTransform: "uppercase"
  code:
    fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: "0em"
rounded:
  none: "0"
  xs: "2px"
spacing:
  xxs: "4px"
  xs: "8px"
  sm: "12px"
  base: "16px"
  md: "20px"
  lg: "24px"
  xl: "32px"
  xxl: "48px"
  section: "80px"
components:
  top-nav:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.muted}"
    activeIndicator: "{colors.primary}"
    typography: "{typography.nav-link}"
    height: "64px"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    hoverBackground: "{colors.primary-active}"
    typography: "{typography.button}"
    rounded: "{rounded.none}"
    padding: "12px 20px"
    height: "44px"
  button-ghost:
    backgroundColor: "transparent"
    borderColor: "{colors.hairline-strong}"
    hoverBorderColor: "{colors.ink}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.none}"
    padding: "12px 20px"
    height: "44px"
  button-solid:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.canvas}"
    hoverBackground: "{colors.body}"
    typography: "{typography.button}"
    rounded: "{rounded.none}"
  topic-filter:
    backgroundColor: "transparent"
    borderColor: "{colors.hairline}"
    activeBackground: "{colors.ink}"
    activeText: "{colors.canvas}"
    typography: "{typography.nav-link}"
    rounded: "{rounded.none}"
    height: "44px"
  card:
    backgroundColor: "{colors.surface-card}"
    borderColor: "{colors.hairline}"
    rounded: "{rounded.none}"
    padding: "20px"
  status-tag:
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "4px 10px"
---

# Design System: Understory

## Overview

**Creative North Star: "Night Drive."** Understory reads like a motorsport programme printed on black: the page is a dark stage, every headline is stamped in condensed capitals, and a single gold accent marks the one action that matters on each screen. The look is borrowed from the Lamborghini design system (see the reference notes at the end) and adapted for a reading product: the shouting stops at the headings, and the prose underneath stays calm, mixed-case, and long-form friendly.

Every page, menu, table of contents, and theme works without client-side JavaScript. JavaScript only enhances optional actions: theme toggle (`[data-theme-toggle]`, persisted to `understory:theme:v1`), bookmarks, and copy-link.

**Key characteristics:**
- Absolute black (`#000000`) is the default canvas for every visitor. Light mode is an explicit opt-in through the toggle, not an OS default.
- Gold (`#ffc000`) is the only accent. It fills the primary CTA, marks the active nav item, the brand mark's middle bar, focus rings, and published status. Nothing else.
- Display headings are Archivo at 75% width, uppercase, weight 500, with tight line-heights (0.92–1.05).
- Running prose, card titles, and dense index items stay in mixed-case Inter for reading speed.
- Every corner is sharp: radius `0` on buttons, cards, chips, panels, and diagram nodes. `2px` only on micro badges and diagram edge labels.
- Depth comes from stepping surfaces (`#000000` → `#0e0e0e` → `#141414` → `#202020`) and 1px hairlines. No drop shadows.
- Neutrals are pure achromatic grays, never tinted.

## Colors

### Accent
- **Gold** (`{colors.primary}`): Primary CTA fill with black text (12.8:1), active nav underline, brand mark bar, focus ring in dark mode, published status fill.
- **Dark Gold** (`{colors.primary-active}`): Hover and pressed state for gold buttons (black text, 4.7:1).
- **Gold Text** (`{colors.primary-ink}` / `{colors.light-primary-ink}`): Inline accents and link hover. On light surfaces gold text darkens to `#6e5600` (6.4:1) because `#ffc000` text on white fails contrast.
- **Signal Cyan** (`{colors.signal}`): Informational only — the "running/extracting" pipeline state. Never decorative, never a CTA.

### Surfaces (dark, default)
| Level | Token | Value | Use |
|---|---|---|---|
| Abyss | `canvas` | `#000000` | Page floor, header, footer |
| Iron | `canvas-soft` | `#0e0e0e` | Recessed panes, table headers, diagram panes |
| Charcoal | `surface-card` | `#141414` | Cards, panels, code blocks, inputs |
| Graphite | `surface-strong` | `#202020` | Count chips, draft status, subtle tags |

### Text
White (`ink`, 21:1) for headings, `#d0d0d0` (`body`, 13.6:1) for prose, `#a3a3a3` (`muted`, ≥6.5:1 on every surface) for metadata. Lamborghini's `#7d7d7d` body gray is deliberately not used for prose: at 4.5:1 on charcoal it is too dim for long reading.

### Light mode
The Lamborghini "white-mode section" palette: `#f8f8f8` floor, white cards, `#e6e6e6` strong surface, black ink, `#494949` body. Gold remains a fill (black text on gold works in both themes); gold text switches to `#6e5600`; focus ring switches to black.

### Semantic
Success `#3ddc97` / `#1a7f52`, error `#ff5c5c` / `#b3261e`. Errors render as outlined tags, not filled blocks.

**The Scarce Gold Rule.** If two gold elements compete on one screen, one of them is wrong. Never tint large surfaces gold, never use gold for decoration, never add a second accent hue.

## Typography

- **Display:** self-hosted Archivo (`archivo-latin.woff2`, Latin subset, width 62–100%, weight 400–700), used at `font-stretch: 75%`, uppercase, weight 500. Stands in for LamboType's compressed neo-grotesk voice.
- **Text:** self-hosted Inter for prose, titles in the index, buttons, and navigation.
- **Labels & code:** self-hosted JetBrains Mono for metadata, citations, code, and diagram node IDs.

### Hierarchy
- **Display** (`{typography.display}`): Home hero only. Max 6rem.
- **Title XL** (`{typography.title-xl}`): Article titles and page heads (Topics, Sources, About, Search).
- **Headline** (`{typography.headline}`): Section headings, lead-story headline, TL;DR head.
- **Title** (`{typography.title}`): Feed item headlines and related cards — mixed case so the dense index stays scannable.
- **Body** (`{typography.body}`): Prose at a 66ch measure, 1.6 line-height.
- **Button / Nav** (`{typography.button}`, `{typography.nav-link}`): Uppercase, tracked +0.08em.
- **Label** (`{typography.label}`): Uppercase 11px mono metadata and status tags.

**The Upright Voice Rule.** Uppercase for display, navigation, buttons, and labels; mixed case for anything a reader reads as a sentence. Never set display headings in italic.

## Layout

`1200px` content container, `24px` gutters (`16px` under 480px), `80px` section rhythm. Articles keep a `66ch` measure with a sticky contents rail on desktop (`≥960px`) and a zero-JS `<details>` drawer below. Breakpoints: 1080, 960, 768 (nav collapses to the `<details>` menu), 640, 480.

Darkness is the whitespace: separate sections with generous black space and hairlines, not with boxes inside boxes.

## Elevation & Depth

Surface stepping plus 1px hairlines (`#262626`, strong `#494949`). No `box-shadow` anywhere. Modals and the diagram dialog dim the page with `{colors.overlay}`.

## Shapes

- `0` — buttons, cards, chips, panels, inputs, code blocks, diagram node boxes (`rx="0"`).
- `2px` — micro badges, search highlight marks, diagram edge-label pills (`rx="2"`).
- No pills, no circles in UI chrome. The brand mark is three square-ended bars.

## Components

- **Top nav:** black bar, uppercase tracked links in `muted`, white on hover, active link carries a 2px gold underline. Brand wordmark in condensed uppercase Archivo.
- **Primary button:** gold block, black uppercase label, hover to dark gold. One per screen region.
- **Ghost button:** transparent, `hairline-strong` border, white label; border turns white on hover. Used for Save, Copy link, secondary actions.
- **Solid button:** white block, black label; hover to `#d0d0d0`.
- **Topic filters:** sharp 44px-tall rectangles with uppercase tracked labels; active filter inverts to white with black text.
- **Cards and panels:** charcoal surface, 1px hairline, no radius, no shadow.
- **Status tags (pipeline and review only):** pending = outlined gray; running = cyan fill; draft = graphite fill; review/deferred = gold outline; published/active = gold fill; failed/rejected/paused = red outline.
- **Reading progress:** a thin white horizon line at the top of the viewport.
- **Diagrams:** sharp node boxes on charcoal, hairline edges, white arrowheads, gold-text citation markers.

## Do's and Don'ts

### Do
- Default to black. Let empty black space separate sections.
- Keep gold to the primary CTA, active nav, brand mark, focus, and published state.
- Set display headings in condensed uppercase Archivo at weight 500.
- Keep prose mixed case, `#d0d0d0` on black, 66ch measure.
- Keep every interaction colour-only: border, background, or text colour shifts. No scale or translate on hover.

### Don't
- Don't add a second accent colour or use cyan outside the pipeline "running" state.
- Don't round corners, add pills, or add shadows.
- Don't set body text in uppercase or in the `#7d7d7d` gray.
- Don't use gold as text on light surfaces; use `{colors.light-primary-ink}`.
- Don't break zero-JS navigation, the `<details>` drawers, or 44px touch targets.

## Reference

Adapted from a Lamborghini design-system study (true black canvas, `#FFC000` gold as the sole accent, zero-radius controls, uppercase compressed display type, surface-step depth). Deliberate departures for a reading product: no full-viewport video heroes, lighter body gray for long prose, mixed-case index titles, Archivo instead of the proprietary LamboType, and an opt-in light mode.
