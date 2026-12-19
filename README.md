# Understory

[![Checks](https://github.com/piyush97/understory/actions/workflows/check.yml/badge.svg)](https://github.com/piyush97/understory/actions/workflows/check.yml)

Understory reads new posts from [engineeringblogs.xyz](https://engineeringblogs.xyz/) and publishes an explainer for each one: context, mechanism, a diagram, trade-offs, and cited sources. Pages are server-rendered on Cloudflare Workers, and a reader's request never calls a model.

[![The Understory index at 1440x900](docs/screenshots/home-desktop.png)](docs/screenshots/home-desktop.png)

## Why it exists

Engineers who scan engineering blogs know the common concepts but not the context, mechanism, and trade-offs behind an unfamiliar post. Understory writes that layer so a reader can explain a post's mechanism to a colleague without first reading three other articles (see [PRODUCT.md](PRODUCT.md)). Every explainer links to the original post and does not reproduce its text.

[TODO: add 2-sentence origin story]

## Quickstart

```bash
git clone https://github.com/piyush97/understory.git && cd understory
npm install
cp .dev.vars.example .dev.vars
npm run db:setup
npm run dev
```

The app runs at `http://localhost:8790` with ten seeded explainers. `npm run check` runs the typecheck and tests. Workers AI is not available in local Wrangler, so generation only works with `AI_STUB="true"`; see [docs/operations.md](docs/operations.md) for that, the pipeline Worker, deployment, and the selection gate.

## Architecture and tradeoffs

Two Workers share one D1 database. Full diagram: [docs/architecture.html](docs/architecture.html) (download and open it; GitHub shows HTML as source).

| Worker | Entry | Does |
| --- | --- | --- |
| `understory-pipeline` | `src/pipeline/index.ts` | A `*/15 * * * *` cron runs discovery once per UTC day and recovery sweeps on the other ticks. Queue jobs extract one article (`HTMLRewriter`, content-hashed snapshot), then ask Workers AI for strict JSON and validate it. |
| `understory-web` | `src/web/index.ts` | Hono with server-rendered JSX. Reads only published revisions. Search is D1 FTS5, feeds are RSS, and `/admin` is the token-gated review desk. |

Code is split into `src/domain/` (schemas, diagram renderer), `src/infrastructure/` (D1 queries), `src/pipeline/`, and `src/web/`. The [JSON API](docs/api-v1.md) is documented separately.

**Design decision: model output is data, never markup.** A diagram is graph JSON (`flow` or `sequence`, 2 to 10 nodes) that `renderDiagramSvg` turns into escaped SVG, so the model cannot emit SVG or script. `validateExplanation` also rejects any citation that does not resolve to a listed source, and `checkGrounding` rejects a quote block that does not appear in the extracted snapshot.

**Limitation: validation is not fact-checking.** The checks confirm structure, citations, quotes, and URLs. They cannot tell whether an explanation is correct. The checked-in pipeline config sets `AUTO_PUBLISH="true"`, so a valid generation goes live without a human reading it; set it to `"false"` to hold new drafts for review.

---

Code is MIT ([LICENSE](LICENSE)). Original explainer prose and diagrams are CC BY 4.0 ([CONTENT-LICENSE.md](CONTENT-LICENSE.md)). Publisher articles are excluded and stay with their owners ([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)). Contributions and security reports: [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md).
