import type { Context } from "hono";
import type { AppEnv } from "../../shared/env";
import { Layout } from "../components/layout";
import { IconArrowLeft } from "../components/icons";
import { cachedSiteState } from "../lib/cache";

async function siteFor(c: Context<AppEnv>) {
  if (c.get("site")) return c.get("site")!;
  try {
    // Unmatched scanner paths never touch cachePage, so this shares the
    // version-keyed Cache API lookup with public page rendering.
    return await cachedSiteState(c);
  } catch {
    return {
      published: 0,
      sources: 0,
      topics: 0,
      inReview: 0,
      publicationVersion: "0",
    };
  }
}

export async function renderNotFound(c: Context<AppEnv>) {
  const site = await siteFor(c);
  c.status(404);
  return c.render(
    <Layout
      title="Page not found"
      description="No page exists at this address."
      path="/404"
      site={site}
      siteUrl={c.env.SITE_URL}
      noindex
    >
      <div class="error-page">
        <p class="error-page__code" aria-hidden="true">
          404 / Not found
        </p>
        <h1>This page does not exist.</h1>
        <p>
          The link may be old, or the explainer may have been withdrawn. The index lists
          everything currently published.
        </p>
        <a class="button button--primary" href="/">
          <IconArrowLeft size={14} /> Back to the index
        </a>
      </div>
    </Layout>,
  );
}

export async function renderError(c: Context<AppEnv>) {
  const site = await siteFor(c);
  c.status(500);
  return c.render(
    <Layout
      title="Page error"
      description="Understory could not render this page."
      path="/500"
      site={site}
      siteUrl={c.env.SITE_URL}
      noindex
    >
      <div class="error-page">
        <p class="error-page__code" aria-hidden="true">
          500 / Server error
        </p>
        <h1>This page failed to render.</h1>
        <p>
          Something failed while rendering this page. The original article is still on the
          publisher's site, and the index is still available.
        </p>
        <a class="button button--primary" href="/">
          <IconArrowLeft size={14} /> Back to the index
        </a>
      </div>
    </Layout>,
  );
}
