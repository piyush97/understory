# Audit Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix three verified audit findings: search indexes raw JSON, `api_burst` grows forever, `/health` skips security headers.

**Architecture:** Search indexes plain text pulled from the validated `Explanation` (TypeScript at publish time) plus a one-time SQL migration that rebuilds existing rows using `json_tree`; a parity test keeps the two extractors in agreement. The pipeline cron prunes old burst windows. `/health` moves below the headers middleware.

**Tech Stack:** Cloudflare Workers, D1 (SQLite + FTS5), Hono, Zod, Vitest with `node:sqlite` (`tests/helpers/sqlite.ts`).

**Spec:** Audit findings in this session (no separate spec doc). Evidence: in the local D1 copy, FTS queries `tldr`, `sections`, `blocks`, `text`, `type` matched 10/10 published articles because `body` = `content_json`. A trial rebuild using the Task 2 SQL dropped `tldr`/`sections` to 0, `blocks` to 1, `text` to 3 and `type` to 2 (the last three also appear as real words in prose), while real terms such as `cache` still matched.

## Global Constraints

- Do not edit existing migrations `0001`–`0004`; add `migrations/0005_search_plaintext.sql`.
- Do not change the search query path (`searchArticles`, `src/infrastructure/db.ts:187-213`) or FTS table schema.
- Every SQL value stays a bound parameter.
- No remote D1 commands, deploys, pushes or PRs during execution. Remote migration is an owner action (see Owner Actions).
- Version control via GitButler (`but`), one dedicated branch `fix/audit-findings`; checkpoint commit per task.
- Gates: `npm run check` and `npm run build` must pass at the end.

## Review Focus

1. **Parity drift:** a field added to `explanationSchema` later is indexed by the SQL rebuild but not the TS extractor (or the reverse). Pinned by the parity test in Task 2.
2. **Identifier leakage:** source URLs, citation ids (`s1`), node ids and `evidenceIds` must not be searchable. Pinned in Task 1 tests.
3. **Corrections:** republishing an article replaces its index row with the new revision's text, not appends. Covered by the existing delete-then-insert in `searchIndexStatements`; pinned in Task 1.
4. **Prune failure must not block job dispatch** in `runScheduled`. Pinned in Task 3.
5. **Prune boundary:** the current and previous windows must survive (an in-flight minute must not be reset). Pinned in Task 3.

---

### Task 1: Index extracted prose at publish time

**Files:**
- Modify: `src/domain/explanation.ts` (add export next to `countWords`, reuse private `blockText`, lines 265-278)
- Modify: `src/infrastructure/db.ts:849-874` (`searchIndexStatements`) and its call at `:930` inside `publicationStatements`
- Test: `tests/search.test.ts`, `tests/domain.test.ts`

**Interfaces:**
- Produces: `export function searchableText(explanation: Explanation): string` in `src/domain/explanation.ts`. Returns fields joined with `"\n"`, in this order: `contextHeadline`, `dek`, `oneSentence`, `...tldr`, for each section `title` + `blockText` of each block, `diagram.title`, `diagram.description`, `diagram.caption?`, each node `label`, `detail?`, each edge `label?`, `eli5.body` blockText, `eli5.limit`, each tradeoff `title`, `body`, `...whenUseful`, `...caveats`, each source `label`, `note?`. Skip undefined/empty values.
- Excluded on purpose (identifiers, not prose): `schemaVersion`, any `id`, block `type`, `cite`, `kind`, `url`, `topic`, edge `from`/`to`, code `language`, note `tone`, `publishedAt`, `evidenceIds`, numbers and booleans.
- Changes: `searchIndexStatements(db, articleId, revisionId, reviewId, body: string)`. The INSERT binds `body` as a parameter instead of selecting `r.content_json`. `publicationStatements` passes `searchableText(explanation)` (it already holds the validated `explanation`).

- [ ] **Step 1: Write failing tests**

In `tests/domain.test.ts`, test `searchableText` with the fixture `explanation` from `tests/helpers/sqlite.ts`:
```ts
it("searchableText keeps prose and drops JSON structure", () => {
  const text = searchableText(explanation);
  expect(text).toContain(explanation.tldr[0]);
  expect(text).toContain(explanation.sources[0]!.label);
  for (const token of ['"tldr"', '"type"', "schemaVersion", "{", explanation.sources[0]!.url])
    expect(text).not.toContain(token);
});
```
In `tests/search.test.ts`, inside `describe("searchArticles")`:
```ts
it("does not match JSON keys or identifiers", async () => {
  const db = setup();
  await publishFixture(db);
  for (const query of ["tldr", "sections", "schemaVersion", "evidenceIds", "https"])
    expect(await searchArticles(db.db, query), query).toEqual([]);
});
```
Also add: after publishing, approve a second draft whose `tldr[0]` contains a new unique word (for example `zyxcorrection`), then `searchArticles(db.db, "zyxcorrection")` returns exactly one row, and `SELECT count(*) FROM search_index WHERE article_id = 'article'` is `1`. Use `seedRevision` / `approveRevision` the same way `publishFixture` does. If the helper cannot seed a second revision id, add an optional `id` parameter to `seedRevision` in `tests/helpers/sqlite.ts`.

Caution: before asserting `[]`, confirm the fixture's prose does not contain the word. If `sections`/`https` occur in real prose, swap in another JSON-only key such as `oneSentence` or `whenUseful`.

- [ ] **Step 2: Run, expect FAIL**
`npx vitest run tests/search.test.ts tests/domain.test.ts` → new tests fail (`searchableText` not exported; `tldr` matches).

- [ ] **Step 3: Implement** `searchableText`, then change `searchIndexStatements` and the `publicationStatements` call as described in Interfaces. Keep the existing `DELETE ... WHERE article_id = ? AND EXISTS (reviews)` guard and the `WHERE a.status = 'published' AND EXISTS (reviews ...)` guard on the INSERT.

- [ ] **Step 4: Run, expect PASS**
`npx vitest run tests/search.test.ts tests/domain.test.ts tests/db.test.ts tests/pipeline.test.ts`. The auto-publish path (`insertRevision`, db.ts ~1405-1435) also goes through `publicationStatements`, so pipeline tests cover it.

- [ ] **Step 5: Commit**
`but commit -b fix/audit-findings -m "fix(search): index explainer prose, not raw content JSON" <change ids>`

---

### Task 2: Rebuild existing index rows (migration 0005)

**Files:**
- Create: `migrations/0005_search_plaintext.sql`
- Test: `tests/search.test.ts`

**Interfaces:**
- Consumes: `searchableText` from Task 1.
- Produces: migration that runs `DELETE FROM search_index;` then re-inserts all published rows, with `body` built in SQL:

```sql
INSERT INTO search_index (article_id, slug, title, dek, body)
SELECT a.id, a.slug,
       COALESCE(a.context_headline, a.original_title),
       COALESCE(a.dek, ''),
       (SELECT group_concat(j.value, char(10))
          FROM json_tree(r.content_json) j
         WHERE j.type = 'text'
           AND j.key NOT IN ('schemaVersion','id','type','cite','kind','url','topic',
                             'from','to','language','tone','publishedAt')
           AND j.path NOT LIKE '%.evidenceIds')
FROM articles a
JOIN explanation_revisions r ON r.id = a.published_revision_id
WHERE a.status = 'published';
```
Header comment: why the migration exists, that it is re-runnable like 0004, and that the key list must stay in sync with `searchableText`. `json_tree` is supported on D1 (Cloudflare docs "Query JSON"). It ran successfully on a copy of the local D1 file.

- [ ] **Step 1: Write failing parity test**
```ts
it("migration 0005 rebuild indexes the same words as searchableText", async () => {
  const db = setup();
  await publishFixture(db);
  const words = (s: string) => [...new Set(s.toLowerCase().match(/[a-z0-9]+/g))].sort();
  const live = db.sqlite.prepare("SELECT body FROM search_index").get() as { body: string };
  db.sqlite.exec(readFileSync(new URL("../migrations/0005_search_plaintext.sql", import.meta.url), "utf8"));
  const rebuilt = db.sqlite.prepare("SELECT body FROM search_index").get() as { body: string };
  expect(words(rebuilt.body)).toEqual(words(live.body));
});
```
Compare word sets, not strings, because traversal order can differ.

- [ ] **Step 2: Run, expect FAIL** (file missing). `npx vitest run tests/search.test.ts`
- [ ] **Step 3: Create the migration.** `tests/helpers/sqlite.ts` applies every migration on an empty DB, which must also work (no published rows, so a no-op).
- [ ] **Step 4: Run, expect PASS.** If word sets differ, fix whichever side breaks the field list in Task 1 Interfaces; do not loosen the test.
- [ ] **Step 5: Local check** `npm run db:migrate`, then `npx wrangler d1 execute understory --local --config wrangler.jsonc --command "SELECT count(*) FROM search_index WHERE search_index MATCH '\"tldr\"*'"` → `0`.
- [ ] **Step 6: Commit** `fix(search): rebuild index from prose (migration 0005)`.

---

### Task 3: Prune old `api_burst` windows from the cron

**Files:**
- Modify: `src/infrastructure/api.ts` (next to `allowBurst`, line 58)
- Modify: `src/pipeline/run.ts:571-608` (`runScheduled`)
- Test: `tests/api-v1.test.ts` (function), `tests/pipeline.test.ts` (cron wiring, near line 824)

**Interfaces:**
- Produces: `export const BURST_RETENTION_MS = 24 * 60 * 60 * 1000;` and `export async function pruneBurstWindows(db: D1Database, before: string): Promise<number>` running `DELETE FROM api_burst WHERE window_start < ?`, returning `meta.changes ?? 0`. String comparison is valid because `windowStart()` (`src/web/lib/api-auth.ts:48`) always emits `toISOString()` format.
- `runScheduled` calls `pruneBurstWindows(env.DB, new Date(now.getTime() - BURST_RETENTION_MS).toISOString())` **after** the job-dispatch loop, wrapped in try/catch that logs `{ level: "error", service: "understory-pipeline", message }` in the same JSON shape as line 598.

- [ ] **Step 1: Failing tests**
- `api-v1.test.ts`: insert an org (follow the file's existing org/key setup), plus `api_burst` rows at `2026-10-18T00:00:00.000Z`, `2026-10-19T23:59:00.000Z` and `2026-10-20T00:00:00.000Z`; `pruneBurstWindows(db, "2026-10-19T00:00:00.000Z")` returns `1`, and the remaining rows are the latter two.
- `pipeline.test.ts`: seed an org plus one old and one current burst row; `runScheduled(env, now)` deletes only the old one.
- `pipeline.test.ts`: with a ready job and `api_burst` dropped (`store.sqlite.exec("DROP TABLE api_burst")`), `runScheduled` still sends the `{ kind: "job" }` message and does not throw.
- [ ] **Step 2: Run, expect FAIL.** `npx vitest run tests/api-v1.test.ts tests/pipeline.test.ts`
- [ ] **Step 3: Implement** as described in Interfaces.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `fix(api): prune expired burst windows in the pipeline cron`.

---

### Task 4: Security headers on `/health`

**Files:**
- Modify: `src/web/index.ts` (move the `app.get("/health", ...)` block at lines 44-56 to just after the headers middleware ending at line 81)
- Test: `tests/security.test.ts`

- [ ] **Step 1: Failing test**: `GET https://example.com/health` with the file's existing sqlite-backed `env` returns 200, and `content-security-policy` and `x-content-type-options: nosniff` are set.
- [ ] **Step 2: Run, expect FAIL.** `npx vitest run tests/security.test.ts`
- [ ] **Step 3: Move the route.** It must stay above the admin/`jsxRenderer` middleware so `/health` still skips `getSiteState`. Placing it right after line 81 satisfies both.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `fix(web): apply security headers to /health`.

---

### Task 5: Final verification

- [ ] `npm run check` → typecheck clean, all tests pass (509 existing + new).
- [ ] `npm run build` → both Worker dry runs succeed.
- [ ] `npm audit` → 0 vulnerabilities.
- [ ] `but status` → only this branch's commits; `.plan/optimize.md` and branch `g0` untouched.

## Owner Actions (not done by the executor)

1. Before deploying, check how much backlog the first prune will delete (read-only): `npx wrangler d1 execute understory --remote --config wrangler.jsonc --command "SELECT count(*) FROM api_burst"`. If it is very large (≫100k), prune in batches by hand first.
2. Deploy order: merge, let web and pipeline deploy, then run `npm run db:migrate:remote` to apply 0005. Either order is safe: both the code and the migration write prose-only rows.
3. Spot-check production search: `/search?q=tldr` should return nothing.
