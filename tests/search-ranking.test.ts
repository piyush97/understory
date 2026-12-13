import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it } from "vitest";
import app from "../src/web/index";
import type { Bindings } from "../src/shared/env";
import { SEARCH_MAX_PAGE, searchArticlePage } from "../src/infrastructure/db";
import { seedPublished, sqliteDb } from "./helpers/sqlite";

const databases: ReturnType<typeof sqliteDb>[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.sqlite.close(); });

function setup() {
  const db = sqliteDb();
  databases.push(db);
  return db;
}

function indexed(
  db: ReturnType<typeof sqliteDb>,
  id: string,
  publishedAt: string,
  text: { title?: string; dek?: string; body?: string },
) {
  seedPublished(db, { id, publishedAt });
  db.sqlite.prepare("INSERT INTO search_index (article_id, slug, title, dek, body) VALUES (?, ?, ?, ?, ?)")
    .run(id, id, text.title ?? `Post ${id}`, text.dek ?? "", text.body ?? "Unrelated words about systems.");
}

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

async function page(db: ReturnType<typeof sqliteDb>, path: string) {
  const env = {
    ENVIRONMENT: "test", SITE_NAME: "Understory", SITE_URL: "https://understory.test",
    DB: db.db, ASSETS: {}, PIPELINE_QUEUE: {},
  } as unknown as Bindings;
  const response = await app.fetch(new Request(`https://understory.test${path}`), env, ctx);
  expect(response.status).toBe(200);
  return parseHTML(await response.text()).document;
}

describe("searchArticlePage ranking", () => {
  function corpus() {
    const db = setup();
    indexed(db, "passing", "2026-12-10T00:00:00.000Z", {
      body: "A long post about queues that mentions kafka once in passing among many other systems.",
    });
    indexed(db, "dek", "2026-11-01T00:00:00.000Z", { dek: "How the team tuned kafka consumers." });
    indexed(db, "title", "2026-10-01T00:00:00.000Z", { title: "Running Kafka without ZooKeeper" });
    indexed(db, "other", "2026-12-11T00:00:00.000Z", { title: "Postgres vacuum, explained" });
    return db;
  }

  it("puts a title match first, then the dek, then a body mention", async () => {
    const db = corpus();
    const result = await searchArticlePage(db.db, "kafka");
    expect(result.items.map((item) => item.slug)).toEqual(["title", "dek", "passing"]);
    expect(result).toMatchObject({ total: 3, hasMore: false });
  });

  it("orders by publication date when asked for the newest first", async () => {
    const db = corpus();
    const result = await searchArticlePage(db.db, "kafka", { sort: "newest" });
    expect(result.items.map((item) => item.slug)).toEqual(["passing", "dek", "title"]);
  });

  it("pages through results and reports the total", async () => {
    const db = setup();
    for (let index = 0; index < 25; index += 1) {
      indexed(db, `raft-${String(index).padStart(2, "0")}`, `2026-10-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`, {
        title: `Raft note ${index}`,
      });
    }
    const first = await searchArticlePage(db.db, "raft", { sort: "newest" });
    const second = await searchArticlePage(db.db, "raft", { sort: "newest", page: 2 });
    expect(first).toMatchObject({ total: 25, hasMore: true });
    expect(first.items).toHaveLength(20);
    expect(second).toMatchObject({ total: 25, hasMore: false });
    expect(second.items.map((item) => item.slug)).toEqual(["raft-04", "raft-03", "raft-02", "raft-01", "raft-00"]);
    expect(new Set([...first.items, ...second.items].map((item) => item.slug)).size).toBe(25);
  });

  it("clamps the page and never offers a page past the cap", async () => {
    const db = setup();
    for (let index = 0; index < 3; index += 1) indexed(db, `log-${index}`, "2026-10-01T00:00:00.000Z", { title: "Log" });
    expect((await searchArticlePage(db.db, "log", { page: -4 })).items).toHaveLength(3);
    const capped = await searchArticlePage(db.db, "log", { page: SEARCH_MAX_PAGE + 5, limit: 1 });
    expect(capped.hasMore).toBe(false);
  });

  it("ignores unpublished articles in results and the total", async () => {
    const db = corpus();
    db.sqlite.prepare("UPDATE articles SET status = 'failed' WHERE id = 'dek'").run();
    const result = await searchArticlePage(db.db, "kafka");
    expect(result.items.map((item) => item.slug)).toEqual(["title", "passing"]);
    expect(result.total).toBe(2);
  });
});

describe("GET /search ranking UI", () => {
  it("shows the count, the active order, and a newest-first link", async () => {
    const db = setup();
    indexed(db, "a", "2026-10-01T00:00:00.000Z", { title: "Kafka one" });
    indexed(db, "b", "2026-10-02T00:00:00.000Z", { title: "Kafka two" });
    const document = await page(db, "/search?q=kafka");
    expect(document.querySelector('[role="status"]')?.textContent).toBe("2 explainers match “kafka”.");
    expect(document.querySelector('.search-sort [aria-current="true"]')?.textContent).toBe("Best match");
    expect(document.querySelector(".search-sort a")?.getAttribute("href")).toBe("/search?q=kafka&sort=newest");
    expect(document.querySelector('.nav__link[aria-current="page"]')?.textContent).toBe("Search");
  });

  it("links the next and previous pages and keeps the sort", async () => {
    const db = setup();
    for (let index = 0; index < 25; index += 1) {
      indexed(db, `raft-${index}`, `2026-10-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`, { title: "Raft" });
    }
    const first = await page(db, "/search?q=raft&sort=newest");
    expect(first.querySelector('[role="status"]')?.textContent).toBe("25 explainers match “raft”. Showing 1–20.");
    expect(first.querySelector('a[rel="next"]')?.getAttribute("href")).toBe("/search?q=raft&sort=newest&page=2");
    expect(first.querySelector('a[rel="prev"]')).toBeNull();
    expect(first.querySelector('input[name="sort"]')?.getAttribute("value")).toBe("newest");

    const second = await page(db, "/search?q=raft&sort=newest&page=2");
    expect(second.querySelector('[role="status"]')?.textContent).toBe("25 explainers match “raft”. Showing 21–25.");
    expect(second.querySelector('a[rel="prev"]')?.getAttribute("href")).toBe("/search?q=raft&sort=newest");
    expect(second.querySelector('a[rel="next"]')).toBeNull();
    expect(second.querySelector(".feed-list")?.textContent).toContain("21");
  });

  it("puts Search in the primary navigation", async () => {
    const document = await page(setup(), "/search");
    const labels = [...document.querySelectorAll('nav[aria-label="Primary"] a')].map((link) => link.textContent);
    expect(labels).toContain("Search");
  });
});
