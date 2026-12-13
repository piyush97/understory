import { afterEach, describe, expect, it, vi } from "vitest";
import { countRetryableFailedArticles, retryFailedArticles } from "../src/infrastructure/db";
import { runScheduled } from "../src/pipeline/run";
import type { Bindings } from "../src/shared/env";
import { retryFailedPerDay } from "../src/shared/env";
import { seedRevision, sqliteDb } from "./helpers/sqlite";

const stores: Array<ReturnType<typeof sqliteDb>> = [];
afterEach(() => { for (const store of stores.splice(0)) store.sqlite.close(); });

function setup() {
  const store = sqliteDb();
  stores.push(store);
  store.sqlite.prepare("INSERT INTO sources (id, name, site_url, host) VALUES ('source', 'Source', 'https://example.com', 'example.com')").run();
  return store;
}

function article(store: ReturnType<typeof sqliteDb>, id: string, status: string, publishedAt: string) {
  store.sqlite.prepare(`INSERT INTO articles (id, source_id, canonical_url, original_title, published_at, discovered_at, slug, status, last_error)
    VALUES (?, 'source', ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, `https://example.com/${id}`, `Post ${id}`, publishedAt, publishedAt, id, status, status === "failed" ? "Public fetch responded 403" : null);
}

function job(store: ReturnType<typeof sqliteDb>, id: string, articleId: string, state: string, key = `extract:${articleId}`) {
  store.sqlite.prepare("INSERT INTO jobs (id, kind, article_id, payload_json, idempotency_key, state, next_run_at) VALUES (?, 'extract', ?, '{}', ?, ?, '2026-10-01T00:00:00.000Z')")
    .run(id, articleId, key, state);
}

function row(store: ReturnType<typeof sqliteDb>, id: string) {
  return store.sqlite.prepare("SELECT status, last_error FROM articles WHERE id = ?").get(id);
}

describe("retryFailedArticles", () => {
  it("re-queues failed articles without a revision or an active job, oldest first", async () => {
    const store = setup();
    article(store, "old", "failed", "2026-10-01T00:00:00.000Z");
    article(store, "new", "failed", "2026-11-01T00:00:00.000Z");
    article(store, "mid", "failed", "2026-10-15T00:00:00.000Z");
    article(store, "published", "published", "2026-10-01T00:00:00.000Z");
    article(store, "skipped", "skipped", "2026-10-01T00:00:00.000Z");
    job(store, "old-job", "old", "failed");

    expect(await countRetryableFailedArticles(store.db)).toBe(3);
    const now = new Date("2026-12-01T12:00:00.000Z");
    expect(await retryFailedArticles(store.db, 2, now)).toEqual(["job_retry_mid", "job_retry_old"]);

    expect(row(store, "old")).toEqual({ status: "discovered", last_error: null });
    expect(row(store, "mid")).toEqual({ status: "discovered", last_error: null });
    expect(row(store, "new")).toMatchObject({ status: "failed" });
    expect(store.sqlite.prepare("SELECT kind, state, idempotency_key, next_run_at FROM jobs WHERE id = 'job_retry_old'").get())
      .toEqual({ kind: "extract", state: "pending", idempotency_key: "retry:old", next_run_at: now.toISOString() });
    expect(await countRetryableFailedArticles(store.db)).toBe(1);
  });

  it("retries an article at most once", async () => {
    const store = setup();
    article(store, "a", "failed", "2026-10-01T00:00:00.000Z");
    expect(await retryFailedArticles(store.db, 5, new Date("2026-12-01T12:00:00.000Z"))).toEqual(["job_retry_a"]);
    store.sqlite.prepare("UPDATE jobs SET state = 'failed' WHERE id = 'job_retry_a'").run();
    store.sqlite.prepare("UPDATE articles SET status = 'failed' WHERE id = 'a'").run();

    expect(await countRetryableFailedArticles(store.db)).toBe(0);
    expect(await retryFailedArticles(store.db, 5, new Date("2026-12-02T12:00:00.000Z"))).toEqual([]);
    expect(row(store, "a")).toMatchObject({ status: "failed" });
  });

  it("leaves articles a person decided on and articles with work in flight", async () => {
    const store = setup();
    article(store, "article", "failed", "2026-10-01T00:00:00.000Z");
    store.sqlite.prepare("INSERT INTO article_snapshots (id, article_id, source_hash, blocks_json, word_count, extractor_version, fetched_at) VALUES ('snapshot', 'article', 'hash', '[]', 300, 'test', '2026-10-01T00:00:00.000Z')").run();
    seedRevision(store, "rejected");
    article(store, "deferred", "failed", "2026-10-01T00:00:00.000Z");
    job(store, "deferred-job", "deferred", "deferred");
    article(store, "running", "failed", "2026-10-01T00:00:00.000Z");
    job(store, "running-job", "running", "running");

    expect(await countRetryableFailedArticles(store.db)).toBe(0);
    expect(await retryFailedArticles(store.db, 10)).toEqual([]);
  });

  it("bounds the batch and treats zero as a no-op", async () => {
    const store = setup();
    for (let index = 0; index < 60; index += 1) {
      article(store, `a${String(index).padStart(2, "0")}`, "failed", `2026-10-01T00:00:${String(index).padStart(2, "0")}.000Z`);
    }
    expect(await retryFailedArticles(store.db, 0)).toEqual([]);
    expect(await retryFailedArticles(store.db, 500, new Date("2026-12-01T12:00:00.000Z"))).toHaveLength(50);
  });
});

describe("daily failed-article retry in the cron", () => {
  function env(store: ReturnType<typeof sqliteDb>, perDay?: string) {
    return {
      DB: store.db,
      PIPELINE_QUEUE: { send: vi.fn(async () => undefined) } as unknown as Queue,
      SITE_URL: "https://understory.test",
      RETRY_FAILED_PER_DAY: perDay,
    } as unknown as Bindings;
  }

  function retrySends(bindings: Bindings) {
    return (bindings.PIPELINE_QUEUE.send as ReturnType<typeof vi.fn>).mock.calls
      .map(([message]) => message as { kind: string; jobId?: string })
      .filter((message) => message.jobId?.startsWith("job_retry_"));
  }

  it("parses the daily limit conservatively", () => {
    expect(retryFailedPerDay(undefined)).toBe(0);
    expect(retryFailedPerDay("nope")).toBe(0);
    expect(retryFailedPerDay("-3")).toBe(0);
    expect(retryFailedPerDay("10")).toBe(10);
    expect(retryFailedPerDay("400")).toBe(25);
  });

  it("is off unless RETRY_FAILED_PER_DAY is set", async () => {
    const store = setup();
    article(store, "a", "failed", "2026-10-01T00:00:00.000Z");
    const bindings = env(store);
    await runScheduled(bindings, new Date("2026-12-01T12:30:00.000Z"));
    expect(row(store, "a")).toMatchObject({ status: "failed" });
  });

  it("runs once per UTC day after 12:00 and the job sweep dispatches the new jobs", async () => {
    const store = setup();
    for (const id of ["a", "b", "c"]) article(store, id, "failed", `2026-10-0${id === "a" ? 1 : id === "b" ? 2 : 3}T00:00:00.000Z`);
    const bindings = env(store, "2");

    await runScheduled(bindings, new Date("2026-12-01T11:45:00.000Z"));
    expect(retrySends(bindings)).toEqual([]);

    await runScheduled(bindings, new Date("2026-12-01T12:00:00.000Z"));
    expect(retrySends(bindings)).toEqual([
      { kind: "job", jobId: "job_retry_a" },
      { kind: "job", jobId: "job_retry_b" },
    ]);

    await runScheduled(bindings, new Date("2026-12-01T23:45:00.000Z"));
    expect(row(store, "c")).toMatchObject({ status: "failed" });

    await runScheduled(bindings, new Date("2026-12-02T12:15:00.000Z"));
    expect(row(store, "c")).toEqual({ status: "discovered", last_error: null });
  });
});
