import { afterEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  getSiteState: vi.fn(),
  getPublicationVersion: vi.fn(),
  getPublishedRevisionIdBySlug: vi.fn(),
  listSources: vi.fn(),
  listTopics: vi.fn(),
}));
vi.mock("../src/infrastructure/db", () => db);

function ctx(
  url: string,
  waits: Promise<unknown>[] = [],
  envExtras: Record<string, unknown> = {},
): any {
  const store = new Map<string, unknown>();
  return {
    env: { ENVIRONMENT: "production", DB: {}, ...envExtras },
    req: { url },
    get: (key: string) => store.get(key),
    set: (key: string, value: unknown) => void store.set(key, value),
    executionCtx: { waitUntil: (p: Promise<unknown>) => { waits.push(p); } },
  };
}

function stubCache(hit = false) {
  const keys: string[] = [];
  const cache = {
    match: async () => (hit ? new Response("cached") : undefined),
    put: (r: Request) => {
      if (!r.url.startsWith("https://site-state.internal/")) keys.push(r.url);
      return Promise.resolve();
    },
  };
  vi.stubGlobal("caches", { default: cache });
  return keys;
}

function stubSiteStateCache(options: { hit?: unknown; fail?: boolean } = {}) {
  const puts: Array<{ url: string; body: string; cacheControl: string | null }> = [];
  const cache = {
    match: async () => {
      if (options.fail) throw new Error("cache down");
      if (options.hit === undefined) return undefined;
      return new Response(JSON.stringify(options.hit));
    },
    put: async (key: Request, response: Response) => {
      if (options.fail) throw new Error("cache down");
      puts.push({
        url: key.url,
        body: await response.text(),
        cacheControl: response.headers.get("Cache-Control"),
      });
    },
  };
  vi.stubGlobal("caches", { default: cache });
  return puts;
}

function stubKv(options: { initial?: Record<string, unknown>; failGet?: boolean; failPut?: boolean } = {}) {
  const store = new Map<string, string>();
  for (const [k, v] of Object.entries(options.initial ?? {})) {
    store.set(k, typeof v === "string" ? v : JSON.stringify(v));
  }
  const gets: string[] = [];
  const puts: Array<{ key: string; value: string; expirationTtl?: number }> = [];
  const kv = {
    get: vi.fn(async (key: string, type?: string) => {
      gets.push(key);
      if (options.failGet) throw new Error("kv read failed");
      const raw = store.get(key);
      if (raw === undefined) return null;
      return type === "json" ? JSON.parse(raw) : raw;
    }),
    put: vi.fn(async (key: string, value: string, putOpts?: { expirationTtl?: number }) => {
      if (options.failPut) throw new Error("kv write failed");
      puts.push({ key, value, expirationTtl: putOpts?.expirationTtl });
      store.set(key, value);
    }),
  };
  return { kv, gets, puts, store };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.resetModules();
});

async function load() {
  return (await import("../src/web/lib/cache")).cachePage;
}

async function loadCachedSiteState() {
  return (await import("../src/web/lib/cache")).cachedSiteState;
}

async function loadCachedTopics() {
  return (await import("../src/web/lib/cache")).cachedTopics;
}

async function loadCachedSources() {
  return (await import("../src/web/lib/cache")).cachedSources;
}

describe("cachedSiteState", () => {
  it("returns the cached state without running the count query on a hit", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    const cachedSiteState = await loadCachedSiteState();
    const cached = { published: 9, sources: 4, topics: 2, inReview: 1, publicationVersion: "7" };
    stubSiteStateCache({ hit: cached });
    const state = await cachedSiteState(ctx("https://x.test/"));
    expect(state).toEqual(cached);
    expect(db.getSiteState).not.toHaveBeenCalled();
  });

  it("stores the fresh state under the publication version on a miss", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    const fresh = { published: 3, sources: 1, topics: 2, inReview: 0, publicationVersion: "7" };
    db.getSiteState.mockResolvedValue(fresh);
    const cachedSiteState = await loadCachedSiteState();
    const puts = stubSiteStateCache();
    const waits: Promise<unknown>[] = [];
    const state = await cachedSiteState(ctx("https://x.test/", waits));
    await Promise.all(waits);
    expect(state).toEqual(fresh);
    expect(db.getSiteState).toHaveBeenCalledTimes(1);
    expect(puts).toHaveLength(1);
    expect(new URL(puts[0]!.url).searchParams.get("v")).toBe("7");
    expect(JSON.parse(puts[0]!.body)).toEqual(fresh);
    expect(puts[0]!.cacheControl).toBe("max-age=3600");
  });

  it("falls back to the database when the Cache API fails", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    const fresh = { published: 3, sources: 1, topics: 2, inReview: 0, publicationVersion: "7" };
    db.getSiteState.mockResolvedValue(fresh);
    const cachedSiteState = await loadCachedSiteState();
    stubSiteStateCache({ fail: true });
    const state = await cachedSiteState(ctx("https://x.test/"));
    expect(state).toEqual(fresh);
    expect(db.getSiteState).toHaveBeenCalledTimes(1);
  });
});

describe("cachedTopics", () => {
  const topics = [
    { id: "db", label: "Databases", description: null, sortOrder: 0, count: 3 },
    { id: "ai", label: "AI", description: "Models", sortOrder: 1, count: 2 },
  ];

  it("returns the cached topics without querying D1 on a hit", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    const cachedTopics = await loadCachedTopics();
    stubSiteStateCache({ hit: topics });
    const result = await cachedTopics(ctx("https://x.test/topics"));
    expect(result).toEqual(topics);
    expect(db.listTopics).not.toHaveBeenCalled();
  });

  it("stores the fresh topics under the publication version on a miss", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    db.listTopics.mockResolvedValue(topics);
    const cachedTopics = await loadCachedTopics();
    const puts = stubSiteStateCache();
    const waits: Promise<unknown>[] = [];
    const result = await cachedTopics(ctx("https://x.test/topics", waits));
    await Promise.all(waits);
    expect(result).toEqual(topics);
    expect(db.listTopics).toHaveBeenCalledTimes(1);
    expect(puts).toHaveLength(1);
    expect(new URL(puts[0]!.url).searchParams.get("v")).toBe("7");
    expect(JSON.parse(puts[0]!.body)).toEqual(topics);
    expect(puts[0]!.cacheControl).toBe("max-age=3600");
  });

  it("falls back to the database when the Cache API fails", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    db.listTopics.mockResolvedValue(topics);
    const cachedTopics = await loadCachedTopics();
    stubSiteStateCache({ fail: true });
    const result = await cachedTopics(ctx("https://x.test/topics"));
    expect(result).toEqual(topics);
    expect(db.listTopics).toHaveBeenCalledTimes(1);
  });
});

describe("cachedSources", () => {
  const sources = [
    { id: "src_cf", name: "Cloudflare", siteUrl: "https://blog.cloudflare.com", feedUrl: null, host: "blog.cloudflare.com", status: "active", articleCount: 5, explainedCount: 4 },
  ];

  it("returns cached sources without querying D1 on an L1 hit", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    const cachedSources = await loadCachedSources();
    stubSiteStateCache({ hit: sources });
    const result = await cachedSources(ctx("https://x.test/sources"));
    expect(result).toEqual(sources);
    expect(db.listSources).not.toHaveBeenCalled();
  });

  it("stores fresh sources under the publication version on an L1 miss", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    db.listSources.mockResolvedValue(sources);
    const cachedSources = await loadCachedSources();
    const puts = stubSiteStateCache();
    const waits: Promise<unknown>[] = [];
    const result = await cachedSources(ctx("https://x.test/sources", waits));
    await Promise.all(waits);
    expect(result).toEqual(sources);
    expect(db.listSources).toHaveBeenCalledTimes(1);
    expect(puts).toHaveLength(1);
    expect(new URL(puts[0]!.url).searchParams.get("v")).toBe("7");
    expect(JSON.parse(puts[0]!.body)).toEqual(sources);
    expect(puts[0]!.cacheControl).toBe("max-age=3600");
  });

  it("falls back to D1 when the Cache API fails", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    db.listSources.mockResolvedValue(sources);
    const cachedSources = await loadCachedSources();
    stubSiteStateCache({ fail: true });
    const result = await cachedSources(ctx("https://x.test/sources"));
    expect(result).toEqual(sources);
    expect(db.listSources).toHaveBeenCalledTimes(1);
  });
});

describe("CACHE_KV L2 for cached JSON helpers", () => {
  const freshState = { published: 3, sources: 1, topics: 2, inReview: 0, publicationVersion: "7" };
  const topics = [{ id: "db", label: "Databases", description: null, sortOrder: 0, count: 3 }];
  const sources = [{ id: "src_cf", name: "Cloudflare", siteUrl: "https://blog.cloudflare.com", feedUrl: null, host: "blog.cloudflare.com", status: "active", articleCount: 5, explainedCount: 4 }];

  it("serves site state, topics, and sources from KV on L1 miss and backfills L1 without hitting D1", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    const l1Puts = stubSiteStateCache();
    const { kv, gets } = stubKv({
      initial: {
        "v:7:site-state": freshState,
        "v:7:topics": topics,
        "v:7:sources": sources,
      },
    });
    const waits: Promise<unknown>[] = [];

    const cachedSiteState = await loadCachedSiteState();
    const cachedTopics = await loadCachedTopics();
    const cachedSources = await loadCachedSources();

    expect(await cachedSiteState(ctx("https://x.test/", waits, { CACHE_KV: kv }))).toEqual(freshState);
    expect(await cachedTopics(ctx("https://x.test/topics", waits, { CACHE_KV: kv }))).toEqual(topics);
    expect(await cachedSources(ctx("https://x.test/sources", waits, { CACHE_KV: kv }))).toEqual(sources);
    await Promise.all(waits);

    expect(gets).toEqual(["v:7:site-state", "v:7:topics", "v:7:sources"]);
    expect(db.getSiteState).not.toHaveBeenCalled();
    expect(db.listTopics).not.toHaveBeenCalled();
    expect(db.listSources).not.toHaveBeenCalled();
    expect(l1Puts).toHaveLength(3);
  });

  it("writes L1 and KV with expected keys and TTLs on L1+KV miss", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    db.getSiteState.mockResolvedValue(freshState);
    db.listTopics.mockResolvedValue(topics);
    db.listSources.mockResolvedValue(sources);
    const l1Puts = stubSiteStateCache();
    const { kv, puts } = stubKv();
    const waits: Promise<unknown>[] = [];

    const cachedSiteState = await loadCachedSiteState();
    const cachedTopics = await loadCachedTopics();
    const cachedSources = await loadCachedSources();

    expect(await cachedSiteState(ctx("https://x.test/", waits, { CACHE_KV: kv }))).toEqual(freshState);
    expect(await cachedTopics(ctx("https://x.test/topics", waits, { CACHE_KV: kv }))).toEqual(topics);
    expect(await cachedSources(ctx("https://x.test/sources", waits, { CACHE_KV: kv }))).toEqual(sources);
    await Promise.all(waits);

    expect(l1Puts).toHaveLength(3);
    expect(puts).toEqual([
      { key: "v:7:site-state", value: JSON.stringify(freshState), expirationTtl: 21_600 },
      { key: "v:7:topics", value: JSON.stringify(topics), expirationTtl: 21_600 },
      { key: "v:7:sources", value: JSON.stringify(sources), expirationTtl: 3_600 },
    ]);
  });

  it("falls back cleanly to D1 when KV read or write fails", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    db.getSiteState.mockResolvedValue(freshState);
    stubSiteStateCache();
    const { kv } = stubKv({ failGet: true, failPut: true });
    const waits: Promise<unknown>[] = [];
    const cachedSiteState = await loadCachedSiteState();

    const state = await cachedSiteState(ctx("https://x.test/", waits, { CACHE_KV: kv }));
    await Promise.all(waits);

    expect(state).toEqual(freshState);
    expect(db.getSiteState).toHaveBeenCalledTimes(1);
  });
});

describe("cachePage key", () => {
  it("ignores unknown query params", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    const cachePage = await load();
    const keys = stubCache();
    await cachePage(ctx("https://x.test/?utm=1&x=2"), 60, () => new Response("a"));
    await cachePage(ctx("https://x.test/?x=3"), 60, () => new Response("a"));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("keeps topic, source, sort, page, and cursor", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    const cachePage = await load();
    const keys = stubCache();
    await cachePage(ctx("https://x.test/?topic=db&source=src_cf&cursor=abc&sort=newest&page=2&x=1"), 60, () => new Response("a"));
    const url = new URL(keys[0]!);
    expect(url.searchParams.get("topic")).toBe("db");
    expect(url.searchParams.get("source")).toBe("src_cf");
    expect(url.searchParams.get("cursor")).toBe("abc");
    expect(url.searchParams.get("sort")).toBe("newest");
    expect(url.searchParams.get("page")).toBe("2");
    expect(url.searchParams.has("x")).toBe(false);
    expect(url.searchParams.get("__v")).toBe("7");
  });

  it("keeps the search query, sort, and page so each result page caches separately", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    const cachePage = await load();
    const keys = stubCache();
    await cachePage(ctx("https://x.test/search?q=kafka"), 60, () => new Response("a"));
    await cachePage(ctx("https://x.test/search?q=kafka&sort=newest"), 60, () => new Response("a"));
    await cachePage(ctx("https://x.test/search?q=kafka&sort=newest&page=2"), 60, () => new Response("a"));
    expect(new Set(keys).size).toBe(3);
    const url = new URL(keys[2]!);
    expect(url.searchParams.get("sort")).toBe("newest");
    expect(url.searchParams.get("page")).toBe("2");
  });
});

describe("cachePage article key", () => {
  async function loadFresh() {
    vi.resetModules();
    return (await import("../src/web/lib/cache")).cachePage;
  }

  it("keys article pages by slug and revision, unaffected by other publishes", async () => {
    db.getPublishedRevisionIdBySlug.mockResolvedValue("rev-1");
    db.getPublicationVersion.mockResolvedValue("7");
    db.getSiteState.mockResolvedValue({ published: 1, publicationVersion: "7" });
    const keys = stubCache();

    let cachePage = await load();
    await cachePage(ctx("https://x.test/articles/foo"), 60, () => new Response("a"), {
      articleSlug: "foo",
    });

    db.getPublicationVersion.mockResolvedValue("8");
    cachePage = await loadFresh();
    await cachePage(ctx("https://x.test/articles/foo"), 60, () => new Response("a"), {
      articleSlug: "foo",
    });

    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(new URL(keys[0]!).searchParams.get("__r")).toBe("rev-1");
    expect(new URL(keys[0]!).searchParams.has("__v")).toBe(false);

    db.getPublishedRevisionIdBySlug.mockResolvedValue("rev-2");
    cachePage = await loadFresh();
    await cachePage(ctx("https://x.test/articles/foo"), 60, () => new Response("a"), {
      articleSlug: "foo",
    });

    expect(keys).toHaveLength(3);
    expect(keys[2]).not.toBe(keys[0]);
    expect(new URL(keys[2]!).searchParams.get("__r")).toBe("rev-2");
  });

  it("never reads or writes the cache for a slug without a published revision", async () => {
    db.getPublishedRevisionIdBySlug.mockResolvedValue(null);
    const matched: string[] = [];
    const written: string[] = [];
    const match = vi.fn(async (req: Request) => {
      matched.push(req.url);
      return undefined;
    });
    const put = vi.fn(async (req: Request) => {
      written.push(req.url);
    });
    vi.stubGlobal("caches", { default: { match, put } });
    const cachePage = await load();
    const render = vi.fn(() => new Response("missing", { status: 404 }));

    const response = await cachePage(ctx("https://x.test/articles/gone"), 60, render, {
      articleSlug: "gone",
    });

    expect(response.status).toBe(404);
    expect(render).toHaveBeenCalledTimes(1);
    expect(matched.filter((url) => url.includes("/articles/gone"))).toHaveLength(0);
    expect(written.filter((url) => url.includes("/articles/gone"))).toHaveLength(0);
  });
});

describe("cachePage site state", () => {
  it("loads the full site state only when rendering", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    db.getSiteState.mockResolvedValue({ published: 3, publicationVersion: "7" });
    const cachePage = await load();
    stubCache(false);
    const c = ctx("https://x.test/");
    const response = await cachePage(c, 60, () => {
      expect(c.get("site")).toMatchObject({ published: 3 });
      return new Response("fresh");
    });
    expect(await response.text()).toBe("fresh");
    expect(db.getSiteState).toHaveBeenCalledTimes(1);
  });

  it("skips the counting queries on a cache hit", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    const cachePage = await load();
    stubCache(true);
    const render = vi.fn(() => new Response("fresh"));
    const response = await cachePage(ctx("https://x.test/"), 60, render);
    expect(await response.text()).toBe("cached");
    expect(render).not.toHaveBeenCalled();
    expect(db.getSiteState).not.toHaveBeenCalled();
  });

  it("skips site counts for routes that do not render the layout", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    const cachePage = await load();
    stubCache(false);
    await cachePage(ctx("https://x.test/api/articles"), 60, () => new Response("{}"), { site: false });
    expect(db.getSiteState).not.toHaveBeenCalled();
  });

  it("renders with zero counts when site state cannot load", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    db.getSiteState.mockRejectedValue(new Error("d1 down"));
    const cachePage = await load();
    stubCache(false);
    const c = ctx("https://x.test/");
    await cachePage(c, 60, () => {
      expect(c.get("site")).toMatchObject({ published: 0, publicationVersion: "0" });
      return new Response("ok");
    });
  });

  it("does not share an in-flight version lookup across requests", async () => {
    const pending: Array<(value: string) => void> = [];
    db.getPublicationVersion.mockImplementation(() => new Promise<string>((r) => { pending.push(r); }));
    const cachePage = await load();
    stubCache(false);
    const first = cachePage(ctx("https://x.test/"), 60, () => new Response("a"));
    const second = cachePage(ctx("https://x.test/about"), 60, () => new Response("b"));
    await Promise.resolve();
    expect(db.getPublicationVersion).toHaveBeenCalledTimes(2);
    for (const resolve of pending) resolve("7");
    await Promise.allSettled([first, second]);
  });

  it("reuses the publication version for 30 seconds", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    const cachePage = await load();
    stubCache(false);
    await cachePage(ctx("https://x.test/"), 60, () => new Response("a"));
    await cachePage(ctx("https://x.test/about"), 60, () => new Response("b"));
    expect(db.getPublicationVersion).toHaveBeenCalledTimes(1);
  });
});

describe("cachePage KV L2", () => {
  it("serves parameterless global pages from KV on L1 miss, preserves headers, and backfills L1", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    const l1Puts: Array<{ url: string; body: string; cacheControl: string | null }> = [];
    vi.stubGlobal("caches", {
      default: {
        match: async () => undefined,
        put: async (req: Request, res: Response) => {
          l1Puts.push({
            url: req.url,
            body: await res.text(),
            cacheControl: res.headers.get("Cache-Control"),
          });
        },
      },
    });
    const { kv, gets } = stubKv({
      initial: {
        "v:7:page:/sitemap.xml": {
          body: "<urlset/>",
          headers: [
            ["content-type", "application/xml; charset=utf-8"],
            ["cache-control", "public, max-age=0, s-maxage=3600, stale-while-revalidate=7200"],
            ["x-frame-options", "DENY"],
          ],
        },
      },
    });
    const cachePage = await load();
    const render = vi.fn(() => new Response("fresh"));
    const waits: Promise<unknown>[] = [];

    const response = await cachePage(
      ctx("https://x.test/sitemap.xml", waits, { CACHE_KV: kv }),
      3600,
      render,
      { site: false, globalTtlSeconds: 21_600 },
    );
    await Promise.all(waits);

    expect(await response.text()).toBe("<urlset/>");
    expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(gets).toEqual(["v:7:page:/sitemap.xml"]);
    expect(render).not.toHaveBeenCalled();
    expect(db.getSiteState).not.toHaveBeenCalled();
    expect(l1Puts).toHaveLength(1);
    expect(l1Puts[0]!.url).toContain("/sitemap.xml?__v=7");
  });

  it("renders once and writes both L1 and KV on L1+KV miss for parameterless routes", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    db.getSiteState.mockResolvedValue({ published: 5, sources: 2, topics: 3, inReview: 0, publicationVersion: "7" });
    const keys = stubCache(false);
    const { kv, puts } = stubKv();
    const cachePage = await load();
    const waits: Promise<unknown>[] = [];

    const response = await cachePage(
      ctx("https://x.test/?utm=ignored", waits, { CACHE_KV: kv }),
      600,
      () => new Response("<h1>Home</h1>", {
        headers: { "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY" },
      }),
      { globalTtlSeconds: 900 },
    );
    await Promise.all(waits);

    expect(await response.text()).toBe("<h1>Home</h1>");
    expect(keys).toHaveLength(1);
    const pagePuts = puts.filter((put) => put.key.includes(":page:"));
    expect(pagePuts).toHaveLength(1);
    expect(pagePuts[0]!.key).toBe("v:7:page:/");
    expect(pagePuts[0]!.expirationTtl).toBe(900);
    const stored = JSON.parse(pagePuts[0]!.value) as { body: string; headers: Array<[string, string]> };
    expect(stored.body).toBe("<h1>Home</h1>");
    expect(new Headers(stored.headers).get("X-Frame-Options")).toBe("DENY");
  });

  it("never reads or writes page entries in KV for filtered routes or article routes", async () => {
    db.getPublicationVersion.mockResolvedValue("7");
    db.getPublishedRevisionIdBySlug.mockResolvedValue("rev-1");
    db.getSiteState.mockResolvedValue({ published: 5, sources: 2, topics: 3, inReview: 0, publicationVersion: "7" });
    stubCache(false);
    const { kv, gets, puts } = stubKv();
    const cachePage = await load();
    const waits: Promise<unknown>[] = [];

    for (const url of [
      "https://x.test/?source=src_cf",
      "https://x.test/?topic=db",
      "https://x.test/feed.xml?topic=db",
    ]) {
      await cachePage(ctx(url, waits, { CACHE_KV: kv }), 3600, () => new Response("ok"), {
        globalTtlSeconds: 21_600,
      });
    }
    await cachePage(ctx("https://x.test/articles/foo", waits, { CACHE_KV: kv }), 3600, () => new Response("art"), {
      articleSlug: "foo",
      globalTtlSeconds: 21_600,
    });
    await Promise.all(waits);

    expect(gets.filter((key) => key.includes(":page:"))).toHaveLength(0);
    expect(puts.filter((put) => put.key.includes(":page:"))).toHaveLength(0);
    expect(gets.some((key) => key.startsWith("v:7:page:"))).toBe(false);
    expect(puts.some((put) => put.key.startsWith("v:7:page:"))).toBe(false);
  });
});
