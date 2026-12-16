import { beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/web/index";
import { TOPIC_IDS } from "../src/content/topics";
import { FIXTURE_ARTICLES } from "../src/content/fixtures";
import type { ArticleWithSource, PublishedArticle } from "../src/domain/article";
import type { Bindings } from "../src/shared/env";

const db = vi.hoisted(() => ({
  getAdjacentArticles: vi.fn(), getFeedLead: vi.fn(), getPublicationVersion: vi.fn(),
  getPublishedArticleBySlug: vi.fn(), getRevisionDetail: vi.fn(), getSiteState: vi.fn(),
  getSourceById: vi.fn(),
  listAllPublished: vi.fn(), listFeedPage: vi.fn(), listPendingArticles: vi.fn(),
  listRelatedArticles: vi.fn(), listReviewQueue: vi.fn(), listSources: vi.fn(), listTopics: vi.fn(),
  listRecentSkippedArticles: vi.fn(async () => []),
}));
vi.mock("../src/infrastructure/db", () => db);

const env = { ENVIRONMENT: "production", SITE_NAME: "Understory", SITE_URL: "https://example.com" } as Bindings;
const ctx = { waitUntil() {} } as unknown as ExecutionContext;
const fetchPage = (path: string) => app.fetch(new Request(`https://example.com${path}`), env, ctx);

beforeEach(() => {
  vi.clearAllMocks();
  db.getPublicationVersion.mockResolvedValue("1");
  db.getSiteState.mockResolvedValue({ published: 1, sources: 1, topics: 1, inReview: 0, publicationVersion: "1" });
  db.listTopics.mockResolvedValue([]);
  db.listFeedPage.mockResolvedValue({ items: [], hasMore: false });
  db.listPendingArticles.mockResolvedValue([]);
});


describe("public routes", () => {
  it("returns 404 for an unknown topic filter", async () => {
    const response = await fetchPage("/?topic=not-a-topic");
    expect(response.status).toBe(404);
  });

  it("rejects an unknown topic before running any feed queries", async () => {
    const response = await fetchPage("/?topic=not-a-topic");
    expect(response.status).toBe(404);
    expect(db.listTopics).not.toHaveBeenCalled();
    expect(db.listFeedPage).not.toHaveBeenCalled();
    expect(db.listPendingArticles).not.toHaveBeenCalled();
    expect(db.getFeedLead).not.toHaveBeenCalled();
  });

  it("runs the feed queries for a known topic", async () => {
    db.listTopics.mockResolvedValue([
      { id: TOPIC_IDS[0]!, label: "Known", description: null, count: 1, sort_order: 0 },
    ]);
    const response = await fetchPage(`/?topic=${TOPIC_IDS[0]}`);
    expect(response.status).toBe(200);
    expect(db.listFeedPage.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ topic: TOPIC_IDS[0] }),
    );
  });

  it("stamps the newest published date, not the lead's, as the latest article", async () => {
    const fixture = FIXTURE_ARTICLES.find((item) => item.explanation)!;
    const base: ArticleWithSource = {
      id: "art_lead", sourceId: fixture.source.id, canonicalUrl: fixture.article.canonicalUrl,
      originalTitle: "Lead story", publishedAt: "2026-11-30T12:00:00.000Z",
      discoveredAt: "2026-11-30T12:00:00.000Z", author: null, summary: null, slug: "lead-story",
      status: "published", contextHeadline: "Lead story", dek: "Lead dek", topicId: null,
      readingMinutes: 3, publishedRevisionId: "rev_lead", lastError: null, selectionScore: 90,
      selectionReason: null, duplicateOf: null, createdAt: "2026-11-30T12:00:00.000Z",
      updatedAt: "2026-11-30T12:00:00.000Z", sourceName: fixture.source.name,
      sourceSiteUrl: fixture.source.siteUrl, sourceHost: fixture.source.host, topicLabel: null,
    };
    const lead: PublishedArticle = {
      ...base, revisionId: "rev_lead", revisionContent: JSON.stringify(fixture.explanation),
      revisionProvenance: "{}",
    };
    const newest: ArticleWithSource = {
      ...base, id: "art_newest", slug: "newest-story", originalTitle: "Newest story",
      contextHeadline: "Newest story", publishedAt: "2026-12-02T12:00:00.000Z", selectionScore: 10,
    };
    db.getFeedLead.mockResolvedValue(lead);
    db.listFeedPage.mockResolvedValue({ items: [newest, base], hasMore: false });

    const response = await fetchPage("/");
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toMatch(/Latest article<\/span>\s*<strong>Dec 2, 2026<\/strong>/);
  });

  it("keeps the local-only bookmarks page out of search indexes", async () => {
    const response = await fetchPage("/bookmarks");
    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(/name="robots" content="noindex/);
  });

  it("filters the feed by publisher (?source=) and 404s on unknown sources", async () => {
    db.getSourceById.mockResolvedValueOnce({
      id: "src_cf",
      name: "Cloudflare",
      siteUrl: "https://blog.cloudflare.com",
      feedUrl: null,
      host: "blog.cloudflare.com",
      status: "active",
    });
    const ok = await fetchPage("/?source=src_cf");
    expect(ok.status).toBe(200);
    expect(db.listFeedPage.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ source: "src_cf" }),
    );
    const okHtml = await ok.text();
    expect(okHtml).toContain("Cloudflare explainers");
    expect(okHtml).toContain("/feed.xml?source=src_cf");

    db.getSourceById.mockResolvedValueOnce(null);
    const missing = await fetchPage("/?source=src_missing");
    expect(missing.status).toBe(404);

    const invalid = await fetchPage("/?source=bad/source");
    expect(invalid.status).toBe(404);
    expect(db.getSourceById).toHaveBeenCalledTimes(2);
  });

  it("scopes /feed.xml by source and 404s on unknown source", async () => {
    db.getSourceById.mockResolvedValueOnce({
      id: "src_cf",
      name: "Cloudflare",
      siteUrl: "https://blog.cloudflare.com",
      feedUrl: null,
      host: "blog.cloudflare.com",
      status: "active",
    });
    const rss = await fetchPage("/feed.xml?source=src_cf");
    expect(rss.status).toBe(200);
    expect(await rss.text()).toContain("<title>Understory: Cloudflare</title>");

    db.getSourceById.mockResolvedValueOnce(null);
    expect((await fetchPage("/feed.xml?source=src_missing")).status).toBe(404);
  });

  it("skips feed and pending scans when ?source= is unknown", async () => {
    db.getSourceById.mockResolvedValueOnce(null);
    const response = await fetchPage("/?source=src_missing");
    expect(response.status).toBe(404);
    expect(db.listFeedPage).not.toHaveBeenCalled();
    expect(db.listPendingArticles).not.toHaveBeenCalled();
    expect(db.getFeedLead).not.toHaveBeenCalled();
  });

  it("skips listPendingArticles on filtered feeds", async () => {
    db.listTopics.mockResolvedValue([
      { id: TOPIC_IDS[0]!, label: "Known", description: null, count: 1, sortOrder: 0 },
    ]);
    db.getSourceById.mockResolvedValue({
      id: "src_cf",
      name: "Cloudflare",
      siteUrl: "https://blog.cloudflare.com",
      feedUrl: null,
      host: "blog.cloudflare.com",
      status: "active",
    });

    expect((await fetchPage("/?source=src_cf")).status).toBe(200);
    expect((await fetchPage(`/?topic=${TOPIC_IDS[0]}`)).status).toBe(200);
    expect(db.listPendingArticles).not.toHaveBeenCalled();
  });

  it("marks source+topic cross-filters noindex and adds rel=nofollow to cross-filter links", async () => {
    db.listTopics.mockResolvedValue([
      { id: TOPIC_IDS[0]!, label: "Known", description: null, count: 2, sortOrder: 0 },
    ]);
    db.getSourceById.mockResolvedValue({
      id: "src_cf",
      name: "Cloudflare",
      siteUrl: "https://blog.cloudflare.com",
      feedUrl: null,
      host: "blog.cloudflare.com",
      status: "active",
    });

    const response = await fetchPage(`/?source=src_cf&topic=${TOPIC_IDS[0]}`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<meta name="robots" content="noindex, nofollow"');
    expect(html).toContain(`href="/?topic=${TOPIC_IDS[0]}&amp;source=src_cf"`);
    expect(html).toContain('rel="nofollow"');
  });
});
