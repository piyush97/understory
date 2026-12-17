import type { Context } from "hono";
import type { AppEnv } from "../../shared/env";
import { TOPIC_IDS } from "../../content/topics";
import {
  SEARCH_MAX_PAGE,
  SEARCH_PAGE_SIZE,
  searchArticlePage,
  type SearchSort,
} from "../../infrastructure/db";
import { cachedSources, cachedTopics } from "../lib/cache";
import { Layout } from "../components/layout";
import { FeedItem } from "../components/feed-item";
import { IconArrowRight } from "../components/icons";

const MAX_QUERY_LENGTH = 120;
const SOURCE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,79}$/i;

function searchHref(
  query: string,
  sort: SearchSort,
  page = 1,
  topic?: string | null,
  source?: string | null,
): string {
  const params = new URLSearchParams({ q: query });
  if (topic) params.set("topic", topic);
  if (source) params.set("source", source);
  if (sort === "newest") params.set("sort", "newest");
  if (page > 1) params.set("page", String(page));
  return `/search?${params.toString()}`;
}

export async function renderSearch(c: Context<AppEnv>) {
  const query = (c.req.query("q") ?? "").trim().slice(0, MAX_QUERY_LENGTH);
  const rawTopic = c.req.query("topic")?.trim() || null;
  const topicId = rawTopic && TOPIC_IDS.includes(rawTopic) ? rawTopic : null;
  const rawSource = c.req.query("source")?.trim() || null;
  const sourceId = rawSource && SOURCE_ID_PATTERN.test(rawSource) ? rawSource : null;
  const sort: SearchSort = c.req.query("sort") === "newest" ? "newest" : "relevance";
  const rawPage = Number.parseInt(c.req.query("page") ?? "1", 10);
  const page = Number.isFinite(rawPage) ? Math.min(Math.max(rawPage, 1), SEARCH_MAX_PAGE) : 1;

  const [topics, sources, searchResult] = await Promise.all([
    cachedTopics(c),
    cachedSources(c),
    query
      ? searchArticlePage(c.env.DB, query, { page, sort, topic: topicId, source: sourceId })
      : Promise.resolve({ items: [], total: 0, hasMore: false }),
  ]);

  const { items: results, total, hasMore } = searchResult;
  const path = query ? searchHref(query, sort, page, topicId, sourceId) : "/search";
  const title = query ? `Search: ${query}` : "Search";
  const offset = (page - 1) * SEARCH_PAGE_SIZE;
  const shown = results.length > 0 ? `${offset + 1}–${offset + results.length}` : "";

  return c.render(
    <Layout
      title={title}
      description="Search Understory explainers by keyword: mechanisms, systems, and the trade-offs behind the announcement."
      path={path}
      site={c.get("site")}
      siteUrl={c.env.SITE_URL}
      active="search"
      noindex
    >
      <div class="page page--index">
        <header class="page-head">
          <h1>Search</h1>
          <p>
            Find explainers by keyword. Results cover titles, deks, and the explainer body, and
            a match in the title ranks first.
          </p>
        </header>

        <form class="login-form search-form" action="/search" method="get" role="search">
          <div class="search-form__main">
            <label class="field-label" for="search-q">
              Search explainers
            </label>
            {sort === "newest" ? <input type="hidden" name="sort" value="newest" /> : null}
            <input
              id="search-q"
              name="q"
              type="search"
              value={query}
              maxlength={MAX_QUERY_LENGTH}
              autocomplete="off"
              required
            />
          </div>
          <div class="search-form__filters">
            <div>
              <label class="field-label" for="search-topic">
                Topic
              </label>
              <select id="search-topic" name="topic">
                <option value="">All topics</option>
                {topics
                  .filter((item) => item.count > 0)
                  .map((item) => (
                    <option value={item.id} selected={topicId === item.id}>
                      {item.label}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label class="field-label" for="search-source">
                Publisher
              </label>
              <select id="search-source" name="source">
                <option value="">All publishers</option>
                {sources
                  .filter((item) => item.explainedCount > 0)
                  .map((item) => (
                    <option value={item.id} selected={sourceId === item.id}>
                      {item.name}
                    </option>
                  ))}
              </select>
            </div>
            <button class="button button--primary" type="submit">
              Search
            </button>
          </div>
        </form>

        {query ? (
          <div class="search-meta">
            <p class="page-note" role="status">
              {total === 0
                ? `No explainers match “${query}”.`
                : total === 1
                  ? `1 explainer matches “${query}”.`
                  : page > 1 || hasMore
                    ? `${total.toLocaleString("en-US")} explainers match “${query}”. Showing ${shown}.`
                    : `${total.toLocaleString("en-US")} explainers match “${query}”.`}
            </p>
            {total > 1 ? (
              <p class="search-sort">
                <span class="field-label">Order</span>{" "}
                {sort === "relevance" ? (
                  <span aria-current="true">Best match</span>
                ) : (
                  <a class="text-link" href={searchHref(query, "relevance", 1, topicId, sourceId)}>Best match</a>
                )}
                <span class="sep" aria-hidden="true"> / </span>
                {sort === "newest" ? (
                  <span aria-current="true">Newest first</span>
                ) : (
                  <a class="text-link" href={searchHref(query, "newest", 1, topicId, sourceId)}>Newest first</a>
                )}
              </p>
            ) : null}
          </div>
        ) : (
          <p class="page-note">
            Try a system, a technique, or a term from a post you remember.
          </p>
        )}

        {results.length > 0 ? (
          <section class="feed-section" aria-label="Search results">
            <div class="feed-list">
              {results.map((article, index) => (
                <FeedItem article={article} index={offset + index + 1} snippet={article.snippet} />
              ))}
            </div>
            {page > 1 || hasMore ? (
              <nav class="pagination search-pagination" aria-label="Search result pages">
                {page > 1 ? (
                  <a class="text-link" href={searchHref(query, sort, page - 1, topicId, sourceId)} rel="prev">
                    Previous results
                  </a>
                ) : null}
                {hasMore ? (
                  <a class="pagination__next" href={searchHref(query, sort, page + 1, topicId, sourceId)} rel="next">
                    More results <IconArrowRight size={15} />
                  </a>
                ) : null}
              </nav>
            ) : null}
          </section>
        ) : query && page > 1 && total > 0 ? (
          <div class="empty-sheet">
            <p class="empty-sheet__title">No more results.</p>
            <a class="text-link" href={searchHref(query, sort, 1, topicId, sourceId)}>
              Back to the first page
            </a>
          </div>
        ) : query ? (
          <div class="empty-sheet">
            <p class="empty-sheet__title">Nothing filed under that yet.</p>
            <p>Try a shorter term, or browse the full index.</p>
            <a class="text-link" href="/">
              Back to the index
            </a>
          </div>
        ) : null}
      </div>
    </Layout>,
  );
}
