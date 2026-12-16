import type { Context } from "hono";
import type { AppEnv } from "../../shared/env";
import type { ArticleWithSource } from "../../domain/article";
import { TOPIC_IDS } from "../../content/topics";
import { encodeCursor, decodeCursor } from "../../domain/pagination";
import { getFeedLead, getSourceById, listFeedPage, listPendingArticles } from "../../infrastructure/db";
import { cachedTopics } from "../lib/cache";
import { Layout } from "../components/layout";
import { FeedItem } from "../components/feed-item";
import { LeadStory } from "../components/lead";
import { parseExplanation } from "../lib/content";
import { formatDate } from "../lib/format";
import { IconArrowRight, IconArrowUpRight, IconRss } from "../components/icons";
import { sourceFeedPath, topicFeedPath } from "./meta";
import { renderNotFound } from "./not-found";

const SOURCE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,79}$/i;

function feedHref(topicId: string | null, sourceId: string | null, cursor?: string | null): string {
  const params = new URLSearchParams();
  if (topicId) params.set("topic", topicId);
  if (sourceId) params.set("source", sourceId);
  if (cursor) params.set("cursor", cursor);
  const query = params.toString();
  return query ? `/?${query}` : "/";
}

export async function renderFeed(c: Context<AppEnv>) {
  const db = c.env.DB;
  const site = c.get("site");
  const topicId = c.req.query("topic")?.trim() || null;
  // Reject unknown topics before any query: scanner traffic with junk filters
  // would otherwise run the feed, pending, and lead scans on every request.
  // Topics are seeded from the same TOPIC_SEEDS list (scripts/seed.ts).
  if (topicId && !TOPIC_IDS.includes(topicId)) return renderNotFound(c);
  const sourceId = c.req.query("source")?.trim() || null;
  if (sourceId && !SOURCE_ID_PATTERN.test(sourceId)) return renderNotFound(c);
  const cursor = decodeCursor(c.req.query("cursor"));
  const isFirstPage = !cursor && !topicId && !sourceId;

  const source = sourceId ? await getSourceById(db, sourceId) : null;
  if (sourceId && !source) return renderNotFound(c);

  const [topics, page, pending] = await Promise.all([
    cachedTopics(c),
    listFeedPage(db, { topic: topicId, source: sourceId, cursor, limit: 20 }),
    isFirstPage ? listPendingArticles(db, 3) : Promise.resolve([]),
  ]);

  const topic = topicId ? topics.find((item) => item.id === topicId) ?? null : null;
  if (topicId && !topic) return renderNotFound(c);
  const lead = isFirstPage ? await getFeedLead(db) : null;
  const leadExplanation = lead ? parseExplanation(lead.revisionContent) : null;
  const showLead = Boolean(lead && leadExplanation);

  const leadId = showLead && lead ? lead.id : null;
  const items = page.items.filter((article) => article.id !== leadId);
  // The lead is the best-scoring story in the lead window, not the newest one,
  // so the "Latest article" stamp must come from the recency-ordered feed.
  const latestPublishedAt = (!cursor ? page.items[0]?.publishedAt : null) ?? lead?.publishedAt ?? null;
  const lastItem = page.items[page.items.length - 1];
  const nextCursor = page.hasMore && lastItem
    ? encodeCursor({ publishedAt: lastItem.publishedAt, id: lastItem.id })
    : null;
  const nextHref = nextCursor ? feedHref(topicId, sourceId, nextCursor) : null;

  const scopeTitle = [source?.name, topic?.label].filter(Boolean).join(" · ");
  const title = scopeTitle ? `${scopeTitle} explainers` : "Understory";
  const description = source && topic
    ? `${topic.label} explainers from ${source.name}.`
    : source
      ? `Understory explainers drawn from ${source.name}.`
      : topic
        ? topic.description ?? `Explainers about ${topic.label.toLowerCase()}.`
        : "Engineering blogs, explained. The latest posts turned into explainers with context, diagrams, and sources.";
  const path = feedHref(topic?.id ?? null, source?.id ?? null);
  const scopedFeed = source
    ? [{ title: `Understory: ${source.name}${topic ? ` — ${topic.label}` : ""}`, href: sourceFeedPath(source.id, topic?.id ?? null) }]
    : topic
      ? [{ title: `Understory: ${topic.label}`, href: topicFeedPath(topic.id) }]
      : undefined;

  return c.render(
    <Layout
      title={title}
      description={description}
      path={path}
      site={site}
      siteUrl={c.env.SITE_URL}
      active={topicId || sourceId ? null : "index"}
      noindex={Boolean(cursor || (sourceId && topicId))}
      feeds={scopedFeed}
      jsonLd={
        topic || source
          ? {
              "@context": "https://schema.org",
              "@type": "CollectionPage",
              name: title,
              description,
              url: new URL(path, c.env.SITE_URL).toString(),
              isPartOf: { "@type": "WebSite", name: "Understory", url: new URL("/", c.env.SITE_URL).toString() },
            }
          : {
              "@context": "https://schema.org",
              "@graph": [
                {
                  "@type": "WebSite",
                  "@id": `${new URL("/", c.env.SITE_URL).toString()}#website`,
                  name: "Understory",
                  description,
                  url: new URL("/", c.env.SITE_URL).toString(),
                  inLanguage: "en",
                  publisher: { "@id": `${new URL("/", c.env.SITE_URL).toString()}#org` },
                },
                {
                  "@type": "Organization",
                  "@id": `${new URL("/", c.env.SITE_URL).toString()}#org`,
                  name: "Understory",
                  url: new URL("/", c.env.SITE_URL).toString(),
                  logo: new URL("/assets/favicon.svg", c.env.SITE_URL).toString(),
                },
              ],
            }
      }
    >
      <div class="page page--index">
        <section class="index-intro" aria-labelledby="index-title">
          <div class="index-intro__copy">
            <h1 id="index-title">Engineering blogs, explained.</h1>
            <p class="index-intro__dek">
              The latest posts from engineering blogs, turned into explainers. Context,
              mechanism, diagrams, and the trade-offs the announcement leaves out.
            </p>
          </div>
          <div class="index-intro__stamp" aria-label="Edition summary">
            <span class="field-label">Latest article</span>
            <strong>{formatDate(latestPublishedAt ?? new Date().toISOString())}</strong>
            <span>{site.published} explainers / {site.sources} sources</span>
          </div>
        </section>

        <nav class="topic-strip" aria-label="Filter by topic">
          <a
            href={feedHref(null, sourceId)}
            class={topicId ? "topic-strip__item" : "topic-strip__item topic-strip__item--active"}
            aria-current={topicId ? undefined : "page"}
          >
            All <span class="topic-strip__count">{site.published}</span>
          </a>
          {topics
            .filter((item) => item.count > 0)
            .map((item) => (
              <a
                href={feedHref(item.id, sourceId)}
                class={
                  topicId === item.id
                    ? "topic-strip__item topic-strip__item--active"
                    : "topic-strip__item"
                }
                aria-current={topicId === item.id ? "page" : undefined}
                rel={sourceId ? "nofollow" : undefined}
              >
                {item.label} <span class="topic-strip__count">{item.count}</span>
              </a>
            ))}
        </nav>

        {source ? (
          <div class="source-filter-bar" role="region" aria-label="Publisher filter">
            <div>
              <span class="field-label">Publisher</span>{" "}
              <strong>{source.name}</strong>{" "}
              <a class="text-link" href={source.siteUrl} target="_blank" rel="noopener">
                Visit blog <IconArrowUpRight size={11} />
              </a>
            </div>
            <div class="source-filter-bar__actions">
              <a
                class="text-link"
                href={sourceFeedPath(source.id, topic?.id ?? null)}
                rel={topicId ? "nofollow" : undefined}
              >
                <IconRss size={13} /> Follow {source.name} by RSS
              </a>
              <a class="text-link" href={feedHref(topicId, null)}>
                All publishers
              </a>
            </div>
          </div>
        ) : null}

        {showLead && lead && leadExplanation ? (
          <LeadStory article={lead} explanation={leadExplanation} />
        ) : null}

        <section class="feed-section" aria-labelledby="latest-title">
          <div class="section-head">
            <h2 id="latest-title">
              {source && topic
                ? `${source.name}: ${topic.label}`
                : source
                  ? `${source.name} explainers`
                  : topic
                    ? `${topic.label} explainers`
                    : "Latest explainers"}
            </h2>
            <span class="section-head__meta">
              {topic?.description ?? "Newest first"}
            </span>
          </div>
          {topic && !source ? (
            <p class="topic-feed-link">
              <a class="text-link" href={topicFeedPath(topic.id)}>
                <IconRss size={13} /> Follow {topic.label} by RSS
              </a>
            </p>
          ) : null}

          {items.length > 0 ? (
            <div class="feed-list">
              {items.map((article, index) => (
                <FeedItem article={article} index={index + 1} />
              ))}
            </div>
          ) : (
            <div class="empty-sheet">
              <p class="empty-sheet__title">
                {topic ? "Nothing on this topic yet." : "The first sheet is still being drawn."}
              </p>
              <p>
                {topic
                  ? "Try another topic, or read the full index."
                  : "The pipeline is reading sources now. Published explainers will appear here after review."}
              </p>
              <a class="text-link" href={topic ? "/" : "/about"}>
                {topic ? "Back to the full index" : "How the pipeline works"}{" "}
                <IconArrowRight size={15} />
              </a>
            </div>
          )}

          {nextHref ? (
            <div class="pagination">
              <a class="pagination__next" href={nextHref}>
                Next sheet <IconArrowRight size={15} />
              </a>
            </div>
          ) : null}
        </section>

        {isFirstPage && pending.length > 0 ? (
          <section class="bench-section" aria-labelledby="bench-title">
            <div class="section-head">
              <h2 id="bench-title">On the bench</h2>
              <span class="section-head__meta">In the pipeline / not yet published</span>
            </div>
            <p class="bench-section__note">
              These posts have been discovered. They appear without an explainer until a draft
              passes review.
            </p>
            <div class="feed-list feed-list--dense">
              {pending.map((article, index) => (
                <FeedItem article={article} index={index + 1} pending />
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </Layout>,
  );
}
