import type { Context } from "hono";
import type { AppEnv } from "../../shared/env";
import {
  SEARCH_MAX_PAGE,
  SEARCH_PAGE_SIZE,
  searchArticlePage,
  type SearchSort,
} from "../../infrastructure/db";
import { Layout } from "../components/layout";
import { FeedItem } from "../components/feed-item";
import { IconArrowRight } from "../components/icons";

const MAX_QUERY_LENGTH = 120;

function searchHref(query: string, sort: SearchSort, page = 1): string {
  const params = new URLSearchParams({ q: query });
  if (sort === "newest") params.set("sort", "newest");
  if (page > 1) params.set("page", String(page));
  return `/search?${params.toString()}`;
}

export async function renderSearch(c: Context<AppEnv>) {
  const query = (c.req.query("q") ?? "").trim().slice(0, MAX_QUERY_LENGTH);
  const sort: SearchSort = c.req.query("sort") === "newest" ? "newest" : "relevance";
  const rawPage = Number.parseInt(c.req.query("page") ?? "1", 10);
  const page = Number.isFinite(rawPage) ? Math.min(Math.max(rawPage, 1), SEARCH_MAX_PAGE) : 1;
  const { items: results, total, hasMore } = query
    ? await searchArticlePage(c.env.DB, query, { page, sort })
    : { items: [], total: 0, hasMore: false };
  const path = query ? searchHref(query, sort, page) : "/search";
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

        <form class="login-form" action="/search" method="get" role="search">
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
          <button class="button" type="submit">
            Search
          </button>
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
                  <a class="text-link" href={searchHref(query, "relevance")}>Best match</a>
                )}
                <span class="sep" aria-hidden="true"> / </span>
                {sort === "newest" ? (
                  <span aria-current="true">Newest first</span>
                ) : (
                  <a class="text-link" href={searchHref(query, "newest")}>Newest first</a>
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
                <FeedItem article={article} index={offset + index + 1} />
              ))}
            </div>
            {page > 1 || hasMore ? (
              <nav class="pagination search-pagination" aria-label="Search result pages">
                {page > 1 ? (
                  <a class="text-link" href={searchHref(query, sort, page - 1)} rel="prev">
                    Previous results
                  </a>
                ) : null}
                {hasMore ? (
                  <a class="pagination__next" href={searchHref(query, sort, page + 1)} rel="next">
                    More results <IconArrowRight size={15} />
                  </a>
                ) : null}
              </nav>
            ) : null}
          </section>
        ) : query && page > 1 && total > 0 ? (
          <div class="empty-sheet">
            <p class="empty-sheet__title">No more results.</p>
            <a class="text-link" href={searchHref(query, sort)}>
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
