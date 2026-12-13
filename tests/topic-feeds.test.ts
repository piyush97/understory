import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it } from "vitest";
import app from "../src/web/index";
import type { Bindings } from "../src/shared/env";
import { TOPIC_SEEDS } from "../src/content/topics";
import { seedPublished, sqliteDb } from "./helpers/sqlite";

const databases: ReturnType<typeof sqliteDb>[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.sqlite.close(); });

const databasesTopic = TOPIC_SEEDS.find((topic) => topic.id === "databases")!;
const networking = TOPIC_SEEDS.find((topic) => topic.id === "networking")!;

function setup() {
  const db = sqliteDb();
  databases.push(db);
  for (const topic of [databasesTopic, networking]) {
    db.sqlite.prepare("INSERT INTO topics (id, label, description, sort_order) VALUES (?, ?, ?, ?)")
      .run(topic.id, topic.label, topic.description, topic.sortOrder);
  }
  const publish = (id: string, topicId: string, publishedAt: string) => {
    seedPublished(db, { id, publishedAt });
    db.sqlite.prepare("UPDATE articles SET topic_id = ?, context_headline = ? WHERE id = ?")
      .run(topicId, `Headline ${id}`, id);
    db.sqlite.prepare("INSERT INTO article_topics (article_id, topic_id) VALUES (?, ?)").run(id, topicId);
  };
  publish("db-old", "databases", "2026-10-01T00:00:00.000Z");
  publish("db-new", "databases", "2026-10-05T00:00:00.000Z");
  publish("net", "networking", "2026-10-03T00:00:00.000Z");
  return db;
}

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

function get(db: ReturnType<typeof sqliteDb>, path: string) {
  const env = {
    ENVIRONMENT: "test", SITE_NAME: "Understory", SITE_URL: "https://understory.test",
    DB: db.db, ASSETS: {}, PIPELINE_QUEUE: {},
  } as unknown as Bindings;
  return app.fetch(new Request(`https://understory.test${path}`), env, ctx);
}

function itemLinks(xml: string): string[] {
  return [...xml.matchAll(/<item>\s*<title>[^<]*<\/title>\s*<link>([^<]+)<\/link>/g)].map((match) => match[1]!);
}

describe("GET /feed.xml?topic=", () => {
  it("lists only that topic, newest first, under a topic channel", async () => {
    const response = await get(setup(), "/feed.xml?topic=databases");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/rss+xml");
    const xml = await response.text();
    expect(itemLinks(xml)).toEqual([
      "https://understory.test/articles/db-new",
      "https://understory.test/articles/db-old",
    ]);
    expect(xml).toContain("<title>Understory: Databases &amp; query engines</title>");
    expect(xml).toContain("<link>https://understory.test/?topic=databases</link>");
    expect(xml).toContain('<atom:link href="https://understory.test/feed.xml?topic=databases" rel="self" type="application/rss+xml" />');
    expect(xml).toContain("<description>Databases &amp; query engines explainers from Understory.");
  });

  it("keeps the site feed covering every topic", async () => {
    const xml = await (await get(setup(), "/feed.xml")).text();
    expect(itemLinks(xml)).toEqual([
      "https://understory.test/articles/db-new",
      "https://understory.test/articles/net",
      "https://understory.test/articles/db-old",
    ]);
    expect(xml).toContain("<title>Understory</title>");
    expect(xml).toContain('<atom:link href="https://understory.test/feed.xml" rel="self"');
    expect(xml).not.toContain("Reviewed explainers");
  });

  it("returns 404 for an unknown topic without querying", async () => {
    const db = setup();
    db.sqlite.exec("DROP TABLE articles");
    const response = await get(db, "/feed.xml?topic=astrology");
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("Unknown topic");
  });
});

describe("topic feed discovery", () => {
  it("announces and links the topic feed on a topic page", async () => {
    const response = await get(setup(), "/?topic=databases");
    expect(response.status).toBe(200);
    const { document } = parseHTML(await response.text());
    const alternates = [...document.querySelectorAll('link[rel="alternate"][type="application/rss+xml"]')]
      .map((link) => [link.getAttribute("title"), link.getAttribute("href")]);
    expect(alternates).toEqual([
      ["Understory", "/feed.xml"],
      ["Understory: Databases & query engines", "/feed.xml?topic=databases"],
    ]);
    const visible = document.querySelector(".topic-feed-link a");
    expect(visible?.getAttribute("href")).toBe("/feed.xml?topic=databases");
    expect(visible?.textContent?.trim()).toBe("Follow Databases & query engines by RSS");
  });

  it("does not add a topic feed to the unfiltered index", async () => {
    const { document } = parseHTML(await (await get(setup(), "/")).text());
    expect(document.querySelectorAll('link[rel="alternate"][type="application/rss+xml"]')).toHaveLength(1);
    expect(document.querySelector(".topic-feed-link")).toBeNull();
  });

  it("lists a feed for every published topic on /topics", async () => {
    const { document } = parseHTML(await (await get(setup(), "/topics")).text());
    const links = [...document.querySelectorAll(".topic-feeds__list a")]
      .map((link) => [link.textContent?.trim(), link.getAttribute("href")]);
    expect(links).toEqual([
      ["Networking", "/feed.xml?topic=networking"],
      ["Databases & query engines", "/feed.xml?topic=databases"],
    ]);
  });
});
