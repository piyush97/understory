import { describe, expect, it } from "vitest";
import { listFeedPage, listRelatedArticles } from "../src/infrastructure/db";
import { sqliteDb } from "./helpers/sqlite";

// Crawlers walking every ?topic=&source= combination ran these queries
// thousands of times a day. Without a filter-specific index each run scanned
// every published article (~1,000 rows to return 21) and exhausted the D1
// free-tier read quota. Guard the plans so the indexes stay in use.
function planFor(run: (db: D1Database) => Promise<unknown>) {
  const { db, sqlite } = sqliteDb();
  const captured: Array<{ sql: string; args: unknown[] }> = [];
  const spy = {
    ...db,
    prepare(sql: string) {
      const prepared = db.prepare(sql);
      return {
        ...prepared,
        bind: (...args: unknown[]) => {
          captured.push({ sql, args });
          return prepared.bind(...args);
        },
      };
    },
  } as unknown as D1Database;
  return run(spy).then(() =>
    captured.map(({ sql, args }) =>
      sqlite
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...(args as never[]))
        .map((row) => String(row.detail))
        .find((detail) => /\ba\b/.test(detail) && /articles|USING/.test(detail)) ?? "",
    ),
  );
}

describe("feed query plans", () => {
  const cursor = { publishedAt: "2026-12-01T00:00:00.000Z", id: "x" };

  it.each([
    ["topic + source", { topic: "databases", source: "src" }, "articles_source_topic_published_idx"],
    ["source", { source: "src" }, "articles_source_published_idx"],
    ["topic", { topic: "databases" }, "articles_topic_published_idx"],
    ["topic + source + cursor", { topic: "databases", source: "src", cursor }, "articles_source_topic_published_idx"],
    ["source + cursor", { source: "src", cursor }, "articles_source_published_idx"],
    ["topic + cursor", { topic: "databases", cursor }, "articles_topic_published_idx"],
  ])("%s feed seeks its filter index", async (_name, options, index) => {
    const [plan] = await planFor((db) => listFeedPage(db, options));
    expect(plan).toContain(`USING INDEX ${index}`);
    expect(plan).toMatch(/\(status=\? AND (source_id|topic_id)=\?/);
  });

  it("related articles seek the topic index", async () => {
    const [plan] = await planFor((db) => listRelatedArticles(db, "article", "databases"));
    expect(plan).toContain("USING INDEX articles_topic_published_idx (status=? AND topic_id=?)");
  });
});
