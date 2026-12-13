import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it } from "vitest";
import app from "../src/web/index";
import type { Bindings } from "../src/shared/env";
import { getApiRevision } from "../src/infrastructure/api";
import {
  approveRevision,
  countRetryableFailedArticles,
  getPublishedArticleBySlug,
  searchArticles,
  withdrawArticle,
} from "../src/infrastructure/db";
import { slugFromInput } from "../src/web/routes/admin";
import { explanation, seed, seedRevision, sqliteDb } from "./helpers/sqlite";

const databases: ReturnType<typeof sqliteDb>[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.sqlite.close(); });

async function published() {
  const db = sqliteDb();
  databases.push(db);
  seed(db);
  seedRevision(db, "draft");
  expect(await approveRevision(db.db, "revision", "reviewer", null)).not.toBeNull();
  return db;
}

function envFor(db: ReturnType<typeof sqliteDb>, extra: Partial<Bindings> = {}): Bindings {
  return {
    ENVIRONMENT: "test",
    SITE_NAME: "Understory",
    SITE_URL: "https://understory.test",
    ADMIN_TOKEN: "test-token",
    REQUIRE_ACCESS_JWT: "false",
    DB: db.db,
    ASSETS: {},
    PIPELINE_QUEUE: {},
    ...extra,
  } as unknown as Bindings;
}

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const TERM = explanation.tldr.join(" ").match(/\b[a-z]{5,}\b/)![0]!;

function get(db: ReturnType<typeof sqliteDb>, path: string, extra: Partial<Bindings> = {}) {
  return app.fetch(new Request(`https://understory.test${path}`), envFor(db, extra), ctx);
}

function postWithdraw(db: ReturnType<typeof sqliteDb>, body: Record<string, string>) {
  return app.fetch(
    new Request("https://understory.test/admin/discover", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: "Bearer test-token",
        origin: "https://understory.test",
      },
      body: new URLSearchParams({ action: "withdraw", ...body }).toString(),
    }),
    envFor(db),
    ctx,
  );
}

describe("correction report link", () => {
  it("links a prefilled GitHub issue that names the revision", async () => {
    const db = await published();
    const response = await get(db, "/articles/test-article", {
      CORRECTIONS_URL: "https://github.com/example/understory/issues/new",
    });
    expect(response.status).toBe(200);
    const { document } = parseHTML(await response.text());
    const link = document.querySelector(".sheet-record__report a");
    expect(link?.textContent).toBe("Report a problem with this explainer");
    expect(link?.getAttribute("rel")).toBe("noopener");
    const url = new URL(link!.getAttribute("href")!);
    expect(url.origin + url.pathname).toBe("https://github.com/example/understory/issues/new");
    expect(url.searchParams.get("title")).toBe(`Correction: ${explanation.contextHeadline}`);
    const body = url.searchParams.get("body")!;
    expect(body).toContain("Explainer: https://understory.test/articles/test-article");
    expect(body).toContain("Revision: revision");
    expect(body).toContain("Original article: https://example.com/post");
  });

  it("is hidden when CORRECTIONS_URL is unset or not https", async () => {
    const db = await published();
    for (const extra of [{}, { CORRECTIONS_URL: "javascript:alert(1)" }, { CORRECTIONS_URL: "not a url" }]) {
      const html = await (await get(db, "/articles/test-article", extra)).text();
      expect(html).not.toContain("sheet-record__report");
    }
  });
});

describe("withdrawArticle", () => {
  it("takes the explainer off every public surface and records why", async () => {
    const db = await published();
    const before = db.sqlite.prepare("SELECT value FROM meta WHERE key = 'publication_version'").get() as { value: string };
    expect(await searchArticles(db.db, TERM)).toHaveLength(1);

    expect(await withdrawArticle(db.db, "test-article", "editor@example.com", "Misstates the benchmark"))
      .toEqual({ articleId: "article", slug: "test-article" });

    expect(await getPublishedArticleBySlug(db.db, "test-article")).toBeNull();
    expect(await searchArticles(db.db, TERM)).toEqual([]);
    expect((await get(db, "/articles/test-article")).status).toBe(404);
    expect(await getApiRevision(db.db, "article", "revision")).toBeNull();
    expect(db.sqlite.prepare("SELECT status, published_revision_id, last_error FROM articles WHERE id = 'article'").get())
      .toEqual({ status: "failed", published_revision_id: null, last_error: "Withdrawn: Misstates the benchmark" });
    expect(db.sqlite.prepare("SELECT status, reviewed_by, review_note FROM explanation_revisions WHERE id = 'revision'").get())
      .toEqual({ status: "rejected", reviewed_by: "editor@example.com", review_note: "Withdrawn: Misstates the benchmark" });
    expect(db.sqlite.prepare("SELECT decision, note FROM reviews ORDER BY created_at DESC LIMIT 1").get())
      .toEqual({ decision: "rejected", note: "Misstates the benchmark" });
    expect(db.sqlite.prepare("SELECT type, revision_id FROM api_changes ORDER BY sequence").all())
      .toEqual([{ type: "published", revision_id: "revision" }, { type: "withdrawn", revision_id: "revision" }]);
    const after = db.sqlite.prepare("SELECT value FROM meta WHERE key = 'publication_version'").get() as { value: string };
    expect(Number(after.value)).toBe(Number(before.value) + 1);
    expect(await countRetryableFailedArticles(db.db)).toBe(0);
  });

  it("changes nothing for an unknown or already withdrawn slug", async () => {
    const db = await published();
    expect(await withdrawArticle(db.db, "missing", "editor", "Wrong")).toBeNull();
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM reviews").get()).toEqual({ n: 1 });
    expect(await withdrawArticle(db.db, "test-article", "editor", "Wrong")).not.toBeNull();
    expect(await withdrawArticle(db.db, "test-article", "editor", "Wrong again")).toBeNull();
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM api_changes WHERE type = 'withdrawn'").get()).toEqual({ n: 1 });
  });
});

describe("admin withdraw action", () => {
  it("accepts a pasted article URL and confirms the withdrawal", async () => {
    const db = await published();
    const response = await postWithdraw(db, {
      slug: "https://understory.test/articles/test-article?ref=x",
      note: "Publisher asked for removal",
    });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/admin?withdrawn=1");
    expect((await get(db, "/articles/test-article")).status).toBe(404);
  });

  it("reports a missing explainer and invalid input without writing", async () => {
    const db = await published();
    expect((await postWithdraw(db, { slug: "nope", note: "Wrong" })).headers.get("location")).toBe("/admin?withdrawn=0");
    expect((await postWithdraw(db, { slug: "test-article", note: "x" })).headers.get("location")).toBe("/admin?withdrawn=invalid");
    expect((await postWithdraw(db, { slug: "https://example.com/elsewhere", note: "Wrong" })).headers.get("location"))
      .toBe("/admin?withdrawn=invalid");
    expect((await get(db, "/articles/test-article")).status).toBe(200);
  });

  it("parses slugs and article URLs strictly", () => {
    expect(slugFromInput("test-article")).toBe("test-article");
    expect(slugFromInput(" /articles/test-article/ ")).toBe("test-article");
    expect(slugFromInput("https://understory.piyushmehta.com/articles/raft-log#sources")).toBe("raft-log");
    expect(slugFromInput("https://understory.test/topics/databases")).toBeNull();
    expect(slugFromInput("Not A Slug")).toBeNull();
    expect(slugFromInput("")).toBeNull();
  });
});
