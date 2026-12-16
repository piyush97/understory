import { Hono } from "hono";
import { jsxRenderer } from "hono/jsx-renderer";
import type { AppEnv, Bindings } from "../shared/env";
import { bool } from "../shared/env";
import { getSiteState } from "../infrastructure/db";
import { ARTICLE_CACHE_SECONDS, cachePage } from "./lib/cache";
import { renderFeed } from "./routes/feed";
import { renderArticle } from "./routes/article";
import { renderTopics } from "./routes/topics";
import { renderSources } from "./routes/sources";
import { renderAbout } from "./routes/about";
import { renderBookmarks } from "./routes/bookmarks";
import { renderSearch } from "./routes/search";
import {
  handleApprove,
  handleDiscover,
  handleLogin,
  handleLogout,
  handleMintKey,
  handleRegenerate,
  handleReject,
  handleRescue,
  handleRetryJob,
  handleRevokeKey,
  handleSourceStatus,
  renderAdmin,
  renderReview,
} from "./routes/admin";
import { renderApiArticle, renderApiArticles } from "./routes/api";
import {
  renderApiV1Article,
  renderApiV1Articles,
  renderApiV1Changes,
  renderApiV1Revision,
  renderApiV1Usage,
} from "./routes/api-v1";
import { renderFeedXml, renderLlmsFullTxt, renderLlmsTxt, renderRobots, renderSitemap } from "./routes/meta";
import { renderError, renderNotFound } from "./routes/not-found";

const app = new Hono<AppEnv>();

// Before DB/rendering middleware: login, 404 and 500 responses must also be private.
app.use("*", async (c, next) => {
  const admin = c.req.path === "/admin" || c.req.path.startsWith("/admin/");
  if (admin) c.header("Cache-Control", "no-store");
  await next();
  if (admin) c.header("Cache-Control", "no-store");
});

app.use("*", async (c, next) => {
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  c.header(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "img-src 'self' data:",
      "style-src 'self'",
      "font-src 'self'",
      "script-src 'self'",
      "connect-src 'self'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
  );
  if (c.env.ENVIRONMENT === "production") {
    c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  await next();
});

// Below the headers middleware so /health carries the same security headers as
// every other route, and above the site-state middleware so it stays cheap.
app.get("/health", async (c) => {
  try {
    await c.env.DB.prepare("SELECT 1").first();
    return c.json({
      ok: true,
      service: "understory-web",
      environment: c.env.ENVIRONMENT,
      time: new Date().toISOString(),
    });
  } catch {
    return c.json({ ok: false, service: "understory-web", error: "database_unreachable" }, 503);
  }
});

// Public pages load counts inside cachePage on a cache miss only; the admin
// desk always needs them. This keeps cached views at zero counting queries.
app.use("*", async (c, next) => {
  const admin = c.req.path === "/admin" || c.req.path.startsWith("/admin/");
  if (admin && c.req.method === "POST") {
    const origin = c.req.header("origin");
    let expected: string | null = null;
    try {
      expected = new URL(c.env.SITE_URL).origin;
    } catch {
      // A missing SITE_URL is validated at deploy time; fail CLOSED here.
    }
    if (!origin || origin !== expected) return c.text("Forbidden", 403);
  }
  if (admin) {
    try {
      c.set("site", await getSiteState(c.env.DB));
    } catch {
      c.set("site", {
        published: 0,
        sources: 0,
        topics: 0,
        inReview: 0,
        publicationVersion: "0",
      });
    }
  }
  await next();
});

app.use("*", jsxRenderer(undefined, { docType: true }));

app.use("/api/*", async (c, next) => {
  await next();
  c.header("Access-Control-Allow-Origin", "*");
  c.header("Access-Control-Allow-Methods", "GET, OPTIONS");
});

app.options("/api/*", (c) => c.body(null, 204));

app.get("/", (c) => {
  const filtered = Boolean(c.req.query("topic") || c.req.query("source") || c.req.query("cursor"));
  return cachePage(c, filtered ? 3600 : 600, () => renderFeed(c), filtered ? {} : { globalTtlSeconds: 900 });
});
app.get("/articles/:slug", (c) =>
  cachePage(c, ARTICLE_CACHE_SECONDS, () => renderArticle(c), {
    articleSlug: c.req.param("slug"),
  }),
);
app.get("/topics", (c) => cachePage(c, 3600, () => renderTopics(c), { globalTtlSeconds: 21_600 }));
app.get("/sources", (c) => cachePage(c, 3600, () => renderSources(c), { globalTtlSeconds: 3_600 }));
app.get("/about", (c) => cachePage(c, 3600, () => renderAbout(c)));
app.get("/bookmarks", (c) => cachePage(c, 3600, () => renderBookmarks(c)));
app.get("/search", (c) => cachePage(c, 600, () => renderSearch(c)));

app.get("/api/articles", (c) => cachePage(c, 300, () => renderApiArticles(c), { site: false }));
app.get("/api/articles/:slug", (c) => cachePage(c, 900, () => renderApiArticle(c), { site: false }));

app.get("/api/v1/articles", (c) => renderApiV1Articles(c));
app.get("/api/v1/articles/:id", (c) => renderApiV1Article(c));
app.get("/api/v1/articles/:id/revisions/:revisionId", (c) => renderApiV1Revision(c));
app.get("/api/v1/changes", (c) => renderApiV1Changes(c));
app.get("/api/v1/usage", (c) => renderApiV1Usage(c));

app.get("/robots.txt", (c) => cachePage(c, 3600, () => renderRobots(c), { site: false }));
app.get("/sitemap.xml", (c) => cachePage(c, 3600, () => renderSitemap(c), { site: false, globalTtlSeconds: 21_600 }));
app.get("/feed.xml", (c) => cachePage(c, 3600, () => renderFeedXml(c), { site: false, globalTtlSeconds: 21_600 }));
app.get("/llms.txt", (c) => cachePage(c, 3600, () => renderLlmsTxt(c), { site: false, globalTtlSeconds: 21_600 }));
app.get("/llms-full.txt", (c) => cachePage(c, 3600, () => renderLlmsFullTxt(c), { site: false, globalTtlSeconds: 21_600 }));
app.get("/:key{[A-Za-z0-9-]{8,128}\\.txt}", (c) => {
  const file = c.req.param("key");
  const key = c.env.INDEXNOW_KEY;
  if (!key || file !== `${key}.txt`) return c.notFound();
  return c.text(key, 200, { "Content-Type": "text/plain; charset=utf-8" });
});

app.get("/admin", (c) => renderAdmin(c));
app.post("/admin/login", (c) => handleLogin(c));
app.post("/admin/logout", (c) => handleLogout(c));
app.post("/admin/discover", (c) => handleDiscover(c));
app.post("/admin/api-keys/mint", (c) => handleMintKey(c));
app.post("/admin/api-keys/:id/revoke", (c) => handleRevokeKey(c));
app.post("/admin/articles/:id/regenerate", (c) => handleRegenerate(c));
app.post("/admin/articles/:id/rescue", (c) => handleRescue(c));
app.post("/admin/jobs/:id/retry", (c) => handleRetryJob(c));
app.post("/admin/sources/:id/status", (c) => handleSourceStatus(c));
app.get("/admin/revisions/:id", (c) => renderReview(c));
app.post("/admin/revisions/:id/approve", (c) => handleApprove(c));
app.post("/admin/revisions/:id/reject", (c) => handleReject(c));

app.get("/assets/*", (c) => {
  if (!c.env.ASSETS) return c.notFound();
  return c.env.ASSETS.fetch(c.req.raw);
});

app.get("/favicon.ico", (c) => c.redirect("/assets/favicon.svg", 301));

app.onError((error, c) => {
  console.error(
    JSON.stringify({
      level: "error",
      service: "understory-web",
      path: c.req.path,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    }),
  );
  if (c.req.path.startsWith("/api/v1/")) {
    return c.json({ error: { code: "internal_error", message: "The request could not be served." } }, 500);
  }
  return renderError(c);
});

app.notFound((c) => renderNotFound(c));

export { app };

export default {
  fetch(request: Request, env: Bindings, executionCtx: ExecutionContext) {
    return app.fetch(request, env, executionCtx);
  },
};
