import type { Context } from "hono";
import type { AppEnv } from "../../shared/env";
import {
  getPublishedRevisionIdBySlug,
  getPublicationVersion,
  getSiteState,
  listSources,
  listTopics,
  type SiteState,
} from "../../infrastructure/db";

const VERSION_TTL_MS = 30_000;
const SITE_STATE_KEY = "https://site-state.internal/v1";
const TOPICS_KEY = "https://topics.internal/v1";
const SOURCES_KEY = "https://sources.internal/v1";
const SITE_STATE_KV_TTL = 21_600;
const TOPICS_KV_TTL = 21_600;
const SOURCES_KV_TTL = 3_600;
export const ARTICLE_CACHE_SECONDS = 6 * 60 * 60;
// Workers must not share I/O promises across requests, so only the resolved
// value is memoized.
let versionMemo: { value: string; at: number } | null = null;

async function publicationVersion(c: Context<AppEnv>): Promise<string> {
  if (versionMemo && Date.now() - versionMemo.at < VERSION_TTL_MS) return versionMemo.value;
  const value = await getPublicationVersion(c.env.DB);
  versionMemo = { value, at: Date.now() };
  return value;
}

function defaultCache(): Cache | null {
  if (typeof caches === "undefined") return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

async function waitUntil(
  c: Context<AppEnv>,
  promise: Promise<unknown> | undefined,
): Promise<void> {
  if (!promise) return;
  const safe = Promise.resolve(promise).catch(() => {});
  try {
    c.executionCtx.waitUntil(safe);
  } catch {
    await safe;
  }
}

function freshSiteState(c: Context<AppEnv>): Promise<SiteState> {
  // 30s of count staleness is invisible to readers and keeps scanner traffic
  // (404s, junk filters) from re-running the COUNT scans on every request.
  return getSiteState(c.env.DB, { maxAgeMs: 30_000 });
}

async function cachedJson<T>(
  c: Context<AppEnv>,
  keyBase: string,
  kvKeySuffix: string,
  kvTtlSeconds: number,
  load: () => Promise<T>,
): Promise<T> {
  const cache = defaultCache();
  const kv = c.env.CACHE_KV;
  if (c.env.ENVIRONMENT !== "production" || (!cache && !kv)) {
    return load();
  }

  let version: string | null = null;
  let key: Request | null = null;
  try {
    version = await publicationVersion(c);
    key = new Request(`${keyBase}?v=${encodeURIComponent(version)}`, { method: "GET" });
  } catch {
    // Version lookup is best effort; fall through to a fresh D1 read.
  }

  if (cache && key) {
    try {
      const hit = await cache.match(key);
      if (hit) return (await hit.json()) as T;
    } catch {
      // Cache reads are best effort; fall through to KV or D1.
    }
  }

  const kvKey = kv && version !== null ? `v:${version}:${kvKeySuffix}` : null;
  if (kv && kvKey) {
    try {
      const kvHit = await kv.get<T>(kvKey, "json");
      if (kvHit !== null) {
        if (cache && key) {
          try {
            await waitUntil(
              c,
              cache.put(
                key,
                new Response(JSON.stringify(kvHit), {
                  headers: {
                    "Content-Type": "application/json",
                    "Cache-Control": "max-age=3600",
                  },
                }),
              ),
            );
          } catch {
            // Backfill failure must not fail the request.
          }
        }
        return kvHit;
      }
    } catch {
      // KV reads are best effort; fall through to a fresh D1 read.
    }
  }

  const value = await load();

  if (cache && key) {
    try {
      await waitUntil(
        c,
        cache.put(
          key,
          new Response(JSON.stringify(value), {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "max-age=3600",
            },
          }),
        ),
      );
    } catch {
      // A failed L1 write must not fail the request; the value is still returned.
    }
  }

  if (kv && kvKey) {
    try {
      await waitUntil(
        c,
        kv.put(kvKey, JSON.stringify(value), { expirationTtl: kvTtlSeconds }),
      );
    } catch {
      // A failed L2 write must not fail the request; the value is still returned.
    }
  }

  return value;
}

export async function cachedSiteState(c: Context<AppEnv>): Promise<SiteState> {
  const existing = c.get("site");
  if (existing) return existing;
  return cachedJson(c, SITE_STATE_KEY, "site-state", SITE_STATE_KV_TTL, () => freshSiteState(c));
}

export type CachedTopic = Awaited<ReturnType<typeof listTopics>>[number];

export async function cachedTopics(c: Context<AppEnv>): Promise<CachedTopic[]> {
  return cachedJson(c, TOPICS_KEY, "topics", TOPICS_KV_TTL, () => listTopics(c.env.DB));
}

export type CachedSource = Awaited<ReturnType<typeof listSources>>[number];

export async function cachedSources(c: Context<AppEnv>): Promise<CachedSource[]> {
  return cachedJson(c, SOURCES_KEY, "sources", SOURCES_KV_TTL, () => listSources(c.env.DB));
}

async function loadSite(c: Context<AppEnv>, enabled: boolean): Promise<void> {
  if (!enabled || c.get("site")) return;
  try {
    c.set("site", await cachedSiteState(c));
  } catch {
    c.set("site", { published: 0, sources: 0, topics: 0, inReview: 0, publicationVersion: "0" });
  }
}

function baseKeyUrl(c: Context<AppEnv>): URL {
  const url = new URL(c.req.url);
  const keyUrl = new URL(url.pathname, url.origin);
  for (const name of ["topic", "source", "cursor", "limit", "q", "sort", "page"]) {
    const value = url.searchParams.get(name);
    if (value !== null) keyUrl.searchParams.set(name, value);
  }
  return keyUrl;
}

export async function cachePage(
  c: Context<AppEnv>,
  ttlSeconds: number,
  render: () => Response | Promise<Response>,
  options: { site?: boolean; articleSlug?: string; globalTtlSeconds?: number } = {},
): Promise<Response> {
  const withSite = options.site !== false;
  if (c.env.ENVIRONMENT !== "production") {
    await loadSite(c, withSite);
    return render();
  }

  const kv = c.env.CACHE_KV;
  let key: Request;
  let kvKey: string | null = null;
  if (options.articleSlug) {
    let revisionId: string | null;
    try {
      revisionId = await getPublishedRevisionIdBySlug(c.env.DB, options.articleSlug);
    } catch {
      await loadSite(c, withSite);
      return render();
    }
    if (!revisionId) {
      // Missing or unpublished slugs must 404 without reading or writing a
      // cache entry, so a stale page can never outlive an unpublish.
      await loadSite(c, withSite);
      return render();
    }
    try {
      const keyUrl = baseKeyUrl(c);
      keyUrl.searchParams.set("__r", revisionId);
      key = new Request(keyUrl.toString(), { method: "GET" });
    } catch {
      await loadSite(c, withSite);
      return render();
    }
  } else {
    let version: string;
    try {
      version = await publicationVersion(c);
    } catch {
      await loadSite(c, withSite);
      return render();
    }

    try {
      const keyUrl = baseKeyUrl(c);
      // Only cache parameterless global routes in KV so filtered/paginated queries
      // never expand KV write volume.
      if (
        kv &&
        options.globalTtlSeconds &&
        options.globalTtlSeconds >= 60 &&
        keyUrl.search === ""
      ) {
        kvKey = `v:${version}:page:${keyUrl.pathname}`;
      }
      keyUrl.searchParams.set("__v", version);
      key = new Request(keyUrl.toString(), { method: "GET" });
    } catch {
      await loadSite(c, withSite);
      return render();
    }
  }

  const cache = defaultCache();
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch {
      // Cache reads are best effort; fall through to KV or origin.
    }
  }

  if (kv && kvKey) {
    try {
      const kvHit = await kv.get<{ body: string; headers: Array<[string, string]> }>(
        kvKey,
        "json",
      );
      if (kvHit && typeof kvHit.body === "string" && Array.isArray(kvHit.headers)) {
        const restored = new Response(kvHit.body, {
          status: 200,
          headers: new Headers(kvHit.headers),
        });
        if (cache) {
          try {
            await waitUntil(c, cache.put(key, restored.clone()));
          } catch {
            // Backfill failure must not fail the request.
          }
        }
        return restored;
      }
    } catch {
      // KV reads are best effort; fall through to origin render.
    }
  }

  await loadSite(c, withSite);
  const response = await render();
  if (response.status !== 200) return response;

  const headers = new Headers(response.headers);
  headers.set(
    "Cache-Control",
    `public, max-age=0, s-maxage=${ttlSeconds}, stale-while-revalidate=${ttlSeconds * 2}`,
  );
  const cacheable = new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });

  if (cache) {
    try {
      await waitUntil(c, cache.put(key, cacheable.clone()));
    } catch {
      // The test harness and some local runtimes do not expose an execution context.
    }
  }

  if (kv && kvKey) {
    const ttl = options.globalTtlSeconds!;
    const kvClone = cacheable.clone();
    try {
      await waitUntil(
        c,
        (async () => {
          const body = await kvClone.text();
          const headerEntries: Array<[string, string]> = [];
          kvClone.headers.forEach((value, name) => {
            headerEntries.push([name, value]);
          });
          await kv.put(kvKey, JSON.stringify({ body, headers: headerEntries }), {
            expirationTtl: ttl,
          });
        })(),
      );
    } catch {
      // KV write failure must not fail the request.
    }
  }

  return cacheable;
}
