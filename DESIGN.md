---
name: Understory
description: Warm-cream editorial system for deep-dive engineering explainers, with a matching warm-ink dark mode.
colors:
  primary: "#f54e00"
  primary-active: "#d04200"
  primary-ink: "#b83900"
  on-primary: "#ffffff"
  canvas: "#f7f7f4"
  canvas-soft: "#fafaf7"
  surface-card: "#ffffff"
  surface-strong: "#e6e5e0"
  hairline: "#e6e5e0"
  hairline-soft: "#efeee8"
  hairline-strong: "#cfcdc4"
  ink: "#26251e"
  body: "#5a5852"
  body-strong: "#26251e"
  muted: "#5e5b52"
  muted-soft: "#66635a"
  disabled: "#a09c92"
  timeline-thinking: "#dfa88f"
  timeline-grep: "#9fc9a2"
  timeline-read: "#9fbbe0"
  timeline-edit: "#c0a8dd"
  timeline-done: "#c08532"
  semantic-success: "#1f8a65"
  semantic-error: "#cf2d56"
  dark-canvas: "#161613"
  dark-canvas-soft: "#1d1c18"
  dark-surface-card: "#22211c"
  dark-surface-strong: "#2c2b24"
  dark-hairline: "#34332b"
  dark-hairline-soft: "#2a2923"
  dark-hairline-strong: "#4a483e"
  dark-ink: "#f3f2ec"
  dark-body: "#c9c6bc"
  dark-muted: "#a6a296"
  dark-muted-soft: "#9e9a8e"
  dark-disabled: "#6f6c63"
  dark-primary-active: "#ff641a"
  dark-primary-ink: "#ff7e42"
  dark-semantic-success: "#34b387"
  dark-semantic-error: "#f05a7e"
typography:
  display:
    fontFamily: "Inter, system-ui, -apple-system, 'Helvetica Neue', Helvetica, Arial, sans-serif"
    fontSize: "clamp(2.25rem, 4.5vw, 3.5rem)"
    fontWeight: 400
    lineHeight: 1.12
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Inter, system-ui, -apple-system, 'Helvetica Neue', Helvetica, Arial, sans-serif"
    fontSize: "clamp(1.625rem, 2.8vw, 2.25rem)"
    fontWeight: 400
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Inter, system-ui, -apple-system, 'Helvetica Neue', Helvetica, Arial, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "-0.015em"
  body:
    fontFamily: "Inter, system-ui, -apple-system, 'Helvetica Neue', Helvetica, Arial, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: "0em"
  body-sm:
    fontFamily: "Inter, system-ui, -apple-system, 'Helvetica Neue', Helvetica, Arial, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  label:
    fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "11px"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "0.06em"
  code:
    fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: "0em"
  button:
    fontFamily: "Inter, system-ui, -apple-system, 'Helvetica Neue', Helvetica, Arial, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: 1
    letterSpacing: "0em"
  nav-link:
    fontFamily: "Inter, system-ui, -apple-system, 'Helvetica Neue', Helvetica, Arial, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "0em"
rounded:
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "12px"
  xl: "16px"
  pill: "9999px"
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
    textColor: "{colors.ink}"
    typography: "{typography.nav-link}"
    height: "64px"
    padding: "0 24px"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: "10px 18px"
    height: "40px"
  button-primary-active:
    backgroundColor: "{colors.primary-active}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: "10px 18px"
    height: "40px"
  button-secondary:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: "10px 18px"
    height: "40px"
  badge-pill:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.body}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.pill}"
    padding: "8px 14px"
    height: "44px"
  badge-pill-active:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.canvas}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.pill}"
    padding: "8px 14px"
    height: "44px"
  feature-card:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.ink}"
    typography: "{typography.title}"
    rounded: "{rounded.lg}"
    padding: "20px"
  ide-pane:
    backgroundColor: "{colors.canvas-soft}"
    textColor: "{colors.body}"
    typography: "{typography.code}"
    rounded: "{rounded.md}"
    padding: "16px"
  code-block:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.ink}"
    typography: "{typography.code}"
    rounded: "{rounded.lg}"
    padding: "20px"
  text-input:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "10px 14px"
    height: "44px"
  timeline-pill-thinking:
    backgroundColor: "{colors.timeline-thinking}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "4px 10px"
  timeline-pill-grep:
    backgroundColor: "{colors.timeline-grep}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "4px 10px"
  timeline-pill-read:
    backgroundColor: "{colors.timeline-read}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "4px 10px"
  timeline-pill-edit:
    backgroundColor: "{colors.timeline-edit}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "4px 10px"
  timeline-pill-done:
    backgroundColor: "{colors.timeline-done}"
    textColor: "{colors.on-primary}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "4px 10px"
---

# Design System: Understory

## Overview

**Creative North Star: "Editorial Calm Over IDE-Darkness"**

Understory is a calm engineering-explainer publication that reads like an editorial magazine paired with clean IDE diagram panes. In light mode, a warm cream canvas holds warm near-black ink, pure white hairline-bordered cards, and light code blocks. A matching warm-ink dark mode pairs deep charcoal-olive surfaces with warm off-white ink while preserving the same hairline hierarchy and typographic restraint.

Every page, navigation menu, table of contents, and theme-aware layout works without client-side JavaScript. JavaScript enhances only optional interactions such as theme toggling (`[data-theme-toggle]` persisted to `understory:theme:v1`), bookmarking, and copy-link actions.

**Key Characteristics:**
- Warm cream canvas in light mode (`#f7f7f4`) with warm near-black ink (`#26251e`), paired with a warm-ink dark mode (`#161613` / `#f3f2ec`).
- Single primary CTA color: Cursor Orange (`#f54e00`), reserved scarcely for primary CTAs and the brand mark.
- Display headings stay at weight `400` with negative letter-spacing — magazine voice, never bold.
- Hairline-only depth (`1px` borders and subtle surface contrast) with zero drop shadows.
- Self-hosted Inter for display and running prose, paired with JetBrains Mono for code blocks, diagram labels, and metadata.
- Five pastel AI-timeline pills scoped strictly to pipeline and editorial review stage indicators.

## Colors

The palette balances warm neutral paper tones against a single scarce orange accent, with calibrated text tokens that maintain WCAG AA (`>= 4.5:1`) contrast across every surface in both light and dark themes.

### Primary
- **Cursor Orange** (`{colors.primary}`): Reserved for primary CTA fills (`Read explainer`, `Read original`, `Search`, `Approve and publish`, `Open the desk`, `Back to the index`), focus outlines, and the geometric brand mark accent.
- **Cursor Orange Active** (`{colors.primary-active}` / `{colors.dark-primary-active}`): Hover and active press state for primary CTA buttons.
- **Primary Ink (AA)** (`{colors.primary-ink}` / `{colors.dark-primary-ink}`): Accessible orange text token calibrated for small text and inline accents on cream, card, and strong-pill surfaces.
- **On Primary** (`{colors.on-primary}`): Crisp white text on filled primary CTA buttons and `done` timeline pills.

### Neutral
- **Warm Cream Canvas** (`{colors.canvas}`): Default page floor — never pure white.
- **IDE Pane Soft** (`{colors.canvas-soft}`): Recessed soft-cream background inside diagram panes, secondary callouts, and table headers.
- **Card Surface** (`{colors.surface-card}`): Pure white card, code-block, and form-field surface creating gentle separation from the cream canvas.
- **Strong Pill Surface** (`{colors.surface-strong}`): Subtle warm-stone surface for secondary pills and count chips.
- **Hairline / Soft / Strong** (`{colors.hairline}`, `{colors.hairline-soft}`, `{colors.hairline-strong}`): `1px` structural borders, inner dividers, and interactive button outlines.
- **Ink / Body / Muted** (`{colors.ink}`, `{colors.body}`, `{colors.muted}`, `{colors.muted-soft}`, `{colors.disabled}`): Warm near-black headings, readable body copy, and WCAG AA–calibrated metadata text.

### Dark Mode
- **Warm-Ink Surfaces** (`{colors.dark-canvas}`, `{colors.dark-canvas-soft}`, `{colors.dark-surface-card}`, `{colors.dark-surface-strong}`): Deep warm charcoal-olive surfaces activated via `prefers-color-scheme: dark` (unless overridden) or `:root[data-theme="dark"]`.
- **Warm Off-White Ink & Hairlines** (`{colors.dark-ink}`, `{colors.dark-body}`, `{colors.dark-muted}`, `{colors.dark-muted-soft}`, `{colors.dark-hairline}`): High-contrast warm neutrals that preserve the paper-and-ink warmth without cold blue-black glare.

### Timeline (Pipeline & Review Stages Only)
- **Thinking / Queued** (`{colors.timeline-thinking}`): Peach pill for `pending` / `queued` / `draft` stages.
- **Grep / Running** (`{colors.timeline-grep}`): Mint pill for `running` / active pipeline stages.
- **Read / Deferred** (`{colors.timeline-read}`): Pastel-blue pill for `deferred` / `in-review` stages.
- **Edit / Needs Review** (`{colors.timeline-edit}`): Lavender pill for `needs_review` / `editing` stages.
- **Done / Published** (`{colors.timeline-done}`): Warm gold pill with `{colors.on-primary}` text for `published` / `done` stages.

### Semantic
- **Semantic Success** (`{colors.semantic-success}` / `{colors.dark-semantic-success}`): Confirmation and passing-gate indicators.
- **Semantic Error** (`{colors.semantic-error}` / `{colors.dark-semantic-error}`): Validation errors, failed pipeline jobs, and withdrawal notices.

**The Scarce Orange Rule.** Cursor Orange (`{colors.primary}`) appears only on the brand mark, focus rings, and primary page CTAs. Never introduce a secondary brand action color or tint large surfaces orange.

## Typography

**Display & Body Font:** Self-hosted `Inter` (`inter-latin.woff2` and `inter-latin-italic.woff2`, variable weights `100–900`).
**Label & Code Font:** Self-hosted `JetBrains Mono` (`jetbrains-mono-latin.woff2`, variable weights `100–800`).

**Character:** Calm editorial restraint. Display headlines avoid heavy bold weights, relying on generous size, weight `400`, and tight negative tracking while JetBrains Mono anchors every technical label, citation, code snippet, and SVG diagram node.

### Hierarchy
- **Display** (`{typography.display}`): Hero and article page titles (`400` weight, tight negative tracking `-0.03em`).
- **Headline** (`{typography.headline}`): Section headings (`400` weight, `-0.02em` tracking).
- **Title** (`{typography.title}`): Feed card titles and panel headings (`600` weight, `-0.015em` tracking).
- **Body** (`{typography.body}` / `{typography.body-sm}`): Teaching-document prose constrained to a `66ch` measure at `1.6` line height, plus `14px` UI/footer copy.
- **Label** (`{typography.label}`): Uppercase `11px` JetBrains Mono metadata, section kickers, and pipeline timeline pills.
- **Code** (`{typography.code}`): `13px` JetBrains Mono on inline code, code blocks, record grids, and diagram labels.

**The Editorial Display Rule.** Display headlines and section headings remain at weight `400` with negative letter-spacing; never set display headings to bold weights (`700+`).

## Layout

Content sits inside a `1200px` max-width container with `24px` horizontal gutters (`16px` on compact mobile), `80px` vertical section rhythm where appropriate, and `16px–24px` gaps between sibling cards. Article prose holds a `66ch` reading measure alongside a sticky table-of-contents rail on desktop (`>= 960px`) and a zero-JS `<details>` table-of-contents drawer on smaller screens.

### Responsive Breakpoints & Touch Targets
- **Breakpoints:** `1080px` (compact desktop grids), `960px` (single-column article layout, mobile TOC), `768px` (top-nav collapses to zero-JS `<details>` mobile drawer), `640px` (1-up card grids and stacked meta rows), and `480px` (compact mobile feed card toplines and tighter gutters).
- **Touch Targets:** Topic filter pills and bookmark buttons maintain a `44px` minimum height; primary and secondary CTA buttons maintain `40px` minimum height.
- **Compact Diagrams:** Inline compact diagram plates enforce a `680px` minimum SVG width inside a horizontally scrollable IDE pane with a `Scroll →` hint so node labels stay legible on `390px` viewports.

## Elevation & Depth

Understory uses **hairline-only depth**. Drop shadows are forbidden across cards, buttons, navigation bars, and modals. Hierarchy comes strictly from `1px` hairline borders and subtle tonal contrast between the warm cream canvas, soft IDE panes, and pure white card surfaces (or their warm-ink dark-mode equivalents).

| Level | Light Surface | Dark Surface | Use |
|---|---|---|---|
| Flat (canvas) | `{colors.canvas}` | `{colors.dark-canvas}` | Page floor, header, footer |
| IDE pane | `{colors.canvas-soft}` | `{colors.dark-canvas-soft}` | Diagram panes, secondary callouts, table headers |
| Card | `{colors.surface-card}` | `{colors.dark-surface-card}` | Feed cards, code blocks, form inputs, admin panels |
| Strong surface | `{colors.surface-strong}` | `{colors.dark-surface-strong}` | Count badges, subtle tags |

**The Hairline Depth Rule.** Never add `box-shadow` for elevation. Separate layers using `1px` `{colors.hairline}` borders and canvas-vs-card contrast alone.

## Shapes

Every interactive control and container uses clean, compact radii aligned to a developer editorial dialect:
- **Inline tags & micro badges:** `{rounded.xs}` (`4px`)
- **Nav pills, diagram edge labels, compact controls:** `{rounded.sm}` (`6px`)
- **Buttons, form inputs, SVG diagram node boxes (`rx="8"`), inner IDE panes:** `{rounded.md}` (`8px`)
- **Cards, diagram plates, code blocks, admin panels:** `{rounded.lg}` (`12px`)
- **Topic filter pills & pipeline timeline pills:** `{rounded.pill}` (`9999px`)

## Components

### Top Navigation
A single-row `64px` sticky/top bar on `{colors.canvas}` with a `1px` bottom `{colors.hairline}`: geometric Understory SVG mark and Inter wordmark on the left, all 6 primary navigation links (`Index`, `Topics`, `Sources`, `Bookmarks`, `About`, `Search`) centered, and the `Dark`/`Light` theme toggle plus zero-JS `<details>` mobile drawer on the right.

### Buttons
- **Primary (`{components.button-primary}`):** Scarce Cursor Orange fill (`{colors.primary}`), `{colors.on-primary}` text, `8px` radius, `40px` min-height, used for primary actions (`Read explainer`, `Read original`, `Search`, `Approve and publish`, `Open the desk`, `Back to the index`).
- **Secondary (`{components.button-secondary}`):** `{colors.surface-card}` background with `1px` `{colors.hairline-strong}` border and `{colors.ink}` text; shifts border to `{colors.ink}` on hover.

### Topic Filter Pills & Badges
Rounded `{rounded.pill}` chips with `44px` minimum height on `{colors.surface-card}` and `1px` `{colors.hairline}` borders. Active topic filters invert to `{colors.ink}` background with `{colors.canvas}` text for clear contrast in both light and dark modes.

### Hairline Cards
Pure `{colors.surface-card}` containers with `12px` radius, `1px` `{colors.hairline}` border, and `20px–24px` internal padding. Feed cards wrap toplines cleanly on narrow viewports so metadata never collides.

### Diagram Plates & IDE Panes
Diagram plates frame technical SVG figures inside a `{colors.surface-card}` shell with `12px` radius and `1px` `{colors.hairline}` border, embedding a `{colors.canvas-soft}` IDE pane (`8px` radius) where SVG nodes use `rx="8"` and edge labels use `rx="6"`.

### Light Code Blocks
Code blocks render on `{colors.surface-card}` (and `{colors.dark-surface-card}` in dark mode) with `1px` `{colors.hairline}` borders, `12px` radius, `20px` padding, and `13px` JetBrains Mono — replacing heavy dark blocks in light mode to preserve editorial calm.

### Pipeline Timeline Pills
Five pastel pills (`{components.timeline-pill-thinking}`, `grep`, `read`, `edit`, `done`) set in uppercase `11px` JetBrains Mono with `9999px` radius. Scoped exclusively to pipeline job states and article review statuses in feed metadata and the admin desk.

### Editorial Footer
A clean multi-column footer on `{colors.canvas}` separated by a `1px` `{colors.hairline}` top rule, presenting brand context, index navigation, feeds/agent links (`feed.xml`, `sitemap.xml`, `llms.txt`, `llms-full.txt`), and self-hosted font credits (`Set in Inter and JetBrains Mono.`).

## Do's and Don'ts

### Do:
- **Do** reserve Cursor Orange (`#f54e00`) for primary CTAs, focus rings, and the brand mark.
- **Do** keep display weight at `400` with negative letter-spacing.
- **Do** use warm cream (`#f7f7f4`) as the light-mode page floor and warm-ink (`#161613`) in dark mode.
- **Do** render code surfaces, technical IDs, and diagram labels in JetBrains Mono.
- **Do** scope timeline pastels strictly to pipeline and editorial review stage pills.

### Don't:
- **Don't** introduce a secondary brand action color.
- **Don't** set display headlines at bold weights (`700+`).
- **Don't** add drop shadows to cards, buttons, or panels.
- **Don't** use timeline pastels on non-pipeline UI.
- **Don't** break zero-JS navigation, mobile `<details>` drawers, or `44px` minimum touch targets on filter pills and save buttons.
