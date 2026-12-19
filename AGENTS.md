# Agent guide: Understory

Understory turns posts from engineeringblogs.xyz into validated explainers. Two Cloudflare Workers (`understory-web`, `understory-pipeline`) share one D1 database. Read `PRODUCT.md` for scope and `DESIGN.md` for the visual rules.

## Commands

| Task | Command |
|---|---|
| Typecheck, then tests | `npm run check` |
| Both Worker dry-run bundles | `npm run build` |
| Lint README and docs | `npm run lint:docs` (needs the `vale` binary on `PATH`) |
| Local web app on :8790 | `npm run db:setup && npm run dev` |

## Layout

- `src/domain/` schemas, canonical URLs, cursors, diagram renderer
- `src/infrastructure/` D1 queries and writes
- `src/pipeline/` discovery, extraction, prompt, generation, queue runner
- `src/web/` Worker entry, routes, JSX components, cache
- `public/assets/` stylesheet (`styles.css`), client JS, fonts
- `tests/` Vitest; `tests/frontend.test.ts` reads `styles.css` and `app.js` directly

## Rules

- The public site must work without client JavaScript. Keep the `<details>` menus, the contents drawer, and visible focus.
- Do not invent metrics, user stories, or commands. Every command in a doc must exist in `package.json`.
- Generated diagrams are graph JSON rendered by `src/domain/diagram.ts`. Never accept SVG or script from a model.

## Anti-Slop Rules

Follow `DESIGN.md` for every UI change. Do not add any of the following to the UI, README, or docs.

UI:
- Purple or indigo gradients, or any `linear-gradient`, `radial-gradient`, or `conic-gradient` background.
- Glowing `box-shadow` borders, or any `box-shadow` used for elevation.
- `backdrop-filter` or `backdrop-blur` glassmorphism.
- Gradient heading text (`background-clip: text`).
- A centered hero above a 3-column grid of icons in tinted circles.
- Uniform rounded marketing cards, pills, or a second accent color.
- Decorative emoji in buttons, headings, or navigation.
- Buzzword marketing copy. Say what the control or panel does.

README and docs:
- Emoji in headings, such as `🚀 Features` or `🛠️ Tech Stack`.
- More than 2 badges, or any decorative badge.
- Bold-lead feature lists ("**Fast.** ...").
- Boilerplate sections a solo repo does not need: Contributing (use `CONTRIBUTING.md`), Roadmap, Acknowledgments.
- The banned words in `styles/AntiSlop/Buzzwords.yml`: comprehensive, seamless, robust, cutting-edge, delve, leverage, empower, supercharge, revolutionize, elevate, game-changer, effortless, unlock.
- Fabricated origin stories, metrics, or testimonials. Write `[TODO: ...]` instead.

Run `npm run lint:docs` before committing a change to `README.md` or `docs/`. Vale checks the banned words and emoji headings; the other rules are on you.
