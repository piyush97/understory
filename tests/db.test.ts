import { afterEach, describe, expect, it, vi } from "vitest";
import { pruneBurstWindows } from "../src/infrastructure/api";
import {
  approveRevision, claimJob, completeJob, createJob, deferJob, enqueueArticleRegenerate,
  failExhaustedAttempts, failJob, getAdjacentArticles, getFeedLead, getPipelineStatus, getSiteState,
  insertArticle, listAllPublished, listFeedPage, listPublishedIndex, listRecentPublishedContent,
  insertRevision, listRecentSkippedArticles, listRecentSourceArticles, listReadyJobs,
  listRelatedArticles, listTopics, reconcileStaleBudgetReservations, rejectRevision, renewJobLease,
  requeueDuplicates, rescueSkippedArticle, retryAdminJob, saveSnapshot, searchArticlePage,
  setArticleStatus, setSourceStatus,
} from "../src/infrastructure/db";
import { articleInput, seed, seedPublished, seedRevision, sqliteDb } from "./helpers/sqlite";

const databases: ReturnType<typeof sqliteDb>[] = [];
function setup() { const db = sqliteDb(); databases.push(db); seed(db); return db; }
afterEach(() => { vi.useRealTimers(); for (const db of databases.splice(0)) db.sqlite.close(); });
async function lease(db: ReturnType<typeof sqliteDb>) {
  await createJob(db.db, { id: "job", kind: "generate", articleId: "article", idempotencyKey: "generate:snapshot" });
  return (await claimJob(db.db, "job", "worker"))!;
}

function capturePrepare(db: ReturnType<typeof sqliteDb>): string[] {
  const seen: string[] = [];
  const real = (db.db as { prepare: (sql: string) => unknown }).prepare;
  (db.db as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
    seen.push(sql);
    return real.call(db.db, sql);
  };
  return seen;
}

function queryPlan(db: ReturnType<typeof sqliteDb>, sql: string): string {
  const placeholders = (sql.match(/\?/g) ?? []).length;
  const rows = db.sqlite
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...Array(placeholders).fill("x")) as Array<{ detail: string }>;
  return rows.map((row) => row.detail).join(" | ");
}

describe("pipeline status", () => {
  it("returns zero counts and an empty budget for a fresh UTC day", async () => {
    const db = setup();
    db.sqlite.exec("INSERT INTO ai_budget (day, used_neurons, reserved_neurons) VALUES ('2026-11-03', 7000, 500)");
    expect(await getPipelineStatus(db.db, new Date("2026-11-03T23:30:00-02:00"))).toEqual({
      day: "2026-11-04", jobs: { pending: 0, running: 0, deferred: 0, failed: 0 },
      usedNeurons: 0, reservedNeurons: 0, recent: [],
    });
  });

  it("counts real jobs, bounds and orders recent problems, and never returns raw errors", async () => {
    const db = setup();
    for (let index = 0; index < 14; index++) {
      const id = `failed-${String(index).padStart(2, "0")}`;
      await createJob(db.db, { id, kind: "generate", articleId: "article", idempotencyKey: id });
    }
    db.sqlite.exec("UPDATE jobs SET state = 'failed', updated_at = '2026-11-04T01:00:00.000Z', last_error = 'Validation rejected: Bearer secret-token'");
    for (const state of ["pending", "running", "deferred", "done"]) {
      await createJob(db.db, { id: state, kind: "extract", articleId: "article", idempotencyKey: state });
      db.sqlite.prepare("UPDATE jobs SET state = ?, updated_at = '2026-11-04T02:00:00.000Z', last_error = 'budget: private-data' WHERE id = ?")
        .run(state, state);
    }
    db.sqlite.exec("INSERT INTO ai_budget (day, used_neurons, reserved_neurons) VALUES ('2026-11-04', 6000, 500)");
    const status = await getPipelineStatus(db.db, new Date("2026-11-04T03:00:00.000Z"));
    expect(status.jobs).toEqual({ pending: 1, running: 1, deferred: 1, failed: 14 });
    expect(status).toMatchObject({ day: "2026-11-04", usedNeurons: 6000, reservedNeurons: 500 });
    expect(status.recent).toHaveLength(10);
    expect(status.recent.slice(0, 3).map((job) => job.id)).toEqual(["deferred", "failed-13", "failed-12"]);
    expect(status.recent[0]).toMatchObject({ reason: "AI budget exhausted", articleTitle: "Test article" });
    expect(status.recent[1]?.reason).toBe("Validation failed");
    expect(JSON.stringify(status)).not.toMatch(/secret-token|private-data|last_error|payload_json/);
  });

  it("uses a generic safe category for unknown errors", async () => {
    const db = setup();
    await createJob(db.db, { id: "unknown", kind: "generate", articleId: "article", idempotencyKey: "unknown" });
    db.sqlite.exec("UPDATE jobs SET state = 'failed', last_error = 'https://user:password@example.com/?token=hidden'");
    const status = await getPipelineStatus(db.db);
    expect(status.recent[0]?.reason).toBe("Processing error");
    expect(JSON.stringify(status)).not.toMatch(/password|hidden/);
  });
});

describe("job leases", () => {
  it("does not claim pending jobs before next_run_at, including deferred retries", async () => {
    const db = setup(); const job = await lease(db);
    await deferJob(db.db, job, new Date(Date.now() + 86_400_000).toISOString(), "budget");
    expect(await claimJob(db.db, "job", "duplicate")).toBeNull();
    expect(db.sqlite.prepare("SELECT attempts FROM jobs").get()?.attempts).toBe(0);
  });
  it("recovers expired running jobs even when next_run_at is in the future", async () => {
    const db = setup(); await lease(db);
    db.sqlite.exec("UPDATE jobs SET lease_expires_at = '2000-01-01', next_run_at = '2099-01-01'");
    expect((await claimJob(db.db, "job", "replacement"))?.leaseToken).toBe("replacement");
  });
  it.each(["expired", "replaced"])("fences revision, snapshot and article writes from %s workers", async (mode) => {
    const db = setup(); const job = await lease(db);
    db.sqlite.exec("UPDATE jobs SET lease_expires_at = '2000-01-01'");
    if (mode === "replaced") await claimJob(db.db, "job", "replacement");
    await setArticleStatus(db.db, "article", "failed", "stale worker", job);
    expect(await insertRevision(db.db, { id: "stale", articleId: "article", snapshotId: "snapshot", contentJson: "{}", provenanceJson: "{}", modelId: "model", promptVersion: "prompt", schemaVersion: "schema" }, job)).toBe(false);
    await saveSnapshot(db.db, { id: "stale-snapshot", articleId: "article", sourceHash: "new", blocksJson: "[]", wordCount: 300, extractorVersion: "test", fetchedAt: new Date().toISOString(), finalUrl: "https://example.com/post", httpStatus: 200 }, job);
    expect(db.sqlite.prepare("SELECT status FROM articles").get()?.status).toBe("generating");
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM article_snapshots").get()?.n).toBe(1);
  });
  it("never demotes a published article, even with a current lease", async () => {
    const db = setup(); const job = await lease(db);
    db.sqlite.exec("UPDATE articles SET status = 'published', published_revision_id = 'published'");
    await setArticleStatus(db.db, "article", "failed", "stale failure", job);
    expect(db.sqlite.prepare("SELECT status FROM articles").get()?.status).toBe("published");
  });
  it("does not enqueue downstream work or renew an expired lease", async () => {
    const db = setup(); const job = await lease(db);
    db.sqlite.exec("UPDATE jobs SET lease_expires_at = '2000-01-01'");
    expect(await renewJobLease(db.db, job)).toBe(false);
    await createJob(db.db, { id: "downstream", kind: "generate", articleId: "article", idempotencyKey: "downstream" }, job);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs").get()?.n).toBe(1);
  });
  it("checks lease expiry using database time, not a stale worker clock", async () => {
    const db = setup(); const job = await lease(db);
    db.sqlite.exec("UPDATE jobs SET lease_expires_at = '2000-01-01'");
    vi.useFakeTimers(); vi.setSystemTime(new Date("1999-01-01"));
    expect(await renewJobLease(db.db, job)).toBe(false);
    await setArticleStatus(db.db, "article", "failed", "late", job);
    await completeJob(db.db, job.id, job.leaseToken!);
    expect(db.sqlite.prepare("SELECT status FROM articles").get()?.status).toBe("generating");
    expect(db.sqlite.prepare("SELECT state FROM jobs").get()?.state).toBe("running");
  });
  it("cannot mark an article for review after its draft was rejected", async () => {
    const db = setup(); const job = await lease(db); seedRevision(db);
    await rejectRevision(db.db, "revision", "reviewer", "No");
    await setArticleStatus(db.db, "article", "review", null, job);
    expect(db.sqlite.prepare("SELECT status FROM articles").get()?.status).not.toBe("review");
  });
  it.each(["complete", "fail", "defer"])("does not %s a job after lease expiry", async (action) => {
    const db = setup(); const job = await lease(db);
    db.sqlite.exec("UPDATE jobs SET lease_expires_at = '2000-01-01'");
    if (action === "complete") await completeJob(db.db, job.id, job.leaseToken!);
    if (action === "fail") await failJob(db.db, job, "error");
    if (action === "defer") await deferJob(db.db, job, "2099-01-01", "budget");
    expect(db.sqlite.prepare("SELECT state FROM jobs").get()?.state).toBe("running");
  });
});

describe("selection persistence", () => {
  it("writes selection fields only through a live lease", async () => {
    const db = setup();
    const job = await lease(db);

    expect(await setArticleStatus(db.db, "article", "generating", null, job, {
      score: 62,
      reason: "1200 words (+10)",
      duplicateOf: null,
    })).toBe(true);
    expect(db.sqlite.prepare(
      "SELECT status, selection_score, selection_reason, duplicate_of FROM articles",
    ).get()).toMatchObject({
      status: "generating",
      selection_score: 62,
      selection_reason: "1200 words (+10)",
      duplicate_of: null,
    });

    db.sqlite.exec("UPDATE jobs SET lease_expires_at = '2000-01-01'");
    expect(await setArticleStatus(db.db, "article", "skipped", "stale", job, {
      score: 99,
      reason: "stale",
      duplicateOf: "other",
    })).toBe(false);
    expect(db.sqlite.prepare("SELECT status, selection_score FROM articles").get()).toMatchObject({
      status: "generating",
      selection_score: 62,
    });
  });

  it("returns viable same-source articles inside the duplicate window, excluding the current article", async () => {
    const db = setup();
    db.sqlite.prepare(
      "INSERT INTO sources (id, name, site_url, host) VALUES ('other-source', 'Other', 'https://other.example', 'other.example')",
    ).run();
    seedPublished(db, { id: "recent", originalTitle: "Vercel AI SDK 5", publishedAt: "2026-10-28T00:00:00.000Z" });
    seedPublished(db, { id: "old", originalTitle: "Old post", publishedAt: "2026-09-01T00:00:00.000Z" });
    seedPublished(db, { id: "other", originalTitle: "Other source", publishedAt: "2026-10-28T00:00:00.000Z", sourceId: "other-source" });

    const rows = await listRecentSourceArticles(
      db.db,
      "source",
      "article",
      "2026-10-15T00:00:00.000Z",
    );
    expect(rows.map((row) => row.id)).toEqual(["recent"]);
  });
});

describe("recently skipped articles", () => {
  it("lists the most recently skipped articles first", async () => {
    const db = setup();
    db.sqlite.exec(`
      INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, selection_score, selection_reason, updated_at)
      VALUES
        ('skip-old', 'source', 'https://example.com/skip-old', 'Old skip', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z', 'skip-old', 'skipped', 10, 'thin', '2026-10-01T00:00:00.000Z'),
        ('skip-new', 'source', 'https://example.com/skip-new', 'New skip', '2026-10-02T00:00:00.000Z', '2026-10-02T00:00:00.000Z', 'skip-new', 'skipped', 30, 'release', '2026-10-02T00:00:00.000Z');
    `);

    expect(await listRecentSkippedArticles(db.db, 1)).toEqual([{
      id: "skip-new",
      originalTitle: "New skip",
      canonicalUrl: "https://example.com/skip-new",
      sourceName: "Source",
      selectionScore: 30,
      selectionReason: "release",
      skippedAt: "2026-10-02T00:00:00.000Z",
    }]);
  });

  it("excludes other statuses and breaks updated-at ties by descending id", async () => {
    const db = setup();
    const insert = db.sqlite.prepare(`
      INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, updated_at)
      VALUES (?, 'source', ?, ?, '2026-10-01', '2026-10-01', ?, ?, ?)
    `);
    for (const status of ["discovered", "extracting", "generating", "review", "published", "failed"]) {
      insert.run(status, `https://example.com/${status}`, status, status, status, "2026-10-03T00:00:00.000Z");
    }
    insert.run("skip-a", "https://example.com/skip-a", "A", "skip-a", "skipped", "2026-10-02T00:00:00.000Z");
    insert.run("skip-z", "https://example.com/skip-z", "Z", "skip-z", "skipped", "2026-10-02T00:00:00.000Z");
    insert.run("skip-old", "https://example.com/skip-old", "Old", "skip-old", "skipped", "2026-10-01T00:00:00.000Z");

    const rows = await listRecentSkippedArticles(db.db);
    expect(rows.map((row) => row.id)).toEqual(["skip-z", "skip-a", "skip-old"]);
    expect(rows[0]?.selectionReason).toBeNull();
  });

  it.each([
    { limit: undefined, count: 20 },
    { limit: -5, count: 1 },
    { limit: 0, count: 1 },
    { limit: 1, count: 1 },
    { limit: 25, count: 25 },
    { limit: 100, count: 100 },
    { limit: 200, count: 100 },
  ])("defaults to 20 and clamps limit $limit to $count rows", async ({ limit, count }) => {
    const db = setup();
    const insert = db.sqlite.prepare(`
      INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, updated_at)
      VALUES (?, 'source', ?, 'Skipped', '2026-10-01', '2026-10-01', ?, 'skipped', '2026-10-02T00:00:00.000Z')
    `);
    for (let i = 0; i < 105; i++) {
      const id = `skip-${String(i).padStart(3, "0")}`;
      insert.run(id, `https://example.com/${id}`, id);
    }

    expect(await listRecentSkippedArticles(db.db, limit)).toHaveLength(count);
  });

  it("returns an empty list when no articles are skipped", async () => {
    const db = setup();
    expect(await listRecentSkippedArticles(db.db)).toEqual([]);
  });
});

describe("feed lead", () => {
  it("leads with the highest-scoring recent published article", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-29T12:00:00.000Z"));
    const db = setup();
    seedPublished(db, { id: "new-low", publishedAt: "2026-10-29T10:00:00.000Z", selectionScore: 20 });
    seedPublished(db, { id: "old-high", publishedAt: "2026-10-20T10:00:00.000Z", selectionScore: 80 });
    seedPublished(db, { id: "ancient", publishedAt: "2026-09-01T10:00:00.000Z", selectionScore: 100 });

    expect((await getFeedLead(db.db))?.id).toBe("old-high");
  });

  it("falls back to the newest published article when the window is empty", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-29T12:00:00.000Z"));
    const db = setup();
    seedPublished(db, { id: "older", publishedAt: "2026-09-01T10:00:00.000Z", selectionScore: 100 });
    seedPublished(db, { id: "newer", publishedAt: "2026-09-02T10:00:00.000Z", selectionScore: 0 });

    expect((await getFeedLead(db.db))?.id).toBe("newer");
  });

  it("breaks lead score ties by newest", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-29T12:00:00.000Z"));
    const db = setup();
    seedPublished(db, { id: "tie-old", publishedAt: "2026-10-27T10:00:00.000Z", selectionScore: 60 });
    seedPublished(db, { id: "tie-new", publishedAt: "2026-10-28T10:00:00.000Z", selectionScore: 60 });

    expect((await getFeedLead(db.db))?.id).toBe("tie-new");
  });

  it.each([
    ["recent", "2026-10-28T10:00:00.000Z"],
    ["fallback", "2026-09-02T10:00:00.000Z"],
  ])("breaks %s lead timestamp ties by descending id", async (_path, publishedAt) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-29T12:00:00.000Z"));
    const db = setup();
    seedPublished(db, { id: "tie-a", publishedAt, selectionScore: 60 });
    seedPublished(db, { id: "tie-z", publishedAt, selectionScore: 60 });

    expect((await getFeedLead(db.db))?.id).toBe("tie-z");
  });

  it("excludes duplicates from the recent lead", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-29T12:00:00.000Z"));
    const db = setup();
    seedPublished(db, { id: "original", publishedAt: "2026-10-28T10:00:00.000Z", selectionScore: 20 });
    seedPublished(db, { id: "duplicate", publishedAt: "2026-10-28T11:00:00.000Z", selectionScore: 100, duplicateOf: "original" });

    expect((await getFeedLead(db.db))?.id).toBe("original");
  });

  it("falls back to the latest published duplicate regardless of score", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-29T12:00:00.000Z"));
    const db = setup();
    seedPublished(db, { id: "original", publishedAt: "2026-09-02T10:00:00.000Z", selectionScore: 100 });
    seedPublished(db, { id: "duplicate", publishedAt: "2026-09-02T11:00:00.000Z", selectionScore: 0, duplicateOf: "original" });

    expect((await getFeedLead(db.db))?.id).toBe("duplicate");
  });

  it("includes the exact 14-day boundary but excludes older high scores", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-29T12:00:00.000Z"));
    const db = setup();
    seedPublished(db, { id: "boundary", publishedAt: "2026-10-15T12:00:00.000Z", selectionScore: 80 });
    seedPublished(db, { id: "outside", publishedAt: "2026-10-15T11:59:59.999Z", selectionScore: 100 });
    seedPublished(db, { id: "recent", publishedAt: "2026-10-29T10:00:00.000Z", selectionScore: 20 });

    expect((await getFeedLead(db.db))?.id).toBe("boundary");
  });

  it("returns null when no articles are published", async () => {
    const db = setup();

    expect(await getFeedLead(db.db)).toBeNull();
  });

  it("falls back to a published duplicate when no recent nonduplicate exists", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-29T12:00:00.000Z"));
    const db = setup();
    seedPublished(db, { id: "duplicate", publishedAt: "2026-10-28T10:00:00.000Z", selectionScore: 100, duplicateOf: "article" });

    expect((await getFeedLead(db.db))?.id).toBe("duplicate");
  });
});

describe("discovery persistence", () => {
  it("rolls back article insertion when the initial job cannot be written", async () => {
    const db = setup(); db.sqlite.exec("DELETE FROM article_snapshots; DELETE FROM articles");
    db.failOn("INSERT INTO jobs");
    await expect(insertArticle(db.db, articleInput)).rejects.toThrow("injected write failure");
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM articles").get()?.n).toBe(0);
  });
  it("retries article creation idempotently with exactly one initial job", async () => {
    const db = setup(); db.sqlite.exec("DELETE FROM article_snapshots; DELETE FROM articles");
    await Promise.all([insertArticle(db.db, articleInput), insertArticle(db.db, articleInput)]);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM articles").get()?.n).toBe(1);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs").get()?.n).toBe(1);
  });
});

describe("duplicate requeue", () => {
  it.each(["failed", "skipped"])("requeues skipped duplicates exactly once when their survivor is retired as %s", async (status) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-29T12:00:00.000Z"));
    const db = setup();
    db.sqlite.prepare("UPDATE articles SET status = ? WHERE id = 'article'").run(status);
    db.sqlite.exec(`
      INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, selection_score, selection_reason, duplicate_of, last_error)
      VALUES ('dup', 'source', 'https://example.com/dup', 'Widget now available', '2026-10-28T00:00:00.000Z', '2026-10-28T00:00:00.000Z', 'dup', 'skipped', 20, 'duplicate of article', 'article', 'duplicate');
      INSERT INTO jobs (id, kind, article_id, payload_json, state, attempts, idempotency_key, next_run_at, lease_token, lease_expires_at, last_error)
      VALUES ('job_extract_dup', 'extract', 'dup', '{}', 'done', 1, 'extract:dup', '2099-01-01', 'old-worker', '2099-01-01', 'old error');
    `);

    expect(await requeueDuplicates(db.db, "article")).toBe(1);
    expect(db.sqlite.prepare(
      "SELECT status, selection_score, selection_reason, duplicate_of, last_error, updated_at FROM articles WHERE id = 'dup'",
    ).get()).toMatchObject({
      status: "discovered", selection_score: 20, selection_reason: null, duplicate_of: null,
      last_error: null, updated_at: "2026-10-29T12:00:00.000Z",
    });
    expect(db.sqlite.prepare(
      "SELECT state, attempts, lease_token, lease_expires_at, next_run_at, last_error, updated_at FROM jobs WHERE id = 'job_extract_dup'",
    ).get()).toMatchObject({
      state: "pending", attempts: 0, lease_token: null, lease_expires_at: null, last_error: null,
      next_run_at: "2026-10-29T12:00:00.000Z", updated_at: "2026-10-29T12:00:00.000Z",
    });

    expect(await requeueDuplicates(db.db, "article")).toBe(0);
    expect(db.sqlite.prepare(
      "SELECT COUNT(*) AS n FROM jobs WHERE kind = 'extract' AND article_id = 'dup'",
    ).get()?.n).toBe(1);
  });

  it("creates missing extract jobs and counts every successful transition", async () => {
    const db = setup();
    db.sqlite.exec(`
      UPDATE articles SET status = 'failed' WHERE id = 'article';
      INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, duplicate_of)
      VALUES ('dup', 'source', 'https://example.com/dup', 'Duplicate', '2026-10-28', '2026-10-28', 'dup', 'skipped', 'article'),
             ('dup2', 'source', 'https://example.com/dup2', 'Duplicate 2', '2026-10-28', '2026-10-28', 'dup2', 'skipped', 'article');
    `);
    expect(await requeueDuplicates(db.db, "article")).toBe(2);
    expect(db.sqlite.prepare(
      "SELECT id, kind, article_id, payload_json, idempotency_key, state, attempts FROM jobs ORDER BY id",
    ).all()).toEqual([
      { id: "job_extract_dup", kind: "extract", article_id: "dup", payload_json: "{}", idempotency_key: "extract:dup", state: "pending", attempts: 0 },
      { id: "job_extract_dup2", kind: "extract", article_id: "dup2", payload_json: "{}", idempotency_key: "extract:dup2", state: "pending", attempts: 0 },
    ]);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM articles WHERE status = 'discovered' AND duplicate_of IS NULL").get()?.n).toBe(2);
  });

  it("leaves unrelated skipped articles and non-skipped duplicates alone", async () => {
    const db = setup();
    db.sqlite.exec(`
      UPDATE articles SET status = 'failed' WHERE id = 'article';
      INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, duplicate_of)
      VALUES ('unrelated', 'source', 'https://example.com/unrelated', 'Unrelated', '2026-10-28', '2026-10-28', 'unrelated', 'skipped', NULL),
             ('other', 'source', 'https://example.com/other', 'Other survivor', '2026-10-28', '2026-10-28', 'other', 'skipped', 'another-survivor'),
             ('failed', 'source', 'https://example.com/failed', 'Failed', '2026-10-28', '2026-10-28', 'failed', 'failed', 'article'),
             ('published', 'source', 'https://example.com/published', 'Published', '2026-10-28', '2026-10-28', 'published', 'published', 'article');
    `);
    const before = db.sqlite.prepare("SELECT * FROM articles ORDER BY id").all();
    expect(await requeueDuplicates(db.db, "article")).toBe(0);
    expect(db.sqlite.prepare("SELECT * FROM articles ORDER BY id").all()).toEqual(before);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs").get()?.n).toBe(0);
  });

  it("does not reset a job reclaimed after an overlapping requeue wins", async () => {
    const db = setup();
    await insertArticle(db.db, { ...articleInput, id: "dup", canonicalUrl: "https://example.com/dup", slug: "dup" });
    db.sqlite.exec("UPDATE articles SET status = 'failed' WHERE id = 'article'; UPDATE articles SET status = 'skipped', duplicate_of = 'article' WHERE id = 'dup'; UPDATE jobs SET state = 'done'");
    db.beforeBatch(async () => {
      expect(await requeueDuplicates(db.db, "article")).toBe(1);
      expect((await claimJob(db.db, "job_extract_dup", "winner"))?.leaseToken).toBe("winner");
    });
    expect(await requeueDuplicates(db.db, "article")).toBe(0);
    expect(db.sqlite.prepare("SELECT state, attempts, lease_token FROM jobs WHERE id = 'job_extract_dup'").get()).toMatchObject({
      state: "running", attempts: 1, lease_token: "winner",
    });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs WHERE idempotency_key = 'extract:dup'").get()?.n).toBe(1);
  });

  it("does not reset a reclaimed job when an overlapping rejection wins", async () => {
    const db = setup();
    seedRevision(db);
    await insertArticle(db.db, { ...articleInput, id: "dup", canonicalUrl: "https://example.com/dup", slug: "dup" });
    db.sqlite.exec("UPDATE articles SET status = 'review' WHERE id = 'article'; UPDATE articles SET status = 'skipped', duplicate_of = 'article' WHERE id = 'dup'; UPDATE jobs SET state = 'done'");
    db.beforeBatch(async () => {
      expect(await rejectRevision(db.db, "revision", "winner", "No")).toBe(true);
      expect((await claimJob(db.db, "job_extract_dup", "winner"))?.leaseToken).toBe("winner");
    });
    expect(await rejectRevision(db.db, "revision", "loser", "No")).toBe(false);
    expect(db.sqlite.prepare("SELECT state, attempts, lease_token FROM jobs WHERE id = 'job_extract_dup'").get()).toMatchObject({ state: "running", attempts: 1, lease_token: "winner" });
    expect(db.sqlite.prepare("SELECT status, duplicate_of FROM articles WHERE id = 'dup'").get()).toMatchObject({ status: "discovered", duplicate_of: null });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM reviews").get()?.n).toBe(1);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs WHERE idempotency_key = 'extract:dup'").get()?.n).toBe(1);
  });

  it.each(["advanced", "relinked"])("does not create a job for a candidate %s before the batch", async (mode) => {
    const db = setup();
    db.sqlite.exec(`
      UPDATE articles SET status = 'failed' WHERE id = 'article';
      INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, duplicate_of)
      VALUES ('dup', 'source', 'https://example.com/dup', 'Duplicate', '2026-10-28', '2026-10-28', 'dup', 'skipped', 'article');
    `);
    db.beforeBatch(() => {
      db.sqlite.exec(mode === "advanced"
        ? "UPDATE articles SET status = 'generating' WHERE id = 'dup'"
        : "UPDATE articles SET duplicate_of = 'another-survivor' WHERE id = 'dup'");
    });
    expect(await requeueDuplicates(db.db, "article")).toBe(0);
    expect(db.sqlite.prepare("SELECT status, duplicate_of FROM articles WHERE id = 'dup'").get()).toMatchObject({
      status: mode === "advanced" ? "generating" : "skipped",
      duplicate_of: mode === "advanced" ? "article" : "another-survivor",
    });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs").get()?.n).toBe(0);
  });

  it("rolls back the article transition if the extract job upsert fails", async () => {
    const db = setup();
    await insertArticle(db.db, { ...articleInput, id: "dup", canonicalUrl: "https://example.com/dup", slug: "dup" });
    db.sqlite.exec("UPDATE articles SET status = 'failed' WHERE id = 'article'; UPDATE articles SET status = 'skipped', duplicate_of = 'article', selection_score = 20, selection_reason = 'duplicate', last_error = 'old error' WHERE id = 'dup'; UPDATE jobs SET state = 'done'");
    db.failOn("INSERT INTO jobs");
    await expect(requeueDuplicates(db.db, "article")).rejects.toThrow("injected write failure");
    expect(db.sqlite.prepare("SELECT status, duplicate_of, selection_score, selection_reason, last_error FROM articles WHERE id = 'dup'").get()).toMatchObject({
      status: "skipped", duplicate_of: "article", selection_score: 20, selection_reason: "duplicate", last_error: "old error",
    });
    expect(db.sqlite.prepare("SELECT state FROM jobs WHERE id = 'job_extract_dup'").get()?.state).toBe("done");
  });

  it("requeues skipped duplicates when a draft is rejected", async () => {
    const db = setup();
    seedRevision(db);
    await insertArticle(db.db, { ...articleInput, id: "dup", canonicalUrl: "https://example.com/dup", slug: "dup" });
    db.sqlite.exec("UPDATE articles SET status = 'review' WHERE id = 'article'; UPDATE articles SET status = 'skipped', duplicate_of = 'article' WHERE id = 'dup'; UPDATE jobs SET state = 'done', attempts = 1");

    expect(await rejectRevision(db.db, "revision", "reviewer", "No")).toBe(true);
    expect(db.sqlite.prepare("SELECT status FROM articles WHERE id = 'article'").get()?.status).toBe("failed");
    expect(db.sqlite.prepare("SELECT status, duplicate_of FROM articles WHERE id = 'dup'").get()).toMatchObject({ status: "discovered", duplicate_of: null });
    expect(db.sqlite.prepare("SELECT state FROM jobs WHERE id = 'job_extract_dup'").get()?.state).toBe("pending");
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs WHERE idempotency_key = 'extract:dup'").get()?.n).toBe(1);
  });

  it.each(["missing", "rejected", "published"])("does not requeue after rejecting a %s revision is a no-op", async (status) => {
    const db = setup();
    if (status !== "missing") seedRevision(db, status);
    await insertArticle(db.db, { ...articleInput, id: "dup", canonicalUrl: "https://example.com/dup", slug: "dup" });
    db.sqlite.exec("UPDATE articles SET status = 'failed' WHERE id = 'article'; UPDATE articles SET status = 'skipped', duplicate_of = 'article' WHERE id = 'dup'; UPDATE jobs SET state = 'done', attempts = 1");
    expect(await rejectRevision(db.db, "revision", "reviewer", "No")).toBe(false);
    expect(db.sqlite.prepare("SELECT status, duplicate_of FROM articles WHERE id = 'dup'").get()).toMatchObject({ status: "skipped", duplicate_of: "article" });
    expect(db.sqlite.prepare("SELECT state, attempts FROM jobs WHERE id = 'job_extract_dup'").get()).toMatchObject({ state: "done", attempts: 1 });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM reviews").get()?.n).toBe(0);
  });

  it("does not requeue when approval wins the race against rejection", async () => {
    const db = setup();
    seedRevision(db);
    db.sqlite.exec(`
      INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, duplicate_of)
      VALUES ('dup', 'source', 'https://example.com/dup', 'Duplicate', '2026-10-28', '2026-10-28', 'dup', 'skipped', 'article');
    `);
    db.beforeBatch(async () => { expect(await approveRevision(db.db, "revision", "winner", null)).not.toBeNull(); });
    expect(await rejectRevision(db.db, "revision", "loser", "No")).toBe(false);
    expect(db.sqlite.prepare("SELECT status FROM articles WHERE id = 'article'").get()?.status).toBe("published");
    expect(db.sqlite.prepare("SELECT status, duplicate_of FROM articles WHERE id = 'dup'").get()).toMatchObject({ status: "skipped", duplicate_of: "article" });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs").get()?.n).toBe(0);
  });

  it("does not requeue after rejecting a new draft of a still-published article", async () => {
    const db = setup();
    seedPublished(db, { id: "live", publishedAt: "2026-10-28T00:00:00.000Z" });
    db.sqlite.exec(`
      INSERT INTO explanation_revisions (id, article_id, snapshot_id, status, content_json, provenance_json, model_id, prompt_version, schema_version)
      SELECT 'new-draft', article_id, snapshot_id, 'draft', content_json, provenance_json, model_id, 'new-prompt', schema_version
      FROM explanation_revisions WHERE id = 'revision_live';
      INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, duplicate_of)
      VALUES ('dup', 'source', 'https://example.com/dup', 'Duplicate', '2026-10-28', '2026-10-28', 'dup', 'skipped', 'live');
    `);
    expect(await rejectRevision(db.db, "new-draft", "reviewer", "No")).toBe(true);
    expect(db.sqlite.prepare("SELECT status, published_revision_id FROM articles WHERE id = 'live'").get()).toMatchObject({ status: "published", published_revision_id: "revision_live" });
    expect(db.sqlite.prepare("SELECT status, duplicate_of FROM articles WHERE id = 'dup'").get()).toMatchObject({ status: "skipped", duplicate_of: "live" });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs").get()?.n).toBe(0);
  });

  it.each(["helper", "rejection"])("recovers every one of 51 skipped duplicates through %s", async (path) => {
    const db = setup();
    seedRevision(db);
    db.sqlite.prepare("UPDATE articles SET status = ? WHERE id = 'article'").run(path === "helper" ? "failed" : "review");
    db.sqlite.exec(`
      WITH RECURSIVE duplicates(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM duplicates WHERE n < 51)
      INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, selection_score, duplicate_of)
      SELECT 'dup_' || n, 'source', 'https://example.com/dup_' || n, 'Duplicate', '2026-10-28', '2026-10-28', 'dup_' || n, 'skipped', 20, 'article'
      FROM duplicates;
    `);
    if (path === "helper") {
      db.sqlite.exec("UPDATE explanation_revisions SET status = 'rejected'");
      expect(await requeueDuplicates(db.db, "article")).toBe(51);
    } else {
      expect(await rejectRevision(db.db, "revision", "reviewer", "No")).toBe(true);
      expect(await rejectRevision(db.db, "revision", "reviewer", "No")).toBe(false);
      expect(db.sqlite.prepare("SELECT status FROM articles WHERE id = 'article'").get()?.status).toBe("failed");
    }
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM articles WHERE status = 'skipped' AND duplicate_of = 'article'").get()?.n).toBe(0);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM articles WHERE status = 'discovered' AND duplicate_of IS NULL AND selection_score = 20").get()?.n).toBe(51);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'extract' AND state = 'pending' AND attempts = 0").get()?.n).toBe(51);
    expect(await requeueDuplicates(db.db, "article")).toBe(0);
  });

  it("rolls rejection back on requeue failure so a retry recovers its duplicates", async () => {
    const db = setup();
    seedRevision(db);
    await insertArticle(db.db, { ...articleInput, id: "dup", canonicalUrl: "https://example.com/dup", slug: "dup" });
    db.sqlite.exec("UPDATE articles SET status = 'review' WHERE id = 'article'; UPDATE articles SET status = 'skipped', duplicate_of = 'article' WHERE id = 'dup'; UPDATE jobs SET state = 'done', attempts = 1");
    db.failOn("INSERT INTO jobs");
    await expect(rejectRevision(db.db, "revision", "reviewer", "No")).rejects.toThrow("injected write failure");
    expect(db.sqlite.prepare("SELECT status FROM explanation_revisions WHERE id = 'revision'").get()?.status).toBe("draft");
    expect(db.sqlite.prepare("SELECT status FROM articles WHERE id = 'article'").get()?.status).toBe("review");
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM reviews").get()?.n).toBe(0);
    expect(db.sqlite.prepare("SELECT status, duplicate_of FROM articles WHERE id = 'dup'").get()).toMatchObject({ status: "skipped", duplicate_of: "article" });
    expect(db.sqlite.prepare("SELECT state, attempts FROM jobs WHERE id = 'job_extract_dup'").get()).toMatchObject({ state: "done", attempts: 1 });
    db.failOn();
    expect(await rejectRevision(db.db, "revision", "reviewer", "No")).toBe(true);
    expect(db.sqlite.prepare("SELECT status FROM explanation_revisions WHERE id = 'revision'").get()?.status).toBe("rejected");
    expect(db.sqlite.prepare("SELECT status FROM articles WHERE id = 'article'").get()?.status).toBe("failed");
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM reviews").get()?.n).toBe(1);
    expect(db.sqlite.prepare("SELECT status, duplicate_of FROM articles WHERE id = 'dup'").get()).toMatchObject({ status: "discovered", duplicate_of: null });
    expect(db.sqlite.prepare("SELECT state, attempts FROM jobs WHERE id = 'job_extract_dup'").get()).toMatchObject({ state: "pending", attempts: 0 });
    expect(await rejectRevision(db.db, "revision", "reviewer", "No")).toBe(false);
  });

  it.each(["helper", "rejection"])("rolls job resets back if the article reset fails through %s", async (path) => {
    const db = setup();
    if (path === "rejection") seedRevision(db);
    await insertArticle(db.db, { ...articleInput, id: "dup", canonicalUrl: "https://example.com/dup", slug: "dup" });
    db.sqlite.prepare("UPDATE articles SET status = ? WHERE id = 'article'").run(path === "helper" ? "failed" : "review");
    db.sqlite.exec("UPDATE articles SET status = 'skipped', duplicate_of = 'article', selection_reason = 'duplicate' WHERE id = 'dup'; UPDATE jobs SET state = 'done', attempts = 1");
    db.failOn("selection_reason = NULL");
    await expect(path === "helper"
      ? requeueDuplicates(db.db, "article")
      : rejectRevision(db.db, "revision", "reviewer", "No")).rejects.toThrow("injected write failure");
    expect(db.sqlite.prepare("SELECT status FROM articles WHERE id = 'article'").get()?.status).toBe(path === "helper" ? "failed" : "review");
    expect(db.sqlite.prepare("SELECT status, duplicate_of, selection_reason FROM articles WHERE id = 'dup'").get()).toMatchObject({ status: "skipped", duplicate_of: "article", selection_reason: "duplicate" });
    expect(db.sqlite.prepare("SELECT state, attempts FROM jobs WHERE id = 'job_extract_dup'").get()).toMatchObject({ state: "done", attempts: 1 });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM reviews").get()?.n).toBe(0);
    if (path === "rejection") expect(db.sqlite.prepare("SELECT status FROM explanation_revisions WHERE id = 'revision'").get()?.status).toBe("draft");
  });

  it("keeps duplicates skipped until the final viable draft is rejected", async () => {
    const db = setup();
    seedRevision(db);
    await insertArticle(db.db, { ...articleInput, id: "dup", canonicalUrl: "https://example.com/dup", slug: "dup" });
    db.sqlite.exec(`
      UPDATE articles SET status = 'review' WHERE id = 'article';
      UPDATE articles SET status = 'skipped', duplicate_of = 'article' WHERE id = 'dup';
      UPDATE jobs SET state = 'done', attempts = 1;
      INSERT INTO explanation_revisions (id, article_id, snapshot_id, status, content_json, provenance_json, model_id, prompt_version, schema_version)
      SELECT 'second-draft', article_id, snapshot_id, 'draft', content_json, provenance_json, model_id, 'second-prompt', schema_version
      FROM explanation_revisions WHERE id = 'revision';
    `);
    expect(await rejectRevision(db.db, "revision", "reviewer", "No")).toBe(true);
    expect(db.sqlite.prepare("SELECT status FROM articles WHERE id = 'article'").get()?.status).toBe("review");
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM explanation_revisions WHERE status = 'draft'").get()?.n).toBe(1);
    expect(db.sqlite.prepare("SELECT status, duplicate_of FROM articles WHERE id = 'dup'").get()).toMatchObject({ status: "skipped", duplicate_of: "article" });
    expect(db.sqlite.prepare("SELECT state, attempts FROM jobs WHERE id = 'job_extract_dup'").get()).toMatchObject({ state: "done", attempts: 1 });
    expect(await rejectRevision(db.db, "second-draft", "reviewer", "No")).toBe(true);
    expect(db.sqlite.prepare("SELECT status FROM articles WHERE id = 'article'").get()?.status).toBe("failed");
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM explanation_revisions WHERE status = 'draft'").get()?.n).toBe(0);
    expect(db.sqlite.prepare("SELECT status, duplicate_of FROM articles WHERE id = 'dup'").get()).toMatchObject({ status: "discovered", duplicate_of: null });
    expect(db.sqlite.prepare("SELECT state, attempts FROM jobs WHERE id = 'job_extract_dup'").get()).toMatchObject({ state: "pending", attempts: 0 });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs WHERE idempotency_key = 'extract:dup'").get()?.n).toBe(1);
  });

  it.each(["discovered", "extracting", "generating", "review", "published"])("does not requeue while the survivor is %s", async (status) => {
    const db = setup();
    db.sqlite.prepare("UPDATE articles SET status = ? WHERE id = 'article'").run(status);
    db.sqlite.exec(`
      INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, duplicate_of)
      VALUES ('dup', 'source', 'https://example.com/dup', 'Duplicate', '2026-10-28', '2026-10-28', 'dup', 'skipped', 'article');
    `);
    expect(await requeueDuplicates(db.db, "article")).toBe(0);
    expect(db.sqlite.prepare("SELECT status, duplicate_of FROM articles WHERE id = 'dup'").get()).toMatchObject({ status: "skipped", duplicate_of: "article" });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs").get()?.n).toBe(0);
  });

  it.each(["publication pointer", "draft", "published revision"])("does not requeue a terminal survivor with a %s", async (viable) => {
    const db = setup();
    if (viable === "publication pointer") db.sqlite.exec("UPDATE articles SET published_revision_id = 'live' WHERE id = 'article'");
    else seedRevision(db, viable === "draft" ? "draft" : "published");
    db.sqlite.exec(`
      UPDATE articles SET status = 'failed' WHERE id = 'article';
      INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, duplicate_of)
      VALUES ('dup', 'source', 'https://example.com/dup', 'Duplicate', '2026-10-28', '2026-10-28', 'dup', 'skipped', 'article');
    `);
    expect(await requeueDuplicates(db.db, "article")).toBe(0);
    expect(db.sqlite.prepare("SELECT status, duplicate_of FROM articles WHERE id = 'dup'").get()).toMatchObject({ status: "skipped", duplicate_of: "article" });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs").get()?.n).toBe(0);
  });

  it("does not requeue if the rejection transaction fails", async () => {
    const db = setup();
    seedRevision(db);
    db.sqlite.exec(`
      UPDATE articles SET status = 'review' WHERE id = 'article';
      INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, duplicate_of)
      VALUES ('dup', 'source', 'https://example.com/dup', 'Duplicate', '2026-10-28', '2026-10-28', 'dup', 'skipped', 'article');
    `);
    db.failOn("UPDATE explanation_revisions");
    await expect(rejectRevision(db.db, "revision", "reviewer", "No")).rejects.toThrow("injected write failure");
    expect(db.sqlite.prepare("SELECT status FROM articles WHERE id = 'article'").get()?.status).toBe("review");
    expect(db.sqlite.prepare("SELECT status FROM explanation_revisions WHERE id = 'revision'").get()?.status).toBe("draft");
    expect(db.sqlite.prepare("SELECT status, duplicate_of FROM articles WHERE id = 'dup'").get()).toMatchObject({ status: "skipped", duplicate_of: "article" });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM reviews").get()?.n).toBe(0);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs").get()?.n).toBe(0);
  });
});

describe("editorial transitions", () => {
  it("does not auto-publish an existing draft when a generation insert conflicts", async () => {
    const db = setup(); seedRevision(db); const job = await lease(db);
    const draft = db.sqlite.prepare("SELECT * FROM explanation_revisions WHERE id = 'revision'").get()!;
    const inserted = await insertRevision(db.db, {
      id: "revision", articleId: "article", snapshotId: "snapshot",
      contentJson: draft.content_json as string, provenanceJson: "{}",
      modelId: draft.model_id as string, promptVersion: draft.prompt_version as string,
      schemaVersion: draft.schema_version as string,
    }, job, { reviewer: "Understory automated validation" });
    expect(inserted).toBe(false);
    expect(db.sqlite.prepare("SELECT status FROM explanation_revisions").get()?.status).toBe("draft");
    expect(db.sqlite.prepare("SELECT published_revision_id FROM articles").get()?.published_revision_id).toBeNull();
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM reviews").get()?.n).toBe(0);
    expect(db.sqlite.prepare("SELECT value FROM meta WHERE key = 'publication_version'").get()?.value).toBe("0");
  });
  it("rolls back automatic publication if updating the article fails", async () => {
    const db = setup(); seedRevision(db); const job = await lease(db);
    const draft = db.sqlite.prepare("SELECT * FROM explanation_revisions WHERE id = 'revision'").get()!;
    db.sqlite.exec("DELETE FROM explanation_revisions");
    db.failOn("UPDATE articles");
    await expect(insertRevision(db.db, {
      id: "new-revision", articleId: "article", snapshotId: "snapshot",
      contentJson: draft.content_json as string, provenanceJson: "{}",
      modelId: "test", promptVersion: "1", schemaVersion: "1",
    }, job, { reviewer: "Understory automated validation" })).rejects.toThrow("injected write failure");
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM explanation_revisions").get()?.n).toBe(0);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM reviews").get()?.n).toBe(0);
    expect(db.sqlite.prepare("SELECT value FROM meta WHERE key = 'publication_version'").get()?.value).toBe("0");
  });
  it("cannot publish a revision rejected after the initial draft read", async () => {
    const db = setup(); seedRevision(db);
    db.beforeBatch(async () => { expect(await rejectRevision(db.db, "revision", "rejector", "No")).toBe(true); });
    expect(await approveRevision(db.db, "revision", "approver", null)).toBeNull();
    expect(db.sqlite.prepare("SELECT status FROM explanation_revisions").get()?.status).toBe("rejected");
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM reviews").get()?.n).toBe(1);
    expect(db.sqlite.prepare("SELECT value FROM meta WHERE key = 'publication_version'").get()?.value).toBe("0");
    expect(db.sqlite.prepare("SELECT status FROM articles").get()?.status).toBe("generating");
  });
  it("concurrent approvals produce one audit and one version increment", async () => {
    const db = setup(); seedRevision(db);
    db.beforeBatch(async () => { expect(await approveRevision(db.db, "revision", "first", null)).not.toBeNull(); });
    expect(await approveRevision(db.db, "revision", "second", null)).toBeNull();
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM reviews").get()?.n).toBe(1);
    expect(db.sqlite.prepare("SELECT value FROM meta WHERE key = 'publication_version'").get()?.value).toBe("1");
  });
  it("rolls rejection back if its audit insert fails", async () => {
    const db = setup(); seedRevision(db); db.failOn("INSERT INTO reviews");
    await expect(rejectRevision(db.db, "revision", "reviewer", "No")).rejects.toThrow();
    expect(db.sqlite.prepare("SELECT status FROM explanation_revisions").get()?.status).toBe("draft");
  });
  it("rolls publication and the previous published revision back on audit failure", async () => {
    const db = setup(); seedRevision(db);
    db.sqlite.exec("UPDATE articles SET status = 'published', published_revision_id = 'old'");
    db.failOn("INSERT INTO reviews");
    await expect(approveRevision(db.db, "revision", "reviewer", null)).rejects.toThrow();
    expect(db.sqlite.prepare("SELECT status FROM explanation_revisions").get()?.status).toBe("draft");
    expect(db.sqlite.prepare("SELECT published_revision_id FROM articles").get()?.published_revision_id).toBe("old");
    expect(db.sqlite.prepare("SELECT value FROM meta WHERE key = 'publication_version'").get()?.value).toBe("0");
  });
  it("cannot reject a revision after a concurrent approval", async () => {
    const db = setup(); seedRevision(db);
    db.beforeBatch(async () => { await approveRevision(db.db, "revision", "approver", null); });
    expect(await rejectRevision(db.db, "revision", "rejector", "No")).toBe(false);
    expect(db.sqlite.prepare("SELECT status FROM explanation_revisions").get()?.status).toBe("published");
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM reviews").get()?.n).toBe(1);
  });
  it.each([false, true])("rejection clears phantom review without demoting published articles (published=%s)", async (published) => {
    const db = setup(); seedRevision(db);
    db.sqlite.prepare("UPDATE articles SET status = ?, published_revision_id = ?").run(published ? "published" : "review", published ? "old" : null);
    expect(await rejectRevision(db.db, "revision", "reviewer", "No")).toBe(true);
    expect(db.sqlite.prepare("SELECT status FROM articles").get()?.status).toBe(published ? "published" : "failed");
  });
});

describe("schema", () => {
  it("loads every migration and adds selection columns", () => {
    const db = setup();
    const columns = db.sqlite.prepare("PRAGMA table_info(articles)").all() as Array<{ name: string }>;
    expect(columns.map((column) => column.name)).toEqual(
      expect.arrayContaining(["selection_score", "selection_reason", "duplicate_of"]),
    );
  });
});

describe("discovery listings", () => {
  it("dates sitemap entries by the published revision, not pipeline touches", async () => {
    const db = setup();
    seedPublished(db, { id: "live", publishedAt: "2026-10-01T00:00:00.000Z" });
    db.sqlite.exec(`UPDATE explanation_revisions SET reviewed_at = '2026-10-05T00:00:00.000Z' WHERE id = 'revision_live';
      UPDATE articles SET updated_at = '2026-10-30T00:00:00.000Z' WHERE id = 'live';`);
    seedPublished(db, { id: "unreviewed", publishedAt: "2026-10-02T00:00:00.000Z" });
    db.sqlite.exec("UPDATE explanation_revisions SET reviewed_at = NULL WHERE id = 'revision_unreviewed'");

    const rows = await listAllPublished(db.db);
    expect(rows.find((row) => row.slug === "live")?.updatedAt).toBe("2026-10-05T00:00:00.000Z");
    expect(rows.find((row) => row.slug === "unreviewed")?.updatedAt).toBe("2026-10-02T00:00:00.000Z");
  });

  it("lists only published articles for llms.txt and llms-full.txt", async () => {
    const db = setup();
    seedPublished(db, { id: "pub", originalTitle: "Published one", publishedAt: "2026-10-01T00:00:00.000Z" });
    db.sqlite.exec(`INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status)
      VALUES ('skip', 'source', 'https://example.com/skip', 'Skipped', '2026-10-03T00:00:00.000Z', '2026-10-03T00:00:00.000Z', 'skip', 'skipped')`);

    const index = await listPublishedIndex(db.db);
    expect(index.map((row) => row.slug)).toContain("pub");
    expect(index.map((row) => row.slug)).not.toContain("skip");
    expect(index.find((row) => row.slug === "pub")).toMatchObject({ headline: "Published one", sourceName: "Source" });

    const content = await listRecentPublishedContent(db.db, 10);
    expect(content.map((row) => row.slug)).toContain("pub");
    expect(content.map((row) => row.slug)).not.toContain("skip");
    expect(JSON.parse(content.find((row) => row.slug === "pub")!.content).contextHeadline).toBeTruthy();
  });
});

describe("site state reads", () => {
  const countQueries = (seen: string[]) => seen.filter((sql) => sql.includes("COUNT(*) FROM articles"));

  it("memoizes site state only when maxAgeMs is requested", async () => {
    const db = setup();
    const seen = capturePrepare(db);

    await getSiteState(db.db, { maxAgeMs: 30_000 });
    await getSiteState(db.db, { maxAgeMs: 30_000 });
    expect(countQueries(seen)).toHaveLength(1);

    // Callers that need fresh counts (the admin desk) must not opt in.
    await getSiteState(db.db);
    await getSiteState(db.db);
    expect(countQueries(seen)).toHaveLength(3);
  });

  it("refetches once maxAgeMs has elapsed", async () => {
    const db = setup();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-05T00:00:00.000Z"));
    const seen = capturePrepare(db);

    await getSiteState(db.db, { maxAgeMs: 30_000 });
    vi.setSystemTime(new Date("2026-11-05T00:00:20.000Z"));
    await getSiteState(db.db, { maxAgeMs: 30_000 });
    expect(countQueries(seen)).toHaveLength(1);

    vi.setSystemTime(new Date("2026-11-05T00:01:01.000Z"));
    await getSiteState(db.db, { maxAgeMs: 30_000 });
    expect(countQueries(seen)).toHaveLength(2);
  });

  it("keeps memos separate per database handle", async () => {
    const first = setup();
    const second = setup();
    const seenFirst = capturePrepare(first);
    const seenSecond = capturePrepare(second);

    await getSiteState(first.db, { maxAgeMs: 30_000 });
    await getSiteState(second.db, { maxAgeMs: 30_000 });

    expect(countQueries(seenFirst)).toHaveLength(1);
    expect(countQueries(seenSecond)).toHaveLength(1);
  });
});

describe("job attempts cap", () => {
  async function exhaustedJob(db: ReturnType<typeof sqliteDb>, state: "pending" | "running") {
    await createJob(db.db, { id: "job", kind: "generate", articleId: "article", idempotencyKey: "generate:snapshot" });
    if (state === "running") await claimJob(db.db, "job", "worker");
    db.sqlite.prepare("UPDATE jobs SET attempts = 5, lease_expires_at = '2020-01-01T00:00:00.000Z'").run();
  }

  it("terminal-fails exhausted jobs with a dead lease instead of reclaiming them", async () => {
    const db = setup();
    await exhaustedJob(db, "running");

    await failExhaustedAttempts(db.db);

    expect(db.sqlite.prepare("SELECT state FROM jobs WHERE id = 'job'").get()).toEqual({ state: "failed" });
    expect(await listReadyJobs(db.db)).toEqual([]);
  });

  it("terminal-fails exhausted pending jobs so none are orphaned", async () => {
    const db = setup();
    await createJob(db.db, { id: "job", kind: "generate", articleId: "article", idempotencyKey: "generate:snapshot" });
    db.sqlite.prepare("UPDATE jobs SET attempts = 5").run();

    await failExhaustedAttempts(db.db);

    expect(db.sqlite.prepare("SELECT state FROM jobs WHERE id = 'job'").get()).toEqual({ state: "failed" });
  });

  it("never offers exhausted jobs to the ready list or a claim", async () => {
    const db = setup();
    await exhaustedJob(db, "running");
    expect(await listReadyJobs(db.db)).toEqual([]);
    expect(await claimJob(db.db, "job", "fresh-worker")).toBeNull();

    db.sqlite.prepare("UPDATE jobs SET state = 'pending', attempts = 5, lease_expires_at = NULL").run();
    expect(await listReadyJobs(db.db)).toEqual([]);
    expect(await claimJob(db.db, "job", "fresh-worker")).toBeNull();
  });

  it("still claims the final allowed attempt", async () => {
    const db = setup();
    await createJob(db.db, { id: "job", kind: "generate", articleId: "article", idempotencyKey: "generate:snapshot" });
    db.sqlite.prepare("UPDATE jobs SET attempts = 4").run();

    const job = await claimJob(db.db, "job", "worker");

    expect(job?.attempts).toBe(5);
    expect(job?.state).toBe("running");
  });

  it("retires an exhausted article and recovers its skipped duplicates", async () => {
    const db = setup();
    await exhaustedJob(db, "running");
    db.sqlite.exec(`INSERT INTO articles
      (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, duplicate_of)
      VALUES ('dup', 'source', 'https://example.com/dup', 'Duplicate', '2026-11-01', '2026-11-01', 'dup', 'skipped', 'article')`);

    await failExhaustedAttempts(db.db);

    expect(db.sqlite.prepare("SELECT status FROM articles WHERE id = 'article'").get()?.status).toBe("failed");
    expect(db.sqlite.prepare("SELECT status, duplicate_of FROM articles WHERE id = 'dup'").get())
      .toEqual({ status: "discovered", duplicate_of: null });
    expect(db.sqlite.prepare("SELECT state FROM jobs WHERE article_id = 'dup'").get()?.state).toBe("pending");
  });

  it.each(["live lease", "draft", "published", "other job"])("preserves an article with %s", async (protection) => {
    const db = setup();
    await exhaustedJob(db, "running");
    if (protection === "live lease") db.sqlite.exec("UPDATE jobs SET lease_expires_at = '2099-01-01T00:00:00.000Z'");
    if (protection === "draft") {
      seedRevision(db);
      db.sqlite.exec("UPDATE articles SET status = 'review'");
    }
    if (protection === "published") {
      seedRevision(db, "published");
      db.sqlite.exec("UPDATE articles SET status = 'published', published_revision_id = 'revision'");
    }
    if (protection === "other job") {
      await createJob(db.db, { id: "other", kind: "generate", articleId: "article", idempotencyKey: "other" });
    }
    const before = db.sqlite.prepare("SELECT status FROM articles WHERE id = 'article'").get();

    await failExhaustedAttempts(db.db);

    expect(db.sqlite.prepare("SELECT status FROM articles WHERE id = 'article'").get()).toEqual(before);
    if (protection === "live lease") {
      expect(db.sqlite.prepare("SELECT state FROM jobs WHERE id = 'job'").get()?.state).toBe("running");
    }
  });

  it("rolls back job retirement when the article update fails", async () => {
    const db = setup();
    await exhaustedJob(db, "running");
    db.failOn("UPDATE articles");

    await expect(failExhaustedAttempts(db.db)).rejects.toThrow("injected write failure");

    expect(db.sqlite.prepare("SELECT state FROM jobs WHERE id = 'job'").get()?.state).toBe("running");
    expect(db.sqlite.prepare("SELECT status FROM articles WHERE id = 'article'").get()?.status).toBe("generating");
  });
});

describe("ai budget reconciliation", () => {
  function seedBudget(db: ReturnType<typeof sqliteDb>, reserved: number, used = 0) {
    const day = new Date().toISOString().slice(0, 10);
    db.sqlite
      .prepare("INSERT INTO ai_budget (day, reserved_neurons, used_neurons) VALUES (?, ?, ?)")
      .run(day, reserved, used);
    return day;
  }
  function readBudget(db: ReturnType<typeof sqliteDb>, day: string) {
    return db.sqlite
      .prepare("SELECT reserved_neurons, used_neurons FROM ai_budget WHERE day = ?")
      .get(day);
  }

  it("charges orphaned reservations once when no generate job is running", async () => {
    const db = setup();
    const day = seedBudget(db, 1500, 4000);

    await reconcileStaleBudgetReservations(db.db);

    expect(readBudget(db, day)).toEqual({ reserved_neurons: 0, used_neurons: 5500 });
    await reconcileStaleBudgetReservations(db.db);
    expect(readBudget(db, day)).toEqual({ reserved_neurons: 0, used_neurons: 5500 });
  });

  it("keeps the reservation of a live generate job", async () => {
    const db = setup();
    const day = seedBudget(db, 500);
    await createJob(db.db, { id: "gen", kind: "generate", articleId: "article", idempotencyKey: "generate:snapshot" });
    await claimJob(db.db, "gen", "worker");

    await reconcileStaleBudgetReservations(db.db);

    expect(readBudget(db, day)).toEqual({ reserved_neurons: 500, used_neurons: 0 });
  });

  it("keeps an expired running job's hold until the job is retired", async () => {
    const db = setup();
    const day = seedBudget(db, 500);
    await createJob(db.db, { id: "gen", kind: "generate", articleId: "article", idempotencyKey: "generate:snapshot" });
    await claimJob(db.db, "gen", "worker");
    db.sqlite.exec("UPDATE jobs SET lease_expires_at = '2020-01-01T00:00:00.000Z'");

    await reconcileStaleBudgetReservations(db.db);

    expect(readBudget(db, day)).toEqual({ reserved_neurons: 500, used_neurons: 0 });
  });

  it("ignores live non-generate jobs when deciding holds are stale", async () => {
    const db = setup();
    const day = seedBudget(db, 500);
    await createJob(db.db, { id: "ext", kind: "extract", articleId: "article", idempotencyKey: "extract:article" });
    await claimJob(db.db, "ext", "worker");

    await reconcileStaleBudgetReservations(db.db);

    expect(readBudget(db, day)).toEqual({ reserved_neurons: 0, used_neurons: 500 });
  });

  it("does not erase a reservation admitted while cleanup is starting", async () => {
    const db = setup();
    const day = seedBudget(db, 500, 1000);
    await createJob(db.db, { id: "gen", kind: "generate", articleId: "article", idempotencyKey: "generate:snapshot" });
    const prepare = db.db.prepare.bind(db.db);
    db.db.prepare = (sql: string) => {
      if (/UPDATE ai_budget/.test(sql)) {
        db.sqlite.exec(`UPDATE jobs SET state = 'running', lease_token = 'concurrent-worker',
          lease_expires_at = '2099-01-01T00:00:00.000Z' WHERE id = 'gen';
          UPDATE ai_budget SET reserved_neurons = reserved_neurons + 500;`);
      }
      return prepare(sql);
    };

    await reconcileStaleBudgetReservations(db.db);

    expect(readBudget(db, day)).toEqual({ reserved_neurons: 1000, used_neurons: 1000 });
  });
});

describe("feed query plans", () => {
  it("range-seeks on (published_at, id) for cursor pages and adjacent lookups", async () => {
    const db = setup();
    const seen = capturePrepare(db);

    await listFeedPage(db.db, { cursor: { publishedAt: "2026-11-02T00:00:00.000Z", id: "p2" }, limit: 5 });
    await getAdjacentArticles(db.db, "2026-11-02T00:00:00.000Z", "p2");

    const keyset = seen.filter((sql) => /\(a\.published_at\b/.test(sql));
    expect(keyset).toHaveLength(3);
    for (const statement of keyset) {
      expect(queryPlan(db, statement)).toMatch(/published_at,id/);
    }
  });

  it("pages the feed and finds neighbors across a timestamp tie", async () => {
    const db = setup();
    seedPublished(db, { id: "p0", publishedAt: "2026-11-01T00:00:00.000Z" });
    seedPublished(db, { id: "p1", publishedAt: "2026-11-01T00:00:00.000Z" });
    seedPublished(db, { id: "p2", publishedAt: "2026-11-02T00:00:00.000Z" });
    seedPublished(db, { id: "p3", publishedAt: "2026-11-03T00:00:00.000Z" });
    seedPublished(db, { id: "p4", publishedAt: "2026-11-04T00:00:00.000Z" });

    const first = await listFeedPage(db.db, { limit: 3 });
    expect(first.items.map((article) => article.id)).toEqual(["p4", "p3", "p2"]);
    expect(first.hasMore).toBe(true);

    const second = await listFeedPage(db.db, {
      cursor: { publishedAt: "2026-11-02T00:00:00.000Z", id: "p2" },
      limit: 3,
    });
    expect(second.items.map((article) => article.id)).toEqual(["p1", "p0"]);
    expect(second.hasMore).toBe(false);

    const { newer, older } = await getAdjacentArticles(db.db, "2026-11-02T00:00:00.000Z", "p2");
    expect(newer?.id).toBe("p3");
    expect(older?.id).toBe("p1");

    const tiedPage = await listFeedPage(db.db, {
      cursor: { publishedAt: "2026-11-01T00:00:00.000Z", id: "p1" }, limit: 3,
    });
    expect(tiedPage.items.map((article) => article.id)).toEqual(["p0"]);
    const tiedNeighbors = await getAdjacentArticles(db.db, "2026-11-01T00:00:00.000Z", "p1");
    expect(tiedNeighbors.newer?.id).toBe("p2");
    expect(tiedNeighbors.older?.id).toBe("p0");
  });
});

describe("admin operational DB helpers", () => {
  it("enqueues regeneration without demoting a published article", async () => {
    const db = setup();
    seedPublished(db, { id: "pub-1", publishedAt: "2026-11-01T00:00:00.000Z" });
    const res = await enqueueArticleRegenerate(db.db, "pub-1");
    expect(res?.jobId).toMatch(/^job_regen_/);
    expect(db.sqlite.prepare("SELECT status FROM articles WHERE id = 'pub-1'").get()?.status).toBe("published");
    const job = db.sqlite.prepare("SELECT kind, payload_json, state FROM jobs WHERE id = ?").get(res!.jobId) as {
      kind: string;
      payload_json: string;
      state: string;
    };
    expect(job.kind).toBe("extract");
    expect(job.state).toBe("pending");
    expect(JSON.parse(job.payload_json)).toEqual({ regenerate: true, bypassSelection: true });
  });

  it("rescues a skipped article with bypassSelection and retries a failed job", async () => {
    const db = setup();
    db.sqlite.exec("UPDATE articles SET status = 'skipped', selection_reason = 'low score' WHERE id = 'article'");
    const rescued = await rescueSkippedArticle(db.db, "article");
    expect(rescued?.jobId).toBe("job_extract_article");
    expect(db.sqlite.prepare("SELECT status, selection_reason FROM articles WHERE id = 'article'").get())
      .toEqual({ status: "discovered", selection_reason: null });

    db.sqlite.exec("UPDATE jobs SET state = 'failed', attempts = 3, last_error = 'boom' WHERE id = 'job_extract_article'");
    db.sqlite.exec("UPDATE articles SET status = 'failed' WHERE id = 'article'");
    const retried = await retryAdminJob(db.db, "job_extract_article");
    expect(retried?.jobId).toBe("job_extract_article");
    expect(db.sqlite.prepare("SELECT state, attempts, last_error FROM jobs WHERE id = 'job_extract_article'").get())
      .toEqual({ state: "pending", attempts: 0, last_error: null });
    expect(db.sqlite.prepare("SELECT status FROM articles WHERE id = 'article'").get()?.status).toBe("discovered");

    expect(await setSourceStatus(db.db, "source", "paused")).toBe(true);
    expect(db.sqlite.prepare("SELECT status FROM sources WHERE id = 'source'").get()?.status).toBe("paused");
  });
});

describe("read optimization query plans and behavior", () => {
  it("uses dedicated composite indexes for source, topic, related, topics, search count, and burst pruning", async () => {
    const db = setup();
    const seen = capturePrepare(db);

    await listFeedPage(db.db, { source: "source", limit: 5 });
    await listFeedPage(db.db, { topic: "databases", limit: 5 });
    await listFeedPage(db.db, { source: "source", topic: "databases", limit: 5 });
    await listRelatedArticles(db.db, "article", "databases", 3);
    await listTopics(db.db);
    await searchArticlePage(db.db, "consensus");
    await pruneBurstWindows(db.db, "2026-11-01T00:00:00.000Z");

    const findSql = (predicate: (sql: string) => boolean) => {
      const match = seen.find(predicate);
      expect(match).toBeDefined();
      return queryPlan(db, match!);
    };

    expect(findSql((sql) => sql.includes("a.source_id = ?") && !sql.includes("a.topic_id = ?") && sql.includes("LIMIT ?")))
      .toContain("articles_source_published_idx");
    expect(findSql((sql) => sql.includes("a.topic_id = ?") && !sql.includes("a.source_id = ?") && sql.includes("LIMIT ?")))
      .toContain("articles_topic_published_idx");
    expect(findSql((sql) => sql.includes("a.topic_id = ?") && sql.includes("a.source_id = ?") && sql.includes("LIMIT ?")))
      .toContain("articles_source_topic_published_idx");
    expect(findSql((sql) => sql.includes("a.topic_id = ? AND a.id != ?")))
      .toContain("articles_topic_published_idx");
    expect(findSql((sql) => sql.includes("GROUP BY topic_id")))
      .toContain("COVERING INDEX articles_topic_published_idx");

    const searchCountPlan = findSql((sql) => sql.includes("COUNT(DISTINCT s.article_id)"));
    expect(searchCountPlan).toContain("SCAN s VIRTUAL TABLE INDEX");
    expect(searchCountPlan).not.toContain("articles_published_idx");

    expect(findSql((sql) => sql.includes("DELETE FROM api_burst")))
      .toContain("api_burst_window_idx");
  });

  it("filters feeds by source, topic, source+topic with cursor, finds related articles, and counts topics", async () => {
    const db = setup();
    db.sqlite.exec(`
      INSERT INTO topics (id, label, description, sort_order) VALUES
        ('databases', 'Databases', 'Storage', 10),
        ('networking', 'Networking', 'Packets', 20),
        ('empty', 'Empty Topic', NULL, 30);
    `);

    const add = (id: string, sourceId: string, topicId: string, publishedAt: string) => {
      seedPublished(db, { id, sourceId, publishedAt });
      db.sqlite.prepare("UPDATE articles SET topic_id = ? WHERE id = ?").run(topicId, id);
      db.sqlite.prepare("INSERT INTO article_topics (article_id, topic_id) VALUES (?, ?)").run(id, topicId);
    };

    add("a1", "src_a", "databases", "2026-11-01T00:00:00.000Z");
    add("a2", "src_a", "databases", "2026-11-02T00:00:00.000Z");
    add("a3", "src_a", "networking", "2026-11-03T00:00:00.000Z");
    add("b1", "src_b", "databases", "2026-11-04T00:00:00.000Z");
    db.sqlite.exec(`
      INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, topic_id)
      VALUES ('draft-db', 'src_a', 'https://example.com/draft-db', 'Draft', '2026-11-05T00:00:00.000Z', '2026-11-05T00:00:00.000Z', 'draft-db', 'review', 'databases');
    `);

    expect((await listFeedPage(db.db, { source: "src_a" })).items.map((a) => a.id)).toEqual(["a3", "a2", "a1"]);
    expect((await listFeedPage(db.db, { topic: "databases" })).items.map((a) => a.id)).toEqual(["b1", "a2", "a1"]);

    const scopedFirst = await listFeedPage(db.db, { source: "src_a", topic: "databases", limit: 1 });
    expect(scopedFirst.items.map((a) => a.id)).toEqual(["a2"]);
    expect(scopedFirst.hasMore).toBe(true);
    const scopedSecond = await listFeedPage(db.db, {
      source: "src_a",
      topic: "databases",
      cursor: { publishedAt: scopedFirst.items[0]!.publishedAt, id: scopedFirst.items[0]!.id },
      limit: 1,
    });
    expect(scopedSecond.items.map((a) => a.id)).toEqual(["a1"]);
    expect(scopedSecond.hasMore).toBe(false);

    // Related: 2 other database articles + 1 newest non-database fallback = 3.
    const related = await listRelatedArticles(db.db, "b1", "databases", 3);
    expect(related.map((a) => a.id)).toEqual(["a2", "a1", "a3"]);

    const topics = await listTopics(db.db);
    expect(topics.map((t) => [t.id, t.count])).toEqual([
      ["databases", 3],
      ["networking", 1],
      ["empty", 0],
    ]);
  });
});
